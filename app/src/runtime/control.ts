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

  /** Listens on `path` (one app at a time: the latest to connect). */
  listen(path: string): Promise<void> {
    if (existsSync(path)) unlinkSync(path);
    this.server = createServer((sock) => {
      this.client = sock;
      const lines = createInterface({ input: sock });
      lines.on('line', (line) => {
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
        if (this.client === sock) this.client = undefined;
        for (const [id, p] of this.pending) if (p.sock === sock) (this.pending.delete(id), clearTimeout(p.timer), p.reject(new Error('The app went away during the call.')));
      };
      sock.on('close', gone);
      sock.on('error', gone);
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
