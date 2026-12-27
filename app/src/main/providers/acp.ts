import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { ALLOW_FOLDER, allowedProgram, autoAllow, isDestructiveCommand, programOf, programOption, toolCommand } from './acp-approvals';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { acpCommandEnv, type AcpAgentSpec } from '../../shared/acp-agents';
import type { AgentProvider, AttentionQuestion, ForkPoint, ModelOption, PermissionKind, NativeSessionInfo, PermissionMode, ProviderCapabilities, SlashCommand } from '../../shared/types';
import { isSlashCommand, slashCommands } from '../../shared/types';
import { transientKind } from '../retry';
import { detachedSpawn, leaveRun, type RemoteRunner, type RunHandle, runOf } from '../util/detached';
import { childEnv, findExecutable, needsShell, run } from '../util/exec';
import { realpathFrom, shq, sshError, sshRun, sshRunner } from '../util/ssh';
import { SAFE_ID } from './session-file';
import type { WorkspaceTool } from '../main-agent';
import { hostToolServer, MCP_TOOLS_NOTE, startMcpBridge, toolsNote, startRemoteBridge, type McpBridge } from './acp-mcp';
import { AcpLimitsReader, planOf } from './acp-limits';
import { authScript, parseAuth, readAuth, splitAuthScript } from './acp-auth';
import { acpNative, mergeEnv } from './acp-native';
import { acpApprovalHeadline, acpBlockText, commandOf, readOnlyCommand, acpPlan, acpToolInfo, acpToolStatus, mergeAcpTool, type AcpTool } from './acp-content';
import type { ApprovalResponse, Delivery, ForkSessionOpts, HistoryImage, ImageInput, ProviderAdapter, ProviderEvent, ProviderSession, StartArgs } from './types';
import { conversationCopy, COPY_NOTE, parseCopy, type SaidLine } from '../../shared/conversation-copy';
import { cleanUserText } from './user-text';
import { AcpSubtasks } from './subtasks';
import { AntigravitySubagentWatcher, parseAntigravitySubagent } from './antigravity-subagent';

// Any CLI with an Agent Client Protocol server (agentclientprotocol.com, protocol version 1): JSON-RPC
// 2.0, one message per line, over the CLI's stdin/stdout; this app is the client. The CLI keeps its
// own tools, login and settings: no file system or terminal is offered to it (no fs/terminal client
// capabilities), so it reads, writes and runs commands itself and asks permission through
// session/request_permission. On an SSH host the CLI runs there, detached from the connection (as
// Codex does), so a dropped connection costs nothing. Which CLIs: shared/acp-agents.ts.

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const PROTOCOL_VERSION = 1;
const CLIENT_INFO = { name: 'agent_workspace', title: 'Agent Workspace', version: '0.1.0' };
/** ACP's "authentication required" error code. */
const AUTH_REQUIRED = -32000;
const PERMISSION_KINDS: PermissionKind[] = ['allow_once', 'allow_always', 'reject_once', 'reject_always'];
/** OpenCode 2.x reports its sub-agents' sessions when asked (`opencode/session/child_update`). */
const CHILD_UPDATES = 'opencode/child-session-updates';
/** OpenCode 2.x: a model request failed and is retried (`{ attempt, nextRetryAt, error }`), or no more (null). */
const RETRY_META = 'opencode/retry';
/** A CLI's delete command saying the session is not there (OpenCode: "Session not found: …"). */
const GONE = /not found/i;
/** Updates by which the agent speaks or acts (a round of its own when no prompt is under way). */
const ACTIVE = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan']);
/** An account limit rather than a passing failure (Antigravity: RESOURCE_EXHAUSTED). */
const QUOTA = /resource[_ ]exhausted|quota|usage limit|exhausted your/i;

class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

/** Minimal JSON-RPC 2.0 peer (newline-delimited) over one agent process. */
export class AcpConnection {
  private seq = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }>();
  closed = false;
  onNotification: (method: string, params: Rec) => void = () => {};
  onRequest: (id: string | number, method: string, params: Rec) => void = () => {};
  onExit: (reason: string) => void = () => {};
  private stderrTail = '';

  /** Lets go of a CLI running on a host without stopping it (detached runs only). */
  leave(): RunHandle | undefined {
    const run = leaveRun(this.proc);
    if (run) this.closed = true;
    return run;
  }

  /** Its run on a host (detached), while connected. */
  run(): RunHandle | undefined {
    return this.closed ? undefined : runOf(this.proc);
  }

  constructor(
    private proc: ChildProcessWithoutNullStreams,
    private label: string,
    private host?: string,
  ) {
    createInterface({ input: proc.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      let msg: Rec;
      try {
        msg = rec(JSON.parse(line));
      } catch {
        return; // a CLI's stray log line on stdout
      }
      this.receive(msg);
    });
    // stderr may hold private diagnostics: never forwarded; its tail only explains a failed start.
    proc.stderr.on('data', (d: Buffer) => (this.stderrTail = (this.stderrTail + d.toString()).slice(-2000)));
    proc.on('exit', (code, signal) => this.shutdown(this.exitReason(code, signal)));
    proc.on('error', (err) => this.shutdown(err.message));
    proc.stdin.on('error', (err) => this.shutdown(err.message));
  }

  private exitReason(code: number | null, signal: NodeJS.Signals | null): string {
    if (this.host && code === 255) return sshError(this.host, this.stderrTail);
    const last = this.stderrTail.split('\n').map((l) => l.trim()).filter(Boolean).pop();
    return `${this.label}${this.host ? ` on ${this.host}` : ''} exited (${signal ?? code})${last && code ? `: ${last.slice(0, 200)}` : ''}.`;
  }

  /** `timeoutMs` 0: no limit (a prompt runs as long as its turn). */
  rpc(method: string, params: Rec, timeoutMs = 60_000): Promise<unknown> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`${this.label} timed out during ${method}.`));
          }, timeoutMs)
        : undefined;
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error as Error);
      }
    });
  }

  notify(method: string, params: Rec): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  reply(id: string | number, result: unknown): void {
    this.write({ jsonrpc: '2.0', id, result });
  }

  replyError(id: string | number, code: number, message: string): void {
    this.write({ jsonrpc: '2.0', id, error: { code, message } });
  }

  private write(msg: unknown): void {
    if (this.closed) throw new Error(`${this.label} is not running.`);
    this.proc.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  kill(): void {
    const pid = this.proc.pid;
    if (!pid) this.proc.kill('SIGTERM'); // on a host: stopped there
    try {
      if (pid) process.kill(-pid, 'SIGTERM'); // its own process group: the commands it started too
    } catch {
      this.proc.kill('SIGTERM');
    }
    const hard = setTimeout(() => {
      try {
        if (pid) process.kill(-pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }, 2000);
    hard.unref();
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
    if (!method && (typeof id === 'number' || typeof id === 'string')) {
      const p = this.pending.get(Number(id));
      if (!p) return;
      this.pending.delete(Number(id));
      clearTimeout(p.timer);
      if (msg.error) {
        const e = rec(msg.error);
        p.reject(new RpcError(str(e.message) || `${this.label} request failed.`, typeof e.code === 'number' ? e.code : undefined));
      } else p.resolve(msg.result);
      return;
    }
    if (method && (typeof id === 'string' || typeof id === 'number')) this.onRequest(id, method, rec(msg.params));
    else if (method) this.onNotification(method, rec(msg.params));
  }
}

export interface AcpAdapterOptions {
  /** How commands reach an SSH host (tests: a local shell). */
  runner?: (host: string) => RemoteRunner;
  /** The command line instead of the registry's (else the AMW_ACP_COMMAND_<ID> variable). */
  command?: string[];
  /** Passed to the detached transport (tests: quick reconnects, giving up soon). */
  backoff?: number[];
  giveUpMs?: number;
  /** Silence after which a turn says it has heard nothing (default two minutes). */
  stallMs?: number;
  /** Silence that ends a round the agent started by itself (default 15 s). */
  idleMs?: number;
  /** How long reopening a saved conversation may take (default three minutes). */
  openMs?: number;
}

/** The agent's permission modes (ACP session modes) that match the app's, when it has them (Antigravity: default / accept-edits / auto). */
function permissionModes(modes: Array<{ id: string; name: string }>): Partial<Record<PermissionMode, string>> | undefined {
  const find = (re: RegExp) => modes.find((m) => re.test(m.id) || re.test(m.name))?.id;
  const ask = find(/^(default|ask|ask before edits)$/i);
  const edits = find(/^accept[ _-]?edits$/i);
  if (!ask || !edits) return undefined;
  return { ask, edits, auto: find(/^auto$/i) ?? edits };
}

/** Pulls a thinking/reasoning effort config option out of ACP configOptions, when advertised. */
function effortOf(result: Rec): { configId: string; current: string; values: string[]; labels?: Record<string, string> } | undefined {
  const opts = arr(result.configOptions).map(rec);
  const cfg =
    opts.find((o) => o.type === 'select' && (o.category === 'thought_level' || o.category === 'reasoning_effort')) ??
    opts.find((o) => o.type === 'select' && /^(?:thought|thinking|reasoning)[_-]?(?:level|effort)?$|^effort$/i.test(str(o.id)));
  if (!cfg) return undefined;
  const flat = arr(cfg.options).flatMap((o) => (Array.isArray(rec(o).options) ? arr(rec(o).options) : [o])).map(rec);
  const values: string[] = [];
  const labels: Record<string, string> = {};
  for (const o of flat) {
    const v = str(o.value);
    if (!v) continue;
    values.push(v);
    const name = str(o.name);
    if (name && name !== v) labels[v] = name;
  }
  if (values.length < 2) return undefined;
  return { configId: str(cfg.id), current: str(cfg.currentValue), values, ...(Object.keys(labels).length ? { labels } : {}) };
}

/** Pulls the model choice out of a session/new (or load, config) result: a `model` config option, or the older `models` field. */
function modelsOf(result: Rec): { kind: 'config'; configId: string; current: string; list: ModelOption[] } | { kind: 'legacy'; current: string; list: ModelOption[] } | undefined {
  const opts = arr(result.configOptions).map(rec);
  const cfg = opts.find((o) => o.category === 'model' && o.type === 'select') ?? opts.find((o) => o.id === 'model' && o.type === 'select');
  if (cfg) {
    const flat = arr(cfg.options).flatMap((o) => (Array.isArray(rec(o).options) ? arr(rec(o).options) : [o])).map(rec);
    return {
      kind: 'config',
      configId: str(cfg.id),
      current: str(cfg.currentValue),
      list: flat.filter((o) => str(o.value)).map((o) => ({ id: str(o.value), label: str(o.name) || str(o.value), description: str(o.description) || undefined })),
    };
  }
  const legacy = rec(result.models);
  if (Array.isArray(legacy.availableModels))
    return {
      kind: 'legacy',
      current: str(legacy.currentModelId),
      list: arr(legacy.availableModels)
        .map(rec)
        .filter((m) => str(m.modelId))
        .map((m) => ({ id: str(m.modelId), label: str(m.name) || str(m.modelId), description: str(m.description) || undefined })),
    };
  return undefined;
}

export { conversationCopy, COPY_NOTE, parseCopy, type SaidLine };

const SIDE_NOTE =
  '(A side question, asked while you work on the conversation above. Answer it briefly from what you already know of that conversation. Do not use tools or change anything; this answer does not become part of the conversation.)';

/** Files named with @ in a message (`@src/a.ts`, `@"with space.md"`) that exist, as absolute paths. */
export function mentionedFiles(text: string, cwd: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g)) {
    const raw = (m[1] ?? m[2]).replace(/[.,;:!?)]+$/, '');
    const abs = isAbsolute(raw) ? raw : resolve(cwd, raw);
    try {
      if (statSync(abs).isFile()) out.add(abs);
    } catch {
      /* not a file */
    }
  }
  return [...out].slice(0, 20);
}

/** A path the agent names lies inside the agent's folder. */
/**
 * Whether a path is one the agent may not write (denyEdit globs: "**" any folders, "*" within one, "~/" any home
 * folder, as on a host the home is not known here). Relative paths are taken from its folder.
 */
