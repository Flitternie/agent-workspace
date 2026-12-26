import { claudeContext, claudeLimits, claudeResultUsage } from './usage';
import { randomUUID } from 'node:crypto';
import { open, readFile, readdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  CanUseTool,
  PermissionResult,
  PermissionUpdate,
  Query,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { AttentionQuestion, ForkPoint, ModelOption, NativeSessionInfo, PermissionMode, ProviderCapabilities, TransientKind } from '../../shared/types';
import { slashCommandName, slashCommands } from '../../shared/types';
import { transientKind } from '../retry';
import { childEnv, findExecutable, run } from '../util/exec';
import { sshError, sshRun } from '../util/ssh';
import { privateFolders } from '../private-folders';
import { checkRemoteStart, entrypointOf, remoteRealpath, isSubAgentEntrypoint, remoteExitError, remoteSessionStore, remoteSpawn, scanRemoteSessions, type RemoteExit } from './claude-remote';
import { ClaudePlanTracker, claudeToolCall, claudeToolResult } from './claude-content';
import { ClaudeSubtasks } from './subtasks';
import { findSessionFile, removeIfNoFiles, removePaths, SAFE_ID } from './session-file';
import { leaveRun, type RunHandle, runOf } from '../util/detached';
import { cleanUserText } from './user-text';
import type { WorkspaceTool } from '../main-agent';
import type { ApprovalResponse, Delivery, ForkSessionOpts, HistoryImage, ImageInput, ProviderAdapter, ProviderEvent, ProviderSession, StartArgs } from './types';

// Claude Code integration through the official Agent SDK, driving the user's own
// installed `claude` binary (its login, settings, CLAUDE.md and permission rules).
// Approach to permission/question relay informed by Parallel Code (MIT,
// https://github.com/johannesjo/parallel-code, electron/chat/claude.ts).

type SDK = typeof import('@anthropic-ai/claude-agent-sdk');
let sdkPromise: Promise<SDK> | undefined;
const loadSdk = () => (sdkPromise ??= import('@anthropic-ai/claude-agent-sdk'));

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function describeToolInput(tool: string, input: Record<string, unknown>): string {
  const command = str(input.command);
  if (command) return command;
  const path = str(input.file_path) || str(input.path) || str(input.notebook_path);
  if (path) return path;
  const pattern = str(input.pattern) || str(input.query) || str(input.url);
  if (pattern) return pattern;
  const description = str(input.description) || str(input.prompt);
  if (description) return description.slice(0, 160);
  return tool;
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => str(rec(b).text)).filter(Boolean).join('\n');
  return '';
}

/**
 * Main agent: the workspace tools as an in-process MCP server (they run in this
 * app), pre-approved, and nothing else — no built-in tools (files, shell, web,
 * sub-agents) and none of the user's own MCP servers. It coordinates; agents do the work.
 */
function toolServer(sdk: Awaited<ReturnType<typeof loadSdk>>, name: string, tools: WorkspaceTool[]) {
  return sdk.createSdkMcpServer({
    name,
    version: '1.0.0',
    tools: tools.map((t) =>
      sdk.tool(t.name, t.description, t.schema.shape, async (args: Record<string, unknown>) => {
        try {
          return { content: [{ type: 'text' as const, text: await t.run(args) }] };
        } catch (error) {
          return { content: [{ type: 'text' as const, text: (error as Error).message }], isError: true };
        }
      }),
    ),
  });
}

function mainAgentOptions(sdk: Awaited<ReturnType<typeof loadSdk>>, tools: WorkspaceTool[]) {
  const server = toolServer(sdk, 'workspace', tools);
  return {
    tools: [],
    mcpServers: { workspace: server },
    strictMcpConfig: true,
    allowedTools: tools.map((t) => `mcp__workspace__${t.name}`),
    disallowedTools: ['Bash', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Agent', 'Task', 'KillShell', 'BashOutput', 'Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'Skill'],
  };
}

/** Entrypoints of saved sessions on this computer, from the first lines of each transcript. */
async function localEntrypoints(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  const wanted = new Set(ids);
  const dirs = await readdir(root).catch(() => [] as string[]);
  await Promise.all(
    dirs.map(async (dir) => {
      for (const name of await readdir(join(root, dir)).catch(() => [] as string[])) {
        const id = name.replace(/\.jsonl$/, '');
        if (name === id || !wanted.has(id)) continue;
        const file = await open(join(root, dir, name)).catch(() => undefined);
        if (!file) continue;
        try {
          const { buffer, bytesRead } = await file.read(Buffer.alloc(32 * 1024), 0, 32 * 1024, 0);
          const m = /"entrypoint":"([^"]+)"/.exec(buffer.toString('utf8', 0, bytesRead));
          if (m) out.set(id, m[1]);
        } finally {
          await file.close();
        }
      }
    }),
  );
  return out;
}

const CLAUDE_MODE: Record<PermissionMode, 'auto' | 'acceptEdits' | 'default'> = { auto: 'auto', edits: 'acceptEdits', ask: 'default' };

/** A failed turn's API error code and text → whether trying again soon can work (a plan's usage limit cannot). */
export function claudeTransient(apiError: string | undefined, text: string | undefined): TransientKind | undefined {
  if (apiError === 'overloaded') return 'capacity';
  return transientKind(text);
}

/** From `claude auth status` (JSON). Only the login flag and method are kept (no email or org). */
function authState(code: number, stdout: string): ProviderCapabilities['auth'] {
  try {
    const s = JSON.parse(stdout) as { loggedIn?: boolean; authMethod?: string };
    return { loggedIn: s.loggedIn === true, method: s.authMethod };
  } catch {
    return { loggedIn: code === 0 };
  }
}

