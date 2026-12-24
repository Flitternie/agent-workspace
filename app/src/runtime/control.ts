// The link between the research runtime and the desktop app, while the app is connected: a Unix socket here
// (control.sock) that the app reaches with `node research-runtime.cjs attach` over SSH (stdin and stdout piped
// to the socket). Newline-delimited JSON both ways: the runtime asks ({id, method, params}), the app answers
// ({id, result} or {id, error}). The research tools are served here for the agents on this machine; while the
// app is linked, each call is the app's to run (it holds the agents' sessions and the user), so it is passed on.
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; sock: Socket };

/**
 * Where the control socket is: beside the runtime (`base`), or, when that path is longer than a Unix socket's
 * (about 100 bytes), a short one under /tmp named after it (the socket is the user's only: 0600).
 */
export function controlPath(base: string): string {
  const path = join(base, 'control.sock');
  if (Buffer.byteLength(path) <= 100) return path;
  return `/tmp/amw-rt-${process.getuid?.() ?? 0}-${createHash('sha256').update(base).digest('hex').slice(0, 12)}.sock`;
}

export class DesktopLink {
  private client?: Socket;
  private pending = new Map<number, Pending>();
  private seq = 0;
  private server?: Server;
  private lastSeenAt = 0;
  private heartbeatTimer?: NodeJS.Timeout;
  private probing?: Promise<boolean>;
  private readonly heartbeatMs: number;
  private readonly pingTimeoutMs: number;
  onLinked?: () => void;

  constructor(opts: { heartbeatMs?: number; pingTimeoutMs?: number } = {}) {
    this.heartbeatMs = opts.heartbeatMs ?? 10_000;
    this.pingTimeoutMs = opts.pingTimeoutMs ?? 4_000;
  }

  /** Listens on `path` (one app at a time: the latest to connect). */
  listen(path: string): Promise<void> {
    if (existsSync(path)) unlinkSync(path);
    this.server = createServer((sock) => {
      const prev = this.client;
      this.client = sock;
      // Do not trust a freshly connected socket as recently alive until it answers our initial ping (or sends a line).
      this.lastSeenAt = 0;
      this.probing = undefined;
      if (prev && prev !== sock && !prev.destroyed) prev.destroy();
      this.onLinked?.();
      const lines = createInterface({ input: sock });
      lines.on('line', (line) => {
        if (this.client === sock) this.lastSeenAt = Date.now();
        let m: { id?: number; result?: unknown; error?: string } | undefined;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        const p = m && typeof m.id === 'number' ? this.pending.get(m.id) : undefined;
        if (!p) return;
        this.pending.delete(m!.id!);
        clearTimeout(p.timer);
        if (m!.error !== undefined) p.reject(new Error(String(m!.error)));
        else p.resolve(m!.result);
      });
      const gone = () => {
        if (this.client === sock) {
          this.client = undefined;
          this.stopHeartbeat();
        }
        for (const [id, p] of this.pending) if (p.sock === sock) (this.pending.delete(id), clearTimeout(p.timer), p.reject(new Error('The app went away during the call.')));
      };
      sock.on('close', gone);
      sock.on('error', gone);
      this.startHeartbeat(sock);
    });
    return new Promise((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(path, () => {
        try {
          chmodSync(path, 0o600);
        } catch {
          /* best effort */
        }
        resolve();
      });
    });
  }

  private startHeartbeat(sock: Socket): void {
    this.stopHeartbeat();
    // Kick off an immediate ping (shared with ensureAlive) so the desktop link detects ping support and arms its watchdog.
    this.probing = this.pingSocket(sock).finally(() => {
      if (this.client === sock) this.probing = undefined;
    });
    void this.probing.catch(() => {});
    this.heartbeatTimer = setInterval(() => {
      if (this.client !== sock || sock.destroyed) return this.stopHeartbeat();
      if (Date.now() - this.lastSeenAt < Math.floor(this.heartbeatMs * 0.8)) return;
      void this.pingSocket(sock).catch(() => {});
    }, this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  /** Probes `sock` with a lightweight ping; destroys a half-open SSH socket if it stays silent past `pingTimeoutMs`. */
  private pingSocket(sock: Socket): Promise<boolean> {
    if (this.client !== sock || sock.destroyed) return Promise.resolve(false);
    const id = ++this.seq;
    return new Promise<boolean>((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (!ok && !sock.destroyed) sock.destroy();
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), this.pingTimeoutMs);
      timer.unref?.();
      // Any reply (result OR error from an older desktop app) proves the SSH link is live; only silence/close means dead.
      this.pending.set(id, {
        resolve: () => done(true),
        reject: (err) => done(!/went away|not linked|did not answer/.test(err.message)),
        timer,
        sock,
      });
      try {
        sock.write(`${JSON.stringify({ id, method: 'ping', params: {} })}\n`);
      } catch {
        done(false);
      }
    });
  }

  /**
   * Verifies the linked desktop socket is actually alive (not a half-open SSH TCP connection after Mac sleep / Wi-Fi drop).
   * Returns `false` and tears down the dead socket within `pingTimeoutMs` so callers fall back locally without hanging.
   */
  async ensureAlive(maxStaleMs = 3_000): Promise<boolean> {
    const sock = this.client;
    if (!sock || sock.destroyed) return false;
    if (Date.now() - this.lastSeenAt <= maxStaleMs) return true;
    if (!this.probing) {
      this.probing = this.pingSocket(sock).finally(() => {
        this.probing = undefined;
      });
    }
    return this.probing;
  }

  /** The app is linked now. */
  get linked(): boolean {
    return !!this.client && !this.client.destroyed;
  }

  /** Asks the linked app; rejects if it is not linked or goes away first. */
  request<T>(method: string, params: unknown, timeoutMs = 15 * 60_000): Promise<T> {
    const sock = this.client;
    if (!sock || sock.destroyed) return Promise.reject(new Error('The app is not linked.'));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('The app did not answer in time.'));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, sock });
      sock.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  close(): void {
    this.stopHeartbeat();
    this.client?.destroy();
    this.server?.close();
  }
}

/** `attach`: this process becomes the app's end of the link (its stdin and stdout piped to the socket). */
export function attach(path: string): void {
  const sock = createConnection(path);
  sock.on('error', (e) => {
    process.stderr.write(`research runtime not reachable: ${e.message}\n`);
    process.exit(3);
  });
  process.stdin.pipe(sock);
  sock.pipe(process.stdout);
  sock.on('close', () => process.exit(0));
  process.stdin.on('end', () => sock.end());
}
