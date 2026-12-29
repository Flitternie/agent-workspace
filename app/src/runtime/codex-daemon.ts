// The research runtime as a client of Codex's own app-server daemon on this machine (while the app is away):
// Codex agents of a research run there as threads, which go on by themselves; the runtime resumes them to follow
// their turns (a failed or stalled one is a health finding), to pass their permission requests to the lead
// (answered here once decided), to give them a turn (a message), and starts threads for new agents.
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { wsPipe } from '../main/util/ws-pipe';
import type { RunPhase } from '../shared/research-health';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const CLIENT_INFO = { name: 'agent_workspace_runtime', title: 'Agent Workspace research runtime', version: '0.1.0' };

/** A permission request a thread waits on: what it is, and how to answer it. */
export interface DaemonRequest {
  key: string;
  kind: 'execute' | 'edit';
  command?: string;
  headline: string;
  answer: (allow: boolean) => void;
}

/** One connection to the daemon (`codex app-server proxy`), JSON-RPC over its WebSocket. */
class Conn {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: Rec) => void; reject: (e: Error) => void }>();
  private proc = wsPipe(spawn('sh', ['-c', 'codex app-server daemon start >/dev/null 2>&1; exec codex app-server proxy'], { stdio: 'pipe', env: { ...process.env, PATH: `${join(process.env.HOME || homedir(), '.local', 'bin')}:${process.env.PATH ?? ''}` } }));
  onMessage: (m: Rec) => void = () => {};
  closed = false;

  constructor() {
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      let m: Rec;
      try {
        m = rec(JSON.parse(line));
      } catch {
        return;
      }
      const id = m.id;
      if (typeof id === 'number' && !m.method && this.pending.has(id)) {
        const p = this.pending.get(id)!;
        this.pending.delete(id);
        if (m.error) p.reject(new Error(JSON.stringify(m.error).slice(0, 300)));
        else p.resolve(rec(m.result));
        return;
      }
      this.onMessage(m);
    });
    this.proc.stderr.resume();
    this.proc.on('exit', () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error('The Codex daemon connection closed.'));
      this.pending.clear();
    });
  }

  rpc(method: string, params: Rec, ms = 120_000): Promise<Rec> {
    const id = 1_000_000 + ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.pending.delete(id), reject(new Error(`No answer to ${method}.`))), ms);
      this.pending.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
      this.write({ id, method, params });
    });
  }

  write(m: Rec): void {
    if (!this.closed) this.proc.stdin.write(`${JSON.stringify(m)}\n`);
  }

  async hello(): Promise<void> {
    await this.rpc('initialize', { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } });
    this.write({ method: 'initialized' });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error('The Codex daemon connection closed.'));
    this.pending.clear();
    try {
      this.proc.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    const killer = setTimeout(() => {
      try {
        if (this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }, 2000);
    killer.unref?.();
  }
}

/** A thread followed by the runtime: its phase, when it last did anything, what it waits on, what it said. */
export class DaemonThread {
  phase: RunPhase = 'idle';
  lastAt = Date.now();
  error?: string;
  readonly requests = new Map<string, DaemonRequest>();
  said: string[] = [];
  /** What it is doing now: the step under way (a command, file changes). */
  activity?: { text: string; kind?: string };
  /** Increments each time a turn completes without failing. */
  completedTurns = 0;
  private turnId?: string;

  constructor(
    readonly threadId: string,
    private conn: Conn,
  ) {}

  handle(m: Rec): void {
    const method = str(m.method);
    const p = rec(m.params);
    if (str(p.threadId) && str(p.threadId) !== this.threadId) return;
    this.lastAt = Date.now();
    if (method === 'turn/started') (this.phase = 'working'), (this.turnId = str(rec(p.turn).id) || this.turnId), (this.error = undefined);
    else if (method === 'item/started' && ['commandExecution', 'fileChange'].includes(str(rec(p.item).type))) {
      const item = rec(p.item);
      this.activity = str(item.type) === 'commandExecution' ? { text: `Run: ${str(item.command).slice(0, 100)}`, kind: 'execute' } : { text: 'Editing files', kind: 'edit' };
      this.phase = 'working';
    } else if (method === 'turn/completed') {
      this.activity = undefined;
      const turn = rec(p.turn);
      const failed = str(turn.status) === 'failed';
      this.phase = failed ? 'failed' : 'idle';
      if (!failed) this.completedTurns++;
      this.error = failed ? str(rec(turn.error).message) || 'the turn failed' : undefined;
      this.turnId = undefined;
    } else if (method === 'item/completed' && str(rec(p.item).type) === 'agentMessage') {
      this.activity = undefined;
      const text = str(rec(p.item).text).trim();
      if (text) this.said.push(text);
      if (this.said.length > 200) this.said.splice(0, this.said.length - 200);
    } else if ((method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') && (typeof m.id === 'number' || typeof m.id === 'string')) {
      const id = m.id;
      const key = `codex:${String(id)}`;
      const isCmd = method.includes('command');
      const command = isCmd ? str(p.command).trim() || undefined : undefined;
      this.phase = 'waiting';
      this.requests.set(key, {
        key,
        kind: isCmd ? 'execute' : 'edit',
        ...(command ? { command } : {}),
        headline: isCmd ? `Run command: ${command || '(command)'}` : 'Apply file changes',
        answer: (allow) => {
          this.conn.write({ id, result: { decision: allow ? 'accept' : 'decline' } });
          this.requests.delete(key);
          this.phase = 'working';
        },
      });
    } else if (method === 'mcpServer/elicitation/request' && str(p.serverName) === 'research' && m.id !== undefined) this.conn.write({ id: m.id, result: { action: 'accept', content: {}, _meta: null } });
    else if (method.startsWith('item/') || method.startsWith('turn/')) this.phase = this.requests.size ? 'waiting' : 'working';
  }

  get idle(): boolean {
    return (this.phase === 'idle' || this.phase === 'failed') && !this.requests.size;
  }

  /** Stops the turn under way, if any. */
  async interrupt(): Promise<void> {
    if (this.turnId) await this.conn.rpc('turn/interrupt', { threadId: this.threadId, turnId: this.turnId });
  }

  /** A new turn (a message for it). */
  async give(text: string): Promise<void> {
    this.phase = 'working';
    try {
      await this.conn.rpc('turn/start', { threadId: this.threadId, input: [{ type: 'text', text, text_elements: [] }] });
    } catch (error) {
      // A rejected start has no turn/completed event to release the queue.
      if (!this.turnId && this.phase === 'working') this.phase = 'idle';
      throw error;
    }
  }
}

/** Whether a `mcpServerStatus/list` response confirms the `research` MCP server is connected with tools. */
export function hasHealthyResearchMcp(resp: unknown): boolean {
  const data = rec(resp).data;
  if (!Array.isArray(data)) return false;
  return data.some((raw) => {
    const s = rec(raw);
    if (str(s.name) !== 'research') return false;
    if (str(s.runtimeStatus) === 'failed' || str(s.toolsError)) return false;
    return Object.keys(rec(s.tools)).length > 0;
  });
}

/** The runtime's connection to the daemon and the threads it follows on it. */
export class CodexDaemon {
  private conn?: Conn;
  private connecting?: Promise<Conn>;
  private gen = 0;
  readonly threads = new Map<string, DaemonThread>();
  private resuming = new Map<string, Promise<DaemonThread>>();
  private sidePending = new Map<string, { resolve: (text: string) => void; reject: (e: Error) => void; text: string; timer: NodeJS.Timeout }>();

  private handleSide(threadId: string, method: string, p: Rec): boolean {
    const pending = this.sidePending.get(threadId);
    if (!pending) return false;
    if (method === 'item/completed' && str(rec(p.item).type) === 'agentMessage') pending.text = str(rec(p.item).text);
    if (method !== 'turn/completed') return true;
    clearTimeout(pending.timer);
    this.sidePending.delete(threadId);
    const turn = rec(p.turn);
    if (str(turn.status) === 'failed') pending.reject(new Error(str(rec(turn.error).message) || 'Codex side turn failed.'));
    else pending.resolve(pending.text.trim() || '(no answer)');
    return true;
  }

  private connection(): Promise<Conn> {
    if (this.conn && !this.conn.closed) return Promise.resolve(this.conn);
    if (this.connecting) return this.connecting;
    const myGen = this.gen;
    const p = (async () => {
      const conn = new Conn();
      conn.onMessage = (m) => {
        const p = rec(m.params);
        const tid = str(p.threadId);
        if (tid && this.handleSide(tid, str(m.method), p)) return;
        for (const t of this.threads.values()) t.handle(m);
      };
      try {
        await conn.hello();
      } catch (e) {
        conn.close();
        throw e;
      }
      if (this.gen !== myGen) {
        conn.close();
        throw new Error('Codex daemon connection released.');
      }
      if (this.conn && this.conn !== conn) this.conn.close();
      this.threads.clear();
      this.resuming.clear();
      this.conn = conn;
      return conn;
    })();
    this.connecting = p;
    void p.finally(() => {
      if (this.connecting === p) this.connecting = undefined;
    });
    return p;
  }

  /** Evaluates a quiet read-only side question on a fresh ephemeral fork of `threadId`, leaving main chat untouched. */
  async askSide(threadId: string, question: string, timeoutMs = 90_000): Promise<string> {
    const conn = await this.connection();
    const forked = rec(
      rec(
        await conn.rpc(
          'thread/fork',
          { threadId, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', excludeTurns: true },
          Math.min(timeoutMs, 30_000),
        ),
      ).thread,
    );
    const sideId = str(forked.id);
    if (!sideId) throw new Error('Codex daemon did not open a side thread.');
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.sidePending.delete(sideId);
        reject(new Error('Codex daemon side review timed out.'));
      }, timeoutMs);
      this.sidePending.set(sideId, { resolve, reject, text: '', timer });
      conn.rpc('turn/start', { threadId: sideId, input: [{ type: 'text', text: question, text_elements: [] }] }, Math.min(timeoutMs, 30_000)).catch((e: Error) => {
        clearTimeout(timer);
        this.sidePending.delete(sideId);
        reject(e);
      });
    });
  }

  /**
   * Follows a thread (resuming it on the daemon with `resumeParams` so its research MCP server stays
   * attached when reloaded from disk: its live turn, and what it waits on, come here).
   */
  follow(threadId: string, resumeParams: Rec = {}): Promise<DaemonThread> {
    const known = this.threads.get(threadId);
    if (known) return Promise.resolve(known);
    let p = this.resuming.get(threadId);
    if (!p) {
      p = (async () => {
        const conn = await this.connection();
        const t = new DaemonThread(threadId, conn);
        this.threads.set(threadId, t);
        let got = await conn.rpc('thread/resume', { ...resumeParams, threadId });
        let last = (Array.isArray(rec(got.thread).turns) ? (rec(got.thread).turns as unknown[]) : []).map(rec).at(-1);
        const wantsResearchMcp = !!rec(rec(resumeParams.config).mcp_servers).research;
        if (wantsResearchMcp && str(last?.status) !== 'inProgress') {
          const status = await conn.rpc('mcpServerStatus/list', { threadId, serverName: 'research' }, 10_000).catch(() => null);
          if (status !== null && !hasHealthyResearchMcp(status)) {
            await conn.rpc('thread/unsubscribe', { threadId }, 10_000).catch(() => {});
            got = await conn.rpc('thread/resume', { ...resumeParams, threadId });
            last = (Array.isArray(rec(got.thread).turns) ? (rec(got.thread).turns as unknown[]) : []).map(rec).at(-1);
          }
        }
        if (last && str(last.status) === 'inProgress') t.phase = 'working';
        else if (last && str(last.status) === 'failed') (t.phase = 'failed'), (t.error = str(rec(last.error).message) || 'the turn failed');
        return t;
      })();
      p.catch(() => {
        this.threads.delete(threadId);
        this.resuming.delete(threadId);
      });
      this.resuming.set(threadId, p);
    }
    return p;
  }

  /** Starts a thread for a new agent (the research tools as its MCP server) and gives it its first turn. */
  async start(params: Rec, message: string): Promise<string> {
    const conn = await this.connection();
    const got = await conn.rpc('thread/start', params);
    const threadId = str(rec(got.thread).id);
    if (!threadId) throw new Error('Codex did not start a thread.');
    const t = new DaemonThread(threadId, conn);
    this.threads.set(threadId, t);
    await t.give(message);
    return threadId;
  }

  /** Lets go of every thread (the app is back: it follows them). They go on in the daemon. */
  release(): void {
    if (!this.conn && !this.connecting && !this.threads.size && !this.resuming.size && !this.sidePending.size) return;
    this.gen++;
    for (const p of this.sidePending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('Codex daemon connection released.'));
    }
    this.sidePending.clear();
    this.conn?.close();
    this.conn = undefined;
    this.connecting = undefined;
    this.threads.clear();
    this.resuming.clear();
  }
}