function describe(available: boolean, version: string | undefined, auth: ProviderCapabilities['auth'], detail: string): ProviderCapabilities {
  return {
    provider: 'claude',
    auth,
    available,
    version,
    detail,
    createSession: available,
    resumeHistorical: available,
    importHistory: available,
    // Resume re-enters the persisted conversation; it never takes over a PTY
    // that another terminal is running.
    attachExternalRunning: false,
    readOnlyMonitor: false,
    structuredApprovals: true,
    structuredQuestions: true,
  };
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly provider = 'claude' as const;
  readonly remote = true;

  async capabilities(): Promise<ProviderCapabilities> {
    const path = findExecutable('claude');
    let version: string | undefined;
    let auth: ProviderCapabilities['auth'];
    if (path) {
      version = (await run(path, ['--version'], { timeoutMs: 15_000 })).stdout.trim() || undefined;
      const status = await run(path, ['auth', 'status'], { timeoutMs: 15_000 });
      auth = authState(status.code, status.stdout);
    }
    return describe(!!path, version, auth, path ? `Agent SDK → ${path}. Uses your existing Claude Code login and settings.` : 'Claude Code CLI not found on PATH.');
  }

  /**
   * The models this Claude Code offers (the account's, as the CLI lists them): a CLI is
   * started without a prompt just to ask, then closed. Nothing is sent to the model.
   */
  async listModels(host?: string): Promise<ModelOption[]> {
    const sdk = await loadSdk();
    const executable = findExecutable('claude') ?? (host ? process.execPath : null);
    if (!executable) throw new Error('Claude Code CLI not found on PATH.');
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    async function* idle(): AsyncGenerator<SDKUserMessage> {
      await hold;
    }
    const env = childEnv();
    const q = sdk.query({
      prompt: idle(),
      options: { cwd: host ? '.' : tmpdir(), env, pathToClaudeCodeExecutable: executable, settingSources: ['user'], ...(host ? { spawnClaudeCodeProcess: remoteSpawn(host, '.', env, undefined, { detached: false }) } : {}), stderr: () => {} },
    });
    try {
      const models = await q.supportedModels();
      return models.map((m) => {
        const efforts = m.supportsEffort && Array.isArray(m.supportedEffortLevels) && m.supportedEffortLevels.length ? [...m.supportedEffortLevels] : undefined;
        const defaultEffort = efforts ? (efforts.includes('high') ? 'high' : efforts[Math.floor(efforts.length / 2)]) : undefined;
        return {
          id: m.value,
          label: m.displayName || m.value,
          description: m.description,
          resolves: m.resolvedModel,
          isDefault: m.value === 'default',
          ...(efforts ? { efforts, defaultEffort } : {}),
        };
      });
    } finally {
      release();
      q.close();
    }
  }

  async hostCapabilities(host: string): Promise<ProviderCapabilities> {
    const r = await sshRun(host, 'command -v claude >/dev/null || exit 127; claude --version; echo __AMW_STATUS__; claude auth status 2>/dev/null; echo "__AMW_CODE__$?"');
    if (r.code === 255) throw new Error(sshError(host, r.stderr));
    const found = r.code !== 127;
    const [version, status = ''] = r.stdout.split('__AMW_STATUS__');
    const code = Number(/__AMW_CODE__(\d+)/.exec(status)?.[1] ?? 1);
    return describe(found, version.trim() || undefined, found ? authState(code, status.replace(/__AMW_CODE__\d+/, '')) : undefined, found ? `Agent SDK → claude over SSH on ${host}, with the login and settings there.` : `Claude Code not found on ${host} (in its login shell's PATH).`);
  }

  async sessionFile(nativeSessionId: string, host?: string): Promise<string | undefined> {
    const local = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
    return findSessionFile(local, '~/.claude/projects', nativeSessionId, 2, host);
  }

  /**
   * The session file and its folder of sub-agent transcripts (what the SDK's deleteSession removes), and what Claude
   * Code keeps beside them by session id: the file checkpoints for rewinding, and its shell environment. The files
   * those checkpoints were taken of are the user's and stay.
   */
  async deleteSession(nativeSessionId: string, _cwd: string, host?: string): Promise<void> {
    if (!SAFE_ID.test(nativeSessionId)) throw new Error('Not a Claude Code session id.');
    const file = await this.sessionFile(nativeSessionId, host);
    const base = host ? '~/.claude' : process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    await removePaths([...(file ? [file, file.replace(/\.jsonl$/, '')] : []), `${base}/file-history/${nativeSessionId}`, `${base}/session-env/${nativeSessionId}`], host);
    // Its folder's last session: the folder Claude Code kept for it (holding only empty folders now) goes too.
    if (file) await removeIfNoFiles(dirname(file), host);
  }

  async discoverSessions(filter: { cwd?: string; limit?: number; host?: string }): Promise<NativeSessionInfo[]> {
    if (filter.host) return this.discoverRemote(filter.host, filter.cwd, filter.limit ?? 50);
    const sdk = await loadSdk();
    // Without `dir` the SDK lists sessions from every project on this machine. Listed twice so
    // a burst of `claude -p` runs (often another agent's sub-agents) cannot crowd out the
    // interactive ones; the headless rest is sorted by entrypoint (app sessions stay visible).
    const limit = filter.limit ?? 50;
    const [interactive, all] = await Promise.all([
      sdk.listSessions({ dir: filter.cwd, limit, includeProgrammatic: false }),
      sdk.listSessions({ dir: filter.cwd, limit: limit * 3, includeProgrammatic: true }),
    ]);
    const mine = new Set(interactive.map((s) => s.sessionId));
    const headless = all.filter((s) => !mine.has(s.sessionId));
    const entrypoints = await localEntrypoints(headless.map((s) => s.sessionId));
    const counts = { shown: 0, sub: 0 };
    const rest = headless.filter((s) => {
      const k = isSubAgentEntrypoint(entrypoints.get(s.sessionId)) ? 'sub' : 'shown';
      return counts[k]++ < limit;
    });
    return [...interactive, ...rest].map((s) => ({
      provider: 'claude' as const,
      nativeSessionId: s.sessionId,
      cwd: s.cwd ?? filter.cwd ?? '',
      title: s.customTitle || s.summary || s.firstPrompt || s.sessionId,
      updatedAt: new Date(s.lastModified).toISOString(),
      ...(isSubAgentEntrypoint(entrypoints.get(s.sessionId)) ? { automated: true } : {}),
    }));
  }

  /** The host's newest transcripts, titled by the SDK from a few lines of each. */
  private async discoverRemote(host: string, cwd: string | undefined, limit: number): Promise<NativeSessionInfo[]> {
    const sdk = await loadSdk();
    // Sub-agent runs can far outnumber the user's own sessions, so look further back and keep up to `limit` of each.
    const scanned = await scanRemoteSessions(host, 300);
    const byId = new Map(scanned.map((s) => [s.sessionId, s]));
    const store = { append: async () => {}, load: async (k: { sessionId: string }) => byId.get(k.sessionId)?.entries ?? null };
    const out: NativeSessionInfo[] = [];
    const counts = { user: 0, automated: 0 };
    for (const s of scanned) {
      const automated = isSubAgentEntrypoint(entrypointOf(s.entries as Array<Record<string, unknown>>));
      if (counts[automated ? 'automated' : 'user'] >= limit) continue;
      const info = await sdk.getSessionInfo(s.sessionId, { dir: '/', sessionStore: store }).catch(() => undefined);
      const dir = info?.cwd;
      if (!dir || (cwd && dir !== cwd && !dir.startsWith(`${cwd}/`))) continue;
      counts[automated ? 'automated' : 'user']++;
      out.push({ provider: 'claude', nativeSessionId: s.sessionId, cwd: dir, host, title: info.customTitle || info.summary || info.firstPrompt || s.sessionId, updatedAt: new Date(s.mtime).toISOString(), ...(automated ? { automated } : {}) });
    }
    return out;
  }

  async oneShot(system: string, prompt: string): Promise<string> {
    const sdk = await loadSdk();
    const executable = findExecutable('claude');
    if (!executable) throw new Error('Claude Code CLI not found.');
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), 60_000);
    try {
      let answer = '';
      const q = sdk.query({
        prompt,
        options: {
          // Outside any project, so no CLAUDE.md or project settings apply.
          cwd: tmpdir(),
          env: childEnv(),
          pathToClaudeCodeExecutable: executable,
          model: 'haiku',
          systemPrompt: system,
          settingSources: [],
          tools: [],
          maxTurns: 1,
          persistSession: false,
          abortController,
        },
      });
      for await (const m of q) {
        if (m.type !== 'result') continue;
        if (m.subtype !== 'success') throw new Error(`Claude Code could not answer (${m.subtype}).`);
        answer = m.result;
      }
      return answer.trim();
    } finally {
      clearTimeout(timer);
    }
  }

  async forkPoints(nativeSessionId: string, cwd: string, host?: string): Promise<ForkPoint[]> {
    const sdk = await loadSdk();
    // On a host: read there, under the folder's real path (where the CLI keeps it).
    const messages = await sdk.getSessionMessages(nativeSessionId, host ? { dir: await remoteRealpath(host, cwd), sessionStore: remoteSessionStore(host) } : { dir: cwd });
    const points: ForkPoint[] = [];
    messages.forEach((m, i) => {
      if (i === 0 || m.type !== 'user' || m.parent_tool_use_id) return;
      // Compact summaries ("This session is being continued…") come back flagged, not filtered.
      const flags = m as { is_meta?: boolean; isCompactSummary?: boolean };
      if (flags.is_meta || flags.isCompactSummary) return;
      const prompt = cleanUserText(promptText(rec(m.message).content));
      if (prompt && !INTERRUPTED.test(prompt)) points.push({ upToMessageId: messages[i - 1].uuid, prompt });
    });
    return points;
  }

  async forkSession(nativeSessionId: string, opts: ForkSessionOpts): Promise<string> {
    // Claude Code finds the fork from any worktree of the repository: `targetCwd` is not needed.
    const sdk = await loadSdk();
    const r = await sdk.forkSession(nativeSessionId, { dir: opts.cwd, upToMessageId: opts.upToMessageId, title: opts.title });
    return r.sessionId;
  }

  async readHistory(nativeSessionId: string, cwd: string, host?: string): Promise<ProviderEvent[]> {
    const events: ProviderEvent[] = [];
    // On a host, under the folder's real path (where the CLI there keeps it), as a resume looks it up.
    await new ClaudeSession({ cwd, host, title: '' }, (e) => events.push(e)).replayHistory(nativeSessionId, host ? await remoteRealpath(host, cwd) : undefined);
    return events;
  }

  createSession(args: StartArgs, onEvent: (event: ProviderEvent) => void): ProviderSession {
    return new ClaudeSession(args, onEvent);
  }
}

