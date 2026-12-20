// The research tools on the research's own machine: the research runtime serves them (src/main/research-tools.ts,
// the same tools the app serves) to the agents there while the app is away, through ResearchHost implemented
// here over the research's files and the agents' runs.
//
//   reading and changing the tree, notes, memory, views   the research's files (.research/), as the app does
//   telling an agent something                             a Codex agent: a turn on its thread in Codex's daemon; any
//                                                          other: written into its run as a turn when it is between
//                                                          turns, else queued; an agent whose CLI has stopped is
//                                                          started again on its conversation
//   starting an agent for a node                           a Codex thread in its daemon (codex-daemon.ts), or a new
//                                                          run of its CLI here (launch.ts)
//   deciding a permission request passed to the lead       answered in the requesting run
//   what only the app can do (switching an agent's CLI,    noted for the app, done when it is back
//   the lead working hands-on)
//
// Agents started here are kept in launched.json; the app takes them over when it is back.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { AGENT_NAMES } from '../main/store';
import { appendApproval, readApprovals, readNotes, readResearch, writeNote, writeResearch } from '../main/research';
import { researchBrief, researchTools, roleInstructions, type ResearchHost } from '../main/research-tools';
import type { WorkspaceTool } from '../main/main-agent';
import type { RunProtocol, ToolCallInRun } from '../main/away-run';
import { aspectOf, asksTo, type ResearchApprovalRecord, type ResearchDoc, type ResearchNotes } from '../shared/research';
import type { AgentProvider, CodingProvider, PermissionMode, Project, Task } from '../shared/types';
import { RunFollower } from './follow';
import { launch } from './launch';
import { CodexDaemon } from './codex-daemon';
import { codexPolicy, workspaceSandbox } from '../main/providers/codex';
import { PY_BRIDGE, PY_BRIDGE_FILE } from '../main/providers/acp-mcp';
import { turnLine, writeToRun } from './look';
import type { Paths, WatchFile, WatchResearch } from './research-runtime';
import { runtimeToolsEnv } from './tools-env';
import { allowedProgram, autoAllow } from '../main/providers/acp-approvals';

/** The app touches a run's `alive` while connected to it: it answers the run itself then. */
const APP_NEAR_MS = 30_000;

/** An agent the runtime started (or started again), for the app to take over. */
export interface LaunchedAgent {
  researchId: string;
  task: Task;
  runId: string;
  protocol: RunProtocol;
  sessionId: string;
  /** The node it works on (unset: the lead). */
  nodeId?: string;
  /** Started again on an agent the app knows (its conversation): the app's agent goes on in this run. */
  resumed?: boolean;
  /** Not in a team: started from a phone in a folder here (its CLI starts with its first message). */
  plain?: { dir: string; project: string; projectId?: string; isolate?: boolean };
  createdAt: string;
}

/** Something only the app can do, asked while it was away: done when it is back. */
export interface InboxItem {
  at: string;
  researchId: string;
  kind: 'switch' | 'hands_on' | 'ask_user' | 'allow_program';
  taskId: string;
  provider?: CodingProvider;
  on?: boolean;
  /** For ask_user: the request (its run and key) left for the user. */
  request?: string;
  /** For allow_program: the program allowed for the agent's session (from a phone). */
  program?: string;
  text?: string;
}

type Rec = Record<string, unknown>;

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
};
const writeJson = (file: string, value: unknown) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1));
  renameSync(`${file}.tmp`, file);
};

export class HostResearch implements ResearchHost {
  /** The app's link: while it is linked, the app does what the runtime would do on its own. */
  link?: { linked: boolean };
  /** Codex's daemon here, followed while the app is away (its Codex agents' threads). */
  readonly daemon = new CodexDaemon();
  private followers = new Map<string, RunFollower>();
  /** Calls being answered now (by run key). */
  private busy = new Set<string>();
  /** Messages waiting for their agent to be between turns. */
  private outbox: Array<{ taskId: string; text: string }>;
  /** Permission requests already passed to a lead. */
  private routed: Set<string>;

  constructor(
    readonly paths: Paths,
    private watch: () => WatchFile | null,
    private opts: { launchCommand?: (provider: AgentProvider) => string | undefined } = {},
  ) {
    this.outbox = readJson(join(paths.base, 'outbox.json'), []);
    this.routed = new Set(readJson<string[]>(join(paths.base, 'routed.json'), []));
  }

  // ------------------------------------------------------------------ what is here

  launched(): LaunchedAgent[] {
    return readJson<LaunchedAgent[]>(join(this.paths.base, 'launched.json'), []);
  }

  private saveLaunched(list: LaunchedAgent[]): void {
    writeJson(join(this.paths.base, 'launched.json'), list);
  }

  private research(id: string): WatchResearch | undefined {
    return this.watch()?.researches.find((r) => r.id === id);
  }

  private project(r: WatchResearch): Project {
    return { projectId: r.projectId ?? r.id, name: r.project ?? r.id, rootPath: r.dir, createdAt: '', updatedAt: '' } as unknown as Project;
  }

