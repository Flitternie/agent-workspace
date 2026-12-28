import { CodexUsage, codexLimits } from './usage';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import type { CodexRemoteControl, ForkPoint, ModelOption, AttentionQuestion, NativeSessionInfo, PermissionMode, ProviderCapabilities, SlashCommand, TransientKind } from '../../shared/types';
import { slashCommandName, slashCommands } from '../../shared/types';
import { transientKind } from '../retry';
import { childEnv, findExecutable, needsShell, run } from '../util/exec';
import { sshError, sshRun, sshSpawn } from '../util/ssh';
import { leaveRun, type RunHandle, runOf } from '../util/detached';
import { z } from 'zod';
import { privateFolders } from '../private-folders';
import { CODEX_BUILTIN_COMMANDS, codexFileDiffs, codexItem, codexPlan, parseCodexReviewTarget } from './codex-content';
import { CodexSubtasks } from './subtasks';
import { findSessionFile, removePaths } from './session-file';
import { wsPipe } from '../util/ws-pipe';
import type { ApprovalResponse, Delivery, ForkSessionOpts, ImageInput, ProviderAdapter, ProviderEvent, ProviderSession, StartArgs } from './types';
import { cleanUserText } from './user-text';

// Codex integration through the official `codex app-server` JSON-RPC protocol over
// stdio, using the user's installed CLI and its existing login. Approvals and
// questions are answered by replying to the server's own request id. On an SSH host
// the same protocol runs over the SSH channel against the codex installed there, so
// its sessions (and the ChatGPT app's remote-project threads) stay on that machine.
// Protocol handling informed by Parallel Code (MIT, electron/ipc/codex-chat.ts) and
// checked against `codex app-server generate-ts` output for codex-cli 0.162.

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const CLIENT_INFO = { name: 'agent_workspace', title: 'Agent Workspace', version: '0.1.0' };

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

/** Minimal JSON-RPC (newline-delimited) client for one app-server process. */
class AppServer {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  closed = false;
  onNotification: (method: string, params: Rec) => void = () => {};
  onRequest: (id: string | number, method: string, params: Rec) => void = () => {};
  onExit: (reason: string) => void = () => {};
  /** Lets go of a CLI running on a host without stopping it (detached runs only). */
  leave: () => RunHandle | undefined;
  /** Its run on a host (detached), while connected. */
  run: () => RunHandle | undefined;

  private stderrTail = '';

  constructor(
    private proc: ChildProcessWithoutNullStreams,
    private host?: string,
  ) {
    this.leave = () => {
      const run = leaveRun(proc);
      if (run) this.closed = true;
      return run;
    };
    this.run = () => (this.closed ? undefined : runOf(proc));
    const lines = createInterface({ input: proc.stdout });
    lines.on('line', (line) => {
      if (!line.trim()) return;
      let msg: Rec;
      try {
        msg = rec(JSON.parse(line));
      } catch {
        return;
      }
      this.receive(msg);
    });
    // stderr can contain private diagnostics or tokens; never forward it. Over SSH,
    // keep its last lines only to explain a failed connection (ssh's own messages).
    if (host) proc.stderr.on('data', (d: Buffer) => (this.stderrTail = (this.stderrTail + d.toString()).slice(-2000)));
    else proc.stderr.resume();
    proc.on('exit', (code, signal) =>
      this.shutdown(host && code === 255 ? sshError(host, this.stderrTail) : `Codex app-server${host ? ` on ${host}` : ''} exited (${signal ?? code}).`),
    );
    proc.on('error', (err) => this.shutdown(err.message));
    proc.stdin.on('error', (err) => this.shutdown(err.message));
  }

  static spawn(cwd: string, host?: string): AppServer {
    // On a host: Codex's own app-server daemon there (started if it is not running), reached through
    // `codex app-server proxy`. Its threads go on whatever happens to the connection (the laptop sleeping, the app
    // closed); connecting again and resuming a thread brings its live events back, and asks again what waits on an
    // answer. (`cwd` is each thread's own, given when it starts.)
    if (host) return new AppServer(wsPipe(sshSpawn(host, 'codex app-server daemon start >/dev/null 2>&1; exec codex app-server proxy')), host);
    const exe = findExecutable('codex');
    if (!exe) throw new Error('Codex CLI not found on PATH.');
    const proc = spawn(needsShell(exe) ? `"${exe}"` : exe, ['app-server'], { cwd, env: childEnv(), stdio: 'pipe', detached: process.platform !== 'win32', shell: needsShell(exe) });
    return new AppServer(proc);
  }

  async initialize(): Promise<void> {
    await this.rpc('initialize', { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } });
    this.write({ method: 'initialized' });
  }

  rpc(method: string, params: unknown, timeoutMs = 60_000): Promise<unknown> {
    const id = ++this.seq;
    const start = Date.now();
    // Record only stages and timings. Requests and responses can contain private conversations.
    const trace = (outcome: string) => {
      if (process.env.AMW_DEBUG_CODEX && /^(initialize|skills\/extraRoots\/set|thread\/(resume|turns\/list|read|fork))$/.test(method))
        console.info('[codex]', method, outcome, Date.now() - start, 'ms');
    };
    trace('start');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        trace('timeout');
        reject(new Error(`Codex timed out during ${method}.`));
      }, timeoutMs);
      this.pending.set(id, {
        timer,
        resolve: (result) => { trace('ok'); resolve(result); },
        reject: (error) => { trace('failed'); reject(error); },
      });
      try {
        this.write({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        trace('write failed');
        reject(error as Error);
      }
    });
  }

  reply(id: string | number, result: unknown): void {
    if (this.closed) return;
    this.write({ id, result });
  }

  replyError(id: string | number, message: string): void {
    if (this.closed) return;
    this.write({ id, error: { code: -32601, message } });
  }

  write(msg: unknown): void {
    if (this.closed) throw new Error('Codex app-server is not running.');
    this.proc.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  /** Stops the process and waits until it has exited: until then it holds the writer lock on the threads it opened. */
  async stop(timeoutMs = 5000): Promise<void> {
    const running = !!this.proc.pid && this.proc.exitCode === null && this.proc.signalCode === null;
    const exited = running
      ? new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, timeoutMs);
          this.proc.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        })
      : undefined;
    this.kill();
    await exited;
  }

  kill(): void {
    const pid = this.proc.pid;
    // On a host (detached, no local pid): stopped there.
    if (!pid && this.host) this.proc.kill('SIGTERM');
    else if (pid && process.platform === 'win32') {
      try {
        this.proc.kill();
      } catch {
        /* already gone */
      }
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {});
    } else if (pid) {
      try {
        process.kill(-pid, 'SIGTERM'); // own process group: includes commands it launched
      } catch {
        try {
          this.proc.kill('SIGTERM');
        } catch {
          /* already gone */
        }
      }
      const hard = setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }, 2000);
      hard.unref();
      this.proc.once('exit', () => clearTimeout(hard));
    }
    this.shutdown('stopped');
  }

  private shutdown(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
    this.onExit(reason);
  }

  private receive(msg: Rec): void {
    const method = str(msg.method);
    const id = msg.id;
    if (!method && typeof id === 'number') {
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(Object.assign(new Error(str(rec(msg.error).message) || 'Codex request failed.'), { rpcCode: rec(msg.error).code }));
      else p.resolve(msg.result);
      return;
    }
    if (method && (typeof id === 'string' || typeof id === 'number')) this.onRequest(id, method, rec(msg.params));
    else if (method) this.onNotification(method, rec(msg.params));
  }
}

// Keep large histories out of the resume response. Fork pickers only need prompts.
async function localTurns(server: AppServer, threadId: string, view: 'summary' | 'full'): Promise<unknown[]> {
  const turns: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = rec(await server.rpc('thread/turns/list', {
      threadId, cursor, itemsView: view, sortDirection: 'asc', limit: view === 'summary' ? 32 : 4,
      ...(view === 'summary' ? { deferImages: true } : {}),
    }).catch(async (error) => {
      // Old CLIs without pagination. Never retry a timeout with an even larger response.
      if (cursor || ![-32601, -32602].includes(error.rpcCode)) throw error;
      const { thread } = rec(await server.rpc('thread/read', { threadId, includeTurns: true }));
      return { data: rec(thread).turns };
    }));
    if (!Array.isArray(page.data)) throw new Error('Codex did not return the conversation history.');
    turns.push(...page.data);
    cursor = str(page.nextCursor);
    if (cursor && seen.has(cursor)) throw new Error('Codex repeated a history cursor.');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return turns;
}

