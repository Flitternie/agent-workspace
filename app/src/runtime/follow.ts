// Following one agent's run on this machine as it writes (its `out`, read on from where the last read ended):
// what it is doing, the tool calls and permission requests it waits on, and what of those has been answered
// (the run's `answered` file, written by whoever answers from here). Used by the research runtime while the
// app is away, to answer them and to know when an agent is between turns.
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readLine, type AwayRequest, type RunProtocol, type ToolCallInRun } from '../main/away-run';
import type { RunPhase } from '../shared/research-health';

/** How much of a run's existing output is read when it is first followed (its last turn, as a rule). */
const FIRST_READ = 512 * 1024;

export interface PendingRequest {
  key: string;
  request: AwayRequest;
  since: number;
}

export class RunFollower {
  phase: RunPhase = 'idle';
  /** Tool calls it waits on, by key (answered ones leave). */
  readonly calls = new Map<string, ToolCallInRun>();
  /** Permission requests it waits on, by key. */
  readonly requests = new Map<string, PendingRequest>();
  /** The JSON-RPC responses it wrote, by id (a launched run's handshake reads them). */
  readonly responses = new Map<string, Record<string, unknown>>();
  /** Its assistant text, as said (for research_read). */
  said: string[] = [];
  /** What it is doing now: its latest tool call while that is its latest step. */
  activity?: { text: string; kind?: string };
  /** Its session id, as the CLI reported it (Claude Code's first output). */
  sessionId = '';
  /** Increments each time a turn completes normally (`done` with `ok: true`). */
  completedTurns = 0;
  private offset = -1;
  private carry = '';
  private answered = new Set<string>();

  constructor(
    readonly dir: string,
    readonly protocol: RunProtocol,
  ) {}

  get exists(): boolean {
    return existsSync(this.dir);
  }

  /** Reads what it wrote since the last read. */
  poll(): void {
    const file = join(this.dir, 'out');
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      return;
    }
    if (this.offset < 0) this.offset = Math.max(0, size - FIRST_READ);
    if (size < this.offset) this.offset = 0;
    if (size > this.offset) {
      const fd = openSync(file, 'r');
      try {
        const buf = Buffer.alloc(size - this.offset);
        readSync(fd, buf, 0, buf.length, this.offset);
        this.offset = size;
        const text = this.carry + buf.toString('utf8');
        const lines = text.split('\n');
        this.carry = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) this.line(line);
      } finally {
        closeSync(fd);
      }
    }
    this.readAnswered();
  }

  private line(line: string): void {
    let m: Record<string, unknown> | undefined;
    try {
      m = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    // Responses to requests written into the run (a launched run's handshake: its session or thread id).
    if ((typeof m.id === 'string' || typeof m.id === 'number') && !m.method && ('result' in m || 'error' in m)) this.responses.set(String(m.id), m);
    if (m.type === 'control_response') {
      const r = (m.response as Record<string, unknown> | undefined) ?? {};
      this.responses.set(String(r.request_id ?? ''), r.subtype === 'error' ? { error: r.error ?? 'error' } : { result: r.response ?? {} });
    }
    if (m.type === 'system' && typeof m.session_id === 'string' && m.session_id) this.sessionId = m.session_id;
    this.text(m);
    const ev = readLine(this.protocol, line);
    if (!ev) return;
    if (ev.kind === 'activity') {
      this.phase = 'working';
      this.activity = ev.tool ? { text: ev.text, kind: ev.tool } : undefined;
    } else if (ev.kind === 'done') {
      this.phase = ev.ok ? 'idle' : 'failed';
      this.activity = undefined;
      if (ev.ok) this.completedTurns++;
    } else if (ev.kind === 'request') {
      this.requests.set(ev.request.key, { key: ev.request.key, request: ev.request, since: Date.now() });
      this.phase = 'waiting';
    } else if (ev.kind === 'blocked' && ev.key) {
      if (ev.call) this.calls.set(ev.key, ev.call);
      this.phase = 'blocked';
    }
  }

  /** Its own words, kept for research_read. */
  private text(m: Record<string, unknown>): void {
    const rec = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
    let said = '';
    if (this.protocol === 'claude' && m.type === 'assistant')
      said = ((rec(m.message).content as unknown[]) ?? []).map((b) => (rec(b).type === 'text' ? String(rec(b).text ?? '') : '')).join('');
    else if (this.protocol === 'codex' && m.method === 'item/completed' && rec(rec(m.params).item).type === 'agentMessage') said = String(rec(rec(m.params).item).text ?? '');
    else if (this.protocol === 'acp' && m.method === 'session/update') {
      const u = rec(rec(m.params).update);
      if (u.sessionUpdate === 'agent_message_chunk') {
        const chunk = String(rec(u.content).text ?? '');
        // Chunks of one message go on the last line.
        if (this.said.length && !this.said.at(-1)!.endsWith('\n\n')) this.said[this.said.length - 1] += chunk;
        else this.said.push(chunk);
        return;
      }
      if (u.sessionUpdate === 'tool_call') this.said.push('\n\n');
    }
    if (said.trim()) this.said.push(said.trim());
    if (this.said.length > 200) this.said.splice(0, this.said.length - 200);
  }

  private readAnswered(): void {
    let text = '';
    try {
      text = readFileSync(join(this.dir, 'answered'), 'utf8');
    } catch {
      return;
    }
    for (const key of text.split('\n')) if (key && !this.answered.has(key)) this.answered.add(key);
    for (const key of this.answered) {
      if (this.calls.delete(key) || this.requests.delete(key)) this.phase = 'working';
    }
  }

  /** Notes `key` as answered (here, in the run's `answered` file, which the app reads too). */
  markAnswered(key: string): void {
    appendFileSync(join(this.dir, 'answered'), `${key}\n`);
    this.answered.add(key);
    if (this.calls.delete(key) || this.requests.delete(key)) this.phase = 'working';
  }

  /** Between turns: it can be given a message. */
  get idle(): boolean {
    return (this.phase === 'idle' || this.phase === 'failed') && !this.calls.size && !this.requests.size;
  }
}