export function deniedPath(path: string, globs: string[], cwd: string): boolean {
  const abs = path.startsWith('/') || path.startsWith('~') ? path : `${cwd.replace(/\/+$/, '')}/${path}`;
  const esc = (x: string) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return globs.some((g) => {
    const home = g.startsWith('~/');
    // "**/" is any folders, none included; "**" anything; "*" within one folder.
    const body = (home ? g.slice(2) : g)
      .replace(/\*\*\//g, '\u0001')
      .replace(/\*\*/g, '\u0002')
      .split('*')
      .map(esc)
      .join('[^/]*')
      .replace(/\u0001/g, '(?:.*/)?')
      .replace(/\u0002/g, '.*');
    return new RegExp(`^${home ? '(?:~|/home/[^/]+|/Users/[^/]+|/root)/' : ''}${body}$`).test(abs);
  });
}

/** `path` under folder `from`, as the same path under `to`; undefined when it is not under `from` (or the two are one). */
function swapRoot(path: string, from: string, to: string): string | undefined {
  const f = from.replace(/\/+$/, '');
  if (f === to.replace(/\/+$/, '') || !f || (path !== f && !path.startsWith(`${f}/`))) return undefined;
  return to.replace(/\/+$/, '') + path.slice(f.length);
}

/** The option the app adds to an edit outside the agent's folder when the agent offers no "always": the app remembers it. */
export { ALLOW_FOLDER } from './acp-approvals';

/** The files a tool would change (its diffs and locations). */
function editPaths(tool: AcpTool): string[] {
  return [...arr(tool.content).map(rec).filter((c) => c.type === 'diff').map((c) => str(c.path)), ...arr(tool.locations).map((l) => str(rec(l).path))].filter(Boolean);
}

/** The deepest folder holding all of `folders`. */
function commonFolder(folders: string[]): string {
  let common = folders[0];
  while (!folders.every((f) => f === common || f.startsWith(`${common.replace(/\/+$/, '')}/`))) common = dirname(common);
  return common;
}

function inside(path: string, cwd: string): boolean {
  const abs = isAbsolute(path) ? path : resolve(cwd, path);
  const rel = relative(cwd, abs);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

export class AcpAdapter implements ProviderAdapter {
  readonly provider: AgentProvider;
  readonly remote = true;
  /** Models seen in sessions (per machine; '' = this computer): ACP lists them per session, not per CLI. */
  readonly models = new Map<string, ModelOption[]>();
  /** The CLI's version per machine ('' = this computer), as last checked: what its configuration may say depends on it. */
  readonly versions = new Map<string, string | undefined>();
  /** Account limits, for a CLI that prints them (registry `limits`); shared by its sessions. */
  readonly limits = new AcpLimitsReader((host) => this.runLimits(host));

  constructor(
    readonly spec: AcpAgentSpec,
    readonly opts: AcpAdapterOptions = {},
  ) {
    this.provider = spec.id as AgentProvider;
  }

  /** The command line set from outside (tests), if any. */
  private override(): string[] | undefined {
    if (this.opts.command) return this.opts.command;
    const env = process.env[acpCommandEnv(this.spec.id)];
    if (!env) return undefined;
    try {
      const argv = JSON.parse(env);
      if (Array.isArray(argv) && argv.length && argv.every((a) => typeof a === 'string')) return argv;
    } catch {
      /* not JSON */
    }
    return env.split(/\s+/).filter(Boolean);
  }

  /**
   * The CLI itself, for its other commands (status, limits, login). On a host: its name, found on the
   * PATH set by remotePath (as installed there). Here: a test's command line without the ACP server's
   * arguments it ends with, else the executable; null when not installed.
   */
  cliArgv(host?: string): string[] | null {
    if (host) return [this.spec.command];
    const override = this.override();
    if (override) {
      const n = this.spec.args.length;
      const tail = override.slice(-n);
      return n && override.length > n && tail.every((a, i) => a === this.spec.args[i]) ? override.slice(0, -n) : override;
    }
    const exe = this.executable();
    return exe ? [exe] : null;
  }

  /** The executable on this computer: PATH (incl. the usual install folders), then the installer's own folder. */
  executable(command = this.spec.command): string | null {
    for (const dir of this.spec.dirs) {
      const candidate = join(homedir(), dir, command);
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        /* keep looking */
      }
    }
    return findExecutable(command);
  }

  runner(host: string): RemoteRunner {
    return this.opts.runner ? this.opts.runner(host) : sshRunner(host);
  }

  private physical = new Map<string, Promise<string>>();
  /**
   * The folder with symlinks resolved. Agents such as Antigravity take their workspace root from the
   * session's cwd (and $PWD); through a symlinked folder every edit's real path then looks outside
   * the workspace, so Auto and Accept-edits still ask. On a host worked out once per folder; on any
   * failure the folder as given, and asked again next time (a dropped connection is not remembered).
   */
  physicalCwd(cwd: string, host?: string): Promise<string> {
    if (cwd === '~') return Promise.resolve(cwd);
    if (!host) {
      try {
        return Promise.resolve(realpathSync(cwd));
      } catch {
        return Promise.resolve(cwd);
      }
    }
    const key = `${host}\0${cwd}`;
    let found = this.physical.get(key);
    if (!found) {
      const forget = () => {
        this.physical.delete(key);
        return cwd;
      };
      found = this.runner(host)
        .run(`cd -P -- ${shq(cwd)} 2>/dev/null && pwd -P`, 20_000)
        .then((r) => realpathFrom(r) ?? forget(), forget);
      this.physical.set(key, found);
    }
    return found;
  }

  /** On a host: its login shell's PATH plus the installers' folders. */
  remotePath(): string {
    return `export PATH="${[...new Set(this.spec.dirs)].map((d) => `$HOME/${d}`).join(':')}:$PATH"`;
  }

  /** The registry's environment for the CLI, then `extra` (a session's: acp-native.ts), merged over the same variables' values in `base` (JSON ones key by key). */
  agentEnv(base: Record<string, string | undefined>, extra?: Record<string, string>): Record<string, string> {
    return mergeEnv(base, this.spec.env, extra);
  }

  spawn(cwd: string, host?: string, extraEnv?: Record<string, string>, extraArgs: string[] = []): AcpConnection {
    const override = this.override();
    if (host) {
      const argv = (override ?? [this.spec.command, ...this.spec.args, ...extraArgs]).map(shq).join(' ');
      // (The host's own value of a merged variable is not known here: ours, as given.)
      const env = Object.entries(this.agentEnv({}, extraEnv)).map(([k, v]) => `export ${k}=${shq(v)}; `).join('');
      // `cd -P`: a logical $PWD through a symlinked folder would make the agent's workspace root the link.
      const command = `${this.remotePath()}; ${env}cd -P ${cwd === '~' ? '' : `-- ${shq(cwd)}`} 2>/dev/null; exec ${argv}`;
      const proc = detachedSpawn(this.runner(host), command, { backoff: this.opts.backoff, giveUpMs: this.opts.giveUpMs, onLink: (s) => console.warn(`[ssh] ${host}: connection ${s}`) });
      return new AcpConnection(proc, this.spec.label, host);
    }
    const argv = override ?? (() => {
      const exe = this.executable();
      if (!exe) throw new Error(`${this.spec.label} CLI not found on PATH.`);
      return [exe, ...this.spec.args, ...extraArgs];
    })();
    const [exe, ...args] = argv;
    const base = childEnv();
    if (!override && this.spec.backend) {
      const backend = this.executable(this.spec.backend);
      if (!backend) throw new Error(`Install both ${this.spec.backend} and ${this.spec.command}.`);
      base.PI_ACP_PI_COMMAND = backend;
    }
    // $PWD set to the real folder too: some agents read it instead of the process's cwd.
    const real = (() => { try { return realpathSync(cwd); } catch { return cwd; } })();
    const proc = spawn(needsShell(exe) ? `"${exe}"` : exe, args, { cwd, env: { ...base, ...this.agentEnv(base, extraEnv), PWD: real }, stdio: 'pipe', detached: process.platform !== 'win32', shell: needsShell(exe) });
    return new AcpConnection(proc, this.spec.label);
  }

  private describe(available: boolean, version: string | undefined, detail: string, auth?: ProviderCapabilities['auth']): ProviderCapabilities {
    return {
      provider: this.provider,
      available,
      version,
      detail,
      // ACP has no sign-in status call: the CLI's own commands tell (acp-auth.ts); unknown, a prompt that needs a login fails with the hint (errorText).
      ...(auth ? { auth } : {}),
      createSession: available,
      resumeHistorical: available,
      // session/list + session/load ("Continue a session"); a CLI without session/list lists nothing.
      importHistory: available && !this.spec.resumeOnly,
      attachExternalRunning: false,
      readOnlyMonitor: false,
      structuredApprovals: !this.spec.standalone,
      // Forms the agent asks to fill in (ACP elicitation: OpenCode's question tool) become question cards.
      structuredQuestions: available && !this.spec.resumeOnly,
      // (Set by the workspace from forkSession/forkPoints.)
      fork: false,
      // A copy of the session (session/fork), else a new one given the conversation: both always possible.
      sideQuestions: available && !this.spec.standalone,
    };
  }

  async capabilities(): Promise<ProviderCapabilities> {
    const override = this.override();
    if (override) return this.describe(true, undefined, `${this.spec.label} (ACP) → ${override.join(' ')}`, await this.localAuth(this.cliArgv()!));
    const path = this.executable();
    const product = this.spec.backend ? this.executable(this.spec.backend) : path;
    if (this.spec.backend && !product) return this.describe(false, undefined, `Install both ${this.spec.backend} and ${this.spec.command}.`);
    const version = path && product ? (await run(product, ['--version'], { timeoutMs: 15_000 })).stdout.trim().split('\n')[0] || undefined : undefined;
    this.versions.set('', version);
    const auth = path ? await this.localAuth([path]) : undefined;
    return this.describe(!!path, version, path ? `${this.spec.command} ${this.spec.args.join(' ')} (ACP over stdio) → ${path}. Uses its own sign-in.` : `${this.spec.label} CLI not found on PATH.`, auth);
  }

  /** The sign-in state on this computer, with `argv` (the executable, or a test's command line). */
  private localAuth(argv: string[]): Promise<ProviderCapabilities['auth']> {
    const kind = this.spec.signIn?.status;
    if (!kind) return Promise.resolve(undefined);
    const [exe, ...pre] = argv;
    // Read afresh each time, as Claude Code's and Codex's status commands are: a recheck right after a sign-in sees it.
    return readAuth(kind, (args) => run(exe, [...pre, ...args], { timeoutMs: 20_000 })).catch(() => undefined);
  }

  async hostCapabilities(host: string): Promise<ProviderCapabilities> {
    const argv = this.cliArgv(host)!;
    const exe = argv.map(shq).join(' ');
    const product = this.spec.backend ? shq(this.spec.backend) : exe;
    const requireBackend = this.spec.backend ? `command -v ${product} >/dev/null || exit 127; ` : '';
    const kind = this.spec.signIn?.status;
    // One connection: the version, then the sign-in (acp-auth.ts), each output marked.
    const status = kind ? `; echo __AMW_VERSION_END__; ${authScript(kind, exe, shq)}` : '';
    const r = await this.runner(host).run(`${this.remotePath()}; command -v ${shq(argv[0])} >/dev/null || exit 127; ${requireBackend}${product} --version 2>/dev/null </dev/null | head -n 1${status}`, 45_000);
    if (r.code === 255) throw new Error(sshError(host, r.stderr));
    const found = r.code !== 127;
    const [head, rest = ''] = r.stdout.split('__AMW_VERSION_END__');
    const version = found ? head.trim() || undefined : undefined;
    this.versions.set(host, version);
    const auth = found && kind ? parseAuth(kind, splitAuthScript(rest.replace(/^\n/, ''))) : undefined;
    return this.describe(found, version, found ? `${this.spec.command} ${this.spec.args.join(' ')} over SSH on ${host}, with the sign-in there.` : `${this.spec.label} CLI not found on ${host} (in its login shell's PATH).`, auth);
  }

  /** The registry's limits command, on this computer or the host (acp-limits.ts parses it). */
  private async runLimits(host?: string): Promise<{ code: number | null; stdout: string }> {
    const args = this.spec.limits;
    if (!args?.length) return { code: 1, stdout: '' };
    if (host) {
      const argv = [...this.cliArgv(host)!, ...args].map(shq).join(' ');
      return this.runner(host).run(`${this.remotePath()}; ${argv} </dev/null`, 30_000);
    }
    const [exe, ...pre] = this.cliArgv() ?? [''];
    if (!exe) return { code: 1, stdout: '' };
    return run(exe, [...pre, ...args], { timeoutMs: 30_000 });
  }

  /** A folder for sessions that are not about the agent's folder (side questions without session/fork). */
  /** A research's tools for an agent of this CLI: here, or on its host through a tunnel back. */
  researchBridge(tools: WorkspaceTool[], host?: string, taskId?: string): Promise<McpBridge> {
    return host ? startRemoteBridge(host, tools, 'research', taskId) : startMcpBridge(tools, { name: 'research' });
  }

  scratchDir(host?: string): string {
    if (host) return '/tmp';
    const dir = join(tmpdir(), 'amw-acp-side');
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** A short-lived connection (initialized) for one job, closed afterwards. */
  private async oneOff<T>(cwd: string, host: string | undefined, job: (conn: AcpConnection, caps: Rec) => Promise<T>): Promise<T> {
    const conn = this.spawn(host ? cwd : existsSync(cwd) ? cwd : homedir(), host);
    try {
      const init = rec(await conn.rpc('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } }, clientInfo: CLIENT_INFO }));
      return await job(conn, rec(init.agentCapabilities));
    } finally {
      conn.kill();
    }
  }

  /** Saved sessions (ACP session/list): of one folder, or every folder. Sessions nothing was said in yet are left out. */
  async discoverSessions(filter: { cwd?: string; limit?: number; host?: string }): Promise<NativeSessionInfo[]> {
    if (this.spec.resumeOnly) return [];
    const limit = filter.limit ?? 100;
    // Sessions started in the real folder (symlinks resolved) and older ones under the folder as given.
    const real = filter.cwd ? await this.physicalCwd(filter.cwd, filter.host) : undefined;
    const folders = new Set([filter.cwd, real].filter(Boolean));
    return this.oneOff(filter.cwd ?? (filter.host ? '~' : homedir()), filter.host, async (conn, caps) => {
      if (!rec(caps.sessionCapabilities).list) return [];
      const out: NativeSessionInfo[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10 && out.length < limit; page++) {
        const r = rec(await conn.rpc('session/list', { ...(filter.cwd ? { cwd: filter.cwd } : {}), ...(cursor ? { cursor } : {}) }));
        const listed = [...arr(r.sessions).map(rec)];
        // The CLI may filter by the exact folder: ask for the real one too.
        if (real && real !== filter.cwd && page === 0) listed.push(...arr(rec(await conn.rpc('session/list', { cwd: real })).sessions).map(rec));
        const seen = new Set(out.map((o) => o.nativeSessionId));
        for (const x of listed) {
          const id = str(x.sessionId);
          const cwd = str(x.cwd);
          const title = str(x.title);
          if (!id || seen.has(id) || (filter.cwd && cwd && !folders.has(cwd)) || (this.spec.emptyTitle && this.spec.emptyTitle.test(title))) continue;
          seen.add(id);
          // Reported under the folder the app knows the project by.
          out.push({ provider: this.provider, nativeSessionId: id, cwd: (cwd && cwd === real ? filter.cwd : cwd) || filter.cwd || '', ...(filter.host ? { host: filter.host } : {}), title: title || id, ...(str(x.updatedAt) ? { updatedAt: str(x.updatedAt) } : {}) });
        }
        cursor = str(r.nextCursor) || undefined;
        if (!cursor) break;
      }
      return out.slice(0, limit);
    });
  }

  /** A saved conversation, read with session/load on a connection of its own (history events only). */
  async readHistory(nativeSessionId: string, cwd: string, host?: string): Promise<ProviderEvent[]> {
    return (await this.readSaved(nativeSessionId, cwd, host)).events;
  }

  private async readSaved(nativeSessionId: string, cwd: string, host?: string): Promise<{ events: ProviderEvent[]; said: SaidLine[]; prompts: Array<{ messageId?: string; text: string; index: number }> }> {
    if (this.spec.resumeOnly) throw new Error(`${this.spec.label} does not support readSaved.`);
    const events: ProviderEvent[] = [];
    const session = new AcpSession(this, { cwd, host, title: '', resumeNativeSessionId: nativeSessionId }, (e) => events.push(e), true);
    try {
      await session.start();
    } finally {
      await session.close();
    }
    return { events: events.filter((e) => e.type === 'transcriptItem'), said: session.said, prompts: session.prompts };
  }

  /**
   * Where a saved conversation can be forked: before each of the user's prompts. OpenCode 2.x by
   * message (its own fork API); a CLI without session/fork by copying the conversation up to there.
   */
  async forkPoints(nativeSessionId: string, cwd: string, host?: string): Promise<ForkPoint[]> {
    const saved = await this.readSaved(nativeSessionId, cwd, host);
    // (On a host the copy as text: the CLI's own fork-before command is run here.)
    const native = !host && this.spec.forkBefore && (await this.forkApiWorks());
    const points: ForkPoint[] = [];
    for (const p of saved.prompts.slice(1)) {
      if (native && p.messageId) points.push({ upToMessageId: `before:${p.messageId}`, prompt: p.text });
      else if (!native) points.push({ upToMessageId: `said:${p.index}`, prompt: p.text });
    }
    return points;
  }

  async deleteSession(nativeSessionId: string, cwd: string, host?: string): Promise<void> {
    const how = this.spec.deleteSession;
    if (!how || !SAFE_ID.test(nativeSessionId)) throw new Error(`${this.spec.label} conversations cannot be deleted from here.`);
    if ('script' in how) {
      const r = host
        ? await sshRun(host, `python3 - ${shq(nativeSessionId)} <<'AMW_PY'\n${how.script}\nAMW_PY`, 60_000)
        : await run('python3', ['-c', how.script, nativeSessionId], { timeoutMs: 60_000 });
      if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').pop() || `${this.spec.label}: could not delete the conversation`);
      return;
    }
    const args = how.command(nativeSessionId);
    if (host) {
      const r = await sshRun(host, `cd ${shq(cwd)} 2>/dev/null; ${shq(this.spec.command)} ${args.map(shq).join(' ')}`, 60_000);
      if (r.code !== 0 && !GONE.test(r.stdout + r.stderr)) throw new Error(r.stderr.trim() || `${this.spec.label} exited with ${r.code} on ${host}`);
      return;
    }
    const exe = this.executable();
    if (!exe) throw new Error(`${this.spec.label} is not installed here.`);
    const r = await run(exe, args, { timeoutMs: 60_000, cwd: existsSync(cwd) ? cwd : undefined });
    // Already gone is deleted.
    if (r.code !== 0 && !GONE.test(r.stdout + r.stderr)) throw new Error(r.stderr.trim() || `${this.spec.label} exited with ${r.code}`);
  }

  private forkApi?: Promise<boolean>;
  /** The CLI has the fork-before command (OpenCode 2.x; not 1.x). */
  private forkApiWorks(): Promise<boolean> {
    const exe = this.executable();
    if (!this.spec.forkBefore || !exe || this.override()) return Promise.resolve(false);
    return (this.forkApi ??= run(exe, [this.spec.forkBefore('x', 'y')[0], '--help'], { timeoutMs: 15_000 }).then((r) => r.code === 0));
  }

  /**
   * A copy of a saved conversation as a new session. Whole: ACP session/fork where offered. Before a
   * prompt: OpenCode's own fork command. Otherwise (Antigravity) a new session in `targetCwd` given the
   * conversation as text in its first prompt (the agent acknowledges it; a replay shows the copied
   * conversation, not that prompt). Such a copy carries what was said and the tools' titles, not their output.
   */
  async forkSession(nativeSessionId: string, opts: ForkSessionOpts): Promise<string> {
    if (this.spec.resumeOnly || this.spec.standalone) throw new Error(`${this.spec.label} does not support forkSession.`);
    const target = opts.targetCwd ?? opts.cwd;
    const up = opts.upToMessageId;
    // OpenCode keeps a session to its folder (loading or forking it elsewhere is refused): a fork into
    // another folder (its own worktree) is the copy as text, from the same point.
    const elsewhere = resolve(target) !== resolve(opts.cwd);
    if (up?.startsWith('before:') && !elsewhere) {
      const exe = this.executable();
      if (!exe || !this.spec.forkBefore) throw new Error(`${this.spec.label} cannot fork from an earlier point.`);
      const r = await run(exe, this.spec.forkBefore(nativeSessionId, up.slice('before:'.length)), { timeoutMs: 60_000, cwd: existsSync(opts.cwd) ? opts.cwd : undefined });
      let id = '';
      try {
        id = str(rec(rec(JSON.parse(r.stdout)).data).id);
      } catch {
        /* below */
      }
      if (!id) throw new Error(`${this.spec.label} did not fork the conversation${r.stderr.trim() ? `: ${r.stderr.trim().split('\n')[0].slice(0, 200)}` : '.'}`);
      return id;
    }
    const whole = !up;
    const viaFork = whole && !elsewhere && (await this.oneOff(target, undefined, async (conn, caps) => {
      if (!rec(caps.sessionCapabilities).fork) return '';
      return str(rec(await conn.rpc('session/fork', { sessionId: nativeSessionId, cwd: target, mcpServers: [] }, 120_000)).sessionId);
    }));
    if (viaFork) return viaFork;
    const saved = await this.readSaved(nativeSessionId, opts.cwd);
    const before = up?.startsWith('before:') ? saved.prompts.find((p) => p.messageId === up.slice('before:'.length)) : undefined;
    const cut = up?.startsWith('said:') ? Number(up.slice('said:'.length)) : before ? before.index : saved.said.length;
    const lines = saved.said.slice(0, cut);
    if (!lines.length) throw new Error(`There is nothing to fork in that ${this.spec.label} conversation yet.`);
    return this.oneOff(target, undefined, async (conn) => {
      const id = str(rec(await conn.rpc('session/new', { cwd: target, mcpServers: [] }, 180_000)).sessionId);
      if (!id) throw new Error(`${this.spec.label} did not return a session id.`);
      const r = rec(await conn.rpc('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: conversationCopy(lines, COPY_NOTE) }] }, 300_000));
      if (str(r.stopReason) === 'refusal') throw new Error(`${this.spec.label} refused the copied conversation.`);
      return id;
    });
  }

  /** The models a session of this CLI offered on that machine (ACP lists them per session). */
  async listModels(host?: string): Promise<ModelOption[]> {
    const list = this.models.get(host ?? '');
    if (!list) throw new Error(`${this.spec.label} lists its models once the agent has started.`);
    return list;
  }

  createSession(args: StartArgs, onEvent: (event: ProviderEvent) => void): ProviderSession {
    return new AcpSession(this, args, onEvent);
  }
}

interface PendingPermission {
  rpcId: string | number;
  options: Array<{ optionId: string; name: string; kind: string }>;
  toolCallId?: string;
  /** The shell command being requested (if execute), so native `allow_always` also teaches session program rules. */
  command?: string;
  /** The folder its "allow this folder" option allows for the rest of the session. */
  folder?: string;
  /** A form (elicitation/create): its fields, answered by name. */
  form?: FormField[];
}

/**
 * A form an agent asks the user to fill in (ACP elicitation, MCP-style requested schema: OpenCode's
 * question tool) as the app's questions: choices for enums and booleans, free text otherwise.
 */
interface FormField {
  name: string;
  type: string;
  multi?: boolean;
  /** The offered values, and the field for an answer of one's own instead (OpenCode: `<name>_custom`, Antigravity: `<name>_other` / `Other`). */
  values?: string[];
  other?: string;
  /** True when the schema marks this field as optional (not listed in `required`). */
  optional?: boolean;
  /** Option labels (what the question card answers with) to the values. */
  labels?: Record<string, string>;
}

const OTHER_DESC_RE = /^(?:optional\s+)?(?:free-form|custom)\s+answer\s+(?:to|for):\s*(.+)$/i;
const OTHER_TITLE_RE = /^(?:other|custom)$/i;
const OTHER_HINT_RE = /\b(?:other|custom|free-form|own answer)\b/i;

function isPlainStringProp(raw: unknown): boolean {
  const p = rec(raw);
  const type = str(p.type) || 'string';
  return type === 'string' && !arr(p.enum).length && !arr(p.oneOf).length && !arr(p.anyOf).length;
}

function propChoices(p: Rec): { type: string; multi: boolean; choices: string[]; titles: Rec[] } {
  const type = str(p.type) || 'string';
  const items = rec(p.items);
  const multi = type === 'array';
  const choices = arr(multi ? (items.enum ?? arr(items.anyOf).map((o) => rec(o).const)) : (p.enum ?? arr(p.oneOf).map((o) => rec(o).const))).filter((v) => typeof v === 'string') as string[];
  const titles = arr(multi ? items.anyOf : p.oneOf).map(rec);
  return { type, multi, choices, titles };
}

export function formQuestions(schema: Rec): { questions: AttentionQuestion[]; fields: FormField[] } {
  const props = rec(schema.properties);
  const entries = Object.entries(props);
  const required = Array.isArray(schema.required) ? new Set(schema.required.filter((x): x is string => typeof x === 'string')) : undefined;

  // Match companion free-form "Other" fields (OpenCode `<name>_custom`, Antigravity `<name>_other`
  // or `title: "Other"` / `Optional free-form answer to: <question>`) to their choice question.
  const foldedOther = new Map<string, string>();
  const consumed = new Set<string>();
  const claim = (parent: string, cand: string) => {
    foldedOther.set(parent, cand);
    consumed.add(cand);
  };
  for (let i = 0; i < entries.length; i++) {
    const [name, raw] = entries[i];
    if (consumed.has(name)) continue;
    const p = rec(raw);
    const { type, choices } = propChoices(p);
    if (type === 'boolean' || !choices.length) continue;

    // 1. Naming-convention suffix on the same base name.
    const suffixMatch = [`${name}_custom`, `${name}_other`, `${name}Custom`, `${name}Other`].find((k) => k in props && !consumed.has(k) && isPlainStringProp(props[k]));
    if (suffixMatch) {
      claim(name, suffixMatch);
      continue;
    }

    // 2. Description explicitly referencing this question ("Optional free-form answer to: <question>").
    const targets = new Set([str(p.description).trim().toLowerCase(), str(p.title).trim().toLowerCase()].filter(Boolean));
    const descMatch = entries.find(([candName, candRaw]) => {
      if (candName === name || consumed.has(candName) || !isPlainStringProp(candRaw)) return false;
      const m = OTHER_DESC_RE.exec(str(rec(candRaw).description).trim());
      return !!m && targets.has(m[1].trim().toLowerCase());
    });
    if (descMatch) {
      claim(name, descMatch[0]);
      continue;
    }

    // 3. Adjacent optional plain-string field titled "Other" / "Custom".
    const next = entries[i + 1];
    if (next && !consumed.has(next[0]) && isPlainStringProp(next[1]) && (!required || !required.has(next[0]))) {
      const np = rec(next[1]);
      const ndesc = str(np.description).trim();
      if (OTHER_TITLE_RE.test(str(np.title).trim()) && (!ndesc || OTHER_HINT_RE.test(ndesc))) {
        claim(name, next[0]);
      }
    }
  }

  const questions: AttentionQuestion[] = [];
  const fields: FormField[] = [];
  for (const [name, raw] of entries) {
    if (consumed.has(name)) continue; // folded into its question
    const p = rec(raw);
    const { type, multi, choices, titles } = propChoices(p);
    const label = (v: string) => str(titles.find((t) => t.const === v)?.title) || v;
    const options = type === 'boolean' ? [{ id: 'true', label: 'Yes' }, { id: 'false', label: 'No' }] : choices.map((v) => ({ id: v, label: label(v) }));
    const other = foldedOther.get(name);
    const optional = required ? !required.has(name) : false;
    const allowOther = !options.length || !!other;
    questions.push({
      id: name,
      question: str(p.description) || str(p.title) || name,
      header: str(p.title) || undefined,
      options,
      multiSelect: multi || undefined,
      allowOther,
      ...(optional ? { optional: true } : {}),
    });
    const labels = Object.fromEntries(options.filter((o) => o.label !== o.id).map((o) => [o.label, o.id]));
    fields.push({
      name,
      type,
      multi,
      ...(choices.length ? { values: choices } : {}),
      ...(other ? { other } : {}),
      ...(optional ? { optional: true } : {}),
      ...(Object.keys(labels).length && type !== 'boolean' ? { labels } : {}),
    });
  }
  return { questions, fields };
}

/** Formats user answers back into the ACP `elicitation/create` `content` object. */
export function formAnswers(form: FormField[], answers: Record<string, string>): Rec {
  const content: Rec = {};
  for (const f of form) {
    const given = answers[f.name];
    if (given === undefined || (f.optional && !given.trim())) continue;
    if (f.multi) {
      const whole = f.labels?.[given] ?? given;
      if (f.values?.includes(whole)) {
        content[f.name] = [whole];
        continue;
      }
      const parts = given.split(/\s*,\s*/).map((x) => f.labels?.[x] ?? x).filter(Boolean);
      if (f.other && f.values) {
        const picked = parts.filter((x) => f.values!.includes(x));
        const custom = parts.filter((x) => !f.values!.includes(x));
        if (picked.length) content[f.name] = picked;
        if (custom.length) content[f.other] = custom.join(', ');
      } else {
        content[f.name] = parts;
      }
      continue;
    }
    const v = f.labels?.[given] ?? given;
    if (f.other && f.values && !f.values.includes(v)) content[f.other] = v;
    else content[f.name] = f.type === 'boolean' ? /^(true|yes)$/i.test(v) : f.type === 'number' || f.type === 'integer' ? Number(v) : v;
  }
  return content;
}

class AcpSession implements ProviderSession {
  /** The session's folder as the agent sees it: symlinks resolved (paths it reports are relative to this). */
  private realCwd?: string;
  private get workdir(): string {
    return this.realCwd ?? this.args.cwd;
  }
  /** A path under the folder as given, under the real folder instead (a link: where it points). */
  private realPath(path: string): string {
    return swapRoot(path, this.args.cwd, this.workdir) ?? path;
  }
  /** Whether a path may not be written: matched against the globs by both the real folder and the folder as given. */
  private denied(path: string, globs: string[]): boolean {
    const real = this.workdir;
    const abs = path.startsWith('/') || path.startsWith('~') ? path : `${real.replace(/\/+$/, '')}/${path}`;
    return [abs, swapRoot(abs, real, this.args.cwd), swapRoot(abs, this.args.cwd, real)].some((p) => p !== undefined && deniedPath(p, globs, real));
  }
  readonly provider: AgentProvider;
  private conn?: AcpConnection;
  private sessionId?: string;
  private agentCaps: Rec = {};
  private closed = false;
  private working = false;
  private interruptRequested = false;
  private replaying = false;
  private queue: Array<{ id: string; blocks: Rec[] }> = [];
  private idleWaiters: Array<() => void> = [];
  private lastAgentText = '';
  /** The app's instructions, still to go with the next prompt (an agent without ACP system prompts). */
  private instructionsDue?: string;
  /** The slash commands the ACP agent last reported via `available_commands_update`. */
  private commands: SlashCommand[] = [];
  private seg?: { role: 'assistant' | 'thought' | 'user'; id: string; text: string; messageId?: string; images?: HistoryImage[] };
  private tools = new Map<string, AcpTool>();
  private declined = new Set<string>();
  private requests = new Map<string, PendingPermission>();
  /** Programs whose commands the user let it run for this session (ALLOW_PROGRAM). */
  private allowedPrograms = new Set<string>();
  /** Folders outside its own the user let it edit for this session (ALLOW_FOLDER). */
  private allowedFolders = new Set<string>();
  private model?: { kind: 'config'; configId: string; current: string; list: ModelOption[] } | { kind: 'legacy'; current: string; list: ModelOption[] };
  /** The model the session started on, before any pick: what "the CLI's default" means here. */
  private defaultModel?: string;
  private effort?: { configId: string; current: string; values: string[]; labels?: Record<string, string> };
  private defaultEffort?: string;
  private permModes?: Partial<Record<PermissionMode, string>>;
  /** Main agent: the bridge serving its workspace tools. */
  private bridge?: McpBridge;
  /** A research's agent: its research tools (served here, on its host through a tunnel). */
  private toolBridge?: McpBridge;
  private lastCost?: number;
  /** The account's plan, as the CLI named it at the start (Antigravity's tier). */
  private plan?: string;
  /** The conversation as said (user, agent and tool lines): what a copy of it carries (side questions, forks without session/fork). */
  readonly said: SaidLine[] = [];
  /** The user's prompts in a replay (with the CLI's message id, if it gives one), and where each starts in `said`. */
  readonly prompts: Array<{ messageId?: string; text: string; index: number }> = [];
  /** Side-question sessions open on this connection, by session id. */
  private sides = new Map<string, { text: string; done?: (error?: Error) => void }>();
  /** In a replay: the agent's "ok" after a conversation copy is not shown. */
  private skipAck = false;
  /** Its sub-agents (helper tool calls, OpenCode's child sessions). */
  private subtasks = new AcpSubtasks();
  /** Tails Antigravity sub-agents' JSONL transcripts for live steps and reports. */
  private agySubagents: AntigravitySubagentWatcher;
  /** The CLI retried a model request in this turn (OpenCode's opencode/retry). */
  private retried = false;
  /** The turn under way is one the agent started by itself (OpenCode, when a background sub-agent reports back): no prompt answers it. */
  private background = false;
  private quietTimer?: NodeJS.Timeout;
  private watch?: NodeJS.Timeout;
  private lastUpdateAt = 0;
  private stallSaid = false;
  /** When a turn last ended by being stopped. */
  private stoppedAt = 0;

  constructor(
    private adapter: AcpAdapter,
    private args: StartArgs,
    private emit: (event: ProviderEvent) => void,
    /** Only the saved conversation, read (session/load) and nothing else. */
    private historyOnly = false,
  ) {
    this.provider = adapter.provider;
    this.agySubagents = new AntigravitySubagentWatcher({
      host: args.host,
      runner: args.host ? () => adapter.runner(args.host!) : undefined,
      cwd: () => this.workdir,
      parentSessionId: () => this.sessionId,
      onEvent: (id, ev) => {
        if (this.closed || this.historyOnly) return;
        this.lastUpdateAt = Date.now();
        this.stallSaid = false;
        const events =
          ev.kind === 'step'
            ? this.subtasks.step(id, ev.text)
            : ev.kind === 'report'
              ? this.subtasks.report(id, ev.text)
              : this.subtasks.finish(id, ev.kind === 'done' ? 'done' : 'failed', ev.text);
        for (const e of events) this.emit(e);
      },
    });
  }

  private get label(): string {
    return this.adapter.spec.label;
  }

  nativeSessionId(): string | undefined {
    return this.sessionId;
  }

  /** A failed request as the user should read it: a missing login says how to sign in, a used-up quota says so. */
  private errorText(error: unknown): string {
    const e = error as RpcError;
    if (e.code === AUTH_REQUIRED || /auth(entication)? required|not (logged|signed) in|unauthori[sz]ed/i.test(e.message ?? ''))
      return this.args.host
        ? `${this.label} on ${this.args.host} is not signed in. Sign in from Settings › Remote machines (or run ${this.adapter.spec.login} there), then try again.`
        : `${this.label} is not signed in. Sign in from Settings › Coding agents (or run ${this.adapter.spec.login} in a terminal), then try again.`;
    if (QUOTA.test(e.message ?? '')) return `${this.label} is out of quota for this model (${(e.message ?? '').slice(0, 300)}). Switch to another model, or wait until the limit resets.`;
    return e.message || String(error);
  }

  async start(): Promise<void> {
    // The workspace skills, through the CLI's own configuration (acp-native.ts).
    if (this.adapter.spec.standalone && (this.args.tools?.length || this.args.noEdits || this.args.extraTools?.some((t) => t.name.startsWith('research_'))))
      throw new Error(`${this.label} cannot run as a coordinator or team agent.`);
    const native = acpNative(this.adapter.spec, this.args.skills, this.adapter.versions.get(this.args.host ?? ''));
    // Antigravity (`agy acp --add-dir`) needs worktree shared `.git` dirs in its terminal sandbox so local git works without BypassSandbox.
    const addDirs =
      this.adapter.spec.id === 'antigravity' && this.args.sandboxDirs?.length
        ? (await Promise.all(this.args.sandboxDirs.map((d) => this.adapter.physicalCwd(d, this.args.host)))).flatMap((d) => ['--add-dir', d])
        : [];
    const conn = this.adapter.spawn(this.args.cwd, this.args.host, native.env, addDirs);
    this.conn = conn;
    conn.onNotification = (method, p) => {
      if (method === 'session/update') this.update(p);
      else if (method === 'opencode/session/child_update') this.childUpdate(p);
    };
    conn.onRequest = (id, method, p) => this.request(id, method, p);
    conn.onExit = (reason) => this.exited(reason);
    try {
      const init = rec(
        await conn.rpc('initialize', {
          protocolVersion: PROTOCOL_VERSION,
          // No file system, terminal or terminal-login: the agent uses its own tools and its own sign-in.
          // OpenCode: its sub-agents' sessions too (shown as sub-agents).
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} }, _meta: { [CHILD_UPDATES]: true } },
          clientInfo: CLIENT_INFO,
        }),
      );
      this.agentCaps = rec(init.agentCapabilities);
      const sessionCaps = rec(this.agentCaps.sessionCapabilities);
      // Main agent: the workspace tools, as an MCP server this app serves (acp-mcp.ts), and where to find them.
      if (this.args.tools?.length && !this.args.host) this.bridge = await startMcpBridge(this.args.tools);
      // A research's agent: its research tools, the same way (on its host, through a tunnel back here).
      // Any agent: its monitor tools too. Those alone are not worth failing to start over: without the bridge it goes on.
      const own = this.adapter.spec.standalone ? [] : this.args.extraTools ?? [];
      if (own.length && !this.bridge) {
        const essential = own.some((t) => t.name.startsWith('research_'));
        try {
          this.toolBridge = this.args.researchMcp ? hostToolServer(own, this.args.researchMcp) : await this.adapter.researchBridge(own, this.args.host, this.args.taskId);
          if (this.adapter.spec.id === 'dsh' && this.args.host && this.toolBridge.server.command === 'python3') {
            // DSH rejects relative stdio executable names, even when they are on PATH.
            const python = await this.adapter.runner(this.args.host).run('command -v python3', 15_000);
            const path = python.stdout.trim();
            if (python.code || !path.startsWith('/') || path.includes('\n')) throw new Error('DSH needs an absolute python3 path on the host.');
            this.toolBridge.server.command = path;
          }
        } catch (error) {
          this.toolBridge?.close();
          this.toolBridge = undefined;
          if (essential) throw error;
        }
      }
      const instructions = [this.args.developerInstructions?.trim(), this.bridge ? MCP_TOOLS_NOTE : '', this.toolBridge ? toolsNote(own.map((t) => t.name)) : '', native.instructions].filter(Boolean).join('\n\n') || undefined;
      // System prompts: ACP's own field, or Antigravity's `_meta.antigravity.systemPrompt.append`; else with the first prompt.
      const agyAppend = rec(rec(rec(this.agentCaps._meta).antigravity).systemPrompt).append === true;
      const systemPrompt = !instructions
        ? {}
        : sessionCaps.systemPrompt
          ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: instructions }] } }
          : agyAppend
            ? { _meta: { antigravity: { systemPrompt: { append: instructions } } } }
            : {};
      // Symlinks resolved here too, as the agent sees its folder. Include sandboxDirs (e.g. worktree `.git`) for CLI sandbox access.
      const extra = await Promise.all([...native.additionalDirectories, ...(this.args.additionalDirectories ?? []), ...(this.args.sandboxDirs ?? [])].map((d) => this.adapter.physicalCwd(d, this.args.host)));
      const dirs = sessionCaps.additionalDirectories && extra.length ? { additionalDirectories: [...new Set(extra)] } : {};
      const cwd = await this.adapter.physicalCwd(this.args.cwd, this.args.host);
      this.realCwd = cwd;
      const base = { cwd, mcpServers: [this.bridge?.server, this.toolBridge?.server].filter((x): x is NonNullable<typeof x> => !!x), ...systemPrompt, ...dirs };
      const resumeId = this.args.resumeNativeSessionId;
      let result: Rec | undefined;
      let resumed = false;
      if (resumeId && (this.agentCaps.loadSession === true || sessionCaps.resume)) {
        this.sessionId = resumeId;
        try {
          // A conversation saved under the folder as given (before folders were resolved): retried with it.
          const reopen = async (method: 'session/load' | 'session/resume') => {
            const wait = this.adapter.opts.openMs ?? 180_000;
            try {
              return rec(await conn.rpc(method, { ...base, sessionId: resumeId }, wait));
            } catch (error) {
              // Only when the agent answered (not found): a timeout or a lost connection is not retried.
              if (!(error instanceof RpcError) || cwd === this.args.cwd || conn.closed) throw error;
              return rec(await conn.rpc(method, { ...base, cwd: this.args.cwd, sessionId: resumeId }, wait));
            }
          };
          if (this.agentCaps.loadSession === true) {
            // The agent replays the conversation as session/update notifications before it answers.
            this.replaying = true;
            result = await reopen('session/load');
            this.endReplay();
          } else result = await reopen('session/resume');
          resumed = true;
        } catch (error) {
          this.replaying = false;
          if (conn.closed) throw error;
          // Gone on the agent's side: a new conversation, said so.
          this.sessionId = undefined;
          this.emit({ type: 'transcriptItem', itemId: `sys-${randomUUID()}`, role: 'system', text: `Could not reopen the earlier ${this.label} conversation (${this.errorText(error)}); started a new one.` });
        }
      } else if (resumeId)
        this.emit({ type: 'transcriptItem', itemId: `sys-${randomUUID()}`, role: 'system', text: `${this.label} cannot reopen earlier conversations; started a new one.` });
      if (this.historyOnly) {
        if (!resumed) throw new Error(`${this.label} could not read that conversation.`);
        return;
      }
      if (!resumed) {
        result = rec(await conn.rpc('session/new', base, 180_000));
        this.sessionId = str(result.sessionId);
        if (!this.sessionId) throw new Error(`${this.label} did not return a session id.`);
      }
      if (!resumeId || (resumed && this.sessionId === resumeId)) {
        for (const program of this.args.allowPrograms ?? []) this.allowedPrograms.add(program);
        for (const folder of this.args.allowFolders ?? []) this.allowedFolders.add(folder);
      }
      // Without ACP system prompts: with the first prompt (again after a resume, as they may have changed).
      if (instructions && !sessionCaps.systemPrompt && !agyAppend) this.instructionsDue = instructions;
      this.readModes(result ?? {});
      this.readModels(result ?? {}, true);
      await this.applyPermissionMode().catch(() => undefined);
      if (this.args.model && this.model && this.args.model !== this.model.current) await this.setModel(this.args.model).catch((e: Error) => this.emit({ type: 'progress', text: `Model not changed: ${e.message}` }));
      if (this.args.effort && this.effort && this.args.effort !== this.effort.current) await this.setEffort(this.args.effort).catch(() => undefined);
      this.plan = planOf(result ?? {});
      this.emit({ type: 'sessionStarted', nativeSessionId: this.sessionId!, resumed });
      this.refreshLimits();
    } catch (error) {
      conn.kill();
      this.bridge?.close();
      this.toolBridge?.close();
      throw new Error(this.errorText(error));
    }
  }

  private exited(reason: string): void {
    if (this.consent) this.emit({ type: 'requestResolved', requestId: this.consent.id, reason: 'disconnected' });
    this.consent = undefined;
    this.standaloneAllowed = false;
    for (const id of this.requests.keys()) this.emit({ type: 'requestResolved', requestId: id, reason: 'disconnected' });
    this.requests.clear();
    this.working = false;
    this.background = false;
    this.stopTimers();
    this.agySubagents.close();
    this.bridge?.close();
    this.bridge = undefined;
    this.toolBridge?.close();
    this.toolBridge = undefined;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
    if (this.closed || reason === 'stopped') return;
    // The connection to its host (not the agent) went: the workspace reconnects by itself.
    if (this.args.host && /ssh|connection/i.test(reason)) this.emit({ type: 'sessionFailed', error: reason });
    else this.emit({ type: 'sessionDisconnected', reason });
  }

  // ---------------------------------------------------------------- modes and models

  private readModes(result: Rec): void {
    const modes = rec(result.modes);
    const list = arr(modes.availableModes).map(rec).map((m) => ({ id: str(m.id), name: str(m.name) })).filter((m) => m.id);
    this.permModes = permissionModes(list);
  }

  /** The agent's own permission mode, when it has ones like the app's: then its policy decides, as Claude Code's and Codex's do. */
  private async applyPermissionMode(): Promise<void> {
    // The main agent asks for everything beyond its tools (and is refused): its policy never decides alone.
    const mode = this.permModes?.[this.bridge || this.args.noEdits ? 'ask' : (this.args.permissionMode ?? 'auto')];
    if (!mode || !this.conn || !this.sessionId) return;
    await this.conn.rpc('session/set_mode', { sessionId: this.sessionId, modeId: mode });
  }

  private readModels(result: Rec, atStart = false): void {
    const e = effortOf(result);
    if (e) {
      this.effort = e;
      if (atStart || this.defaultEffort === undefined || !e.values.includes(this.defaultEffort)) this.defaultEffort = e.current;
    } else if (Array.isArray(result.configOptions)) {
      this.effort = undefined;
      this.defaultEffort = undefined;
    }
    const m = modelsOf(result);
    if (!m) return;
    const before = this.model?.current;
    this.model = m;
    if (atStart && this.defaultModel === undefined) this.defaultModel = m.current;
    const eff = this.effort;
    const list = m.list.map((o) => ({
      ...o,
      isDefault: o.id === this.defaultModel,
      ...(eff
        ? {
            efforts: eff.values,
            ...(eff.labels ? { effortLabels: eff.labels } : {}),
            ...(this.defaultEffort ? { defaultEffort: this.defaultEffort } : {}),
          }
        : {}),
    }));
    this.adapter.models.set(this.args.host ?? '', list);
    if (m.current && m.current !== before) this.emit({ type: 'model', model: m.current });
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.args.permissionMode = mode;
    await this.applyPermissionMode();
  }

  /** At once (the next prompt runs on it); unset: the model the session started on. */
  async setModel(model: string | undefined): Promise<void> {
    this.args.model = model;
    if (!this.conn || this.conn.closed || !this.sessionId) return;
    if (!this.model) throw new Error(`${this.label} does not offer a model choice.`);
    const target = model ?? this.defaultModel;
    if (!target || target === this.model.current) return;
    if (this.model.kind === 'config') {
      const r = rec(await this.conn.rpc('session/set_config_option', { sessionId: this.sessionId, configId: this.model.configId, value: target }));
      if (Array.isArray(r.configOptions)) this.readModels(r);
      else this.setCurrentModel(target);
    } else {
      await this.conn.rpc('session/set_model', { sessionId: this.sessionId, modelId: target });
      this.setCurrentModel(target);
    }
  }

  async setEffort(effort: string | undefined): Promise<void> {
    this.args.effort = effort;
    if (!this.conn || this.conn.closed || !this.sessionId || !this.effort) return;
    const target = effort ?? this.defaultEffort;
    if (!target || target === this.effort.current) return;
    const r = rec(await this.conn.rpc('session/set_config_option', { sessionId: this.sessionId, configId: this.effort.configId, value: target }));
    if (Array.isArray(r.configOptions)) this.readModels(r);
    else this.effort = { ...this.effort, current: target };
  }

  private setCurrentModel(id: string): void {
    if (!this.model || this.model.current === id) return;
    this.model = { ...this.model, current: id };
    this.emit({ type: 'model', model: id });
  }

  // ---------------------------------------------------------------- turns

  private async promptBlocks(text: string, images: ImageInput[]): Promise<Rec[]> {
    const blocks: Rec[] = [];
    const acceptsImages = rec(this.agentCaps.promptCapabilities).image === true;
    let body = text;
    if (images.length && !acceptsImages) body = `${body}\n\n(${images.length} image${images.length === 1 ? '' : 's'} left out: ${this.label} does not accept images.)`;
    if (body.trim() || !images.length || !acceptsImages) blocks.push({ type: 'text', text: body });
    if (acceptsImages) for (const img of images) blocks.push({ type: 'image', mimeType: img.mediaType, data: (await readFile(img.path)).toString('base64') });
    // @-mentioned files (as the message box writes them) also go as resource links, every ACP agent's baseline: the agent knows which files are meant.
    if (!this.args.host) for (const path of mentionedFiles(text, this.workdir).map((p) => this.realPath(p))) blocks.push({ type: 'resource_link', uri: pathToFileURL(path).href, name: relative(this.workdir, path) || path });
    return blocks;
  }

  async send(text: string, opts?: { interrupt?: boolean; images?: ImageInput[]; steerId?: string }): Promise<Delivery> {
    if (!this.conn || this.conn.closed || !this.sessionId) throw new Error(`${this.label} session is not connected.`);
    const blocks = await this.promptBlocks(text, opts?.images ?? []);
    // A round the agent started by itself has no prompt to wait for: it ends here, and this one goes.
    if (this.working && this.background) this.finishTurn({ stopReason: 'end_turn' });
    if (this.working && opts?.interrupt) {
      await this.waitForIdle(() => this.cancel());
      const drained = this.queue.splice(0);
      for (const q of drained) this.emit({ type: 'steerConsumed', steerId: q.id });
      this.startTurn([...drained.flatMap((q) => q.blocks), ...blocks]);
      return 'interrupt';
    }
    if (this.working) {
      // ACP has no steering: kept, and sent as the next prompt the moment this turn ends.
      this.queue.push({ id: opts?.steerId ?? randomUUID(), blocks });
      return 'steer';
    }
    this.startTurn(blocks);
    return 'turn';
  }

  async cancelSteer(steerId: string): Promise<boolean> {
    const idx = this.queue.findIndex((q) => q.id === steerId);
    if (idx < 0) return false;
    this.queue.splice(idx, 1);
    return true;
  }

  // pi-acp does not expose ordinary tool calls for pre-execution review. Require explicit
  // permission before the first prompt, scoped to this live connection, never to a folder.
  private standaloneAllowed = false;
  private consent?: { id: string; blocks: Rec[] };

  private startTurn(blocks: Rec[]): void {
    const conn = this.conn;
    if (!conn || conn.closed || !this.sessionId) return;
    this.working = true;
    this.interruptRequested = false;
    this.lastAgentText = '';
    this.retried = false;
    this.emit({ type: 'turnStarted' });
    if (this.adapter.spec.standalone && !this.standaloneAllowed) {
      const id = 'pi-access-' + randomUUID();
      this.consent = { id, blocks };
      const zh = this.args.language === 'zh';
      this.emit({
        type: 'approvalRequested', requestId: id, highRisk: true,
        headline: zh ? '允许 Pi 在本次连接中自行执行命令和编辑文件？' : 'Allow Pi to run commands and edit files for this connection?',
        details: [this.args.host, this.workdir, zh ? 'Pi 不会逐项请求审批。重新连接后需要再次确认。' : 'Pi does not ask for each operation. Reconnecting requires approval again.'].filter(Boolean).join(' · '),
        options: [
          { id: 'allow-pi-connection', label: zh ? '允许本次连接' : 'Allow this connection', kind: 'allow_always' },
          { id: 'deny', label: zh ? '拒绝' : 'Deny', kind: 'reject_once' },
        ],
      });
      return;
    }
    this.submitPrompt(blocks);
  }

  private submitPrompt(blocks: Rec[]): void {
    const conn = this.conn;
    if (!conn || conn.closed || !this.sessionId) return this.finishTurn(undefined, new Error(`${this.label} disconnected.`));
    this.startWatch();
    const said = blocks.filter((b) => b.type === 'text').map((b) => str(b.text)).join('\n').trim();
    if (said) this.said.push({ role: 'user', text: said });
    // A slash command must be the whole prompt for the agent to run it; first-prompt instructions wait.
    const slash = blocks.length === 1 && blocks[0].type === 'text' && isSlashCommand(str(blocks[0].text), this.commands);
    const due = slash ? undefined : this.instructionsDue;
    const prompt = due ? [{ type: 'text', text: `<system-reminder>\n${due}\n</system-reminder>` }, ...blocks] : blocks;
    if (due) this.instructionsDue = undefined;
    conn.rpc('session/prompt', { sessionId: this.sessionId, prompt }, 0).then(
      (r) => this.finishTurn(rec(r)),
      (error: unknown) => this.finishTurn(undefined, error),
    );
  }

  /**
   * The agent speaks or acts with no prompt under way (OpenCode, after a background sub-agent reports
   * back): a turn of its own, ended by a quiet spell since no answer marks its end.
   */
  private beginBackground(): void {
    if (this.working || this.closed || this.historyOnly || !this.sessionId) return;
    this.working = true;
    this.background = true;
    this.interruptRequested = false;
    this.lastAgentText = '';
    this.retried = false;
    this.emit({ type: 'turnStarted' });
    this.startWatch();
    this.armQuiet();
  }

  /**
   * An update by which the agent acts on its own: it speaks or thinks, plans, or starts a tool. Not
   * the endings of tool calls a stopped turn leaves behind, nor what still trickles in right after a stop.
   */
  private startsRound(kind: string, u: Rec): boolean {
    if (!ACTIVE.has(kind)) return false;
    if (this.stoppedAt && Date.now() - this.stoppedAt < 3000) return false;
    if (kind === 'tool_call_update') return !this.tools.has(str(u.toolCallId)) || u.status === 'pending' || u.status === 'in_progress';
    return true;
  }

  /** Something of its own is still under way: a request to the user, or a tool call not finished. */
  private busy(): boolean {
    return this.requests.size > 0 || [...this.tools.values()].some((t) => t.status === 'pending' || t.status === 'in_progress');
  }

  private armQuiet(): void {
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      if (!this.background || !this.working) return;
      if (this.busy()) return this.armQuiet();
      this.finishTurn({ stopReason: 'end_turn' });
    }, this.adapter.opts.idleMs ?? 15_000);
  }

  /** While a turn runs: a long silence (no update, nothing of its own under way) is said, with the quota when it is used up. */
  private startWatch(): void {
    this.lastUpdateAt = Date.now();
    this.stallSaid = false;
    clearInterval(this.watch);
    const stall = this.adapter.opts.stallMs ?? 120_000;
    this.watch = setInterval(() => {
      if (!this.working || this.stallSaid || this.busy() || Date.now() - this.lastUpdateAt < stall) return;
      this.stallSaid = true;
      const mins = Math.max(1, Math.round((Date.now() - this.lastUpdateAt) / 60_000));
      this.emit({ type: 'progress', text: `No update from ${this.label} for ${mins} min; still waiting for it.` });
      if (this.adapter.spec.limits)
        void this.adapter.limits.read(this.args.host).then((l) => {
          if (!l || this.closed) return;
          this.emit({ type: 'limits', windows: l.windows, ...(this.plan ? { plan: this.plan } : {}) });
          const out = l.windows.find((w) => w.usedPercent >= 100);
          if (out && this.working)
            this.emit({ type: 'progress', text: `${this.label} may be out of quota: ${out.label ? `${out.label} ` : ''}limit used up${out.resetsAt ? `, resets ${new Date(out.resetsAt).toLocaleString()}` : ''}. Still waiting for it.` });
        });
    }, Math.min(30_000, Math.max(50, Math.floor(stall / 4))));
  }

  private stopTimers(): void {
    clearTimeout(this.quietTimer);
    clearInterval(this.watch);
    this.quietTimer = undefined;
    this.watch = undefined;
  }

  private finishTurn(result: Rec | undefined, error?: unknown): void {
    if (!this.working) return;
    this.flush();
    this.stopTimers();
    for (const id of this.requests.keys()) this.emit({ type: 'requestResolved', requestId: id, reason: 'turn ended' });
    this.requests.clear();
    this.working = false;
    this.background = false;
    // OpenCode names the retry it was waiting on when the turn ended.
    const retried = this.retried || !!rec(rec(result?._meta)[RETRY_META]).attempt;
    const stopped = str(result?.stopReason) === 'cancelled' || this.interruptRequested;
    if (stopped) this.stoppedAt = Date.now();
    this.agySubagents.flushLocal();
    this.agySubagents.stopAll();
    for (const e of this.subtasks.turnEnded(error ? 'failed' : stopped ? 'interrupted' : 'completed')) this.emit(e);
    if (error && this.conn?.closed) {
      // The process went: reported once, by exited().
      for (const resolve of this.idleWaiters.splice(0)) resolve();
      return;
    }
    const stop = str(result?.stopReason);
    const usage = rec(result?.usage);
    const n = (k: string) => (typeof usage[k] === 'number' ? (usage[k] as number) : 0);
    if (Object.keys(usage).length)
      this.emit({ type: 'usage', add: { input: n('inputTokens'), output: n('outputTokens'), cacheRead: n('cachedReadTokens'), cacheWrite: n('cachedWriteTokens'), reasoning: n('thoughtTokens') } });
    if (error) {
      const message = this.errorText(error);
      this.emit({ type: 'turnCompleted', status: 'failed', finalText: this.lastAgentText, error: message, transient: transientKind(message), ...(retried ? { retried } : {}) });
    } else if (stop === 'cancelled' || this.interruptRequested) this.emit({ type: 'turnCompleted', status: 'interrupted', finalText: this.lastAgentText });
    else if (stop === 'refusal') this.emit({ type: 'turnCompleted', status: 'failed', finalText: this.lastAgentText, error: `${this.label} refused to continue.` });
    else {
      if (stop === 'max_tokens' || stop === 'max_turn_requests') this.emit({ type: 'progress', text: `${this.label} stopped: ${stop === 'max_tokens' ? 'token limit reached' : 'step limit reached'}.` });
      this.emit({ type: 'turnCompleted', status: 'completed', finalText: this.lastAgentText });
    }
    this.refreshLimits();
    for (const resolve of this.idleWaiters.splice(0)) resolve();
    // Messages sent while it worked go next.
    if (this.queue.length && !this.closed) {
      const drained = this.queue.splice(0);
      for (const q of drained) this.emit({ type: 'steerConsumed', steerId: q.id });
      this.startTurn(drained.flatMap((q) => q.blocks));
    }
  }

  /** The account's limits, for a CLI that prints them: after the start and after turns (at most once a minute per machine). */
  private refreshLimits(): void {
    if (!this.adapter.spec.limits || this.historyOnly) return;
    void this.adapter.limits.read(this.args.host).then((l) => {
      if (l && !this.closed) this.emit({ type: 'limits', windows: l.windows, ...(this.plan ? { plan: this.plan } : {}) });
    });
  }

  private waitForIdle(stop?: () => void): Promise<void> {
    if (!this.working) return Promise.resolve();
    const done = new Promise<void>((resolve) => this.idleWaiters.push(resolve));
    stop?.();
    return Promise.race([done, new Promise<void>((resolve) => setTimeout(resolve, 15_000))]);
  }

  /** session/cancel; open permission requests are answered "cancelled", as ACP requires. */
  private cancel(): void {
    if (!this.conn || this.conn.closed || !this.sessionId || !this.working) return;
    this.interruptRequested = true;
    if (this.consent) {
      const { id } = this.consent;
      this.consent = undefined;
      this.emit({ type: 'requestResolved', requestId: id, reason: 'cancelled' });
      this.finishTurn({ stopReason: 'cancelled' });
      return;
    }
    if (this.background) {
      this.conn.notify('session/cancel', { sessionId: this.sessionId });
      this.finishTurn({ stopReason: 'cancelled' });
      return;
    }
    for (const [id, r] of this.requests) {
      try {
        this.conn.reply(r.rpcId, { outcome: { outcome: 'cancelled' } });
      } catch {
        /* gone */
      }
      this.emit({ type: 'requestResolved', requestId: id, reason: 'cancelled' });
    }
    this.requests.clear();
    this.conn.notify('session/cancel', { sessionId: this.sessionId });
  }

  async interrupt(): Promise<void> {
    this.queue = [];
    this.cancel();
  }

  async respond(requestId: string, response: ApprovalResponse): Promise<void> {
    if (this.consent?.id === requestId && this.conn && !this.conn.closed && !this.closed) {
      const { blocks } = this.consent;
      this.consent = undefined;
      this.standaloneAllowed = response.decision === 'allow-pi-connection';
      this.emit({ type: 'requestResolved', requestId, reason: response.decision ?? 'denied' });
      if (this.standaloneAllowed) this.submitPrompt(blocks);
      else this.finishTurn({ stopReason: 'cancelled' });
      return;
    }
    const r = this.requests.get(requestId);
    if (!r || !this.conn) throw new Error(`This ${this.label} request is no longer pending.`);
    if (r.form) {
      const answers = response.answers;
      const content = answers ? formAnswers(r.form, answers) : {};
      this.conn.reply(r.rpcId, answers ? { action: 'accept', content } : { action: 'decline' });
      this.requests.delete(requestId);
      this.emit({ type: 'requestResolved', requestId, reason: answers ? 'answered' : 'declined' });
      return;
    }
    // The app's own "allow this program": allowed once now, and its commands from now on, in this session.
    const program = allowedProgram(response.decision);
    if (program) {
      this.allowedPrograms.add(program);
      response = { ...response, decision: (r.options.find((o) => o.kind === 'allow_once') ?? r.options.find((o) => o.kind.startsWith('allow')))?.optionId };
    }
    // The app's own "allow this folder": allowed once now, and edits under the folder from now on.
    if (response.decision === ALLOW_FOLDER && r.folder) {
      this.allowedFolders.add(r.folder);
      response = { ...response, decision: (r.options.find((o) => o.kind === 'allow_once') ?? r.options.find((o) => o.kind.startsWith('allow')))?.optionId };
    }
    const chosen = r.options.find((o) => o.optionId === response.decision);
    // When the user picks the CLI's own "allow always" for a safe command (e.g. Antigravity's narrow prefix rule),
    // also remember the program for this session so flag/chain/multiline variations stop re-prompting.
    if (!program && chosen?.kind === 'allow_always' && r.command && !isDestructiveCommand(r.command)) {
      const p = programOf(r.command);
      if (p) this.allowedPrograms.add(p);
    }
    // Anything but an offered option is a refusal (the agent's own reject option, else "cancelled").
    const reject = r.options.find((o) => o.kind === 'reject_once') ?? r.options.find((o) => o.kind.startsWith('reject'));
    const pick = chosen ?? reject;
    this.conn.reply(r.rpcId, { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } });
    this.requests.delete(requestId);
    if ((!pick || pick.kind.startsWith('reject')) && r.toolCallId) this.declined.add(r.toolCallId);
    this.emit({ type: 'requestResolved', requestId, reason: response.decision ?? 'answered' });
  }

  /**
   * A side question: answered in a session of its own, so the conversation (and a turn under way) is
   * untouched. With session/fork (OpenCode) that session is a copy of this one, deleted afterwards;
   * else a new session given the conversation as text. Either way it may not use tools that change
   * anything (refused), and its answer goes nowhere else.
   */
  async askSide(question: string, history: Array<{ question: string; response: string }>): Promise<string> {
    if (this.adapter.spec.standalone) throw new Error(`${this.label} cannot guarantee a read-only side question.`);
    const conn = this.conn;
    if (!conn || conn.closed || !this.sessionId) throw new Error(`${this.label} session is not connected.`);
    const caps = rec(this.agentCaps.sessionCapabilities);
    const earlier = history.slice(-10).map((h) => `Earlier side question: ${h.question}\nYour answer: ${h.response}`).join('\n\n');
    const ask = `${SIDE_NOTE}\n\n${earlier ? `${earlier}\n\n` : ''}${question}`;
    let sideId: string;
    let text: string;
    if (caps.fork) {
      sideId = str(rec(await conn.rpc('session/fork', { sessionId: this.sessionId, cwd: this.workdir, mcpServers: [] })).sessionId);
      text = ask;
    } else {
      // Not in the agent's folder (nothing to change there, and kept out of its list of sessions there).
      sideId = str(rec(await conn.rpc('session/new', { cwd: this.adapter.scratchDir(this.args.host), mcpServers: [] })).sessionId);
      text = conversationCopy(this.said, ask);
    }
    if (!sideId) throw new Error(`${this.label} did not open a session for the side question.`);
    const side: { text: string; done?: (error?: Error) => void } = { text: '' };
    this.sides.set(sideId, side);
    try {
      const answer = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${this.label} did not answer the side question in time.`)), 180_000);
        conn.rpc('session/prompt', { sessionId: sideId, prompt: [{ type: 'text', text }] }, 0).then(
          (r) => {
            clearTimeout(timer);
            const stop = str(rec(r).stopReason);
            if (stop === 'refusal') reject(new Error(`${this.label} refused to answer.`));
            else resolve(side.text.trim() || '(no answer)');
          },
          (e: unknown) => {
            clearTimeout(timer);
            reject(new Error(this.errorText(e)));
          },
        );
      });
      return answer;
    } finally {
      this.sides.delete(sideId);
      // Gone again where the CLI can delete sessions; else at least closed.
      if (!conn.closed) {
        if (caps.delete) await conn.rpc('session/delete', { sessionId: sideId }, 15_000).catch(() => undefined);
        else if (caps.close) await conn.rpc('session/close', { sessionId: sideId }, 15_000).catch(() => undefined);
      }
    }
  }

  run(): RunHandle | undefined {
    return this.conn?.run();
  }

  leave(): RunHandle | undefined {
    const run = this.conn?.leave();
    if (!run) return undefined;
    this.closed = true;
    this.stopTimers();
    this.agySubagents.close();
    // The research / workspace tools it was given were served from here: gone with the app.
    this.bridge?.close();
    this.toolBridge?.close();
    return run;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopTimers();
    this.agySubagents.close();
    this.conn?.kill();
    this.bridge?.close();
    this.toolBridge?.close();
  }

  // ---------------------------------------------------------------- the agent's requests

  private request(rpcId: string | number, method: string, p: Rec): void {
    if (method === 'elicitation/create') return this.elicit(rpcId, p);
    if (method !== 'session/request_permission') {
      // No file system or terminal was offered; anything else is refused, never silently allowed.
      this.conn?.replyError(rpcId, -32601, `Agent Workspace does not support ${method}.`);
      return;
    }
    if (this.sides.has(str(p.sessionId))) {
      // A side question only answers: nothing it would change is allowed.
      const reject = arr(p.options).map(rec).find((o) => str(o.kind).startsWith('reject'));
      return void this.conn?.reply(rpcId, { outcome: reject ? { outcome: 'selected', optionId: str(reject.optionId) } : { outcome: 'cancelled' } });
    }
    if (str(p.sessionId) !== this.sessionId) return void this.conn?.reply(rpcId, { outcome: { outcome: 'cancelled' } });
    // Asked with no prompt under way (a background sub-agent of OpenCode's): a round of its own, put to the user.
    if (!this.working && !this.replaying) this.beginBackground();
    this.lastUpdateAt = Date.now();
    const options = arr(p.options)
      .map(rec)
      .map((o) => ({ optionId: str(o.optionId), name: str(o.name), kind: str(o.kind) }))
      .filter((o) => o.optionId);
    const u = rec(p.toolCall);
    const toolCallId = str(u.toolCallId) || undefined;
    // A sub-agent's tool (OpenCode marks it): asked here, not part of the main transcript.
    const ofChild = !!rec(u._meta)['opencode/child-session'];
    const tool = toolCallId && !ofChild ? this.toolUpdate(u) : mergeAcpTool(undefined, u);
    if (!this.working) return void this.conn?.reply(rpcId, { outcome: { outcome: 'cancelled' } });
    const allow = options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.kind === 'allow_always');
    if (this.bridge) {
      // Main agent: its workspace tools and looking around, nothing else; never put to the user.
      const reject = options.find((o) => o.kind === 'reject_once') ?? options.find((o) => o.kind.startsWith('reject'));
      const ok = allow && this.mainAgentAllowed(tool);
      if (!ok && toolCallId) this.declined.add(toolCallId);
      return void this.conn?.reply(rpcId, { outcome: ok ? { outcome: 'selected', optionId: allow.optionId } : reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } });
    }
    // Files it may not write (a research's tree and notes, the CLIs' own memory): refused, whatever its mode.
    if (this.args.denyEdit?.length && (tool.kind === 'edit' || tool.kind === 'delete' || tool.kind === 'move')) {
      const paths = editPaths(tool);
      if (paths.some((p) => this.denied(p, this.args.denyEdit!))) {
        const reject = options.find((o) => o.kind === 'reject_once') ?? options.find((o) => o.kind.startsWith('reject'));
        return void this.conn?.reply(rpcId, { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } });
      }
    }
    // Its research tools are the app's own: never put to the user.
    const ours = !!this.toolBridge && [tool.name, tool.title].some((n) => !!n && this.toolBridge!.owns(n));
    // An agent that edits nothing (a research's lead): its edits refused, anything else allowed (as Claude Code without its editing tools).
    if (this.args.noEdits) {
      const editing = tool.kind === 'edit' || tool.kind === 'delete' || tool.kind === 'move';
      const reject = options.find((o) => o.kind === 'reject_once') ?? options.find((o) => o.kind.startsWith('reject'));
      const choice = editing ? reject : allow;
      return void this.conn?.reply(rpcId, { outcome: choice ? { outcome: 'selected', optionId: choice.optionId } : { outcome: 'cancelled' } });
    }
    const edits = tool.kind === 'edit' ? editPaths(tool) : [];
    const mode = this.args.permissionMode ?? 'auto';
    const allowedRoots = [
      ...this.allowedFolders,
      ...(mode !== 'ask' ? (this.args.additionalDirectories ?? []) : []),
    ];
    const inAllowed = edits.length > 0 && edits.every((path) => allowedRoots.some((f) => inside(path, f)));
    // What only looks (and standard local checks in "auto"), and commands of a program the user allowed for this session (acp-approvals.ts).
    const asked = { kind: tool.kind, command: tool.kind === 'execute' ? toolCommand(tool) : undefined };
    const byRule = autoAllow(asked, mode, this.allowedPrograms);
    if (allow && (ours || inAllowed || this.autoAllowed(tool) || byRule)) return void this.conn?.reply(rpcId, { outcome: { outcome: 'selected', optionId: allow.optionId } });
    const program = allow ? programOption(asked, options.some((o) => o.kind === 'allow_always')) : undefined;
    // An edit outside its folder, and the agent offers no "always" (Antigravity): the app offers the folder for this session.
    const outside = edits.filter((path) => !inside(path, this.workdir));
    const near = allow && outside.length && !options.some((o) => o.kind === 'allow_always') ? commonFolder(outside.map((path) => dirname(isAbsolute(path) ? path : resolve(this.workdir, path)))) : undefined;
    // Never a whole disk or home folder at once.
    const folder = near && near !== '/' && near !== homedir() && !(this.args.host && /^\/(home|Users)\/[^/]+\/?$/.test(near)) ? near : undefined;
    const requestId = `acp-${String(rpcId)}-${toolCallId ?? randomUUID().slice(0, 6)}`;
    this.requests.set(requestId, { rpcId, options, toolCallId, ...(asked.command ? { command: asked.command } : {}), ...(folder ? { folder } : {}) });
    const info = acpToolInfo(tool, this.workdir);
    this.emit({
      type: 'approvalRequested',
      requestId,
      headline: acpApprovalHeadline(tool, this.workdir),
      details: folder ?? '',
      options: [
        ...options.map((o) => ({ id: o.optionId, label: o.name || o.optionId, kind: PERMISSION_KINDS.find((k) => k === o.kind) })),
        ...(folder ? [{ id: ALLOW_FOLDER, label: 'Allow this folder for this session', kind: 'allow_always' as const }] : []),
        ...(program ? [program] : []),
      ],
      highRisk: tool.kind === 'delete',
      toolCallId,
      preview: info.content.filter((c) => c.type === 'diff' || c.type === 'terminal'),
    });
  }

  /** A form to fill in: put to the user as questions (refused for side questions, the main agent, and anything but forms). */
  private elicit(rpcId: string | number, p: Rec): void {
    const sid = str(p.sessionId);
    const { questions, fields } = formQuestions(rec(p.requestedSchema));
    if (p.mode !== 'form' || (sid && sid !== this.sessionId) || this.bridge || !this.working || !questions.length) return void this.conn?.reply(rpcId, { action: 'decline' });
    const requestId = `acp-form-${String(rpcId)}`;
    this.requests.set(requestId, { rpcId, options: [], form: fields });
    this.emit({ type: 'userInputRequested', requestId, headline: str(p.message) || `${this.label} has a question`, questions, toolCallId: str(p.toolCallId) || undefined });
  }

  /** The main agent's own tools (by name, as the CLI prefixes them) and read-only kinds. */
  private mainAgentAllowed(tool: AcpTool): boolean {
    if (tool.kind === 'read' || tool.kind === 'search' || tool.kind === 'think') return true;
    if (tool.kind === 'edit' || tool.kind === 'delete' || tool.kind === 'move' || tool.kind === 'execute') return false;
    return [tool.name, tool.title].some((n) => !!n && this.bridge!.owns(n));
  }

  /**
   * Decided here, without asking, when the agent has no permission modes of its own (OpenCode): what
   * only looks (read, search, think) always; edits inside the agent's folder unless the mode is `ask`;
   * in `auto`, plain read-only commands too. Other commands, deletions, moves or anything else: the user.
   */
  private autoAllowed(tool: AcpTool): boolean {
    if (this.permModes) return false; // the agent's own mode already decided; it asks only what it will not do
    if (tool.kind === 'read' || tool.kind === 'search' || tool.kind === 'think') return true;
    const mode = this.args.permissionMode ?? 'auto';
    // Decide automatically: commands that only look run (as Codex's and Claude Code's auto modes let them).
    if (tool.kind === 'execute') return mode === 'auto' && readOnlyCommand(commandOf(tool));
    if (tool.kind !== 'edit' || mode === 'ask') return false;
    const paths = editPaths(tool);
    return paths.length > 0 && paths.every((path) => inside(path, this.workdir));
  }

  // ---------------------------------------------------------------- session/update

  private update(p: Rec): void {
    const side = this.sides.get(str(p.sessionId));
    if (side) {
      const u = rec(p.update);
      if (u.sessionUpdate === 'agent_message_chunk') side.text += acpBlockText(u.content);
      return;
    }
    if (this.sessionId && str(p.sessionId) && str(p.sessionId) !== this.sessionId) return;
    const u = rec(p.update);
    const kind = str(u.sessionUpdate);
    if (!this.replaying) {
      this.lastUpdateAt = Date.now();
      this.stallSaid = false;
      if (!this.working && !this.historyOnly && this.startsRound(kind, u)) this.beginBackground();
      if (this.background) this.armQuiet();
    }
    switch (kind) {
      case 'agent_message_chunk':
        return this.chunk('assistant', u);
      case 'agent_thought_chunk':
        return this.chunk('thought', u);
      case 'user_message_chunk':
        // Live, the user's message is already shown; in a replay it is history.
        if (this.replaying) this.chunk('user', u);
        return;
      case 'tool_call':
      case 'tool_call_update': {
        const known = this.tools.has(str(u.toolCallId));
        const tool = this.toolUpdate(u);
        if (!known && !this.replaying && tool.title) this.emit({ type: 'progress', text: tool.title });
        return;
      }
      case 'plan': {
        if (this.replaying) return;
        const entries = acpPlan(u.entries);
        this.emit({ type: 'planUpdated', entries });
        const active = entries.find((e) => e.status === 'in_progress');
        if (active) this.emit({ type: 'progress', text: active.content });
        return;
      }
      case 'plan_removed':
        if (!this.replaying) this.emit({ type: 'planUpdated', entries: [] });
        return;
      case 'usage_update': {
        if (this.replaying) return;
        const cost = rec(u.cost);
        const amount = str(cost.currency).toUpperCase() === 'USD' && typeof cost.amount === 'number' ? cost.amount : undefined;
        // The cost is the session's total so far: added as the difference.
        const add = amount !== undefined && this.lastCost !== undefined && amount > this.lastCost ? { costUsd: amount - this.lastCost } : undefined;
        if (amount !== undefined) this.lastCost = amount;
        this.emit({ type: 'usage', ...(add ? { add } : {}), ...(typeof u.used === 'number' ? { context: u.used } : {}), ...(typeof u.size === 'number' && u.size > 0 ? { contextWindow: u.size } : {}) });
        return;
      }
      case 'available_commands_update':
        if (this.replaying) return;
        this.commands = slashCommands(arr(u.availableCommands).map(rec).map((c) => ({ name: c.name, description: c.description, hint: rec(c.input).hint })));
        this.emit({ type: 'commands', commands: this.commands });
        return;
      case 'config_option_update':
        this.readModels(u);
        return;
      case 'session_info_update': {
        // OpenCode retries a failed model request by itself, with backoff: shown as the app's retry notice.
        const retry = rec(u._meta)[RETRY_META];
        if (this.replaying || !retry || typeof retry !== 'object') return;
        const r = rec(retry);
        const err = r.error;
        const message = typeof err === 'string' ? err : str(rec(err).message);
        const status = [rec(err).statusCode, rec(err).status].find((v) => typeof v === 'number') as number | undefined;
        const at = Date.parse(str(r.nextRetryAt));
        this.retried = true;
        this.emit({ type: 'retrying', kind: transientKind(message, status) ?? 'error', attempt: Number(r.attempt) || 1, maxAttempts: 0, delayMs: Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0, ...(message ? { error: message.slice(0, 500) } : {}) });
        return;
      }
      default:
        // current_mode_update, available_commands_update, session_info_update and future kinds: nothing to show.
        return;
    }
  }

  private chunk(role: 'assistant' | 'thought' | 'user', u: Rec): void {
    const block = rec(u.content);
    // The resource links sent with @-mentions: the message already names those files.
    if (role === 'user' && block.type === 'resource_link') return;
    // An image in a replayed user message: shown with it, as Claude Code's and Codex's are.
    const image = role === 'user' && block.type === 'image' && str(block.data) ? { data: str(block.data), mediaType: str(block.mimeType) || undefined } : undefined;
    const text = image ? '' : acpBlockText(u.content);
    if (!text && !image) return;
    const messageId = str(u.messageId) || undefined;
    if (this.seg && (this.seg.role !== role || (messageId && this.seg.messageId && messageId !== this.seg.messageId))) this.flush();
    if (this.replaying && role === 'user') this.skipAck = false;
    else if (this.replaying && this.skipAck) return;
    if (!this.seg) this.seg = { role, id: `${role}-${messageId ?? randomUUID().slice(0, 12)}`, text: '', messageId };
    this.seg.text += text;
    if (image) (this.seg.images ??= []).push(image);
    if (!this.replaying && role !== 'user') this.emit({ type: 'outputDelta', itemId: this.seg.id, role, delta: text });
  }

  /** The message being streamed is complete (something else came, or the turn ended): its full text. */
  private flush(): void {
    const s = this.seg;
    if (!s) return;
    this.seg = undefined;
    const copy = s.role === 'user' ? parseCopy(s.text) : undefined;
    if (copy) {
      // A conversation copied in (a fork or a side question without session/fork): shown as the conversation it was.
      copy.lines.forEach((l, i) => {
        if (l.role === 'tool') return;
        this.said.push(l);
        if (this.replaying) this.emit({ type: 'transcriptItem', itemId: `${s.id}-copy-${i}`, role: l.role, text: l.text, history: true });
      });
      if (copy.rest) {
        if (this.replaying) this.prompts.push({ messageId: s.messageId, text: copy.rest, index: this.said.length });
        this.said.push({ role: 'user', text: copy.rest });
        if (this.replaying) this.emit({ type: 'transcriptItem', itemId: s.id, role: 'user', text: copy.rest, history: true });
      } else this.skipAck = this.replaying;
      return;
    }
    const text = s.role === 'user' ? cleanUserText(s.text) : s.text;
    if (this.replaying && s.role === 'user' && text.trim()) this.prompts.push({ messageId: s.messageId, text, index: this.said.length });
    if (this.replaying && s.role !== 'thought' && text.trim()) this.said.push({ role: s.role, text });
    else if (!this.replaying && s.role === 'assistant' && text.trim()) this.said.push({ role: 'assistant', text });
    if (this.replaying && !text.trim() && !s.images?.length) return;
    this.emit({ type: 'transcriptItem', itemId: s.id, role: s.role, text, history: this.replaying || undefined, ...(s.images?.length ? { images: s.images } : {}) });
    if (s.role === 'assistant' && !this.replaying) this.lastAgentText = text;
  }

  private toolUpdate(u: Rec): AcpTool {
    this.flush();
    const id = str(u.toolCallId);
    const known = this.tools.get(id);
    const tool = mergeAcpTool(known, u);
    if (!known && tool.title) this.said.push({ role: 'tool', text: tool.title });
    this.tools.set(id, tool);
    this.emitTool(tool);
    if (!this.replaying && !this.historyOnly && AcpSubtasks.isAgentTool(tool.name)) {
      const output = arr(tool.content).map((c) => (rec(c).type === 'content' ? acpBlockText(rec(c).content) : '')).filter(Boolean).join('\n');
      for (const e of this.subtasks.tool(tool, output)) this.emit(e);
      if (tool.name === 'invoke_subagent' && tool.status === 'completed') {
        const info = parseAntigravitySubagent(tool.rawOutput, output, !!this.args.host);
        if (info?.logPath) this.agySubagents.watch(tool.id, info.logPath);
      }
    }
    return tool;
  }

  /** OpenCode's report on one of its sub-agents' sessions (a status, or one of its own updates). */
  private childUpdate(p: Rec): void {
    if (this.replaying || this.historyOnly || (this.sessionId && str(p.rootSessionId) && str(p.rootSessionId) !== this.sessionId)) return;
    this.lastUpdateAt = Date.now();
    this.stallSaid = false;
    const step = (u: Rec) => {
      const info = acpToolInfo(mergeAcpTool(undefined, u), this.workdir);
      // OpenCode titles a sub-agent's tool "<its title>: <tool>".
      const prefix = `${str(p.title)}: `;
      const title = info.title.startsWith(prefix) ? info.title.slice(prefix.length) : info.title;
      const where = info.locations[0]?.path;
      return where && !/\s/.test(title) ? `${title} ${where}` : title;
    };
    for (const e of this.subtasks.child(p, step)) this.emit(e);
  }

  private emitTool(tool: AcpTool, status = acpToolStatus(tool.status)): void {
    const toolStatus = this.declined.has(tool.id) && status === 'failed' ? 'declined' : status;
    this.emit({ type: 'transcriptItem', itemId: tool.id, role: 'tool', text: '', toolStatus, tool: acpToolInfo(tool, this.workdir), history: this.replaying || undefined });
  }

  /** The replay is over: tool calls it left open were cut short back then. */
  private endReplay(): void {
    this.flush();
    for (const tool of this.tools.values()) if (tool.status === 'pending' || tool.status === 'in_progress') this.emitTool(tool, 'interrupted');
    this.replaying = false;
    this.tools.clear();
  }
}