/** Claude Code's marker after the user stops a turn ("[Request interrupted by user for tool use]"). */
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;

/** What the user typed in a saved user message; '' for tool results. */
/**
 * A user message with images, as the Agent SDK takes it: each image as a base64 block (it travels
 * in the message itself, so this works the same for a session over SSH), then the text.
 */
export async function claudeUserContent(text: string, images: ImageInput[]): Promise<Array<Record<string, unknown>>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (const img of images) blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: (await readFile(img.path)).toString('base64') } });
  if (text.trim()) blocks.push({ type: 'text', text });
  return blocks;
}

/** Base64 image blocks in a user message of a saved session. */
export function historyImages(blocks: unknown[]): HistoryImage[] {
  const out: HistoryImage[] = [];
  for (const b of blocks) {
    const block = rec(b);
    const source = rec(block.source);
    if (block.type === 'image' && source.type === 'base64' && typeof source.data === 'string') out.push({ data: source.data, mediaType: str(source.media_type) || undefined });
  }
  return out;
}

function promptText(content: unknown): string {
  if (typeof content === 'string') return content;
  const blocks = Array.isArray(content) ? content.map(rec) : [];
  if (blocks.some((b) => b.type === 'tool_result')) return '';
  return blocks
    .filter((b) => b.type === 'text')
    .map((b) => str(b.text))
    .join('\n');
}

