import { randomUUID } from 'node:crypto';
import { run } from './util/exec';
import { shq, sshRun } from './util/ssh';
import { alertFor, mainRow, parseMonitorOutput, type Monitor, type MonitorAlert, type MonitorReading } from '../shared/monitors';

// Runs each monitor's command on its schedule (this computer or its host), reads what it printed, and keeps
// the latest reading with a short history in memory. A new alert (done, stalled, failing, warn, error) is
// reported once, when it first shows.

export const MIN_INTERVAL_SEC = 5;
const HISTORY = 360;
/** History kept across a restart (enough for rate, time left and a sparkline). */
const KEEP_HISTORY = 120;
/** A command taking this long (seconds) runs on its own rather than in its host's batch. */
const SLOW_SEC = 5;
/** How often a monitor whose host is out of reach is tried again (seconds). */
export const OFFLINE_RETRY_SEC = 30;
const TIMEOUT_MS = 20_000;
const MAX_OUTPUT = 64 * 1024;

export interface MonitorDeps {
  list(): Monitor[];
  /** Runs `command` in `cwd` on `host` (unset: this computer) with the login shell. */
  exec(command: string, opts: { host?: string; cwd?: string; timeoutMs: number }): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Runs several on one host at once, in one connection (each its own result, by id). */
  execBatch?(host: string, items: Array<{ id: string; command: string; cwd?: string }>, timeoutMs: number): Promise<Map<string, Result & { secs?: number }> | { offline: string }>;
  /** The host is known to be unreachable now (reconnecting): its monitors wait. */
  hostDown?(host: string): boolean;
  /** A reading changed (shown, not saved). */
  onReading(): void;
  /** An alert showed for the first time since it last cleared. */
  onAlert(m: Monitor, alert: MonitorAlert, reading: MonitorReading): void;
  now?: () => number;
}

type Result = { code: number; stdout: string; stderr: string };

/** ssh's own failure (could not connect), as opposed to the command's: exit 255. */
const unreachable = (host: string | undefined, r: Result) => !!host && r.code === 255;

