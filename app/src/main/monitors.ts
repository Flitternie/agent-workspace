import { randomUUID } from 'node:crypto';
import { run } from './util/exec';
import { shq, sshRun } from './util/ssh';
import { alertFor, mainRow, parseMonitorOutput, type Monitor, type MonitorAlert, type MonitorReading } from '../shared/monitors';

// Runs each monitor's command on its schedule (this computer or its host), reads what it printed, and keeps
// the latest reading with a short history in memory. A new alert (done, stalled, failing, warn, error) is
// reported once, when it first shows.

export const MIN_INTERVAL_SEC = 5;
const HISTORY = 360;
const TIMEOUT_MS = 20_000;
const MAX_OUTPUT = 64 * 1024;

export interface MonitorDeps {
  list(): Monitor[];
  /** Runs `command` in `cwd` on `host` (unset: this computer) with the login shell. */
  exec(command: string, opts: { host?: string; cwd?: string; timeoutMs: number }): Promise<{ code: number; stdout: string; stderr: string }>;
  /** A reading changed (shown, not saved). */
  onReading(): void;
  /** An alert showed for the first time since it last cleared. */
  onAlert(m: Monitor, alert: MonitorAlert, reading: MonitorReading): void;
  now?: () => number;
}

export class MonitorRunner {
  readonly readings = new Map<string, MonitorReading>();
  private running = new Set<string>();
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

  /** Runs every monitor that is due. */
  tick(): void {
    const now = this.now();
    const ids = new Set<string>();
    for (const m of this.deps.list()) {
      ids.add(m.id);
      if (!m.approved || m.paused || this.running.has(m.id)) continue;
      const last = this.lastRun.get(m.id);
      if (last === undefined || now - last >= Math.max(MIN_INTERVAL_SEC, m.intervalSec) * 1000) void this.runOne(m);
    }
    for (const id of this.readings.keys()) if (!ids.has(id)) this.forget(id);
  }

  forget(id: string): void {
    this.readings.delete(id);
    this.lastRun.delete(id);
  }

  /** Runs it now (also when paused: "Run now", or trying a command before it is saved). */
  async runOne(m: Monitor): Promise<MonitorReading> {
    this.running.add(m.id);
    this.lastRun.set(m.id, this.now());
    try {
      const r = await this.deps.exec(m.command, { host: m.host, cwd: m.cwd, timeoutMs: TIMEOUT_MS }).catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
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
    const error = ok ? undefined : (r.stderr.trim() || stdout.trim() || `Exited with ${r.code}`).split('\n').slice(-3).join('\n').slice(0, 500);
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
  if (o.host) return sshRun(o.host, line, o.timeoutMs);
  return run(process.env.SHELL || '/bin/sh', ['-lc', line], { timeoutMs: o.timeoutMs });
}