class ClaudeSession implements ProviderSession {
  readonly provider = 'claude' as const;
  private query?: Query;
  private sessionId?: string;
  private queue: SDKUserMessage[] = [];
  private pendingSteers = new Set<string>();
  private wake?: () => void;
  private closed = false;
  /** On an SSH host: how its CLI process last ended, to explain a failure. */
  private remoteExit?: RemoteExit;
  /** The CLI's process on its host (a detached run). */
  private remoteProc?: unknown;
  /** User turns sent but not yet answered by a result message. */
  /** A turn is running. Messages sent meanwhile are folded into it by Claude Code. */
  private active = false;
  private interruptRequested = false;
  /** This turn's API error code (SDKAssistantMessageError, e.g. 'overloaded'), and whether the CLI retried it. */
  private apiError?: string;
  private retried = false;
  private permissions = new Map<
    string,
    { input: Record<string, unknown>; suggestions?: PermissionUpdate[]; question: boolean; finish: (r: PermissionResult) => void }
  >();
  /** Open streamed text item and its accumulated text. */
  private stream?: { id: string; text: string };
  private lastAssistantText = '';
  /** tool_use id → call, to interpret its result. */
  private tools = new Map<string, { name: string; input: Record<string, unknown> }>();
  private plans = new ClaudePlanTracker();
  /** Sub-agents started by the Agent tool, for the sidebar's sub-agent marks. */
  private subtasks = new ClaudeSubtasks();
  /** Terminal-only commands reported in init (e.g. exit, statusline); filtered out from chat menus. */
  private terminalCommands = new Set<string>();
  /** Skill names reported in init, so supportedCommands() entries can be tagged as kind 'skill'. */
  private knownSkills = new Set<string>();
  /** Leading slash command sent in the active turn (labels local_command_output / status cards). */
  private activeSlashCommand?: string;

  constructor(
    private args: StartArgs,
    private emit: (event: ProviderEvent) => void,
  ) {}

  nativeSessionId(): string | undefined {
    return this.sessionId;
  }

  /** Emits the saved conversation as history items (read-only; no process is started). */
  async replayHistory(sessionId: string, dir?: string): Promise<void> {
    const sdk = await loadSdk();
    const history = await sdk.getSessionMessages(sessionId, { dir: dir ?? this.sessionDir ?? this.args.cwd, ...this.store() });
    for (const m of history) this.receive(m, true);
  }

  /** On a host, the folder's real path, where the CLI there keeps its sessions (locally the SDK resolves it). */
  private sessionDir?: string;

  /** On an SSH host, transcripts are read from there. */
  private store() {
    return this.args.host ? { sessionStore: remoteSessionStore(this.args.host) } : {};
  }