  /** Every agent here (the app's, and those started here), with its run. */
  agents(): Array<{ research: WatchResearch; task: Task; runId?: string; protocol: RunProtocol; sessionId?: string; lead: boolean }> {
    const out: ReturnType<HostResearch['agents']> = [];
    const launched = this.launched();
    for (const r of this.watch()?.researches ?? []) {
      for (const a of r.agents) {
        const again = launched.filter((l) => l.task.taskId === a.taskId).at(-1);
        const task = a.task ?? ({ taskId: a.taskId, alias: a.alias, provider: 'claude', cwd: r.dir } as Task);
        out.push({ research: r, task, runId: again?.runId ?? a.runId, protocol: again?.protocol ?? a.protocol, sessionId: again?.sessionId ?? a.sessionId, lead: !!a.lead });
      }
      for (const l of launched) if (l.researchId === r.id && !l.resumed && !out.some((x) => x.task.taskId === l.task.taskId)) out.push({ research: r, task: l.task, runId: l.runId, protocol: l.protocol, sessionId: l.sessionId, lead: !l.nodeId });
    }
    // Started from a phone in a folder the app does not watch yet.
    const watched = new Set((this.watch()?.researches ?? []).map((r) => r.id));
    for (const l of launched)
      if (l.plain && !watched.has(l.researchId) && !out.some((x) => x.task.taskId === l.task.taskId))
        out.push({ research: { id: l.researchId, plain: true, dir: l.plain.dir, projectId: l.plain.projectId ?? l.task.projectId, project: l.plain.project, agents: [] }, task: l.task, runId: l.runId, protocol: l.protocol, sessionId: l.sessionId, lead: false });
    return out;
  }

  private agent(taskId: string) {
    return this.agents().find((a) => a.task.taskId === taskId);
  }

  follower(runId: string, protocol: RunProtocol): RunFollower {
    let f = this.followers.get(runId);
    if (!f) this.followers.set(runId, (f = new RunFollower(join(this.paths.runs, runId), protocol)));
    return f;
  }

  private appNear(runId: string): boolean {
    if (this.link?.linked) return true;
    try {
      return Date.now() - statSync(join(this.paths.runs, runId, 'alive')).mtimeMs < APP_NEAR_MS;
    } catch {
      return false;
    }
  }

  private lang(): 'en' | 'zh' {
    return this.watch()?.language === 'zh' ? 'zh' : 'en';
  }

  // ------------------------------------------------------------------ every few seconds while the app is away