function itemEvents(value: unknown, history: boolean, completed: boolean, cwd: string): ProviderEvent[] {
  const v = codexItem(value, { history, completed, cwd });
  if (!v) return [];
  return [{ type: 'transcriptItem', itemId: v.id, role: v.role, text: v.text, toolStatus: v.status, tool: v.tool, history, ...(v.images ? { images: v.images } : {}), ...(v.commandOutput ? { commandOutput: v.commandOutput } : {}) }];
}

/** Remote Control needs a ChatGPT login (Codex refuses API keys: "remote control requires ChatGPT authentication"). */
export const REMOTE_CHATGPT_ONLY = 'Remote Control needs Codex signed in with ChatGPT; API keys are not supported.';
const REMOTE_OLD_CODEX = 'This Codex version has no Remote Control. Update the Codex CLI and try again.';
const REMOTE_BY_REQUIREMENTS = "Remote Control is turned off by your organization's Codex requirements (allowRemoteControl).";

/** An app-server error from a remoteControl/* request, said plainly (Codex 0.162's own messages). */
export function codexRemoteError(message: string): string {
  if (/unknown variant|method not found|requires experimentalApi|^no remoteControl\//i.test(message)) return REMOTE_OLD_CODEX;
  if (/requires ChatGPT auth|API key/i.test(message)) return REMOTE_CHATGPT_ONLY;
  if (/disabled by managed requirements/i.test(message)) return REMOTE_BY_REQUIREMENTS;
  if (/requires sqlite state db/i.test(message)) return "Remote Control needs Codex's state database, which is turned off in its config.";
  if (/unavailable for this app-server/i.test(message)) return 'Remote Control is not available for this Codex app-server.';
  return message || 'Codex could not turn on Remote Control.';
}

/** A Codex timestamp (unix seconds; milliseconds tolerated) as ISO. */
export function codexTime(v: unknown): string | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return new Date(n < 1e11 ? n * 1000 : n).toISOString();
}

const REMOTE_STATUSES = ['connecting', 'connected', 'errored', 'disabled'] as const;
const remoteStatus = (v: unknown): CodexRemoteControl['status'] => (REMOTE_STATUSES as readonly string[]).includes(str(v)) ? (str(v) as CodexRemoteControl['status']) : 'connecting';

/** From `codex login status`; only the method is kept (e.g. "ChatGPT", "an API key"), never the key. */
/**
 * The QR code's content for a pairing: Codex's own (long) pairing code in the ChatGPT pairing link the
 * ChatGPT app's scanner reads (https://chatgpt.com/codex/pair?pairing_code=…). The short manual code is
 * typed instead. AMW_CODEX_QR_FORMAT, a template with {code}, replaces the link (tests, or if it moves).
 */
export function qrPayload(pairingCode: string): string | undefined {
  if (!pairingCode) return undefined;
  const format = process.env.AMW_CODEX_QR_FORMAT;
  if (format && format.includes('{code}')) return format.replace('{code}', encodeURIComponent(pairingCode));
  const url = new URL('https://chatgpt.com/codex/pair');
  url.searchParams.set('pairing_code', pairingCode);
  return url.toString();
}

function loginState(code: number, text: string): ProviderCapabilities['auth'] {
  const using = /Logged in using ([^-\n]+)/i.exec(text)?.[1]?.trim();
  return { loggedIn: code === 0 && !/not logged in/i.test(text), method: using };
}

/**
 * A failed turn's TurnError → whether trying again soon can work. "Selected model is at
 * capacity" is `serverOverloaded`; `usageLimitExceeded` (the plan's limit) lasts for hours.
 * Connection failures carry the upstream HTTP status; unknown codes fall back to the message.
 */
export function codexTransient(error: unknown): TransientKind | undefined {
  const e = rec(error);
  const info = e.codexErrorInfo;
  if (info === 'serverOverloaded' || info === 'flexUnavailable' || info === 'policyCapacityUnavailable') return 'capacity';
  if (info === 'rateLimitExceeded') return 'rate_limit';
  if (typeof info === 'string' && info !== 'other') return undefined;
  const status = Object.values(rec(info)).map((v) => rec(v).httpStatusCode).find((s) => typeof s === 'number') as number | undefined;
  return transientKind(str(e.message), status);
}

/** Thread sources beyond the interactive default (see ThreadSourceKind). */
const OTHER_SOURCES = ['appServer', 'exec', 'subAgent', 'subAgentReview', 'subAgentCompact', 'subAgentThreadSpawn', 'subAgentOther'];

/** Spawned by an agent inside another task: a Codex sub-agent thread, or a `codex exec` run. */
function isSubAgentThread(thread: Rec): boolean {
  const source = thread.source;
  return !!str(thread.parentThreadId) || source === 'exec' || (!!source && typeof source === 'object' && 'subagent' in source);
}

