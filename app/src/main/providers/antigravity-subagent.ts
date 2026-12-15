// Antigravity does not emit ACP child-session notifications for `invoke_subagent`. Instead, the
// tool's output names the child's `conversationId` and `logAbsoluteUri`, pointing to a JSONL
// transcript (`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`) that
// Antigravity appends to as each step runs. We tail that log incrementally (locally or over SSH)
// and turn its `PLANNER_RESPONSE` tool calls and `send_message` / final reply into subtask updates.

import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { displayPath } from './claude-content';
import type { RemoteRunner } from '../util/detached';
import { shq } from '../util/ssh';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' ? (v as Rec) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const firstLine = (s: string): string => s.trim().split('\n')[0].trim();

const SAFE_CONV_ID = /^[A-Za-z0-9_-]{4,128}$/;
const MAX_READ_BYTES = 512 * 1024;
const LOCAL_POLL_MS = 1000;
const REMOTE_POLL_MS = 2500;

export type AntigravitySubagentEvent =
  | { kind: 'step'; text: string }
  | { kind: 'report'; text: string }
  | { kind: 'done'; text?: string }
  | { kind: 'failed'; text?: string };

/** Decodes Antigravity's JSON-quoted `tool_calls[].args` strings (including truncated ones). */
export function decodeAntigravityArg(v: unknown): string {
  if (typeof v !== 'string') return '';
  if (v.startsWith('"') && v.endsWith('"')) {
    try {
      const parsed = JSON.parse(v);
      if (typeof parsed === 'string') return parsed;
    } catch {
      /* plain string that happened to begin and end with quotes */
    }
  }
  if (v.startsWith('"') && /<truncated \d+ bytes>$/.test(v)) {
    const inner = v
      .slice(1)
      .replace(/\n?<truncated \d+ bytes>$/, '')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .trimEnd();
    return `${inner}…`;
  }
  return v;
}