export class MonitorRunner {
  readonly readings = new Map<string, MonitorReading>();
  private running = new Set<string>();
  /** Monitors whose command took a while last time: run on their own, so they hold none of the others up. */
  private slow = new Set<string>();
  private lastRun = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(private deps: MonitorDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Runs every monitor that is due: here one by one, on a host together in one connection. */
  tick(): void {
    const now = this.now();
    const ids = new Set<string>();
    const byHost = new Map<string, Monitor[]>();
    for (const m of this.deps.list()) {
      ids.add(m.id);
      if (!m.approved || m.paused || this.running.has(m.id)) continue;
      const last = this.lastRun.get(m.id);
      // Out of reach: tried less often (it comes back at once when the host does: retryHost).
      const every = Math.max(MIN_INTERVAL_SEC, m.intervalSec, this.readings.get(m.id)?.offline ? OFFLINE_RETRY_SEC : 0);
      if (last !== undefined && now - last < every * 1000) continue;
      if (!m.host || this.slow.has(m.id)) void this.runOne(m);
      else byHost.set(m.host, [...(byHost.get(m.host) ?? []), m]);
    }
    for (const [host, list] of byHost) {
      if (this.deps.hostDown?.(host)) {
        for (const m of list) this.markOffline(m);
        this.deps.onReading();
      } else if (list.length > 1 && this.deps.execBatch) void this.runBatch(host, list);
      else for (const m of list) void this.runOne(m);
    }
    for (const id of this.readings.keys()) if (!ids.has(id)) this.forget(id);
  }

  /** Its machine is out of reach: shown as such, tried again at its next turn, no failure counted. */
  private markOffline(m: Monitor): void {
    this.lastRun.set(m.id, this.now());
    const prev = this.readings.get(m.id);
    this.readings.set(m.id, { at: prev?.at ?? new Date(this.now()).toISOString(), ok: prev?.ok ?? true, ...(prev?.view ? { view: prev.view } : {}), history: prev?.history ?? [], ...(prev?.changedAt !== undefined ? { changedAt: prev.changedAt } : {}), failures: prev?.failures ?? 0, offline: true, ...(prev?.alert ? { alert: prev.alert } : {}) });
  }

  private async runBatch(host: string, list: Monitor[]): Promise<void> {
    for (const m of list) {
      this.running.add(m.id);
      this.lastRun.set(m.id, this.now());
    }
    try {
      const got = await this.deps.execBatch!(host, list.map((m) => ({ id: m.id, command: m.command, cwd: m.cwd })), TIMEOUT_MS + 10_000).catch((e: Error) => ({ offline: e.message }));
      for (const m of list) {
        if ('offline' in got) this.markOffline(m);
        else {
          const one = got.get(m.id) ?? { code: -1, stdout: '', stderr: 'No result from the host.' };
          if ('secs' in one && (one.secs ?? 0) >= SLOW_SEC) this.slow.add(m.id);
          this.record(m, one);
        }
      }
      this.deps.onReading();
    } finally {
      for (const m of list) this.running.delete(m.id);
    }
  }

  /** The host is back (reconnected, the computer woke): its monitors that were out of reach run at the next tick. */
  retryHost(host?: string): void {
    for (const m of this.deps.list()) if ((!host || m.host === host) && this.readings.get(m.id)?.offline) this.lastRun.delete(m.id);
  }

  /** Readings kept from before the app restarted: shown again, and an alert already given is not given again. */
  restore(saved: Record<string, MonitorReading>): void {
    for (const [id, r] of Object.entries(saved)) if (!this.readings.has(id)) this.readings.set(id, { ...r, offline: false, history: (r.history ?? []).slice(-HISTORY) });
  }

  /** Merges readings gathered on a host while the desktop app was away (only replacing older local readings). */
  mergeRemote(remote: Record<string, MonitorReading>): boolean {
    let changed = false;
    for (const [id, r] of Object.entries(remote)) {
      const cur = this.readings.get(id);
      const rAt = Date.parse(r.at || '');
      const cAt = cur ? Date.parse(cur.at || '') : -1;
      if (cur && Number.isFinite(cAt) && (!Number.isFinite(rAt) || rAt <= cAt)) continue;
      // Merge history points chronologically so sparklines bridge across the offline gap.
      const combined = [...(cur?.history ?? []), ...(r.history ?? [])].sort((a, b) => a[0] - b[0]);
      const deduped: Array<[number, number]> = [];
      for (const pt of combined) {
        if (!deduped.length || deduped[deduped.length - 1][0] !== pt[0]) deduped.push(pt);
        else deduped[deduped.length - 1] = pt;
      }
      this.readings.set(id, { ...r, offline: false, history: deduped.slice(-HISTORY) });
      changed = true;
    }
    return changed;
  }

  /** What is worth keeping across a restart: each reading with the latest part of its history. */
  persisted(): Record<string, MonitorReading> {
    return Object.fromEntries([...this.readings].map(([id, r]) => [id, { ...r, history: r.history.slice(-KEEP_HISTORY) }]));
  }

  forget(id: string): void {
    this.readings.delete(id);
    this.slow.delete(id);
    this.lastRun.delete(id);
  }

  /** Runs it now (also when paused: "Run now", or trying a command before it is saved). */
  async runOne(m: Monitor): Promise<MonitorReading> {
    this.running.add(m.id);
    this.lastRun.set(m.id, this.now());
    const began = Date.now();
    try {
      const r = await this.deps.exec(m.command, { host: m.host, cwd: m.cwd, timeoutMs: TIMEOUT_MS }).catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
      if (unreachable(m.host, r)) {
        this.markOffline(m);
        this.deps.onReading();
        return this.readings.get(m.id)!;
      }
      // Quick again: back with the others.
      if (Date.now() - began < SLOW_SEC * 1000) this.slow.delete(m.id);
      else this.slow.add(m.id);
      const reading = this.record(m, r);
      this.deps.onReading();
      return reading;
    } finally {
      this.running.delete(m.id);
    }
  }

  private record(m: Monitor, r: { code: number; stdout: string; stderr: string }): MonitorReading {
    const now = this.now();
    const prev = this.readings.get(m.id);
    const stdout = r.stdout.slice(-MAX_OUTPUT);
    const ok = r.code === 0;
    // A failed run keeps showing what it last read, with the error beside it.
    const view = ok || stdout.trim() ? parseMonitorOutput(stdout) : prev?.view;
    const history = [...(prev?.history ?? [])];
    let changedAt = prev?.changedAt;
    const main = ok ? mainRow(view) : undefined;
    if (main) {
      const last = history[history.length - 1];
      if (!last || last[1] !== main.value) changedAt = now;
      history.push([now, main.value]);
      if (history.length > HISTORY) history.splice(0, history.length - HISTORY);
    }
    const failures = ok ? 0 : (prev?.failures ?? 0) + 1;
    const error = ok ? undefined : r.code === 124 ? 'Timed out (20 s).' : (r.stderr.trim() || stdout.trim() || `Exited with ${r.code}`).split('\n').slice(-3).join('\n').slice(0, 500);
    const reading: MonitorReading = { at: new Date(now).toISOString(), ok, ...(error ? { error } : {}), ...(view ? { view } : {}), history, ...(changedAt !== undefined ? { changedAt } : {}), failures };
    const alert = alertFor(m, reading, now);
    if (alert) reading.alert = alert;
    this.readings.set(m.id, reading);
    if (alert && alert !== prev?.alert) this.deps.onAlert(m, alert, reading);
    return reading;
  }
}

export function newMonitorId(): string {
  return `mon_${randomUUID().slice(0, 8)}`;
}

/** A monitor's command: through the login shell (PATH as in a terminal), in its folder, here or on its host. */
export function runMonitorCommand(command: string, o: { host?: string; cwd?: string; timeoutMs: number }): Promise<{ code: number; stdout: string; stderr: string }> {
  const line = o.cwd ? `cd ${shq(o.cwd)} 2>/dev/null || cd ~; ${command}` : command;
  // On a host its time limit is kept there (timeout exits 124), with ssh given longer: a slow command is then told
  // apart from a host that cannot be reached (ssh's own 255, also what a killed ssh gives).
  if (o.host) {
    const began = Date.now();
    const limit = o.timeoutMs + 10_000;
    return sshRun(o.host, `if command -v timeout >/dev/null 2>&1; then timeout ${Math.round(o.timeoutMs / 1000)} sh -c ${shq(line)}; else sh -c ${shq(line)}; fi`, limit).then((r) =>
      // ssh itself stopped at its limit (the host's own timeout never answered): a stalled connection, as after
      // the computer slept. Out of reach, like ssh's 255, not a failing command.
      r.code !== 0 && r.code !== 124 && Date.now() - began >= limit - 1000 ? { code: 255, stdout: '', stderr: `No answer from ${o.host}.` } : r,
    );
  }
  return run(process.env.SHELL || '/bin/sh', ['-lc', line], { timeoutMs: o.timeoutMs });
}

const MARK = '__AMW_MON__';

/**
 * One shell script running several monitors' commands at once (each in its folder, with its own time limit where
 * `timeout` exists), printing each result between marks with its output base64-encoded, so nothing a command
 * prints can be taken for another's.
 */
export function batchScript(items: Array<{ id: string; command: string; cwd?: string }>, timeoutSec = 20): string {
  const lines = [
    'd=$(mktemp -d 2>/dev/null || mktemp -d -t amwmon) || exit 1',
    `if command -v timeout >/dev/null 2>&1; then T="timeout ${timeoutSec}"; else T=""; fi`,
  ];
  items.forEach((it, n) => {
    const line = it.cwd ? `cd ${shq(it.cwd)} 2>/dev/null || cd ~; ${it.command}` : it.command;
    lines.push(`( s=$(date +%s); $T sh -c ${shq(line)} >"$d/${n}.o" 2>"$d/${n}.e"; echo "$? $(( $(date +%s) - s ))" >"$d/${n}.c" ) &`);
  });
  lines.push('wait');
  items.forEach((it, n) => {
    lines.push(`printf '%s %s %s\\n' ${MARK} ${shq(it.id)} "$(cat "$d/${n}.c" 2>/dev/null || echo 1 0)"`);
    lines.push(`head -c 65536 "$d/${n}.o" | base64; echo ${MARK}ERR`);
    lines.push(`tail -c 2000 "$d/${n}.e" | base64; echo ${MARK}END`);
  });
  lines.push('rm -rf "$d"');
  return lines.join('\n');
}

/** The results of a batchScript run, by id. */
export function parseBatch(stdout: string): Map<string, Result & { secs?: number }> {
  const out = new Map<string, Result & { secs?: number }>();
  const re = new RegExp(`${MARK} (\\S+) (\\d+)(?: (\\d+))?\\n([\\s\\S]*?)${MARK}ERR\\n([\\s\\S]*?)${MARK}END`, 'g');
  for (const m of stdout.matchAll(re)) {
    const dec = (b: string) => Buffer.from(b.replace(/\s+/g, ''), 'base64').toString('utf8');
    // timeout(1) exits 124 when it stopped the command.
    const code = Number(m[2]);
    out.set(m[1], { code, stdout: dec(m[4]), stderr: dec(m[5]), ...(m[3] !== undefined ? { secs: Number(m[3]) } : {}) });
  }
  return out;
}

/** Several monitors on one host in one ssh call; ssh failing to connect (255) means the host is out of reach. */
export async function runMonitorBatch(host: string, items: Array<{ id: string; command: string; cwd?: string }>, timeoutMs: number): Promise<Map<string, Result & { secs?: number }> | { offline: string }> {
  const began = Date.now();
  const r = await sshRun(host, `sh -c ${shq(batchScript(items))}`, timeoutMs);
  // Could not connect (255), or no answer before ssh's own limit (a stalled connection): out of reach.
  if (!r.stdout.includes(MARK) && (r.code === 255 || Date.now() - began >= timeoutMs - 1000)) return { offline: r.stderr.trim().split('\n').pop() || `No answer from ${host}.` };
  return parseBatch(r.stdout);
}