  async start(): Promise<void> {
    const sdk = await loadSdk();
    const host = this.args.host;
    // On a host the SDK only needs some path here; the host's own `claude` runs.
    const executable = findExecutable('claude') ?? (host ? process.execPath : null);
    if (!executable) throw new Error('Claude Code CLI not found on PATH.');
    if (host) this.sessionDir = await checkRemoteStart(host, this.args.cwd);
    const resumeId = this.args.resumeNativeSessionId;
    let resume = false;
    if (resumeId) {
      const info = await sdk.getSessionInfo(resumeId, { dir: this.sessionDir ?? this.args.cwd, ...this.store() });
      if (!info) throw new Error(`Claude session ${resumeId} was not found for ${this.args.cwd}${host ? ` on ${host}` : ''}.`);
      resume = true;
      await this.replayHistory(resumeId);
    }
    this.sessionId = resumeId ?? randomUUID();
    // Artifacts (pages published to claude.ai), as in the interactive CLI: the SDK leaves them off unless asked.
    // A CLAUDE_ variable, so it reaches a session on an SSH host too.
    const base = childEnv();
    const appEnv: Record<string, string> = this.args.artifacts ? { CLAUDE_CODE_ARTIFACT: '1' } : {};
    const env = { ...base, ...appEnv };
    const privateDeny = host ? [] : privateFolders(this.args.cwd);
    this.query = sdk.query({
      prompt: this.prompts(),
      options: {
        cwd: this.args.cwd,
        env,
        pathToClaudeCodeExecutable: executable,
        // The host gets the SDK's variables and, always, the app's own.
        ...(host ? { spawnClaudeCodeProcess: remoteSpawn(host, this.args.cwd, base, (exit) => (this.remoteExit = exit), { onSpawn: (p) => (this.remoteProc = p), appEnv }) } : {}),
        ...(resume ? { resume: this.sessionId } : { sessionId: this.sessionId }),
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          ...(this.args.developerInstructions ? { append: this.args.developerInstructions } : {}),
        },
        // Load the user's own settings, CLAUDE.md and permission rules as the CLI would.
        settingSources: ['user', 'project', 'local'],
        // Plus: no reading the private folders (Read rules also keep Grep and Glob out of them).
        ...(privateDeny.length || this.args.denyEdit?.length
          ? { settings: { permissions: { deny: [...privateDeny.map((dir) => `Read(/${dir}/**)`), ...(this.args.denyEdit ?? []).flatMap((g) => [`Edit(${g})`, `Write(${g})`])] } } }
          : {}),
        ...((this.args.disallowedTools?.length || this.args.noEdits) && !this.args.tools?.length
          ? { disallowedTools: [...(this.args.disallowedTools ?? []), ...(this.args.noEdits ? ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] : [])] }
          : {}),
        includePartialMessages: true,
        // The workspace skill library, as a local plugin (on a host: its copy there).
        ...(this.args.skills ? { plugins: [{ type: 'local' as const, path: this.args.skills.pluginDir }] } : {}),
        // The CLI's grey "what you might say next" line, after each turn.
        promptSuggestions: true,
        // Never bypass. 'auto' is Claude Code's own classifier (as in the CLI); whatever it
        // will not approve, and everything in 'default', reaches canUseTool → the tile.
        permissionMode: CLAUDE_MODE[this.args.permissionMode ?? 'auto'],
        ...(this.args.additionalDirectories?.length ? { additionalDirectories: this.args.additionalDirectories } : {}),
        ...(this.args.model ? { model: this.args.model } : {}),
        ...(this.args.effort ? { effort: this.args.effort as never } : {}),
        // Claude in Chrome, as `claude --chrome`: its browser tools (deferred until used) drive the user's Chrome.
        ...(this.args.chrome ? { extraArgs: { chrome: null } } : {}),
        canUseTool: this.canUseTool,
        ...(this.args.tools?.length ? mainAgentOptions(sdk, this.args.tools) : {}),
        // A worker in a project with a research: its tools, as one more MCP server, pre-approved; the rest is as the CLI has it.
        // On a host: the research tools are an MCP server there (the research runtime's bridge), as the CLI runs any.
        ...(this.args.extraTools?.length && !this.args.tools?.length
          ? {
              mcpServers: { research: this.args.researchMcp ? { type: 'stdio' as const, ...this.args.researchMcp } : toolServer(sdk, 'research', this.args.extraTools) },
              allowedTools: this.args.extraTools.map((t) => `mcp__research__${t.name}`),
            }
          : {}),
        stderr: () => {
          /* diagnostics may contain private tool arguments; never forwarded */
        },
      },
    });
    void this.read();
    this.emit({ type: 'sessionStarted', nativeSessionId: this.sessionId, resumed: resume });
  }

  private async *prompts(): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      const next = this.queue.shift();
      if (next) {
        yield next;
        continue;
      }
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = undefined;
    }
  }

  async send(text: string, opts?: { interrupt?: boolean; images?: ImageInput[]; steerId?: string }): Promise<Delivery> {
    if (this.closed || !this.query) throw new Error('Claude session is not connected.');
    // Read before anything changes, so an image that cannot be read leaves the turn as it was.
    const content = opts?.images?.length ? await claudeUserContent(text, opts.images) : text;
    const cmd = !opts?.images?.length ? slashCommandName(text) : undefined;
    this.activeSlashCommand = cmd ? `/${cmd}` : undefined;
    let delivery: Delivery = 'turn';
    let steerUuid: string | undefined;
    if (this.active && opts?.interrupt) {
      // Stop now; the message below then starts the next turn.
      this.interruptRequested = true;
      await this.query.interrupt();
      delivery = 'interrupt';
    } else if (this.active) {
      // Claude Code folds a queued message into the running turn at the next tool boundary.
      // Stamp a UUID so cancel_async_message can withdraw it while it is still queued.
      delivery = 'steer';
      steerUuid = opts?.steerId ?? randomUUID();
      this.pendingSteers.add(steerUuid);
    } else {
      this.beginTurn();
    }
    this.queue.push({
      type: 'user',
      ...(steerUuid ? { uuid: steerUuid } : {}),
      message: { role: 'user', content },
      parent_tool_use_id: null,
    } as SDKUserMessage);
    this.wake?.();
    return delivery;
  }

  async cancelSteer(steerId: string): Promise<boolean> {
    const idx = this.queue.findIndex((m) => m.uuid === steerId);
    if (idx >= 0) {
      this.queue.splice(idx, 1);
      this.pendingSteers.delete(steerId);
      return true;
    }
    if (!this.query || this.closed || !this.pendingSteers.has(steerId)) return false;
    try {
      const fn = (this.query as unknown as { cancelAsyncMessage?: (uuid: string) => Promise<boolean> }).cancelAsyncMessage;
      if (!fn) return false;
      const cancelled = await fn.call(this.query, steerId);
      this.pendingSteers.delete(steerId);
      if (!cancelled) this.emit({ type: 'steerConsumed', steerId });
      return !!cancelled;
    } catch {
      return false;
    }
  }

  async steer(text: string): Promise<boolean> {
    if (this.closed || !this.query || !this.active) return false;
    this.queue.push({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
    } as SDKUserMessage);
    this.wake?.();
    return true;
  }

  private beginTurn(): void {
    if (this.active) return;
    this.active = true;
    this.interruptRequested = false;
    this.apiError = undefined;
    this.retried = false;
    this.emit({ type: 'turnStarted' });
  }

  async respond(requestId: string, response: ApprovalResponse): Promise<void> {
    const p = this.permissions.get(requestId);
    if (!p) throw new Error('This Claude request is no longer pending.');
    if (p.question) {
      if (response.decision === 'deny') {
        p.finish({ behavior: 'deny', message: 'User declined to answer.' });
      } else {
        p.finish({ behavior: 'allow', updatedInput: { ...p.input, answers: response.answers ?? {} } });
      }
    } else if (response.decision === 'allow' || response.decision === 'allow_always') {
      const remember = response.decision === 'allow_always' && !!p.suggestions?.length;
      p.finish({
        behavior: 'allow',
        updatedInput: p.input,
        ...(remember ? { updatedPermissions: p.suggestions } : {}),
      });
    } else {
      p.finish({ behavior: 'deny', message: 'User denied this request in Agent Workspace.' });
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    this.args.permissionMode = mode;
    await this.query?.setPermissionMode(CLAUDE_MODE[mode]);
  }

  /** From the next request on, as /model does (the running turn's next step included). */
  async setModel(model: string | undefined): Promise<void> {
    this.args.model = model;
    await this.query?.setModel(model);
    if (model) this.emit({ type: 'model', model });
  }

  /** Applies thinking/reasoning effort mid-session via Claude Code's flag settings layer. */
  async setEffort(effort: string | undefined): Promise<void> {
    this.args.effort = effort;
    await this.query?.applyFlagSettings({
      effortLevel: (effort ?? null) as 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null,
    });
  }

  async setRemoteControl(on: boolean, name?: string): Promise<{ url?: string }> {
    if (this.closed || !this.query) throw new Error('Claude session is not connected.');
    // The SDK's control request (what the VS Code extension's /remote-control uses); not in its public types yet.
    const q = this.query as unknown as { enableRemoteControl?: (enabled: boolean, name?: string) => Promise<Record<string, unknown>> };
    if (typeof q.enableRemoteControl !== 'function') throw new Error('This Claude Code SDK cannot turn on Remote Control.');
    const res = await q.enableRemoteControl(on, on ? name : undefined);
    return { url: on ? str(res?.session_url) || undefined : undefined };
  }

  /** Claude Code's side question (/btw): from the conversation so far, no tools, never entering it. */
  async askSide(question: string, history: Array<{ question: string; response: string }>): Promise<string> {
    if (this.closed || !this.query) throw new Error('Claude session is not connected.');
    // The SDK's control request (what /btw uses); not in its public types yet.
    const q = this.query as unknown as { askSideQuestion?: (question: string, opts?: { history?: Array<{ question: string; response: string }> }) => Promise<{ response: string } | null> };
    if (typeof q.askSideQuestion !== 'function') throw new Error('This Claude Code SDK cannot answer side questions.');
    const res = await q.askSideQuestion(question, history.length ? { history: history.slice(-20) } : undefined);
    if (!res?.response) throw new Error('Claude Code had nothing to answer from yet: say something to the agent first.');
    return res.response;
  }

  async interrupt(): Promise<void> {
    if (!this.query || !this.active) return;
    this.interruptRequested = true;
    await this.query.interrupt();
  }

  async reloadSkills(): Promise<void> {
    await this.query?.reloadPlugins().catch((e: Error) => console.warn('[claude] skills', e.message));
    void this.refreshCommands();
  }

  /** Fetches full command metadata (descriptions & argument hints) via the SDK control channel. */
  private async refreshCommands(): Promise<void> {
    if (this.closed || !this.query) return;
    const q = this.query as unknown as { supportedCommands?: () => Promise<Array<{ name?: unknown; description?: unknown; argumentHint?: unknown }>> };
    if (typeof q.supportedCommands !== 'function') return;
    try {
      const list = await q.supportedCommands();
      if (this.closed || !Array.isArray(list) || !list.length) return;
      this.emitClaudeCommands(list);
    } catch {
      // Older CLIs without supportedCommands still have the names from init.slash_commands.
    }
  }

  private emitClaudeCommands(items: Array<{ name?: unknown; description?: unknown; argumentHint?: unknown; hint?: unknown }>): void {
    const filtered = items
      .filter((c) => {
        const name = typeof c.name === 'string' ? c.name.trim().replace(/^\//, '') : '';
        return !!name && !this.terminalCommands.has(name);
      })
      .map((c) => {
        const name = typeof c.name === 'string' ? c.name.trim().replace(/^\//, '') : '';
        return {
          name,
          description: c.description,
          hint: c.argumentHint ?? c.hint,
          kind: this.knownSkills.has(name) ? ('skill' as const) : ('command' as const),
        };
      });
    const normalized = slashCommands(filtered);
    if (normalized.length) this.emit({ type: 'commands', commands: normalized });
  }

  run(): RunHandle | undefined {
    return this.closed ? undefined : runOf(this.remoteProc);
  }

  leave(): RunHandle | undefined {
    const run = leaveRun(this.remoteProc);
    if (!run) return undefined;
    // Gone from here: what the SDK does as the app quits stays here, and nothing is answered for the CLI.
    this.closed = true;
    return run;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.cancelPermissions('session closed');
    this.wake?.();
    this.query?.close();
  }

  private cancelPermissions(reason: string): void {
    for (const [id, p] of this.permissions) {
      p.finish({ behavior: 'deny', message: 'Request cancelled.' });
      this.emit({ type: 'requestResolved', requestId: id, reason });
    }
    this.permissions.clear();
  }

  private async read(): Promise<void> {
    try {
      for await (const message of this.query as Query) this.receive(message, false);
      if (!this.closed) this.emit({ type: 'sessionDisconnected', reason: 'Claude process ended.' });
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      const exit = this.remoteExit;
      if (exit && this.args.host && /process exited with code|terminated by signal/i.test(message)) {
        await exit.settled;
        message = remoteExitError(this.args.host, exit, message);
      }
      if (!this.closed) this.emit({ type: 'sessionFailed', error: message });
    } finally {
      this.cancelPermissions('disconnected');
      this.closed = true;
    }
  }

  private canUseTool: CanUseTool = async (tool, input, options) => {
    if (options.signal.aborted) return { behavior: 'deny', message: 'Request cancelled.' };
    const requestId = options.requestId || randomUUID();
    const isQuestion = tool === 'AskUserQuestion' && Array.isArray(input.questions);
    return new Promise<PermissionResult>((resolve) => {
      const finish = (result: PermissionResult) => {
        if (!this.permissions.has(requestId)) return;
        this.permissions.delete(requestId);
        options.signal.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = () => {
        finish({ behavior: 'deny', message: 'Request cancelled.' });
        this.emit({ type: 'requestResolved', requestId, reason: 'cancelled by Claude' });
      };
      const suggestions = options.suppressAlwaysAllowRule ? undefined : options.suggestions;
      this.permissions.set(requestId, { input, suggestions, question: isQuestion, finish });
      options.signal.addEventListener('abort', onAbort, { once: true });
      if (isQuestion) {
        const questions: AttentionQuestion[] = (input.questions as unknown[]).map((q, i) => {
          const r = rec(q);
          return {
            // Claude's AskUserQuestion answers are keyed by question text.
            id: str(r.question) || `q${i}`,
            question: str(r.question),
            header: str(r.header) || undefined,
            multiSelect: r.multiSelect === true,
            allowOther: true,
            options: (Array.isArray(r.options) ? r.options : []).map((o, j) => ({
              id: str(rec(o).label) || `o${j}`,
              label: str(rec(o).label),
              description: str(rec(o).description) || undefined,
            })),
          };
        });
        this.emit({
          type: 'userInputRequested',
          requestId,
          headline: questions[0]?.question || 'Claude has a question',
          questions,
        });
      } else {
        const call = claudeToolCall(tool, input, this.args.cwd);
        // The permission ask can precede the tool_use message; label the tool row now.
        if (options.toolUseID) {
          this.tools.set(options.toolUseID, { name: tool, input });
          this.emit({ type: 'transcriptItem', itemId: options.toolUseID, role: 'tool', text: '', toolStatus: 'awaiting_approval', tool: call });
        }
        const plan = tool === 'ExitPlanMode';
        this.emit({
          type: 'approvalRequested',
          requestId,
          headline: plan ? 'Claude proposes a plan. Approve it to start coding?' : options.title || call.title,
          details: [options.description, options.decisionReason, options.blockedPath && `Outside the allowed paths: ${options.blockedPath}`, call.content.length ? '' : `${tool}\n${JSON.stringify(input, null, 2)}`]
            .filter(Boolean)
            .join('\n'),
          options: plan
            ? [
                { id: 'allow', label: 'Approve plan', kind: 'allow_once' },
                { id: 'deny', label: 'Keep planning', kind: 'reject_once' },
              ]
            : [
                { id: 'allow', label: 'Allow once', kind: 'allow_once' },
                ...(suggestions?.length ? [{ id: 'allow_always', label: 'Always allow (Claude rule)', kind: 'allow_always' as const }] : []),
                { id: 'deny', label: 'Deny', kind: 'reject_once' },
              ],
          highRisk: options.defaultToNo === true,
          toolCallId: options.toolUseID,
          preview: call.content,
        });
      }
    });
  };

  private receive(value: unknown, history: boolean): void {
    const m = rec(value);
    if (m.parent_tool_use_id) {
      // Sub-agent internals stay out of the transcript (the parent tool item sums them up); their tool calls are its steps.
      if (!history) for (const e of this.subtasks.inner(str(m.parent_tool_use_id), m, (name, input) => claudeToolCall(name, input, this.args.cwd).title)) this.emit(e);
      return;
    }
    const type = str(m.type);
    if (type === 'system' && str(m.subtype).startsWith('task_')) {
      if (!history) for (const e of this.subtasks.system(m)) this.emit(e);
      return;
    }
    if (type === 'system' && m.subtype === 'init') {
      const id = str(m.session_id);
      if (id && id !== this.sessionId) {
        this.sessionId = id;
        this.emit({ type: 'sessionStarted', nativeSessionId: id, resumed: !!this.args.resumeNativeSessionId });
      }
      if (str(m.model) && !history) this.emit({ type: 'model', model: str(m.model) });
      if (!history) {
        this.terminalCommands = new Set(Array.isArray(m.terminal_slash_commands) ? m.terminal_slash_commands.map(String) : []);
        this.knownSkills = new Set(Array.isArray(m.skills) ? m.skills.map(String) : []);
        if (Array.isArray(m.slash_commands)) {
          this.emitClaudeCommands(m.slash_commands.map((name) => ({ name: String(name) })));
        }
        // Upgrade with descriptions & argument hints from supportedCommands() asynchronously.
        void this.refreshCommands();
      }
      return;
    }
    if (type === 'system' && m.subtype === 'commands_changed') {
      if (!history && Array.isArray(m.commands)) {
        this.emitClaudeCommands(m.commands.map(rec));
      }
      return;
    }
    if (type === 'system' && m.subtype === 'local_command_output') {
      if (history) return;
      const out = stripAnsi(str(m.content)).trim();
      if (out) {
        this.emit({
          type: 'transcriptItem',
          itemId: str(m.uuid) || `cmd-out-${randomUUID()}`,
          role: 'system',
          text: out,
          commandOutput: { command: this.activeSlashCommand, kind: 'output' },
        });
      }
      return;
    }
    if (type === 'system' && m.subtype === 'informational') {
      if (history) return;
      const out = stripAnsi(str(m.content)).trim();
      const level = str(m.level);
      if (out && (level !== 'info' || !!this.activeSlashCommand)) {
        this.emit({
          type: 'transcriptItem',
          itemId: str(m.uuid) || `cmd-info-${randomUUID()}`,
          role: 'system',
          text: out,
          commandOutput: { command: this.activeSlashCommand, kind: level === 'warning' ? 'error' : 'status' },
        });
      }
      return;
    }
    if (type === 'system' && m.subtype === 'status') {
      if (history) return;
      if (m.status === 'compacting') this.emit({ type: 'progress', text: 'Compacting context…' });
      if (m.compact_result === 'failed') {
        const err = stripAnsi(str(m.compact_error)).trim();
        this.emit({
          type: 'transcriptItem',
          itemId: str(m.uuid) || `compact-err-${randomUUID()}`,
          role: 'system',
          text: err || 'Context compaction failed.',
          commandOutput: { command: '/compact', kind: 'error' },
        });
      }
      return;
    }
    if (type === 'system' && m.subtype === 'compact_boundary') {
      if (history) return;
      const meta = rec(m.compact_metadata);
      const preTokens = typeof meta.pre_tokens === 'number' && meta.pre_tokens > 0 ? meta.pre_tokens : undefined;
      const postTokens = typeof meta.post_tokens === 'number' && meta.post_tokens > 0 ? meta.post_tokens : undefined;
      this.emit({
        type: 'transcriptItem',
        itemId: str(m.uuid) || `compact-${randomUUID()}`,
        role: 'system',
        text: 'Compacted context',
        commandOutput: { command: '/compact', kind: 'status', ...(preTokens ? { preTokens } : {}), ...(postTokens ? { postTokens } : {}) },
      });
      // Pinned context is anchored again after it (workspace: 'compacted').
      this.emit({ type: 'compacted', ...(preTokens ? { preTokens } : {}), ...(postTokens ? { postTokens } : {}) });
      if (postTokens) this.emit({ type: 'usage', context: postTokens });
      return;
    }
    if (type === 'system' && m.subtype === 'api_retry') {
      // Claude Code itself retries overloaded / rate-limited requests with backoff; show the wait.
      if (history) return;
      this.retried = true;
      const code = str(m.error);
      this.emit({
        type: 'retrying',
        kind: code === 'overloaded' ? 'capacity' : code === 'rate_limit' ? 'rate_limit' : (transientKind('', typeof m.error_status === 'number' ? m.error_status : undefined) ?? 'error'),
        attempt: Number(m.attempt) || 1,
        maxAttempts: Number(m.max_retries) || 1,
        delayMs: Number(m.retry_delay_ms) || 0,
      });
      return;
    }
    if (type === 'prompt_suggestion') {
      const text = str(m.suggestion).trim();
      if (text && !history) this.emit({ type: 'suggestion', text });
      return;
    }
    if (type === 'rate_limit_event') {
      const windows = history ? undefined : claudeLimits(m);
      if (windows) this.emit({ type: 'limits', windows });
      return;
    }
    // Output after a result means a queued message started a new turn.
    if ((type === 'stream_event' || type === 'assistant') && !history) this.beginTurn();
    if (type === 'assistant' && str(m.error) && !history) this.apiError = str(m.error);
    if (type === 'stream_event') {
      const event = rec(m.event);
      if (event.type === 'content_block_start' && rec(event.content_block).type === 'text') {
        this.stream = { id: `stream-${randomUUID()}`, text: '' };
      } else if (event.type === 'content_block_delta' && rec(event.delta).type === 'text_delta' && this.stream) {
        const delta = str(rec(event.delta).text);
        this.stream.text += delta;
        this.emit({ type: 'outputDelta', itemId: this.stream.id, role: 'assistant', delta });
      }
      return;
    }
    if (type === 'assistant') {
      const context = history ? undefined : claudeContext(m);
      if (context) this.emit({ type: 'usage', context });
      const content = rec(m.message).content;
      const blocks = Array.isArray(content) ? content : [];
      blocks.forEach((b, i) => {
        const block = rec(b);
        if (block.type === 'text') {
          const text = str(block.text);
          if (!text.trim()) return;
          let itemId = `${str(m.uuid)}:${i}`;
          if (this.stream && text.startsWith(this.stream.text)) {
            itemId = this.stream.id;
            this.stream = undefined;
          }
          this.lastAssistantText = text;
          const model = str(rec(m.message).model).trim();
          this.emit({
            type: 'transcriptItem', itemId, role: 'assistant', text, history,
            ...(model && model !== '<synthetic>' ? { replyModel: { source: 'message' as const, id: model } } : {}),
          });
        } else if (block.type === 'thinking') {
          const text = str(block.thinking);
          if (text.trim()) this.emit({ type: 'transcriptItem', itemId: `${str(m.uuid)}:${i}`, role: 'thought', text, history });
        } else if (block.type === 'tool_use') {
          const tool = str(block.name);
          if (tool === 'AskUserQuestion') return;
          const id = str(block.id);
          const input = rec(block.input);
          this.tools.set(id, { name: tool, input });
          const call = claudeToolCall(tool, input, this.args.cwd);
          // Don't downgrade a row that is already waiting on the user's approval.
          this.emit({ type: 'transcriptItem', itemId: id, role: 'tool', text: '', toolStatus: history ? 'completed' : undefined, tool: call, history });
          if (!history) this.emit({ type: 'progress', text: call.title });
          if (!history && ClaudeSubtasks.isAgentTool(tool)) for (const e of this.subtasks.toolUse(id, input)) this.emit(e);
          const plan = this.plans.onToolUse(id, tool, input);
          if (plan && !history) this.emit({ type: 'planUpdated', entries: plan });
        }
      });
      return;
    }
    if (type === 'user') {
      const uuid = str(m.uuid);
      if (!history && uuid && this.pendingSteers.delete(uuid)) {
        this.emit({ type: 'steerConsumed', steerId: uuid });
      }
      const content = rec(m.message).content;
      if (typeof content === 'string') {
        if (!history) {
          const local = extractLocalCommandOutput(content);
          if (local) {
            this.emit({
              type: 'transcriptItem',
              itemId: str(m.uuid) || `cmd-local-${randomUUID()}`,
              role: 'system',
              text: local.text,
              commandOutput: { command: this.activeSlashCommand, kind: local.kind },
            });
          }
          return;
        }
        const text = cleanUserText(content);
        if (text) this.emit({ type: 'transcriptItem', itemId: str(m.uuid), role: 'user', text, history });
        return;
      }
      const blocks = Array.isArray(content) ? content : [];
      // Images the user sent, read back with the message they came in (live ones the workspace already shows).
      const images: HistoryImage[] = history ? historyImages(blocks) : [];
      let imagesShown = false;
      // Structured output belongs to the message; it is unambiguous only with one tool_result.
      const structured = blocks.filter((b) => rec(b).type === 'tool_result').length === 1 ? (m as { tool_use_result?: unknown }).tool_use_result : undefined;
      for (const b of blocks) {
        const block = rec(b);
        if (block.type === 'tool_result') {
          const id = str(block.tool_use_id);
          const text = toolResultText(block.content).slice(0, 4000);
          const isError = block.is_error === true;
          const denied = /denied|declined|cancelled|rejected/i.test(text) && isError;
          const call = this.tools.get(id);
          const result = call ? claudeToolResult(call.name, call.input, structured, text, isError, this.args.cwd) : undefined;
          this.emit({
            type: 'transcriptItem',
            itemId: id,
            role: 'tool',
            text,
            toolStatus: denied ? 'declined' : isError ? 'failed' : 'completed',
            tool: result && !denied ? { content: result } : undefined,
            history,
          });
          if (call && !history && ClaudeSubtasks.isAgentTool(call.name)) for (const e of this.subtasks.toolResult(id, text, isError)) this.emit(e);
          if (call) {
            const plan = this.plans.onToolResult(id, call.name, structured);
            if (plan && !history) this.emit({ type: 'planUpdated', entries: plan });
          }
        } else if (block.type === 'text' && history) {
          const text = cleanUserText(str(block.text));
          if (text) {
            this.emit({ type: 'transcriptItem', itemId: `${str(m.uuid)}:t`, role: 'user', text, history, ...(images.length && !imagesShown ? { images } : {}) });
            imagesShown = true;
          }
        }
      }
      if (images.length && !imagesShown) this.emit({ type: 'transcriptItem', itemId: `${str(m.uuid)}:t`, role: 'user', text: '', history, images });
      return;
    }
    if (type === 'result') {
      if (history) return;
      // One result per turn, however many messages were folded into it.
      this.active = false;
      this.activeSlashCommand = undefined;
      const success = m.subtype === 'success' && m.is_error !== true;
      const status = this.interruptRequested ? 'interrupted' : success ? 'completed' : 'failed';
      this.interruptRequested = false;
      // An API error ends as a 'success' result with is_error, its message in `result` ("API Error: 529 …").
      const usage = claudeResultUsage(m);
      if (usage) this.emit(usage);
      const error = success ? undefined : (Array.isArray(m.errors) ? m.errors.map(str).join('\n') : '') || (m.is_error === true ? str(m.result) : '') || str(m.subtype);
      this.emit({
        type: 'turnCompleted',
        status,
        finalText: str(m.result) || this.lastAssistantText,
        error,
        ...(status === 'failed' ? { transient: claudeTransient(this.apiError, error), retried: this.retried } : {}),
      });
      this.lastAssistantText = '';
    }
  }
}

/** Removes terminal ANSI CSI/OSC color and cursor escape codes from local slash-command output. */
export function stripAnsi(text: string): string {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

/** Extracts `<local-command-stdout>` / `<local-command-stderr>` emitted by older Claude CLIs during live turns. */
export function extractLocalCommandOutput(raw: string): { kind: 'output' | 'error'; text: string } | undefined {
  const err = [...raw.matchAll(/<local-command-stderr>([\s\S]*?)<\/local-command-stderr>/g)]
    .map((m) => stripAnsi(m[1]).trim())
    .filter(Boolean)
    .join('\n');
  if (err) return { kind: 'error', text: err };
  const out = [...raw.matchAll(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/g)]
    .map((m) => stripAnsi(m[1]).trim())
    .filter(Boolean)
    .join('\n');
  if (out) return { kind: 'output', text: out };
  return undefined;
}