/** auto: Codex's auto_review approves or denies escalations; otherwise they come to the user. */
export function codexPolicy(mode: PermissionMode): { approvalPolicy: string; approvalsReviewer: string } {
  if (mode === 'ask') return { approvalPolicy: 'untrusted', approvalsReviewer: 'user' };
  return { approvalPolicy: 'on-request', approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user' };
}

/** Codex features the main agent does without (thread-level config overrides). */
/**
 * A user message as app-server input. Images on this computer go as files (`localImage`: Codex reads,
 * shrinks and records the path, so its history keeps them). Over SSH the file is not on the host,
 * so the image goes inline as a data URL, as Codex's own client does with a remote workspace.
 */
export async function codexInput(text: string, images: ImageInput[], remote: boolean): Promise<Array<Record<string, unknown>>> {
  const input: Array<Record<string, unknown>> = [];
  if (text.trim() || !images.length) input.push({ type: 'text', text, text_elements: [] });
  for (const img of images)
    input.push(remote ? { type: 'image', url: `data:${img.mediaType};base64,${(await readFile(img.path)).toString('base64')}` } : { type: 'localImage', path: img.path });
  return input;
}

/**
 * An MCP elicitation that only asks yes or no (a form with no fields), as an approval: its message,
 * what the tool would do, and whether the server lets the answer stand for the session. Forms that
 * ask for details, and links to open, are not approvals (undefined).
 */
export function elicitationApproval(p: Record<string, unknown>): { headline: string; details: string; options: Array<{ id: string; label: string; kind: 'allow_once' | 'allow_always' | 'reject_once' }>; highRisk: boolean } | undefined {
  const schema = rec(p.requestedSchema);
  if (str(p.mode) === 'url' || Object.keys(rec(schema.properties)).length) return undefined;
  const meta = rec(p._meta);
  const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const params = arr(meta.tool_params_display)
    .map((x) => rec(x))
    .map((x) => `${str(x.display_name) || str(x.name)}: ${typeof x.value === 'string' ? x.value : JSON.stringify(x.value)}`);
  const persist = arr(meta.persist).map(str);
  return {
    headline: str(p.message) || `${str(p.serverName) || 'An MCP server'} asks to continue`,
    details: [str(meta.subtitle), str(meta.connector_name) && str(meta.tool_name) && `${str(meta.connector_name)} → ${str(meta.tool_name)}`, ...params].filter(Boolean).join('\n'),
    options: [
      { id: 'accept', label: 'Allow once', kind: 'allow_once' },
      ...(persist.includes('session') ? [{ id: 'acceptForSession', label: 'Allow for this session', kind: 'allow_always' as const }] : []),
      { id: 'decline', label: 'Deny', kind: 'reject_once' },
    ],
    highRisk: str(meta.riskLevel) === 'high',
  };
}

const MAIN_AGENT_CONFIG = {
  features: {
    shell_tool: false,
    unified_exec: false,
    apps: false,
    plugins: false,
    browser_use: false,
    in_app_browser: false,
    computer_use: false,
    image_generation: false,
    view_image: false,
    skill_search: false,
    multi_agent: false,
  },
  web_search: 'disabled',
  mcp_servers: {},
};

/**
 * Write access to the workspace, as `sandbox: 'workspace-write'`. On this computer it is a
 * permissions profile on top of `:workspace` that also keeps the private folders unreadable
 * (an explicit `sandbox` would override the profile).
 */
export function workspaceSandbox(cwd: string, host?: string, extra: string[] = []): Record<string, unknown> {
  const deny = host ? [] : privateFolders(cwd);
  // Folders it also works in (a research's scratch space) are writable too.
  const roots = extra.length ? { sandbox_workspace_write: { writable_roots: extra } } : {};
  if (!deny.length) return { sandbox: 'workspace-write', ...(extra.length ? { config: roots } : {}) };
  const filesystem = { ...Object.fromEntries(deny.map((dir) => [dir, 'deny'])), ...Object.fromEntries(extra.map((dir) => [dir, 'write'])) };
  return { config: { default_permissions: 'amw', permissions: { amw: { extends: ':workspace', filesystem } }, ...roots } };
}

/**
 * Fork points in a Codex thread's turns: each turn that starts with a prompt the user typed, after
 * the first, can be forked away by keeping the turns through the one before it. Prompts steered into
 * a turn under way are part of that turn, so they are not fork points of their own.
 */
export function codexForkPoints(turns: unknown[]): ForkPoint[] {
  const points: ForkPoint[] = [];
  let previous = '';
  for (const t of turns.map(rec)) {
    const items = Array.isArray(t.items) ? t.items.map(rec) : [];
    // The first user message with visible text (Codex prepends AGENTS.md and environment context as user messages).
    let prompt = '';
    for (const item of items) {
      if (item.type !== 'userMessage') continue;
      prompt = cleanUserText(
        (Array.isArray(item.content) ? item.content : [])
          .map((c) => str(rec(c).text))
          .filter(Boolean)
          .join('\n'),
      );
      if (prompt) break;
    }
    if (previous && prompt) points.push({ upToMessageId: previous, prompt });
    if (str(t.id)) previous = str(t.id);
  }
  return points;
}

export class CodexAdapter implements ProviderAdapter {
  readonly provider = 'codex' as const;
  readonly remote = true;

  async hostCapabilities(host: string): Promise<ProviderCapabilities> {
    const r = await sshRun(host, 'command -v codex >/dev/null || exit 127; codex --version; echo __AMW_STATUS__; codex login status 2>&1; echo "__AMW_CODE__$?"');
    if (r.code === 255) throw new Error(sshError(host, r.stderr));
    const found = r.code !== 127;
    const [version, status = ''] = r.stdout.split('__AMW_STATUS__');
    const code = Number(/__AMW_CODE__(\d+)/.exec(status)?.[1] ?? 1);
    return this.describe(found, version.trim() || undefined, found ? loginState(code, status) : undefined, found ? `codex app-server over SSH on ${host}, with the login there.` : `Codex CLI not found on ${host} (in its login shell's PATH).`);
  }

  private describe(available: boolean, version: string | undefined, auth: ProviderCapabilities['auth'], detail: string): ProviderCapabilities {
    return {
      provider: 'codex',
      auth,
      available,
      version,
      detail,
      createSession: available,
      resumeHistorical: available,
      importHistory: available,
      attachExternalRunning: false,
      readOnlyMonitor: false,
      structuredApprovals: true,
      structuredQuestions: true,
    };
  }

  async capabilities(): Promise<ProviderCapabilities> {
    const path = findExecutable('codex');
    let version: string | undefined;
    let auth: ProviderCapabilities['auth'];
    if (path) {
      version = (await run(path, ['--version'], { timeoutMs: 15_000 })).stdout.trim() || undefined;
      // Read-only; exits 0 and prints e.g. "Logged in using ChatGPT" when signed in.
      const status = await run(path, ['login', 'status'], { timeoutMs: 15_000 });
      auth = loginState(status.code, `${status.stdout}\n${status.stderr}`);
    }
    // Remote Control pairs with the ChatGPT app, so it needs a ChatGPT login (not an API key).
    const remoteControl = !!auth?.loggedIn && /chatgpt/i.test(auth.method ?? '');
    return { ...this.describe(!!path, version, auth, path ? `codex app-server (stdio) → ${path}. Uses your existing Codex login.` : 'Codex CLI not found on PATH.'), remoteControl };
  }

  async sessionFile(nativeSessionId: string, host?: string): Promise<string | undefined> {
    const local = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
    return findSessionFile(local, '"${CODEX_HOME:-$HOME/.codex}/sessions"', nativeSessionId, 4, host);
  }

  /**
   * Codex's own thread/delete, which clears its records (its thread database as well as the rollout), run where
   * the thread is. An older Codex without it, or one that no longer knows the thread: its rollout file.
   */
  async deleteSession(nativeSessionId: string, cwd: string, host?: string): Promise<void> {
    const server = AppServer.spawn(host || existsSync(cwd) ? cwd : homedir(), host);
    try {
      await server.initialize();
      await server.rpc('thread/delete', { threadId: nativeSessionId });
    } catch {
      /* the file below */
    } finally {
      await server.stop();
    }
    const file = await this.sessionFile(nativeSessionId, host);
    if (file) await removePaths([file], host);
  }

  async discoverSessions(filter: { cwd?: string; limit?: number; host?: string }): Promise<NativeSessionInfo[]> {
    // Listing is read-only; without a cwd filter it covers every folder.
    const server = AppServer.spawn(filter.cwd ?? (filter.host ? '~' : homedir()), filter.host);
    try {
      await server.initialize();
      const list = async (sourceKinds?: string[]) =>
        rec(await server.rpc('thread/list', { ...(filter.cwd ? { cwd: filter.cwd } : {}), limit: filter.limit ?? 50, sortKey: 'updated_at', ...(sourceKinds ? { sourceKinds } : {}) })).data;
      // Without sourceKinds the server lists interactive threads only (CLI, IDE, the ChatGPT app);
      // app-server clients, `codex exec` and sub-agents come from a second, optional call.
      const arr = (v: unknown) => (Array.isArray(v) ? v : []);
      const interactive = arr(await list());
      const other = arr(await list(OTHER_SOURCES).catch(() => []));
      const seen = new Set<string>();
      return [...interactive, ...other].flatMap((t) => {
        const thread = rec(t);
        const id = str(thread.id);
        if (!id || seen.has(id)) return [];
        seen.add(id);
        const updated = typeof thread.updatedAt === 'number' ? thread.updatedAt : undefined;
        const isAutomated = isSubAgentThread(thread);
        return [
          {
            provider: 'codex' as const,
            nativeSessionId: id,
            cwd: str(thread.cwd) || filter.cwd || '',
            host: filter.host,
            title: str(thread.name) || str(thread.preview) || id,
            updatedAt: updated ? new Date(updated * 1000).toISOString() : undefined,
            ...(isAutomated ? { automated: true } : {}),
          },
        ];
      });
    } finally {
      server.kill();
    }
  }


  /** The models Codex offers here or on `host` (its model/list, visible ones). */
  async listModels(host?: string): Promise<ModelOption[]> {
    const server = AppServer.spawn(host ? '~' : tmpdir(), host);
    try {
      await server.initialize();
      const listed = rec(await server.rpc('model/list', {})).data;
      return (Array.isArray(listed) ? listed : [])
        .map(rec)
        .filter((m) => !m.hidden && str(m.id))
        .map((m) => {
          const rawEfforts = Array.isArray(m.supportedReasoningEfforts) ? (m.supportedReasoningEfforts as unknown[]) : [];
          const efforts: string[] = [];
          const effortLabels: Record<string, string> = {};
          for (const e of rawEfforts) {
            const obj = rec(e);
            const id = str(obj.reasoningEffort) || str(e);
            if (!id) continue;
            efforts.push(id);
            const name = str(obj.displayName) || str(obj.label);
            if (name && name !== id) effortLabels[id] = name;
          }
          const defaultEffort = str(m.defaultReasoningEffort) || undefined;
          return {
            id: str(m.id),
            label: str(m.displayName) || str(m.id),
            description: str(m.description) || undefined,
            isDefault: m.isDefault === true,
            ...(efforts.length
              ? {
                  efforts,
                  ...(Object.keys(effortLabels).length ? { effortLabels } : {}),
                  ...(defaultEffort ? { defaultEffort } : {}),
                }
              : {}),
          };
        });
    } finally {
      server.kill();
    }
  }

  async oneShot(system: string, prompt: string): Promise<string> {
    // Outside any project, read-only, no tools, and an ephemeral thread: nothing is saved.
    const cwd = tmpdir();
    const server = AppServer.spawn(cwd);
    try {
      await server.initialize();
      const listed = rec(await server.rpc('model/list', {})).data;
      const models = (Array.isArray(listed) ? listed : []).map(rec).filter((m) => !m.hidden);
      // Codex names its light models by description, not by id ("Fast and affordable model for easier tasks").
      const light = models.find((m) => /\b(fast|affordable|efficient|lightweight|small)\b/i.test(str(m.description)));
      const efforts = (Array.isArray(light?.supportedReasoningEfforts) ? (light!.supportedReasoningEfforts as unknown[]) : []).map((e) => str(rec(e).reasoningEffort) || str(e));
      const thread = rec(
        rec(await server.rpc('thread/start', { cwd, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only', config: MAIN_AGENT_CONFIG, baseInstructions: system, ...(light ? { model: str(light.id) } : {}) })).thread,
      );
      const threadId = str(thread.id);
      if (!threadId) throw new Error('Codex did not start a thread.');
      let answer = '';
      const done = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Codex did not answer in time.')), 90_000);
        server.onExit = (reason) => {
          clearTimeout(timer);
          reject(new Error(reason));
        };
        server.onNotification = (method, p) => {
          if (method === 'item/completed' && rec(p.item).type === 'agentMessage') answer = str(rec(p.item).text);
          if (method !== 'turn/completed') return;
          clearTimeout(timer);
          const turn = rec(p.turn);
          if (str(turn.status) === 'failed') reject(new Error(str(rec(turn.error).message) || 'Codex could not answer.'));
          else resolve();
        };
      });
      await server.rpc('turn/start', { threadId, input: [{ type: 'text', text: prompt, text_elements: [] }], ...(efforts.includes('low') ? { effort: 'low' } : {}) });
      await done;
      return answer.trim();
    } finally {
      server.kill();
    }
  }
  async readHistory(nativeSessionId: string, cwd: string, host?: string): Promise<ProviderEvent[]> {
    // thread/read loads the rollout without resuming the thread.
    const server = AppServer.spawn(host || existsSync(cwd) ? cwd : homedir(), host);
    try {
      await server.initialize();
      const thread = host ? rec(rec(await server.rpc('thread/read', { threadId: nativeSessionId, includeTurns: true })).thread) : undefined;
      const turns = thread ? (Array.isArray(thread.turns) ? thread.turns : []) : await localTurns(server, nativeSessionId, 'full');
      return turns.flatMap((turn) => (Array.isArray(rec(turn).items) ? (rec(turn).items as unknown[]) : []).flatMap((item) => itemEvents(item, true, true, cwd)));
    } finally {
      server.kill();
    }
  }

  /** Before each of the user's prompts after the first: the fork keeps the turns before it (fork point id = the previous turn's id). */
  /** thread/fork runs in the host's own app-server, so a session there forks natively. */
  readonly forkOnHost = true;

  async forkPoints(nativeSessionId: string, cwd: string, host?: string): Promise<ForkPoint[]> {
    const server = AppServer.spawn(host || existsSync(cwd) ? cwd : homedir(), host);
    try {
      await server.initialize();
      if (!host) return codexForkPoints(await localTurns(server, nativeSessionId, 'summary'));
      const thread = rec(rec(await server.rpc('thread/read', { threadId: nativeSessionId, includeTurns: true })).thread);
      return codexForkPoints(Array.isArray(thread.turns) ? thread.turns : []);
    } finally {
      server.kill();
    }
  }

  /**
   * app-server `thread/fork`: a new thread with the original's turns through `upToMessageId` (a turn
   * id, inclusive; all of them when unset), recorded in `targetCwd` so it resumes in the fork's worktree.
   * The workspace forks only between turns, so that turn is never still in progress.
   */
  async forkSession(nativeSessionId: string, opts: ForkSessionOpts): Promise<string> {
    const cwd = opts.targetCwd ?? opts.cwd;
    const server = AppServer.spawn(opts.host || existsSync(cwd) ? cwd : homedir(), opts.host);
    try {
      await server.initialize();
      const result = rec(
        await server.rpc('thread/fork', { threadId: nativeSessionId, cwd, excludeTurns: true, ...(opts.upToMessageId ? { lastTurnId: opts.upToMessageId } : {}) }),
      );
      const forkId = str(rec(result.thread).id);
      if (!forkId) throw new Error('Codex did not return the forked thread.');
      // The name is a nicety (thread pickers); the fork stands without it.
      if (opts.title) await server.rpc('thread/name/set', { threadId: forkId, name: opts.title }).catch(() => undefined);
      return forkId;
    } finally {
      // Resuming the fork right after ("already has an active writer") needs this process gone.
      await server.stop();
    }
  }

  createSession(args: StartArgs, onEvent: (event: ProviderEvent) => void): ProviderSession {
    return new CodexSession(args, onEvent);
  }
}

/** A `!command` the user typed is stopped after this long. */
const SHELL_TIMEOUT_MS = 10 * 60_000;

class CodexSession implements ProviderSession {
  readonly provider = 'codex' as const;
  private server?: AppServer;
  private threadId?: string;
  private turnId?: string;
  private working = false;
  private interruptRequested = false;
  private modeChanged = false;
  private modelChanged = false;
  private effortChanged = false;
  private idleWaiters: Array<() => void> = [];
  private lastAgentText = '';
  /** Our string request id -> the server's original JSON-RPC id and request kind. */
  private requests = new Map<string, { rpcId: string | number; method: string; questionIds?: string[] }>();
  /** fileChange itemId → latest changes, for approval previews. */
  private fileChanges = new Map<string, unknown>();
  /** Sub-agents spawned by this thread, for the sidebar's sub-agent marks. */
  private subtasks = new CodexSubtasks();
  /** The thread's token totals, as increments for the workspace. */
  private usage = new CodexUsage();
  /** A turn was started in this session (token updates before one, as on resume, are history). */
  private turned = false;
  /** Available Codex skills discovered via `skills/list` (name → SKILL.md path). */
  private skillPaths = new Map<string, string>();

  constructor(
    private args: StartArgs,
    private emit: (event: ProviderEvent) => void,
  ) {}

  nativeSessionId(): string | undefined {
    return this.threadId;
  }

  async start(): Promise<void> {
    const server = AppServer.spawn(this.args.cwd, this.args.host);
    this.server = server;
    server.onNotification = (m, p) => this.notification(m, p);
    server.onRequest = (id, m, p) => this.request(id, m, p);
    server.onExit = (reason) => {
      for (const id of this.requests.keys()) this.emit({ type: 'requestResolved', requestId: id, reason: 'disconnected' });
      this.requests.clear();
      if (reason !== 'stopped') this.emit({ type: 'sessionDisconnected', reason });
    };
    try {
      await server.initialize();
      await this.reloadSkills();
      const resumeId = this.args.resumeNativeSessionId;
      // Always sandboxed to the workspace; never bypass. The mode decides who reviews escalations.
      const tools = this.args.tools ?? [];
      // Main agent: the workspace tools (answered via item/tool/call) and as few of Codex's own
      // as it allows: no shell, web, plugins, apps or browser; read-only sandbox, never asks.
      // (Its built-in sub-agents cannot be turned off; the instructions forbid them.)
      const policy = tools.length
        ? { approvalPolicy: 'never', sandbox: 'read-only', config: MAIN_AGENT_CONFIG, dynamicTools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.schema) })) }
        : {
            ...codexPolicy(this.args.permissionMode ?? 'auto'),
            ...(this.args.noEdits ? { sandbox: 'read-only' } : workspaceSandbox(this.args.cwd, this.args.host, this.args.additionalDirectories)),
            // A worker in a project with a research: those tools too (answered via item/tool/call); on a host, an MCP
            // server there (the research runtime's bridge), as Codex runs any.
            ...(this.args.researchMcp
              ? // Its tools are the app's own: run without asking (Codex otherwise asks before each MCP tool call).
                { config: { mcp_servers: { research: { command: this.args.researchMcp.command, args: this.args.researchMcp.args, env: this.args.researchMcp.env, default_tools_approval_mode: 'approve' } } } }
              : this.args.extraTools?.length
                ? { dynamicTools: this.args.extraTools.map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.schema) })) }
                : {}),
          };
      const instructions = this.args.developerInstructions
        ? { developerInstructions: this.args.developerInstructions }
        : {};
      const fresh = { cwd: this.args.cwd, ...policy, ...instructions, ...(this.args.model ? { model: this.args.model } : {}) };
      this.freshResume = fresh;
      let resumed = !!resumeId;
      let result = rec(
        resumeId
          ? await server.rpc('thread/resume', { threadId: resumeId, ...fresh, ...(!this.args.host ? { excludeTurns: true } : {}) }).catch(async (error: Error) => {
              // A thread that never had a message has nothing saved (no rollout) to resume: start it afresh.
              if (!/no rollout found/i.test(error.message)) throw error;
              resumed = false;
              return server.rpc('thread/start', fresh);
            })
          : await server.rpc('thread/start', fresh),
      );
      if (str(result.model)) this.emit({ type: 'model', model: str(result.model) });
      let thread = rec(result.thread);
      this.threadId = str(thread.id);
      if (!this.threadId) throw new Error('Codex did not return a thread id.');
      if (resumed && !this.args.host && !(Array.isArray(thread.turns) && thread.turns.length)) {
        thread.turns = await localTurns(server, this.threadId, 'full');
      }
      // If a managed daemon already held this thread without its research MCP server (e.g. resumed by an
      // older runtime or after a bridge drop), Codex rejoins the in-memory thread and ignores `config.mcp_servers`.
      // Verify the `research` MCP server is actually attached with tools; if not (and idle), unload & reload it.
      let last = (Array.isArray(thread.turns) ? thread.turns : []).map(rec).at(-1);
      if (resumed && this.args.researchMcp && str(last?.status) !== 'inProgress') {
        const reloaded = await this.ensureResearchMcpHealthy(server);
        if (reloaded) {
          if (str(reloaded.model)) this.emit({ type: 'model', model: str(reloaded.model) });
          thread = rec(reloaded.thread);
          if (str(thread.id)) this.threadId = str(thread.id);
          last = (Array.isArray(thread.turns) ? thread.turns : []).map(rec).at(-1);
        }
      }
      for (const turn of Array.isArray(thread.turns) ? thread.turns : [])
        for (const item of Array.isArray(rec(turn).items) ? (rec(turn).items as unknown[]) : [])
          for (const e of itemEvents(item, true, true, this.args.cwd)) this.emit(e);
      this.emit({ type: 'sessionStarted', nativeSessionId: this.threadId, resumed });
      // A thread still at work (on a host's daemon, while nobody was connected): its turn goes on here.
      if (resumed && last && str(last.status) === 'inProgress') {
        this.working = true;
        this.turned = true;
        this.turnId = str(last.id) || undefined;
        this.emit({ type: 'turnStarted' });
      }
    } catch (error) {
      await server.stop();
      if (this.server === server) this.server = undefined;
      throw error;
    }
    // The account's limits need no turn: read them now (a nicety; older CLIs or API-key logins have none).
    server
      .rpc('account/rateLimits/read', {})
      .then((r) => this.emitLimits(rec(r).rateLimits))
      .catch(() => undefined);
    // Expose Codex's native RPC commands (/compact, /review) + skills discovered via skills/list.
    if (!this.args.tools?.length) void this.refreshCommands();
  }

  private emitLimits(snapshot: unknown): void {
    const limits = codexLimits(snapshot);
    if (limits) this.emit({ type: 'limits', ...limits });
  }

  private pendingSteers = new Map<string, { timer: NodeJS.Timeout; flush: () => Promise<void> }>();

  /** Publishes built-in RPC commands plus installed Codex & workspace skills via `skills/list`. */
  private async refreshCommands(): Promise<void> {
    const server = this.server;
    if (!server || server.closed) return;
    const discovered: SlashCommand[] = [];
    const nextPaths = new Map<string, string>();
    try {
      const params: Rec = { cwds: [this.args.cwd] };
      if (this.args.skills) params.perCwdExtraUserRoots = [{ cwd: this.args.cwd, extraUserRoots: [this.args.skills.root] }];
      const res = rec(await server.rpc('skills/list', params, 10_000));
      const groups = Array.isArray(res.data) ? res.data : Array.isArray(res.skills) ? [{ skills: res.skills }] : [];
      for (const g of groups) {
        const list = Array.isArray(rec(g).skills) ? (rec(g).skills as unknown[]) : [g];
        for (const raw of list) {
          const s = rec(raw);
          if (s.enabled === false) continue;
          const name = str(s.name).trim().replace(/^\//, '');
          const path = str(s.path).trim();
          if (!name || !path) continue;
          nextPaths.set(name, path);
          discovered.push({
            name,
            description: str(s.shortDescription).trim() || str(s.description).trim() || undefined,
            kind: 'skill',
          });
        }
      }
    } catch {
      // Older Codex CLIs without skills/list still support /compact and /review.
    }
    this.skillPaths = nextPaths;
    const all = slashCommands([...CODEX_BUILTIN_COMMANDS, ...discovered]);
    if (all.length) this.emit({ type: 'commands', commands: all });
  }

  async send(text: string, opts?: { interrupt?: boolean; images?: ImageInput[]; steerId?: string }): Promise<Delivery> {
    if (!this.server || this.server.closed || !this.threadId) throw new Error('Codex session is not connected.');
    const cmd = !opts?.images?.length ? slashCommandName(text) : undefined;
    if (cmd === 'compact') {
      if (this.working) await this.waitForIdle(opts?.interrupt ? () => this.interrupt() : undefined);
      await this.startCompact();
      return 'turn';
    }
    if (cmd === 'review') {
      if (this.working) await this.waitForIdle(opts?.interrupt ? () => this.interrupt() : undefined);
      const args = text.trim().slice('/review'.length).trim();
      await this.startReview(args);
      return 'turn';
    }
    let input: unknown[];
    if (cmd && this.skillPaths.has(cmd)) {
      const rest = text.trim().slice(cmd.length + 1).trim();
      const base = await codexInput(`$${cmd}${rest ? ` ${rest}` : ''}`, opts?.images ?? [], !!this.args.host);
      input = [{ type: 'skill', name: cmd, path: this.skillPaths.get(cmd)! }, ...base];
    } else {
      input = await codexInput(text, opts?.images ?? [], !!this.args.host);
    }
    if (this.working && this.turnId && !opts?.interrupt) {
      const graceMs = Math.max(0, Number(process.env.AMW_STEER_GRACE_MS ?? 3500));
      const steerId = opts?.steerId ?? randomUUID();
      const deliver = async () => {
        if (!this.server || this.server.closed || !this.threadId) return;
        this.emit({ type: 'steerConsumed', steerId });
        if (this.working && this.turnId) {
          // turn/steer adds the message to the running turn; Codex reads it right away.
          try {
            await this.server.rpc('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input });
            return;
          } catch (error) {
            // The turn ended or cannot be steered (e.g. a review turn): start a new one instead.
            if (process.env.AMW_DEBUG_CODEX) console.error('[codex] steer failed', (error as Error).message);
            if (this.working) await this.waitForIdle(() => this.interrupt());
          }
        }
        await this.startTurn(input);
      };
      if (graceMs > 0) {
        const timer = setTimeout(() => {
          this.pendingSteers.delete(steerId);
          void deliver().catch((e: Error) => {
            if (process.env.AMW_DEBUG_CODEX) console.error('[codex] delayed steer failed', e.message);
          });
        }, graceMs);
        this.pendingSteers.set(steerId, { timer, flush: deliver });
        return 'steer';
      }
      await deliver();
      return 'steer';
    } else if (this.working) {
      await this.waitForIdle(() => this.interrupt());
      await this.startTurn(input);
      return 'interrupt';
    }
    await this.startTurn(input);
    return 'turn';
  }

  isConnected(): boolean {
    return !!this.server && !this.server.closed && !!this.threadId;
  }

  async cancelSteer(steerId: string): Promise<boolean> {
    const entry = this.pendingSteers.get(steerId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pendingSteers.delete(steerId);
    return true;
  }

  async flushSteer(steerId: string): Promise<boolean> {
    const entry = this.pendingSteers.get(steerId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pendingSteers.delete(steerId);
    await entry.flush();
    return true;
  }

  async steer(text: string): Promise<boolean> {
    if (!this.server || this.server.closed || !this.threadId || !this.working || !this.turnId) return false;
    try {
      const input = await codexInput(text, [], !!this.args.host);
      await this.server.rpc('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input });
      return true;
    } catch {
      return false;
    }
  }

  private async startCompact(): Promise<void> {
    if (!this.server || !this.threadId) throw new Error('Codex session is not connected.');
    this.working = true;
    this.turned = true;
    this.turnId = undefined;
    this.interruptRequested = false;
    this.lastAgentText = '';
    this.emit({ type: 'turnStarted' });
    this.emit({ type: 'progress', text: 'Compacting context…' });
    try {
      await this.server.rpc('thread/compact/start', { threadId: this.threadId });
    } catch (error) {
      this.working = false;
      throw error;
    }
  }

  private async startReview(args: string): Promise<void> {
    if (!this.server || !this.threadId) throw new Error('Codex session is not connected.');
    this.working = true;
    this.turned = true;
    this.turnId = undefined;
    this.interruptRequested = false;
    this.lastAgentText = '';
    this.emit({ type: 'turnStarted' });
    this.emit({ type: 'progress', text: 'Starting code review…' });
    try {
      const result = rec(
        await this.server.rpc('review/start', {
          threadId: this.threadId,
          delivery: 'inline',
          target: parseCodexReviewTarget(args),
        }),
      );
      this.turnId = str(rec(result.turn).id) || this.turnId;
    } catch (error) {
      this.working = false;
      throw error;
    }
  }

  /** Resolves once the current turn has completed (after `stop`, if given). */
  private waitForIdle(stop?: () => Promise<void>): Promise<void> {
    if (!this.working) return Promise.resolve();
    const done = new Promise<void>((resolve) => this.idleWaiters.push(resolve));
    void stop?.();
    return Promise.race([done, new Promise<void>((resolve) => setTimeout(resolve, 15_000))]);
  }

  private freshResume?: Rec;

  /**
   * Ensures an idle Codex thread actually has a live `research` MCP server with tools attached.
   * If missing or failed (e.g. rejoined mid-turn after a disconnect, or bridge exited), unloads and reloads cleanly.
   */
  private async ensureResearchMcpHealthy(server: AppServer): Promise<Rec | undefined> {
    if (!this.args.researchMcp || !this.threadId || !this.freshResume || server.closed) return undefined;
    const mcpStatus = await server.rpc('mcpServerStatus/list', { threadId: this.threadId, serverName: 'research' }, 10_000).catch(() => null);
    if (mcpStatus === null || hasHealthyResearchMcp(mcpStatus)) return undefined;
    console.warn('[amw] Codex thread missing healthy research MCP; reloading thread with MCP config:', this.threadId);
    await server.rpc('thread/unsubscribe', { threadId: this.threadId }, 10_000).catch(() => {});
    const reloaded = rec(await server.rpc('thread/resume', { threadId: this.threadId, ...this.freshResume }));
    const retryStatus = await server.rpc('mcpServerStatus/list', { threadId: this.threadId, serverName: 'research' }, 10_000).catch(() => null);
    if (retryStatus !== null && !hasHealthyResearchMcp(retryStatus)) {
      await server.rpc('config/mcpServer/reload', null, 10_000).catch(() => {});
    }
    return reloaded;
  }

  private async startTurn(input: unknown[]): Promise<void> {
    if (!this.server || !this.threadId) throw new Error('Codex session is not connected.');
    // Before starting a new turn on an idle host research thread, self-heal if research MCP dropped while offline or mid-session.
    if (this.args.researchMcp && !this.working) await this.ensureResearchMcpHealthy(this.server).catch(() => {});
    if (!this.server || this.server.closed || !this.threadId) throw new Error('Codex session is not connected.');
    this.working = true;
    this.turned = true;
    this.interruptRequested = false;
    this.lastAgentText = '';
    this.emit({ type: 'turnStarted' });
    try {
      const result = rec(
        await this.server.rpc('turn/start', {
          threadId: this.threadId,
          input,
          // Applies to this turn and later ones (a mode change takes effect here).
          ...(this.modeChanged && !this.args.tools?.length ? codexPolicy(this.args.permissionMode ?? 'auto') : {}),
          // A model switch, likewise from this turn on.
          ...(this.modelChanged && this.args.model ? { model: this.args.model } : {}),
          // Reasoning effort override (applied on every turn while set; null clears back to default).
          ...(this.args.effort ? { effort: this.args.effort } : this.effortChanged ? { effort: null } : {}),
        }),
      );
      this.turnId = str(rec(result.turn).id) || this.turnId;
      this.modeChanged = false;
      if (this.modelChanged && this.args.model) this.emit({ type: 'model', model: this.args.model });
      this.modelChanged = false;
      this.effortChanged = false;
    } catch (error) {
      this.working = false;
      throw error;
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.args.permissionMode = mode;
    this.modeChanged = true;
  }

  /** From the next turn on (Codex keeps it for the turns after). Unset: Codex's default model. */
  async setModel(model: string | undefined): Promise<void> {
    let id = model;
    if (!id && this.server && !this.server.closed) {
      const listed = rec(await this.server.rpc('model/list', {})).data;
      id = str((Array.isArray(listed) ? listed : []).map(rec).find((m) => m.isDefault)?.id) || undefined;
    }
    this.args.model = id;
    this.modelChanged = !!id;
  }

  /** From the next turn on; unset resets to the model's default reasoning effort. */
  async setEffort(effort: string | undefined): Promise<void> {
    this.args.effort = effort;
    this.effortChanged = true;
  }

  async respond(requestId: string, response: ApprovalResponse): Promise<void> {
    const r = this.requests.get(requestId);
    if (!r || !this.server) throw new Error('This Codex request is no longer pending.');
    if (r.method === 'item/tool/requestUserInput') {
      const answers = Object.fromEntries(
        (r.questionIds ?? []).map((q) => [q, { answers: [response.answers?.[q] ?? ''] }]),
      );
      this.server.reply(r.rpcId, { answers });
    } else if (r.method === 'mcpServer/elicitation/request') {
      // Accepted for the session: the server is told to keep the answer (its `persist` choices).
      const d = response.decision;
      this.server.reply(r.rpcId, d === 'accept' || d === 'acceptForSession' ? { action: 'accept', content: {}, _meta: d === 'acceptForSession' ? { persist: 'session' } : null } : { action: 'decline', content: null, _meta: null });
    } else {
      const allowed = ['accept', 'acceptForSession', 'decline', 'cancel'];
      const decision = allowed.includes(response.decision ?? '') ? response.decision : 'decline';
      this.server.reply(r.rpcId, { decision });
    }
    this.requests.delete(requestId);
    this.emit({ type: 'requestResolved', requestId, reason: response.decision ?? 'answered' });
  }

  async interrupt(): Promise<void> {
    if (!this.server || !this.working || !this.turnId) return;
    this.interruptRequested = true;
    await this.server.rpc('turn/interrupt', { threadId: this.threadId, turnId: this.turnId });
  }

  /** The library as an extra skill root (per app-server process; Codex also watches it for changes). */
  async reloadSkills(): Promise<void> {
    if (!this.server || !this.args.skills) return;
    await this.server.rpc('skills/extraRoots/set', { extraRoots: [this.args.skills.root] }).catch((e: Error) => console.warn('[codex] skills', e.message));
    if (this.threadId && !this.args.tools?.length) void this.refreshCommands();
  }

  async shell(command: string, timeoutMs = SHELL_TIMEOUT_MS): Promise<void> {
    if (!this.server || this.server.closed || !this.threadId) throw new Error('Codex session is not connected.');
    // Codex's own `!`: runs in the thread's shell and is recorded in its history (source userShell).
    await this.server.rpc('thread/shellCommand', { threadId: this.threadId, command, timeoutMs });
  }

  /**
   * Remote Control, Codex's own (what `codex remote-control` does): this agent's app-server links to
   * the ChatGPT service and a phone pairs with it by typing the manual code in the ChatGPT app. Enabled
   * `ephemeral`, so it lasts as long as this app-server and never changes the preference Codex keeps
   * for its own daemon or other app-servers. On again while on: a fresh code (the old one expired).
   */
  private remote?: { state: CodexRemoteControl; environmentId?: string; manualCode?: string; poll?: NodeJS.Timeout };

  async setRemoteControl(on: boolean): Promise<{ codex?: CodexRemoteControl }> {
    const server = this.server;
    if (!server || server.closed) throw new Error('Codex session is not connected.');
    const fail = (e: Error): never => {
      throw new Error(codexRemoteError(e.message));
    };
    if (!on) {
      const was = this.remote;
      this.stopRemotePoll();
      this.remote = undefined;
      if (was) await server.rpc('remoteControl/disable', { ephemeral: true }, 15_000).catch(fail);
      return {};
    }
    const fresh = !this.remote;
    if (fresh) {
      await this.remoteAllowed(server);
      const enabled = rec(await server.rpc('remoteControl/enable', { ephemeral: true }, 30_000).catch(fail));
      this.remote = { state: { status: remoteStatus(enabled.status), paired: false, serverName: str(enabled.serverName) || undefined }, environmentId: str(enabled.environmentId) || undefined };
    }
    const remote = this.remote!;
    try {
      const pairing = rec(await server.rpc('remoteControl/pairing/start', { manualCode: true }, 30_000).catch(fail));
      const code = str(pairing.manualPairingCode);
      if (!code) throw new Error('Codex did not return a pairing code to enter in the ChatGPT app.');
      remote.environmentId = str(pairing.environmentId) || remote.environmentId;
      remote.manualCode = code;
      remote.state = { ...remote.state, paired: false, code, qr: qrPayload(str(pairing.pairingCode)), expiresAt: codexTime(pairing.expiresAt) };
    } catch (error) {
      // Nothing to pair with: leave Remote Control as it was before this call.
      if (fresh) {
        this.remote = undefined;
        await server.rpc('remoteControl/disable', { ephemeral: true }, 15_000).catch(() => undefined);
      }
      throw error;
    }
    this.pollPairing();
    void this.refreshRemoteDevices();
    return { codex: { ...remote.state } };
  }

  async revokeRemoteDevice(clientId: string): Promise<void> {
    const remote = this.remote;
    if (!this.server || this.server.closed || !remote?.environmentId) throw new Error('Remote Control is not on for this agent.');
    await this.server.rpc('remoteControl/client/revoke', { environmentId: remote.environmentId, clientId }, 15_000).catch((e: Error) => {
      throw new Error(codexRemoteError(e.message));
    });
    remote.state = { ...remote.state, devices: remote.state.devices?.filter((d) => d.id !== clientId) };
    this.emitRemote();
  }

  /** Refuses before enabling anything when it cannot work: an API-key login, or the organization's requirements. */
  private async remoteAllowed(server: AppServer): Promise<void> {
    const account = await server.rpc('account/read', { refreshToken: false }, 15_000).then(rec, () => undefined);
    if (account) {
      const type = str(rec(account.account).type);
      if (type && type !== 'chatgpt') throw new Error(REMOTE_CHATGPT_ONLY);
      if (!type && account.requiresOpenaiAuth === true) throw new Error('Codex is not signed in. Sign in with ChatGPT, then try again.');
    }
    const requirements = await server.rpc('configRequirements/read', {}, 15_000).then((r) => rec(rec(r).requirements), () => ({}) as Rec);
    if (requirements.allowRemoteControl === false) throw new Error(REMOTE_BY_REQUIREMENTS);
  }

  /** Until the code is claimed or expires: whether a phone entered it. */
  private pollPairing(): void {
    this.stopRemotePoll();
    const remote = this.remote;
    if (!remote) return;
    const every = Number(process.env.AMW_CODEX_PAIR_POLL_MS ?? 2000);
    remote.poll = setInterval(() => {
      const server = this.server;
      if (this.remote !== remote || !server || server.closed || !remote.manualCode) return this.stopRemotePoll();
      const expires = remote.state.expiresAt ? Date.parse(remote.state.expiresAt) : NaN;
      if (expires <= Date.now()) {
        this.stopRemotePoll();
        remote.manualCode = undefined;
        remote.state = { ...remote.state, code: undefined, qr: undefined };
        return this.emitRemote();
      }
      const asked = remote.manualCode;
      void server
        .rpc('remoteControl/pairing/status', { manualPairingCode: asked }, 15_000)
        .then((r) => {
          if (rec(r).claimed !== true || this.remote !== remote || remote.manualCode !== asked) return;
          this.stopRemotePoll();
          remote.manualCode = undefined;
          remote.state = { ...remote.state, paired: true, code: undefined, qr: undefined, expiresAt: undefined };
          this.emitRemote();
          void this.refreshRemoteDevices();
        })
        .catch(() => undefined); // asked again next time
    }, every);
    remote.poll.unref?.();
  }

  private stopRemotePoll(): void {
    if (this.remote?.poll) clearInterval(this.remote.poll);
    if (this.remote) this.remote.poll = undefined;
  }

  /** The devices paired with this computer (a nicety: none listed when Codex cannot say). */
  private async refreshRemoteDevices(): Promise<void> {
    const remote = this.remote;
    if (!remote?.environmentId || !this.server || this.server.closed) return;
    const listed = await this.server.rpc('remoteControl/client/list', { environmentId: remote.environmentId, limit: 20, order: 'desc' }, 15_000).catch(() => undefined);
    if (!listed || this.remote !== remote) return;
    const data = rec(listed).data;
    remote.state = {
      ...remote.state,
      devices: (Array.isArray(data) ? data : []).map(rec).filter((c) => str(c.clientId)).map((c) => ({
        id: str(c.clientId),
        name: str(c.displayName) || [str(c.deviceModel), str(c.platform)].filter(Boolean).join(' · ') || 'Device',
        lastSeenAt: codexTime(c.lastSeenAt),
      })),
    };
    this.emitRemote();
  }

  private emitRemote(): void {
    this.emit({ type: 'remoteControl', state: this.remote ? { ...this.remote.state } : undefined });
  }

  run(): RunHandle | undefined {
    return this.server?.run();
  }

  leave(): RunHandle | undefined {
    const run = this.server?.leave();
    if (run) this.stopRemotePoll();
    return run;
  }

  async close(): Promise<void> {
    for (const entry of this.pendingSteers.values()) clearTimeout(entry.timer);
    this.pendingSteers.clear();
    this.stopRemotePoll();
    await this.server?.stop();
  }

  private request(rpcId: string | number, method: string, p: Rec): void {
    const requestId = `codex-${String(rpcId)}-${str(p.itemId) || Date.now()}`;
    if (method === 'item/tool/call') {
      // A workspace tool call from the main agent: run it here and answer.
      const tool = [...(this.args.tools ?? []), ...(this.args.extraTools ?? [])].find((t) => t.name === str(p.tool));
      const reply = (text: string, success: boolean) => this.server?.reply(rpcId, { contentItems: [{ type: 'inputText', text }], success });
      if (!tool) return reply(`Unknown tool ${str(p.tool)}`, false);
      const parsed = tool.schema.safeParse(rec(p.arguments));
      if (!parsed.success) return reply(`Invalid arguments for ${tool.name}: ${parsed.error.issues[0]?.message ?? 'validation failed'}`, false);
      void tool
        .run(parsed.data as Record<string, unknown>)
        .then((text) => reply(text, true))
        .catch((error: unknown) => reply((error as Error).message, false));
      return;
    }
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      const command = str(p.command);
      const isCommand = method === 'item/commandExecution/requestApproval';
      const itemId = str(p.itemId) || undefined;
      this.requests.set(requestId, { rpcId, method });
      // A fileChange approval carries no diff; it lives on the item with the same id.
      const preview = isCommand
        ? [{ type: 'terminal' as const, command, cwd: str(p.cwd) || undefined, output: '' }]
        : codexFileDiffs(itemId ? this.fileChanges.get(itemId) : undefined, 'proposed', this.args.cwd);
      this.emit({
        type: 'approvalRequested',
        requestId,
        headline: isCommand ? `Run command: ${command || '(command)'}` : `Apply changes to ${preview.length === 1 && preview[0].type === 'diff' ? preview[0].diff.path : `${preview.length || 'some'} files`}`,
        details: [
          str(p.reason),
          str(p.grantRoot) && `Grants write access to: ${str(p.grantRoot)}`,
          p.networkApprovalContext ? `Network access: ${JSON.stringify(p.networkApprovalContext)}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        options: [
          { id: 'accept', label: 'Allow once', kind: 'allow_once' },
          { id: 'acceptForSession', label: 'Allow for this session', kind: 'allow_always' },
          { id: 'decline', label: 'Deny', kind: 'reject_once' },
        ],
        toolCallId: itemId,
        preview,
      });
      return;
    }
    if (method === 'item/tool/requestUserInput') {
      const questions: AttentionQuestion[] = (Array.isArray(p.questions) ? p.questions : []).map((q) => {
        const r = rec(q);
        return {
          id: str(r.id),
          question: str(r.question),
          header: str(r.header) || undefined,
          isSecret: r.isSecret === true,
          allowOther: r.isOther === true || !Array.isArray(r.options) || !r.options.length,
          options: (Array.isArray(r.options) ? r.options : []).map((o, i) => ({
            id: str(rec(o).label) || `o${i}`,
            label: str(rec(o).label),
            description: str(rec(o).description) || undefined,
          })),
        };
      });
      this.requests.set(requestId, { rpcId, method, questionIds: questions.map((q) => q.id) });
      this.emit({
        type: 'userInputRequested',
        requestId,
        headline: questions[0]?.question || 'Codex needs your input',
        questions,
        toolCallId: str(p.itemId) || undefined,
      });
      return;
    }
    if (method === 'mcpServer/elicitation/request') {
      // The research tools (their MCP server on the agent's machine) are the app's own: allowed without asking.
      if (str(p.serverName) === 'research') return void this.server?.reply(rpcId, { action: 'accept', content: {}, _meta: null });
      const approval = elicitationApproval(p);
      if (approval) {
        // A yes/no question from an MCP server: most often whether a tool may run (Codex's browser and
        // computer use ask before using an app such as Chrome). An approval on the card, like a command's.
        this.requests.set(requestId, { rpcId, method });
        this.emit({ type: 'approvalRequested', requestId, ...approval, toolCallId: str(rec(p._meta).callId) || undefined });
        return;
      }
      this.server?.reply(rpcId, { action: 'cancel', content: null, _meta: null });
      this.emit({ type: 'progress', text: `Cancelled a form from ${str(p.serverName) || 'an MCP server'} that asks for details (not supported yet).` });
      return;
    }
    // Never leave an unsupported request hanging, and never silently approve it.
    this.server?.replyError(rpcId, `Agent Workspace does not support ${method} yet.`);
    this.emit({ type: 'progress', text: `Codex requested an unsupported interaction (${method}); it was refused.` });
  }

  /**
   * A side question, as Codex's /side does it: the conversation forked into an ephemeral, read-only
   * side thread, answered there while the main thread goes on undisturbed.
   * - Interactive `/btw` reuses a side thread only while the main thread has not advanced (`mainTurnSeq`).
   * - One-off side-channel reviews (`opts.fresh === true`) ALWAYS fork a fresh ephemeral thread from the
   *   latest main thread and never cache it, so new user instructions take effect immediately and prior
   *   side-channel denials never accumulate into a stale echo chamber.
   */
  private mainTurnSeq = 0;
  private cachedSide?: { threadId: string; forkedAtTurn: number };
  private sidePending = new Map<string, { resolve: (text: string) => void; reject: (e: Error) => void; text: string; timer: NodeJS.Timeout }>();

  async askSide(question: string, _history: Array<{ question: string; response: string }> = [], opts?: { fresh?: boolean }): Promise<string> {
    if (!this.server || !this.threadId) throw new Error('Codex session is not connected.');
    const fresh = !!opts?.fresh;
    let threadId: string;
    if (!fresh && this.cachedSide && this.cachedSide.forkedAtTurn === this.mainTurnSeq) {
      threadId = this.cachedSide.threadId;
    } else {
      const forked = rec(rec(await this.server.rpc('thread/fork', { threadId: this.threadId, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', excludeTurns: true })).thread);
      if (!str(forked.id)) throw new Error('Codex did not open a side thread.');
      threadId = str(forked.id);
      if (!fresh) this.cachedSide = { threadId, forkedAtTurn: this.mainTurnSeq };
    }
    if (this.sidePending.has(threadId)) throw new Error('Still answering the previous side question.');
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.sidePending.delete(threadId);
        reject(new Error('Codex did not answer the side question in time.'));
      }, 180_000);
      this.sidePending.set(threadId, { resolve, reject, text: '', timer });
      this.server!.rpc('turn/start', { threadId, input: [{ type: 'text', text: question, text_elements: [] }] }).catch((e: Error) => {
        clearTimeout(timer);
        this.sidePending.delete(threadId);
        reject(e);
      });
    });
  }

  /** A side thread's own events: its answer, never the main conversation's. */
  private sideNotification(threadId: string, method: string, p: Rec): void {
    const pending = this.sidePending.get(threadId);
    if (!pending) return;
    if (method === 'item/completed' && rec(p.item).type === 'agentMessage') pending.text = str(rec(p.item).text);
    if (method !== 'turn/completed') return;
    clearTimeout(pending.timer);
    this.sidePending.delete(threadId);
    const turn = rec(p.turn);
    if (str(turn.status) === 'failed') pending.reject(new Error(str(rec(turn.error).message) || 'Codex could not answer.'));
    else pending.resolve(pending.text.trim() || '(no answer)');
  }

  private notification(method: string, p: Rec): void {
    if (process.env.AMW_DEBUG_CODEX) console.error('[codex]', method, method.includes('plan') ? JSON.stringify(p).slice(0, 300) : '');
    const notifThread = str(p.threadId);
    if (notifThread && (this.sidePending.has(notifThread) || this.cachedSide?.threadId === notifThread)) return this.sideNotification(notifThread, method, p);
    if (notifThread && this.subtasks.owns(notifThread)) {
      // A sub-agent's own thread: its tool calls are its steps, never the main conversation's.
      const title = (item: Record<string, unknown>) => (item.type === 'agentMessage' || item.type === 'userMessage' || item.type === 'reasoning' ? undefined : codexItem(item, { history: false, completed: false, cwd: this.args.cwd })?.tool?.title);
      for (const e of this.subtasks.inner(notifThread, method, p, title)) this.emit(e);
      return;
    }
    if (notifThread && this.threadId && notifThread !== this.threadId) return;
    if (method === 'turn/started' || method === 'turn/completed') this.mainTurnSeq++;
    switch (method) {
      case 'remoteControl/status/changed': {
        // Sent at start-up too (disabled); only while this agent has it on.
        if (!this.remote) return;
        this.remote.state = { ...this.remote.state, status: remoteStatus(p.status), serverName: str(p.serverName) || this.remote.state.serverName };
        this.remote.environmentId = str(p.environmentId) || this.remote.environmentId;
        return this.emitRemote();
      }
      case 'turn/started':
        // Only our own turn: a `!command` runs in a turn of its own (see shell()).
        if (this.working && !this.turnId) this.turnId = str(rec(p.turn).id) || undefined;
        return;
      case 'guardianWarning': {
        // Codex auto-review decided an escalation itself; keep that visible in the transcript.
        const message = str(p.message);
        if (message) this.emit({ type: 'transcriptItem', itemId: `review-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, role: 'system', text: message.slice(0, 300) });
        return;
      }
      case 'item/started':
      case 'item/completed': {
        const item = rec(p.item);
        if (item.type === 'agentMessage' && str(item.text)) this.lastAgentText = str(item.text);
        if (item.type === 'fileChange') this.fileChanges.set(str(item.id), item.changes);
        if (method === 'item/completed' && item.type === 'contextCompaction') this.emit({ type: 'compacted' });
        for (const e of this.subtasks.item(item)) this.emit(e);
        for (const e of itemEvents(item, false, method === 'item/completed', this.args.cwd)) {
          this.emit(e);
          if (method === 'item/started' && e.type === 'transcriptItem' && e.tool?.title) this.emit({ type: 'progress', text: e.tool.title });
        }
        return;
      }
      case 'thread/prediction/updated': {
        const result = rec(p.result);
        const text = result.type === 'completed' ? str(result.text).trim() : '';
        if (text) this.emit({ type: 'suggestion', text });
        return;
      }
      case 'item/agentMessage/delta':
        this.emit({ type: 'outputDelta', itemId: str(p.itemId), role: 'assistant', delta: str(p.delta) });
        return;
      case 'item/commandExecution/outputDelta':
        this.emit({ type: 'outputDelta', itemId: str(p.itemId), role: 'tool', delta: str(p.delta) });
        return;
      case 'item/reasoning/summaryTextDelta':
        this.emit({ type: 'outputDelta', itemId: str(p.itemId), role: 'thought', delta: str(p.delta) });
        return;
      case 'item/fileChange/patchUpdated':
        this.fileChanges.set(str(p.itemId), p.changes);
        this.emit({ type: 'transcriptItem', itemId: str(p.itemId), role: 'tool', text: '', tool: { content: codexFileDiffs(p.changes, 'proposed', this.args.cwd) } });
        return;
      case 'turn/plan/updated': {
        const entries = codexPlan(p.plan);
        this.emit({ type: 'planUpdated', entries, explanation: str(p.explanation) || undefined });
        const active = entries.find((e) => e.status === 'in_progress');
        if (active) this.emit({ type: 'progress', text: active.content });
        return;
      }
      case 'serverRequest/resolved': {
        const rpcId = p.requestId;
        for (const [id, r] of this.requests)
          if (r.rpcId === rpcId) {
            this.requests.delete(id);
            this.emit({ type: 'requestResolved', requestId: id, reason: 'resolved by Codex' });
          }
        return;
      }
      case 'turn/completed': {
        const turn = rec(p.turn);
        // The turn a `!command` ran in: its output is already on screen, and it is not the agent's work.
        if (!this.working || (this.turnId && str(turn.id) && str(turn.id) !== this.turnId)) return;
        const status = str(turn.status);
        this.working = false;
        this.turnId = undefined;
        for (const id of this.requests.keys()) this.emit({ type: 'requestResolved', requestId: id, reason: 'turn ended' });
        this.requests.clear();
        const outcome = status === 'interrupted' || this.interruptRequested ? 'interrupted' : status === 'failed' ? 'failed' : 'completed';
        this.emit({
          type: 'turnCompleted',
          status: outcome,
          finalText: this.lastAgentText,
          error: str(rec(turn.error).message) || undefined,
          // Codex does not retry these itself (it does retry dropped streams, see `error`).
          transient: outcome === 'failed' ? codexTransient(turn.error) : undefined,
        });
        for (const resolve of this.idleWaiters.splice(0)) resolve();
        return;
      }
      case 'thread/tokenUsage/updated': {
        const usage = this.usage.update(p, this.turned);
        if (usage) this.emit(usage);
        return;
      }
      case 'account/rateLimits/updated':
        this.emitLimits(p.rateLimits);
        return;
      case 'error':
        this.emit({ type: 'progress', text: `${p.willRetry === true ? 'Codex is retrying' : 'Codex error'}: ${str(rec(p.error).message) || 'unknown error'}` });
        return;
      default:
        return;
    }
  }
}