function uriToPath(uri: string, remote: boolean): string | undefined {
  if (!uri.startsWith('file://')) return undefined;
  try {
    if (remote) {
      // Remote SSH hosts are POSIX; decode the pathname directly so Windows hosts don't mangle `/home/...`.
      const path = decodeURIComponent(new URL(uri).pathname);
      return path && !path.includes('\0') ? path : undefined;
    }
    const path = fileURLToPath(uri);
    return path && !path.includes('\0') ? path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Extracts the child subagent's `conversationId` and transcript `logPath` from `invoke_subagent`'s
 * tool result (`rawOutput` and/or rendered text `output`).
 */
export function parseAntigravitySubagent(
  rawOutput: unknown,
  output: string,
  remote: boolean,
): { conversationId?: string; logPath?: string } | undefined {
  const obj = rec(rawOutput);
  let conversationId = str(obj.conversationId) || undefined;
  let logUri = str(obj.logAbsoluteUri) || undefined;

  const text = typeof rawOutput === 'string' && rawOutput.trim() ? rawOutput : output;
  if ((!conversationId || !logUri) && text) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        const parsed = rec(JSON.parse(text.slice(start, end + 1)));
        conversationId ||= str(parsed.conversationId) || undefined;
        logUri ||= str(parsed.logAbsoluteUri) || undefined;
      } catch {
        /* fall back to regex below */
      }
    }
    if (!logUri) {
      const m = /"logAbsoluteUri"\s*:\s*"([^"]+)"/.exec(text);
      if (m) logUri = m[1];
    }
    if (!conversationId) {
      const m = /"conversationId"\s*:\s*"([^"]+)"/.exec(text);
      if (m) conversationId = m[1];
    }
  }

  let logPath = logUri ? uriToPath(logUri, remote) : undefined;
  if (!logPath && conversationId && SAFE_CONV_ID.test(conversationId)) {
    logPath = remote
      ? `$HOME/.gemini/antigravity-cli/brain/${conversationId}/.system_generated/logs/transcript.jsonl`
      : join(process.env.AMW_SESSION_HOME || homedir(), '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  }
  if (!logPath || !/\.jsonl$/i.test(logPath)) return undefined;
  return { ...(conversationId ? { conversationId } : {}), logPath };
}

function formatToolCallStep(name: string, rawArgs: Rec, cwd: string): string {
  const summary = firstLine(decodeAntigravityArg(rawArgs.toolSummary));
  if (name === 'run_command') {
    if (summary) return summary;
    const cmd = firstLine(decodeAntigravityArg(rawArgs.CommandLine));
    return cmd ? `$ ${cmd}` : 'Run command';
  }
  if (name === 'read_file' || name === 'write_file' || name === 'edit_file') {
    const verb = name === 'read_file' ? 'Read' : name === 'write_file' ? 'Write' : 'Edit';
    const p = decodeAntigravityArg(rawArgs.Path);
    return p ? `${verb} ${displayPath(p, cwd)}` : verb;
  }
  if (name === 'search_web') {
    const q = firstLine(decodeAntigravityArg(rawArgs.query));
    return q ? `Search: ${q}` : 'Search web';
  }
  if (name === 'invoke_subagent') {
    const role = firstLine(decodeAntigravityArg(rawArgs.Role) || decodeAntigravityArg(rawArgs.Prompt));
    return role ? `Sub-agent: ${role}` : 'Sub-agent';
  }
  if (name === 'update_steps') {
    const raw = decodeAntigravityArg(rawArgs.steps);
    try {
      const steps = JSON.parse(raw);
      if (Array.isArray(steps)) {
        const active = steps.map(rec).find((s) => str(s.status) === 'in_progress' && str(s.title));
        if (active) return firstLine(str(active.title));
      }
    } catch {
      /* ignore malformed steps */
    }
    return '';
  }
  if (summary) return summary;
  const p = decodeAntigravityArg(rawArgs.Path);
  if (p) return `${name} ${displayPath(p, cwd)}`;
  const q = firstLine(decodeAntigravityArg(rawArgs.query));
  if (q) return `${name}: ${q}`;
  return name;
}

/** Turns one parsed Antigravity `transcript.jsonl` entry into subtask progress/result events. */
export function antigravityEntryEvents(entry: Rec, cwd: string, parentSessionId?: string): AntigravitySubagentEvent[] {
  const type = str(entry.type);
  const status = str(entry.status);
  if (type === 'ERROR' || status === 'ERROR') {
    const text = str(entry.content) || str(entry.error) || undefined;
    return [{ kind: 'failed', ...(text ? { text } : {}) }];
  }
  if (type !== 'PLANNER_RESPONSE') return [];

  const calls = arr(entry.tool_calls).map(rec);
  const out: AntigravitySubagentEvent[] = [];
  for (const tc of calls) {
    const name = str(tc.name);
    if (!name) continue;
    const args = rec(tc.args);
    if (name === 'send_message') {
      const recipient = decodeAntigravityArg(args.Recipient);
      const message = decodeAntigravityArg(args.Message).trim();
      if (message && (!parentSessionId || !recipient || recipient === parentSessionId)) {
        out.push({ kind: 'report', text: message });
      }
      continue;
    }
    const step = formatToolCallStep(name, args, cwd);
    if (step) out.push({ kind: 'step', text: step });
  }

  // A completed PLANNER_RESPONSE without tool calls ends the subagent's turn.
  if (!calls.length && status === 'DONE') {
    const content = str(entry.content).trim();
    out.push({ kind: 'done', ...(content ? { text: content } : {}) });
  }
  return out;
}

interface WatchedLog {
  id: string;
  logPath: string;
  offset: number;
  done: boolean;
}

/**
 * Incrementally tails Antigravity subagent `transcript.jsonl` files (local filesystem or over SSH)
 * and emits parsed step/report/completion events. Advances byte offsets only on complete newline-
 * terminated lines so partial writes and multi-byte UTF-8 sequences are never torn across polls.
 */
export class AntigravitySubagentWatcher {
  private entries = new Map<string, WatchedLog>();
  private timer?: NodeJS.Timeout;
  private kick?: NodeJS.Timeout;
  private busy = false;
  private closed = false;

  constructor(
    private opts: {
      host?: string;
      runner?: () => RemoteRunner;
      cwd: () => string;
      parentSessionId: () => string | undefined;
      onEvent: (id: string, event: AntigravitySubagentEvent) => void;
      pollMs?: number;
    },
  ) {}

  watch(id: string, logPath: string): void {
    if (this.closed || this.entries.has(id)) return;
    this.entries.set(id, { id, logPath, offset: 0, done: false });
    if (!this.timer) {
      const interval = this.opts.pollMs ?? (this.opts.host ? REMOTE_POLL_MS : LOCAL_POLL_MS);
      this.timer = setInterval(() => void this.poll(), interval);
    }
    if (!this.kick) {
      this.kick = setTimeout(() => {
        this.kick = undefined;
        void this.poll();
      }, 250);
    }
  }

  /** Synchronously reads any trailing local lines right before a turn ends so fast subagents aren't missed. */
  flushLocal(): void {
    if (this.opts.host || this.closed) return;
    for (const w of this.entries.values()) {
      if (w.done) continue;
      try {
        const size = statSync(w.logPath).size;
        if (size <= w.offset) continue;
        const fd = openSync(w.logPath, 'r');
        try {
          const toRead = Math.min(MAX_READ_BYTES, size - w.offset);
          const buf = Buffer.allocUnsafe(toRead);
          const n = readSync(fd, buf, 0, toRead, w.offset);
          if (n > 0) this.consume(w, buf.subarray(0, n), true);
        } finally {
          closeSync(fd);
        }
      } catch {
        /* file not created yet or gone */
      }
    }
  }

  stopAll(): void {
    clearInterval(this.timer);
    clearTimeout(this.kick);
    this.timer = undefined;
    this.kick = undefined;
    this.entries.clear();
  }

  close(): void {
    this.closed = true;
    this.stopAll();
  }

  private maybeStopTimer(): void {
    if ([...this.entries.values()].every((w) => w.done)) {
      clearInterval(this.timer);
      clearTimeout(this.kick);
      this.timer = undefined;
      this.kick = undefined;
    }
  }

  private consume(w: WatchedLog, buf: Buffer, eof = false): void {
    const lastNl = buf.lastIndexOf(0x0a);
    let slice: Buffer;
    if (lastNl !== -1) {
      w.offset += lastNl + 1;
      slice = buf.subarray(0, lastNl);
    } else if (eof) {
      w.offset += buf.length;
      slice = buf;
    } else if (buf.length >= MAX_READ_BYTES) {
      // Single oversized line without a newline within MAX_READ_BYTES: advance past it so polling never stalls.
      w.offset += buf.length;
      return;
    } else {
      return;
    }
    const cwd = this.opts.cwd();
    const parent = this.opts.parentSessionId();
    for (const rawLine of slice.toString('utf8').split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      let parsed: Rec;
      try {
        parsed = rec(JSON.parse(line));
      } catch {
        continue;
      }
      for (const ev of antigravityEntryEvents(parsed, cwd, parent)) {
        if (ev.kind === 'done' || ev.kind === 'failed') w.done = true;
        this.opts.onEvent(w.id, ev);
      }
    }
  }

  async poll(): Promise<void> {
    if (this.busy || this.closed) return;
    const active = [...this.entries.values()].filter((w) => !w.done);
    if (!active.length) {
      this.maybeStopTimer();
      return;
    }
    this.busy = true;
    try {
      if (this.opts.host && this.opts.runner) {
        await this.pollRemote(active);
      } else {
        await this.pollLocal(active);
      }
    } finally {
      this.busy = false;
      this.maybeStopTimer();
    }
  }

  private async pollLocal(active: WatchedLog[]): Promise<void> {
    for (const w of active) {
      if (this.closed || w.done) continue;
      let fh: Awaited<ReturnType<typeof openFile>> | undefined;
      try {
        fh = await openFile(w.logPath, 'r');
        const st = await fh.stat();
        if (st.size <= w.offset) continue;
        const toRead = Math.min(MAX_READ_BYTES, st.size - w.offset);
        const buf = Buffer.allocUnsafe(toRead);
        const { bytesRead } = await fh.read(buf, 0, toRead, w.offset);
        if (bytesRead > 0) this.consume(w, buf.subarray(0, bytesRead));
      } catch {
        /* file not created yet or unreadable */
      } finally {
        await fh?.close().catch(() => {});
      }
    }
  }

  private async pollRemote(active: WatchedLog[]): Promise<void> {
    const mark = `__AMW_AGY_SUB_${Date.now()}__`;
    const quotePath = (p: string) => (p.startsWith('$HOME/') ? `"$HOME"/${shq(p.slice('$HOME/'.length))}` : shq(p));
    const script = active
      .map((w, i) => `printf '%s\\n' ${shq(`${mark}${i}`)}; f=${quotePath(w.logPath)}; [ -f "$f" ] && tail -c +${w.offset + 1} "$f" | head -c ${MAX_READ_BYTES} || true`)
      .join('\n');
    try {
      const r = await this.opts.runner!().run(script, 15_000);
      if (this.closed || r.code !== 0) return;
      const out = r.stdout;
      for (let i = 0; i < active.length; i++) {
        const startTag = `${mark}${i}\n`;
        const s = out.indexOf(startTag);
        if (s === -1) continue;
        const from = s + startTag.length;
        const nextTag = i + 1 < active.length ? `${mark}${i + 1}\n` : undefined;
        const end = nextTag ? out.indexOf(nextTag, from) : out.length;
        const chunk = out.slice(from, end === -1 ? out.length : end);
        if (chunk) this.consume(active[i], Buffer.from(chunk, 'utf8'));
      }
    } catch {
      /* transient SSH error; retry on next poll */
    }
  }
}
