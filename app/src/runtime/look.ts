// What a research runtime sees of an agent's run on its machine (util/detached.ts keeps each run in
// ~/.cache/agent-workspace/run/<id>: in, out, err, pid, exit, alive), and how it writes the agent a turn.
import { closeSync, constants, existsSync, openSync, readFileSync, readSync, statSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { readLine, type RunProtocol } from '../main/away-run';
import type { AgentLook, RunPhase } from '../shared/research-health';

/** A run's output read back this far (enough for its last turn's events). */
const TAIL = 256 * 1024;
/** The app touches a run's `alive` while it is connected to it (every second) or watches it (every few seconds). */
const APP_NEAR_MS = 30_000;

export interface RunLook extends AgentLook {
  /** Its CLI is still running (it can be written a turn). */
  running: boolean;
  /** The app is connected to it, or watching it: the app looks after it then. */
  appNear: boolean;
  /** Its last lines of error output (a CLI's own reason for stopping). */
  errTail?: string;
}

function readTail(file: string, bytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const size = statSync(file).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const text = buf.toString('utf8');
    // From the first whole line (unless it is the whole file).
    return len < size ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** What one run shows now: the phase of its turn, from its output in its protocol. */
export function lookAtRun(dir: string, protocol: RunProtocol, now = Date.now()): RunLook {
  if (!existsSync(dir)) return { gone: true, phase: 'idle', lastOutputAt: now, running: false, appNear: false };
  const read = (f: string) => {
    try {
      return readFileSync(join(dir, f), 'utf8').trim();
    } catch {
      return '';
    }
  };
  const mtime = (f: string) => {
    try {
      return statSync(join(dir, f)).mtimeMs;
    } catch {
      return 0;
    }
  };
  const exitText = read('exit');
  const pid = Number(read('pid'));
  const running = !exitText && !!pid && pidAlive(pid);
  const exit = exitText ? Number(exitText) : running || !pid ? null : 255;
  const out = readTail(join(dir, 'out'), TAIL);
  let phase: RunPhase = out.trim() ? 'working' : 'idle';
  let text: string | undefined;
  let requestKey: string | undefined;
  for (const line of out.split('\n')) {
    const ev = line.trim() ? readLine(protocol, line) : undefined;
    if (!ev) continue;
    if (ev.kind === 'activity') (phase = 'working'), (text = undefined);
    else if (ev.kind === 'request') (phase = 'waiting'), (text = ev.request.headline), (requestKey = ev.request.key);
    else if (ev.kind === 'blocked') (phase = 'blocked'), (text = ev.what);
    else if (ev.kind === 'done') (phase = ev.ok ? 'idle' : 'failed'), (text = ev.ok ? undefined : ev.text);
  }
  const errTail = readTail(join(dir, 'err'), 2048).trim().split('\n').slice(-6).join('\n') || undefined;
  return { exit, phase, text, requestKey, lastOutputAt: mtime('out') || now, running, appNear: now - mtime('alive') < APP_NEAR_MS, errTail };
}

/** A new turn for the agent, in its protocol (`id`: a request id of the runtime's own, far from the app's). */
export function turnLine(protocol: RunProtocol, sessionId: string, text: string, id: number): string {
  if (protocol === 'claude') return JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: sessionId });
  if (protocol === 'codex') return JSON.stringify({ id, method: 'turn/start', params: { threadId: sessionId, input: [{ type: 'text', text, text_elements: [] }] } });
  return JSON.stringify({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text }] } });
}

/** Writes a line into a run's input (its named pipe), without waiting if nothing reads it any more. */
export function writeToRun(dir: string, line: string): void {
  const fd = openSync(join(dir, 'in'), constants.O_WRONLY | constants.O_NONBLOCK);
  try {
    writeSync(fd, `${line}\n`);
  } finally {
    closeSync(fd);
  }
}

/** Renews a run's host lease without touching `alive` (which tracks desktop app proximity / `appNear`). */
export function renewLease(dir: string, now = Date.now()): void {
  if (!existsSync(dir)) return;
  const lease = join(dir, 'lease');
  try {
    const t = new Date(now);
    if (existsSync(lease)) utimesSync(lease, t, t);
    else writeFileSync(lease, '');
  } catch {
    // Best-effort lease renewal.
  }
}