  /** Follows every run; where the app is away, answers its tool calls, passes its requests on, delivers its messages. */
  tick(): void {
    // The app back: it follows the Codex threads itself.
    if (this.link?.linked) this.daemon.release();
    for (const a of this.agents()) {
      if (this.onDaemon(a)) {
        if (this.link?.linked) continue;
        void this.daemon.follow(a.sessionId!).then(
          (t) => {
            for (const [key, req] of t.requests) this.passOn(a, key, req.headline);
          },
          () => {},
        );
        continue;
      }
      if (!a.runId || !existsSync(join(this.paths.runs, a.runId))) continue;
      const f = this.follower(a.runId, a.protocol);
      f.poll();
      if (this.appNear(a.runId)) continue;
      // An ACP CLI asking to run a research tool (served as its MCP server): allowed, as the app does.
      for (const [key, call] of f.calls) if (call.via === 'permit' && !this.busy.has(`${a.runId}:${key}`)) void this.answer(a.task.taskId, a.runId, f, key, call);
      for (const [key, req] of [...f.requests]) {
        // What the app would allow without asking (acp-approvals.ts): allowed here too.
        const allow = req.request.options.find((o) => o.kind === 'allow_once') ?? req.request.options.find((o) => o.kind === 'allow_always' && !allowedProgram(o.id));
        if (allow && autoAllow(req.request.tool, (a.task.permissionMode ?? this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode, this.programsOf(a.task))) {
          writeToRun(join(this.paths.runs, a.runId), req.request.answer(allow.id));
          f.markAnswered(key);
          continue;
        }
        this.passOn(a, key, req.request.headline);
      }
    }
    this.deliverQueued();
  }

  /** A Codex agent: its thread is in Codex's daemon here (no run of the app's). */
  private onDaemon(a: { protocol: RunProtocol; runId?: string; sessionId?: string }): boolean {
    return a.protocol === 'codex' && !a.runId && !!a.sessionId;
  }

  // ------------------------------------------------------------------ for remote access (a phone, while the app is away)

  /** An agent here as a phone sees it: the phase of its turn, what it said, and what it waits on. */
  lookAt(taskId: string): { phase: import('../shared/research-health').RunPhase; said: string[]; activity?: { text: string; kind?: string }; requests: Array<{ key: string; headline: string; details?: string; options: Array<{ id: string; label: string; kind?: string }> }> } | undefined {
    const a = this.agent(taskId);
    if (!a) return undefined;
    if (this.onDaemon(a)) {
      const t = this.daemon.threads.get(a.sessionId!);
      if (!t) void this.daemon.follow(a.sessionId!).catch(() => {});
      return {
        phase: t?.phase ?? 'idle',
        said: t?.said ?? [],
        ...(t?.activity ? { activity: t.activity } : {}),
        requests: [...(t?.requests.values() ?? [])].map((r) => ({ key: r.key, headline: r.headline, options: [{ id: 'accept', label: 'Allow', kind: 'allow_once' }, { id: 'decline', label: 'Deny', kind: 'reject_once' }] })),
      };
    }
    if (!a.runId) return { phase: 'idle', said: [], requests: [] };
    const f = this.follower(a.runId, a.protocol);
    f.poll();
    return {
      phase: f.phase,
      said: f.said,
      ...(f.activity ? { activity: f.activity } : {}),
      requests: [...f.requests.values()].map((r) => ({ key: r.key, headline: r.request.headline, ...(r.request.details ? { details: r.request.details } : {}), options: r.request.options.map((o) => ({ id: o.id, label: o.label, kind: o.kind })) })),
    };
  }

  /** Answers a request an agent here waits on, with one of its options. */
  answerRequest(taskId: string, key: string, optionId: string): void {
    const a = this.agent(taskId);
    if (!a) throw new Error('That agent is not on this machine.');
    if (this.onDaemon(a)) {
      const r = this.daemon.threads.get(a.sessionId!)?.requests.get(key);
      if (!r) throw new Error('That request is no longer waiting.');
      return r.answer(optionId === 'accept' || optionId === 'acceptForSession');
    }
    if (!a.runId) throw new Error('That request is no longer waiting.');
    const f = this.follower(a.runId, a.protocol);
    f.poll();
    const r = f.requests.get(key);
    if (!r) throw new Error('That request is no longer waiting.');
    writeToRun(join(this.paths.runs, a.runId), r.request.answer(optionId));
    f.markAnswered(key);
    // "Allow git commands for this session" (from a phone): its commands allowed here from now on, and the app told.
    const program = allowedProgram(optionId);
    if (program && !this.programsOf(a.task).includes(program)) {
      const list = { ...this.allowed(), [a.task.taskId]: [...(this.allowed()[a.task.taskId] ?? []), program] };
      writeJson(join(this.paths.base, 'programs.json'), list);
      this.noteForApp({ researchId: a.research.id, kind: 'allow_program', taskId: a.task.taskId, program });
    }
  }

  private allowed(): Record<string, string[]> {
    return readJson<Record<string, string[]>>(join(this.paths.base, 'programs.json'), {});
  }

  /** The programs allowed for an agent's session: by the app (its task), and from a phone while the app was away. */
  private programsOf(task: Task): string[] {
    const fromApp = task.allowPrograms && task.allowPrograms.session === task.sessionLocalId ? task.allowPrograms.programs : [];
    return [...new Set([...fromApp, ...(this.allowed()[task.taskId] ?? [])])];
  }

  /** Stops an agent's turn here (Claude Code, Codex, ACP CLIs, each in its own protocol). */
  interrupt(taskId: string): void {
    const a = this.agent(taskId);
    if (!a) throw new Error('That agent is not on this machine.');
    if (this.onDaemon(a)) return void this.daemon.threads.get(a.sessionId!)?.interrupt().catch(() => {});
    if (!a.runId || !a.sessionId) throw new Error('Nothing to stop.');
    const line =
      a.protocol === 'claude'
        ? JSON.stringify({ type: 'control_request', request_id: `amw-stop-${Date.now()}`, request: { subtype: 'interrupt' } })
        : a.protocol === 'acp'
          ? JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: a.sessionId } })
          : '';
    if (!line) throw new Error('Nothing to stop.');
    writeToRun(join(this.paths.runs, a.runId), line);
  }

  /** What a Codex agent's thread shows now (for the health checks), while the runtime follows it. */
  daemonLook(taskId: string): { phase: import('../shared/research-health').RunPhase; lastOutputAt: number; text?: string } | undefined {
    const a = this.agent(taskId);
    const t = a?.sessionId ? this.daemon.threads.get(a.sessionId) : undefined;
    return t ? { phase: t.phase, lastOutputAt: t.lastAt, ...(t.error ? { text: t.error } : {}) } : undefined;
  }

  /** Answers a research tool call in the run that made it. */
  private async answer(taskId: string, runId: string, f: RunFollower, key: string, call: ToolCallInRun): Promise<void> {
    const mark = `${runId}:${key}`;
    this.busy.add(mark);
    const dir = join(this.paths.runs, runId);
    try {
      writeToRun(dir, call.answer());
      f.markAnswered(key);
    } catch (error) {
      console.error(new Date().toISOString(), 'answer failed', taskId, key, error);
    } finally {
      this.busy.delete(mark);
    }
  }

  /** A permission request of an agent here, passed to the research's lead (once) unless the research keeps them for the user. */
  private passOn(a: ReturnType<HostResearch['agents']>[number], key: string, headline: string): void {
    const id = `run:${a.task.taskId}:${key}`;
    // A plain agent (not in a team) has no lead: its requests wait for the user (the phone, or the app).
    if (this.routed.has(id) || a.lead || a.research.plain) return;
    const doc = this.researchGet(a.research.id);
    const node = doc?.nodes.find((n) => n.taskId === a.task.taskId);
    this.routed.add(id);
    writeJson(join(this.paths.base, 'routed.json'), [...this.routed].slice(-200));
    if (!doc || asksTo(doc, node) === 'user') return;
    const lead = this.agents().find((x) => x.research.id === a.research.id && x.lead);
    if (!lead) return;
    const zh = this.lang() === 'zh';
    this.tell(
      lead.task.taskId,
      zh
        ? `【权限请求】${a.task.alias} 想要：${headline}。用 research_approve（request: "${id}"，decision: allow / deny / ask_user）决定；拿不准就交给用户（ask_user）。`
        : `[Permission request] ${a.task.alias} wants to: ${headline}. Decide with research_approve (request: "${id}", decision: allow / deny / ask_user); when unsure, leave it to the user (ask_user).`,
    );
  }

  // ------------------------------------------------------------------ telling agents

  /**
   * A message for an agent: written into its run as a turn when it is between turns (and the app away), queued
   * while it works; an agent whose CLI has stopped is started again on its conversation with it.
   */
  tell(taskId: string, text: string): 'sent' | 'queued' | 'started' {
    const a = this.agent(taskId);
    if (!a) throw new Error('That agent is not on this machine.');
    if (this.onDaemon(a)) {
      const t = this.daemon.threads.get(a.sessionId!);
      if (t?.idle) {
        void t.give(text).catch((e) => console.error(new Date().toISOString(), 'could not give a turn', taskId, e));
        return 'sent';
      }
      // Followed first (its thread resumed here), then given the turn when it is between turns.
      void this.daemon.follow(a.sessionId!).catch(() => {});
      this.outbox.push({ taskId, text });
      writeJson(join(this.paths.base, 'outbox.json'), this.outbox);
      return 'queued';
    }
    const alive = !!a.runId && existsSync(join(this.paths.runs, a.runId)) && !existsSync(join(this.paths.runs, a.runId, 'exit'));
    if (alive) {
      const f = this.follower(a.runId!, a.protocol);
      f.poll();
      if (f.idle && !this.appNear(a.runId!) && a.sessionId) {
        writeToRun(join(this.paths.runs, a.runId!), turnLine(a.protocol, a.sessionId, text, 2_100_000_000 + Math.floor(Math.random() * 1e8)));
        f.phase = 'working';
        return 'sent';
      }
      this.outbox.push({ taskId, text });
      writeJson(join(this.paths.base, 'outbox.json'), this.outbox);
      return 'queued';
    }
    void this.startAgain(a, text).catch((e) => console.error(new Date().toISOString(), 'could not start again', taskId, e));
    return 'started';
  }

  private deliverQueued(): void {
    if (!this.outbox.length) return;
    const keep: typeof this.outbox = [];
    for (const m of this.outbox) {
      const a = this.agent(m.taskId);
      if (a && this.onDaemon(a) && !this.link?.linked) {
        const t = this.daemon.threads.get(a.sessionId!);
        if (t?.idle && !keep.some((k) => k.taskId === m.taskId)) void t.give(m.text).catch(() => {});
        else keep.push(m);
        continue;
      }
      if (!a?.runId || !a.sessionId) continue;
      const f = this.follower(a.runId, a.protocol);
      if (f.idle && !this.appNear(a.runId) && existsSync(join(this.paths.runs, a.runId)) && !keep.some((k) => k.taskId === m.taskId)) {
        writeToRun(join(this.paths.runs, a.runId), turnLine(a.protocol, a.sessionId, m.text, 2_100_000_000 + Math.floor(Math.random() * 1e8)));
        f.phase = 'working';
      } else keep.push(m);
    }
    this.outbox = keep;
    writeJson(join(this.paths.base, 'outbox.json'), this.outbox);
  }

  /** An agent whose CLI is not running here: started again on its conversation, with `message` as its turn. */
  private async startAgain(a: ReturnType<HostResearch['agents']>[number], message: string): Promise<void> {
    const pending = this.launched().find((l) => l.task.taskId === a.task.taskId && l.plain && !l.runId && !l.sessionId);
    if (pending) return this.startPlain(pending, message);
    const doc = this.researchGet(a.research.id);
    if (!doc) throw new Error('The research is gone.');
    const node = doc.nodes.find((n) => n.taskId === a.task.taskId);
    const role = a.lead ? 'lead' : node?.type === 'experiment' ? 'experiment' : 'aspect';
    const got = await launch(
      {
        provider: a.task.provider,
        taskId: a.task.taskId,
        cwd: a.task.cwd || a.research.dir,
        instructions: roleInstructions(doc, role, a.task.taskId, this.lang(), this.researchNotes(a.research.id)),
        message,
        ...(a.sessionId ? { resume: a.sessionId } : {}),
        ...(a.task.model ? { model: a.task.model } : {}),
        permissionMode: (a.task.permissionMode ?? this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode,
        tools: this.tools(a.task.taskId),
        command: this.opts.launchCommand?.(a.task.provider),
      },
      this.paths.runs,
      (runId, protocol) => this.follower(runId, protocol),
    );
    const list = this.launched();
    list.push({ researchId: a.research.id, task: a.task, runId: got.runId, protocol: got.protocol, sessionId: got.sessionId || a.sessionId || '', ...(node ? { nodeId: node.id } : {}), resumed: true, createdAt: new Date().toISOString() });
    this.saveLaunched(list);
  }

  // ------------------------------------------------------------------ tool calls

  tools(taskId: string): WorkspaceTool[] {
    return researchTools(this, { kind: 'agent', taskId });
  }

  list(taskId: string): Array<{ name: string; description: string; inputSchema: unknown }> {
    return this.tools(taskId).map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.schema) }));
  }

  async call(taskId: string, name: string, args: Rec): Promise<{ text: string; isError?: boolean }> {
    const tool = this.tools(taskId).find((t) => t.name === name || name.endsWith(`_${t.name}`) || name.endsWith(`__${t.name}`));
    if (!tool) return { text: `Unknown tool: ${name}`, isError: true };
    const parsed = tool.schema.safeParse(args ?? {});
    if (!parsed.success) return { text: `Invalid arguments: ${parsed.error.message}`, isError: true };
    try {
      return { text: await tool.run(parsed.data as Rec) };
    } catch (error) {
      return { text: (error as Error).message || String(error), isError: true };
    }
  }

  // ------------------------------------------------------------------ ResearchHost

  researchList(): ReturnType<ResearchHost['researchList']> {
    const agents = this.agents();
    // Teams only: a project's plain agents are here for remote access, not as a research.
    return (this.watch()?.researches ?? []).filter((r) => !r.plain).map((r) => ({
      id: r.id,
      projectId: r.projectId ?? r.id,
      project: r.project ?? r.id,
      ...(r.sub ? { dir: r.sub } : {}),
      title: this.researchGet(r.id)?.title ?? '',
      taskIds: agents.filter((a) => a.research.id === r.id).map((a) => a.task.taskId),
    }));
  }

  allProjects(): Array<{ projectId: string; name: string }> {
    const seen = new Map<string, string>();
    for (const r of this.watch()?.researches ?? []) seen.set(r.projectId ?? r.id, r.project ?? r.id);
    return [...seen].map(([projectId, name]) => ({ projectId, name }));
  }

  researchGet(id: string): ResearchDoc | null {
    const r = this.research(id);
    return r ? readResearch(this.project(r)) : null;
  }

  researchSave(id: string, doc: ResearchDoc): ResearchDoc {
    const r = this.research(id);
    if (!r) throw new Error('That research is not on this machine.');
    const next = { ...doc, updatedAt: new Date().toISOString() };
    writeResearch(this.project(r), next);
    return next;
  }

  async researchTell(fromTaskId: string | undefined, toTaskId: string, text: string): Promise<string> {
    const to = this.agent(toTaskId);
    if (!to) throw new Error('That agent is not in a research on this machine.');
    const from = fromTaskId ? this.agent(fromTaskId)?.task.alias : undefined;
    const zh = this.lang() === 'zh';
    const how = this.tell(toTaskId, `${from ? (zh ? `【来自 ${from}】` : `[From ${from}] `) : ''}${text}`);
    return how === 'queued' ? `${to.task.alias} (busy now; it gets the message when its turn ends)` : to.task.alias;
  }

  async researchCreate(): Promise<ResearchDoc> {
    throw new Error('A new research is created from the app.');
  }

  async researchStartAgent(id: string, nodeId: string, opts: { isolate: boolean; message?: string; provider?: CodingProvider }): Promise<Task> {
    const r = this.research(id);
    const doc = this.researchGet(id);
    const node = doc?.nodes.find((n) => n.id === nodeId);
    if (!r || !doc || !node) throw new Error('That node is not in the research.');
    const aspect = aspectOf(doc, node);
    const provider = (opts.provider ?? node.provider ?? aspect?.provider ?? doc.policy?.provider ?? this.watch()?.defaults?.provider ?? 'claude') as CodingProvider;
    const lang = this.lang();
    const taskId = `t-${randomUUID().slice(0, 8)}`;
    const alias = this.freeAlias();
    let cwd = r.dir;
    let worktree: Task['worktree'];
    if (opts.isolate) ({ cwd, worktree } = this.worktree(r.dir, node.title, taskId));
    const now = new Date().toISOString();
    const task = { taskId, alias, name: node.title, title: node.title, projectId: r.projectId ?? r.id, provider, status: 'running', summary: '', cwd, ...(this.watch()?.host ? { host: this.watch()!.host } : {}), ...(worktree ? { worktree } : {}), researchAgent: true, createdAt: now, updatedAt: now } as Task;
    // Linked before it starts, so its instructions know its place.
    const linked = { ...doc, nodes: doc.nodes.map((n) => (n.id === nodeId ? { ...n, taskId } : n)) };
    this.researchSave(id, linked);
    const notes = this.researchNotes(id);
    const role = node.type === 'experiment' ? 'experiment' : 'aspect';
    if (provider === 'codex') {
      // A thread in Codex's daemon here, with the research tools as its MCP server: it goes on by itself.
      const threadId = await this.daemon.start(
        {
          cwd,
          ...codexPolicy((this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode),
          ...workspaceSandbox(cwd, 'host'),
          developerInstructions: roleInstructions(linked, role, taskId, lang, notes),
          config: { mcp_servers: { research: { command: 'python3', args: [this.bridge()], env: { AMW_TASK_ID: taskId, ...runtimeToolsEnv() }, default_tools_approval_mode: 'approve' } } },
          ...(this.watch()?.defaults?.models?.codex ? { model: this.watch()!.defaults!.models!.codex } : {}),
        },
        researchBrief(linked, node, lang, opts.message, notes),
      );
      const after0 = this.researchGet(id) ?? linked;
      this.researchSave(id, { ...after0, nodes: after0.nodes.map((n) => (n.id === nodeId ? { ...n, taskId, session: { provider, id: threadId, ...(this.watch()?.host ? { host: this.watch()!.host } : {}), cwd, name: alias, title: node.title } } : n)) });
      const list0 = this.launched();
      list0.push({ researchId: id, task, runId: '', protocol: 'codex', sessionId: threadId, nodeId, createdAt: now });
      this.saveLaunched(list0);
      return task;
    }
    const got = await launch(
      {
        provider,
        taskId,
        cwd,
        instructions: roleInstructions(linked, role, taskId, lang, notes),
        message: researchBrief(linked, node, lang, opts.message, notes),
        permissionMode: (this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode,
        ...(this.watch()?.defaults?.models?.[provider] ? { model: this.watch()!.defaults!.models![provider] } : {}),
        tools: this.tools(taskId),
        command: this.opts.launchCommand?.(provider),
      },
      this.paths.runs,
      (runId, protocol) => this.follower(runId, protocol),
    );
    // Its conversation, for any app to find it (and for this one to take it over).
    const after = this.researchGet(id) ?? linked;
    this.researchSave(id, { ...after, nodes: after.nodes.map((n) => (n.id === nodeId ? { ...n, taskId, ...(got.sessionId ? { session: { provider, id: got.sessionId, ...(this.watch()?.host ? { host: this.watch()!.host } : {}), cwd, name: alias, title: node.title } } : {}) } : n)) });
    const list = this.launched();
    list.push({ researchId: id, task, runId: got.runId, protocol: got.protocol, sessionId: got.sessionId, nodeId, createdAt: now });
    this.saveLaunched(list);
    return task;
  }

  /** A git worktree of the repository holding `dir`, for an agent of its own (its folder in it, and the worktree). */
  private worktree(dir: string, title: string, taskId: string): { cwd: string; worktree: NonNullable<Task['worktree']> } {
    const root = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const baseRef = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'agent'}-${taskId.slice(2)}`;
    const parent = root.slice(0, root.lastIndexOf('/')) || '/';
    const path = `${parent}/.amw-worktrees/${root.slice(root.lastIndexOf('/') + 1)}-${slug}`;
    execFileSync('mkdir', ['-p', `${parent}/.amw-worktrees`]);
    execFileSync('git', ['-C', root, 'worktree', 'add', '-b', `amw/${slug}`, path, baseRef]);
    const rel = dir.startsWith(`${root}/`) ? dir.slice(root.length + 1) : '';
    return { cwd: rel ? `${path}/${rel}` : path, worktree: { path, branch: `amw/${slug}`, baseRef, parentRepo: root, ...(this.watch()?.host ? { host: this.watch()!.host } : {}) } };
  }

  /** A name no agent in the app or here has. */
  private freeAlias(): string {
    const taken = new Set([...(this.watch()?.aliases ?? []), ...this.launched().map((l) => l.task.alias)]);
    const names = AGENT_NAMES[this.lang()];
    for (let n = 0; ; n++) {
      const name = `${names[n % names.length]}${n >= names.length ? Math.floor(n / names.length) + 1 : ''}`;
      if (!taken.has(name)) return name;
    }
  }

  /** The projects here the app knows (a folder each), from what it watches. */
  projectsHere(): Array<{ id: string; name: string; dir: string }> {
    const out = new Map<string, { id: string; name: string; dir: string }>();
    for (const r of this.watch()?.researches ?? []) {
      const id = r.projectId ?? r.id;
      const dir = r.sub && r.dir.endsWith(`/${r.sub}`) ? r.dir.slice(0, -r.sub.length - 1) : r.dir;
      if (!out.has(id)) out.set(id, { id, name: r.project ?? id, dir });
    }
    for (const l of this.launched()) if (l.plain?.projectId && !out.has(l.plain.projectId)) out.set(l.plain.projectId, { id: l.plain.projectId, name: l.plain.project, dir: l.plain.dir });
    return [...out.values()];
  }

  /**
   * A new agent (not in a team) from a phone while the app is away: in a project here or a folder, in a worktree
   * of its own if asked. Its CLI starts with its first message; the app takes it over when it is back.
   */
  newPlain(opts: { projectId?: string; path?: string; provider: AgentProvider; isolate: boolean }): Task {
    let dir: string;
    let project: string;
    let projectId: string | undefined;
    if (opts.projectId) {
      const p = this.projectsHere().find((x) => x.id === opts.projectId);
      if (!p) throw new Error('No such project.');
      ({ dir, name: project, id: projectId } = p);
    } else {
      dir = String(opts.path ?? '').replace(/\/+$/, '') || '/';
      if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('That folder is not on this machine.');
      const known = this.projectsHere().find((x) => x.dir === dir);
      project = known?.name ?? (dir.slice(dir.lastIndexOf('/') + 1) || dir);
      projectId = known?.id;
    }
    const taskId = `t-${randomUUID().slice(0, 8)}`;
    const alias = this.freeAlias();
    let cwd = dir;
    let worktree: Task['worktree'];
    if (opts.isolate) ({ cwd, worktree } = this.worktree(dir, alias, taskId));
    const now = new Date().toISOString();
    const host = this.watch()?.host;
    const task = { taskId, alias, name: '', title: '', projectId: projectId ?? `path:${dir}`, provider: opts.provider, status: 'idle', summary: '', cwd, ...(host ? { host } : {}), ...(worktree ? { worktree } : {}), createdAt: now, updatedAt: now } as Task;
    const list = this.launched();
    list.push({ researchId: `plain:${projectId ?? `path:${dir}`}`, task, runId: '', protocol: (opts.provider === 'codex' ? 'codex' : opts.provider === 'claude' ? 'claude' : 'acp') as RunProtocol, sessionId: '', plain: { dir, project, ...(projectId ? { projectId } : {}), isolate: opts.isolate }, createdAt: now });
    this.saveLaunched(list);
    return task;
  }

  /** A phone's new agent given its first message: its CLI started here with it (no research tools). */
  private async startPlain(l: LaunchedAgent, message: string): Promise<void> {
    const mode = (l.task.permissionMode ?? this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode;
    const model = this.watch()?.defaults?.models?.[l.task.provider];
    let got: { runId: string; protocol: RunProtocol; sessionId: string };
    if (l.task.provider === 'codex') {
      const threadId = await this.daemon.start({ cwd: l.task.cwd, ...codexPolicy(mode), ...workspaceSandbox(l.task.cwd!, 'host'), ...(model ? { model } : {}) }, message);
      got = { runId: '', protocol: 'codex', sessionId: threadId };
    } else
      got = await launch(
        { provider: l.task.provider, taskId: l.task.taskId, cwd: l.task.cwd!, instructions: '', message, ...(model ? { model } : {}), permissionMode: mode, tools: [], command: this.opts.launchCommand?.(l.task.provider) },
        this.paths.runs,
        (runId, protocol) => this.follower(runId, protocol),
      );
    const list = this.launched().map((x) => (x.task.taskId === l.task.taskId && !x.runId && !x.sessionId ? { ...x, ...got, task: { ...x.task, status: 'running' as const, updatedAt: new Date().toISOString() } } : x));
    this.saveLaunched(list);
  }

  /** The research tools' MCP bridge here (content-addressed, in ~/.agent-workspace/bin). */
  private bridge(): string {
    const dir = join(process.env.HOME || homedir(), '.agent-workspace', 'bin');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, PY_BRIDGE_FILE);
    if (!existsSync(file)) writeFileSync(file, PY_BRIDGE, { mode: 0o700 });
    return file;
  }

  findTaskById(taskId: string): Task | undefined {
    return this.agent(taskId)?.task;
  }

  async codeAt(taskId: string): Promise<{ commit?: string; branch?: string; dirty?: boolean; cwd: string; host?: string } | undefined> {
    const t = this.agent(taskId)?.task;
    if (!t?.cwd) return undefined;
    const git = (args: string[]) => {
      try {
        return execFileSync('git', ['-C', t.cwd, ...args], { encoding: 'utf8' }).trim();
      } catch {
        return '';
      }
    };
    const commit = git(['rev-parse', 'HEAD']);
    if (!commit) return { cwd: t.cwd };
    return { commit, branch: git(['rev-parse', '--abbrev-ref', 'HEAD']) || undefined, dirty: !!git(['status', '--porcelain']), cwd: t.cwd, ...(t.host ? { host: t.host } : {}) };
  }

  private noteForApp(item: Omit<InboxItem, 'at'>): void {
    appendFileSync(join(this.paths.base, 'inbox.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...item })}\n`);
  }

  researchHandsOn(taskId: string, on: boolean): string {
    const a = this.agent(taskId);
    if (!a) throw new Error('That agent is not in a research on this machine.');
    this.noteForApp({ researchId: a.research.id, kind: 'hands_on', taskId, on });
    return this.lang() === 'zh' ? '桌面端现在不在线：这个切换会在它回来时生效。在那之前照常规划和分派。' : 'The app is away: this takes effect when it is back. Until then, plan and hand work out as usual.';
  }

  researchUsage(id: string): string {
    const r = this.research(id);
    const zh = this.lang() === 'zh';
    return r?.usage ? `${r.usage}\n\n${zh ? '（桌面端上次在线时的数字）' : '(as of when the app was last connected)'}` : zh ? '桌面端不在线，现在读不到各 CLI 的额度。' : 'The app is away; the CLIs’ limits cannot be read now.';
  }

  async researchSwitchAgent(id: string, taskId: string, provider: CodingProvider): Promise<Task> {
    const a = this.agent(taskId);
    if (!a) throw new Error('That agent is not in a research on this machine.');
    this.noteForApp({ researchId: id, kind: 'switch', taskId, provider });
    // The tools say what happened from the agent they return: this one, still on its CLI until the app is back.
    return { ...a.task, summary: this.lang() === 'zh' ? `桌面端回来后换到 ${provider}` : `Moves to ${provider} when the app is back` };
  }

  researchApprovals(id: string): ResearchApprovalRecord[] {
    const r = this.watch()?.researches.find((x) => x.id === id);
    return r ? readApprovals(this.project(r)) : [];
  }

  async researchApprove(holderTaskId: string, requestId: string, decision: 'allow' | 'deny' | 'ask_user' | 'not_a_question', note?: string): Promise<string> {
    const m = /^run:([^:]+):(.+)$/.exec(requestId);
    const a = m ? this.agent(m[1]) : undefined;
    const zh0 = this.lang() === 'zh';
    const recordHostApproval = (headline: string) => {
      if (!a) return;
      try {
        const doc = this.researchGet(a.research.id);
        const node = doc?.nodes.find((n) => n.taskId === a.task.taskId);
        const by = this.agent(holderTaskId)?.task.alias ?? 'the lead';
        appendApproval(this.project(a.research), {
          id: `ap-${randomUUID().slice(0, 8)}`,
          at: new Date().toISOString(),
          taskId: a.task.taskId,
          alias: a.task.alias,
          ...(node ? { nodeId: node.id, nodeTitle: node.title } : {}),
          decidedBy: by,
          decidedByTaskId: holderTaskId,
          kind: 'approval',
          headline: headline.slice(0, 300),
          decision,
          ...(note ? { reason: note.slice(0, 400) } : {}),
        });
      } catch {
        // Best-effort log on host.
      }
    };
    if (m && a && this.onDaemon(a)) {
      const req = this.daemon.threads.get(a.sessionId!)?.requests.get(m[2]);
      if (!req) throw new Error('That request is no longer waiting.');
      recordHostApproval(req.headline);
      if (decision === 'ask_user' || decision === 'not_a_question') {
        this.noteForApp({ researchId: a.research.id, kind: 'ask_user', taskId: a.task.taskId, request: requestId, text: note });
        return zh0 ? '已留给用户：桌面端回来时会问用户。' : 'Left for the user: they are asked when the app is back.';
      }
      req.answer(decision === 'allow');
      const by0 = this.agent(holderTaskId)?.task.alias ?? 'the lead';
      return zh0 ? `已${decision === 'allow' ? '允许' : '拒绝'}（${by0} 的决定）：${req.headline}` : `${decision === 'allow' ? 'Allowed' : 'Denied'} (${by0}'s decision): ${req.headline}`;
    }
    if (!m || !a?.runId) throw new Error('No such request waits here (requests are named like run:<agent>:<key>).');
    const f = this.follower(a.runId, a.protocol);
    f.poll();
    const req = f.requests.get(m[2]);
    if (!req) throw new Error('That request is no longer waiting.');
    const zh = this.lang() === 'zh';
    recordHostApproval(req.request.headline);
    if (decision === 'ask_user' || decision === 'not_a_question') {
      this.noteForApp({ researchId: a.research.id, kind: 'ask_user', taskId: a.task.taskId, request: requestId, text: note });
      return zh ? '已留给用户：桌面端回来时会问用户。' : 'Left for the user: they are asked when the app is back.';
    }
    const opts = req.request.options;
    const opt = decision === 'allow' ? (opts.find((o) => o.kind === 'allow_once') ?? opts.find((o) => o.kind === 'allow_always')) : opts.find((o) => o.kind === 'reject_once');
    writeToRun(join(this.paths.runs, a.runId), req.request.answer(opt?.id ?? (decision === 'allow' ? 'accept' : 'decline')));
    f.markAnswered(m[2]);
    const by = this.agent(holderTaskId)?.task.alias ?? 'the lead';
    return zh ? `已${decision === 'allow' ? '允许' : '拒绝'}（${by} 的决定）：${req.request.headline}` : `${decision === 'allow' ? 'Allowed' : 'Denied'} (${by}'s decision): ${req.request.headline}`;
  }

  transcriptText(taskId: string, limit: number): string {
    const a = this.agent(taskId);
    if (a && this.onDaemon(a)) return (this.daemon.threads.get(a.sessionId!)?.said ?? []).slice(-Math.max(1, limit)).join('\n\n');
    if (!a?.runId) return '';
    const f = this.follower(a.runId, a.protocol);
    f.poll();
    return f.said.slice(-Math.max(1, limit)).join('\n\n');
  }

  researchNotes(id: string): ResearchNotes {
    const r = this.research(id);
    return r ? readNotes(this.project(r)) : { aspects: {} };
  }

  async researchReady(): Promise<void> {}

  researchWriteNote(id: string, scope: string, text: string): void {
    const r = this.research(id);
    if (!r) throw new Error('That research is not on this machine.');
    writeNote(this.project(r), scope, text);
  }

  findAgent(name: string): Task | undefined {
    const want = name.trim().toLowerCase();
    return this.agents().find((a) => a.task.alias.toLowerCase() === want || (a.task.name ?? '').toLowerCase() === want)?.task;
  }

  language(): 'en' | 'zh' {
    return this.lang();
  }
}
