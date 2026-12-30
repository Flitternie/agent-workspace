import { canReview, goalReminder, isFinishedExperimentTask, monitoring } from '../shared/research-goal';
import { activeResearchTaskIds } from '../shared/research';
import type { RunLook } from './look';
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
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AGENT_NAMES } from '../main/store';
import { asksUser, userDecides } from '../main/attention';
import { appendApproval, readApprovals, readNotes, readResearch, writeNote, writeResearch } from '../main/research';
import { modeText, researchBrief, researchTools, roleInstructions, type ResearchHost } from '../main/research-tools';
import { type TeamDelivery, type TeamQuestion, currentReviewer, teamMessage, leadCanReview, nextReviewer, reviewAuthority, reviewOption, reviewTimeoutMs } from '../shared/team-routing';
import { canReviewMonitor, monitorRequest, pendingMonitor, planTeamMonitor } from '../main/team-monitors';
import { monitorTools, type MonitorHost } from '../main/monitor-tools';
import { MIN_INTERVAL_SEC, MonitorRunner, newMonitorId, runMonitorCommand } from '../main/monitors';
import type { WorkspaceTool } from '../main/main-agent';
import { automaticRunApproval, type RunProtocol, type ToolCallInRun } from '../main/away-run';
import { approvalSummaryForLead, aspectOf, parseSideApprovalJson, TEAM_APPROVAL_AUTHORITY, type PendingResearchApproval, type ResearchApprovalDecision, type ResearchApprovalRecord, type ResearchDoc, type ResearchNotes } from '../shared/research';
import { awaitingTeamLead, mainRow, type Monitor, type MonitorAlert, type MonitorReading } from '../shared/monitors';
import type { AgentProvider, CodingProvider, PermissionMode, Project, Task } from '../shared/types';
import { RunFollower } from './follow';
import { launch } from './launch';
import { CodexDaemon } from './codex-daemon';
import { codexPolicy, workspaceSandbox } from '../main/providers/codex';
import { PY_BRIDGE, PY_BRIDGE_FILE } from '../main/providers/acp-mcp';
import { renewLease, turnLine, writeToRun } from './look';
import type { Paths, WatchFile, WatchResearch } from './research-runtime';
import { runtimeToolsEnv } from './tools-env';
import { allowedProgram, autoAllow, isDestructiveCommand } from '../main/providers/acp-approvals';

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

/** Structured event log recorded while the app is away, consumed on reconnect for the catch-up briefing. */
export interface RuntimeActivity {
  at: string;
  kind: 'started' | 'completed' | 'approved' | 'denied' | 'ask_user' | 'retried' | 'health' | 'monitor_alert';
  researchId?: string;
  taskId?: string;
  alias?: string;
  decidedBy?: string;
  headline?: string;
  detail?: string;
}

/** Monitor additions/updates/deletions made on the host while the desktop app was away. */
export interface HostMonitorChanges {
  upserted: Monitor[];
  deleted: string[];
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

interface PendingDelivery extends TeamDelivery {
  reviewKey?: string;
  questionNotice?: string;
  // After a lost acknowledgement only the desktop knows if it accepted this id.
  offered?: boolean;
  attempts?: number;
  retryAt?: number;
}

export class HostResearch implements ResearchHost, MonitorHost {
  /** The app's link: while it is linked, the app does what the runtime would do on its own. */
  link?: { linked: boolean; request?: <T>(method: string, params: unknown, timeoutMs?: number) => Promise<T> };
  /** Codex's daemon here, followed while the app is away (its Codex agents' threads). */
  readonly daemon = new CodexDaemon();
  private followers = new Map<string, RunFollower>();
  /** Calls being answered now (by run key). */
  private busy = new Set<string>();
  /** Messages waiting for their agent to be between turns. */
  private outbox: PendingDelivery[];
  private delivering = new Set<string>();
  private upgradePending = false;
  /** No holder means the request has been left with the user. */
  private routed: Map<string, { holder?: string; expiresAt?: number }>;
  /** Last lease renewal timestamp per runId (throttled to ~60s). */
  private leaseAt = new Map<string, number>();
  /** Completed turn counts observed per taskId (to detect fresh turn completions). */
  private seenTurns = new Map<string, number>();
  /** Turn count at which a task last called research_tell (avoids duplicate auto-report on completion). */
  private toldAtTurn = new Map<string, number>();
  /** Local monitor runner active on the host while the desktop app is away. */
  readonly monitorRunner: MonitorRunner;
  private monitorsRestored = false;
  private lastReadingsSave = 0;
  /** Serialized side-channel approval queue per decider taskId (keeps Codex offline approvals out of main chat). */
  private sideApprovalQueue = new Map<string, Promise<void>>();

  constructor(
    readonly paths: Paths,
    private watch: () => WatchFile | null,
    private opts: {
      launchCommand?: (provider: AgentProvider) => string | undefined;
      monitorExec?: (command: string, o: { host?: string; cwd?: string; timeoutMs: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
    } = {},
  ) {
    this.outbox = readJson<PendingDelivery[]>(join(paths.base, 'outbox.json'), []);
    this.routed = new Map(readJson(join(paths.base, 'review-routes.json'), []));
    this.upgradeDeliveries();
    this.monitorRunner = new MonitorRunner({
      list: () => this.effectiveMonitors(),
      exec: (command, o) =>
        this.opts.monitorExec
          ? this.opts.monitorExec(command, { cwd: o.cwd, timeoutMs: o.timeoutMs })
          : runMonitorCommand(command, { cwd: o.cwd, timeoutMs: o.timeoutMs }),
      onReading: () => this.saveMonitorReadingsSoon(),
      onAlert: (m, alert, reading) => this.onHostMonitorAlert(m, alert, reading),
    });
  }

  /** Appends one offline event for the desktop app's catch-up briefing on reconnect. */
  recordActivity(ev: Omit<RuntimeActivity, 'at'>): void {
    try {
      mkdirSync(this.paths.base, { recursive: true });
      appendFileSync(join(this.paths.base, 'activity.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...ev })}\n`);
    } catch {
      // Best-effort activity log.
    }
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
    if (this.upgradePending) {
      this.upgradeDeliveries();
      if (this.upgradePending) return;
    }
    // The app back: it follows the Codex threads and runs monitors itself.
    if (this.link?.linked) this.daemon.release();
    const now = Date.now();
    for (const a of this.agents()) {
      if (this.onDaemon(a)) {
        if (this.link?.linked) continue;
        void this.daemon.follow(a.sessionId!, this.codexResumeParams(a)).then(
          (t) => {
            if (this.link?.linked) return;
            const mode = (a.task.permissionMode ?? this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode;
            for (const [key, req] of [...t.requests]) {
              const cmd = req.command ?? req.headline;
              const destructive = isDestructiveCommand(cmd);
              const tool = req.kind === 'execute' ? { kind: 'execute', command: req.command } : { kind: 'edit' };
              if (!destructive && !this.routed.has(this.routeKey(a, `run:${a.task.taskId}:${key}`)) && autoAllow(tool, mode, this.programsOf(a.task))) {
                req.answer(true);
                this.appendHostApproval(a, 'auto', undefined, req.headline, 'auto', 'Safe read-only or static-check command', true);
                continue;
              }
              this.passOn(a, key, req.headline, false, req.command);
            }
            this.maybeReportDone(a, t.completedTurns, t.phase, t.said);
          },
          () => {},
        );
        continue;
      }
      if (!a.runId || !existsSync(join(this.paths.runs, a.runId))) continue;
      const runDir = join(this.paths.runs, a.runId);
      // Renew lease without touching `alive` (so multi-day unattended studies never get reaped while appNear stays accurate).
      if (!existsSync(join(runDir, 'exit')) && now - (this.leaseAt.get(a.runId) ?? 0) >= 60_000) {
        renewLease(runDir, now);
        this.leaseAt.set(a.runId, now);
      }
      const f = this.follower(a.runId, a.protocol);
      f.poll();
      if (this.appNear(a.runId)) {
        // Keep baseline turn count synchronized while the app is online so re-entering away mode only notices new turns.
        this.seenTurns.set(a.task.taskId, f.completedTurns);
        continue;
      }
      // An ACP CLI asking to run a research tool (served as its MCP server): allowed, as the app does.
      for (const [key, call] of f.calls) if (call.via === 'permit' && !this.busy.has(`${a.runId}:${key}`)) void this.answer(a.task.taskId, a.runId, f, key, call);
      for (const [key, req] of [...f.requests]) {
        const mode = a.task.permissionMode ?? this.watch()?.defaults?.permissionMode ?? 'auto';
        const allow = automaticRunApproval(req.request, mode, this.programsOf(a.task));
        if (allow && !this.routed.has(this.routeKey(a, `run:${a.task.taskId}:${key}`))) {
          writeToRun(runDir, req.request.answer(allow.id));
          f.markAnswered(key);
          this.appendHostApproval(a, 'auto', undefined, req.request.headline, 'auto', 'Safe read-only or static-check command', true);
          continue;
        }
        this.passOn(a, key, req.request.headline, !!req.request.highRisk, req.request.tool?.command);
      }
      this.maybeReportDone(a, f.completedTurns, f.phase, f.said);
    }
    if (!this.link?.linked) {
      this.syncMonitorsFromWatch();
      this.monitorRunner.tick();
    }
    if (!this.link?.linked) {
      this.pruneRoutes();
      for (const m of [...this.outbox]) {
        if (m.question?.holder && !m.offered && m.question.expiresAt <= Date.now() &&
            !this.outbox.some(other => other.reply?.id === m.question?.id)) this.routeQuestion(m);
      }
    }
    this.deliverQueued();
  }

  /**
   * When a non-lead team member finishes a turn normally while the app is away, record completion for the briefing
   * and notify its superior (parent aspect agent, else lead) if it did not already report via `research_tell`.
   */
  private maybeReportDone(
    a: ReturnType<HostResearch['agents']>[number],
    completedTurns: number,
    phase: import('../shared/research-health').RunPhase,
    said: string[],
  ): void {
    if (a.lead || a.research.plain) return;
    const prev = this.seenTurns.get(a.task.taskId);
    if (prev === undefined) {
      this.seenTurns.set(a.task.taskId, completedTurns);
      return;
    }
    if (completedTurns <= prev || phase !== 'idle') return;
    this.seenTurns.set(a.task.taskId, completedTurns);
    const lastSaid = (said.at(-1) ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    this.recordActivity({
      kind: 'completed',
      researchId: a.research.id,
      taskId: a.task.taskId,
      alias: a.task.alias,
      headline: a.task.name || a.task.title || a.task.alias,
      ...(lastSaid ? { detail: lastSaid } : {}),
    });
    // If the worker already called research_tell during this turn, avoid sending a duplicate completion ping.
    if (this.toldAtTurn.get(a.task.taskId) === prev) return;
    const doc = this.researchGet(a.research.id);
    if (!doc) return;
    const answer = said.at(-1)?.trim();
    if (answer && asksUser(answer)) {
      const id = randomUUID();
      const message: PendingDelivery = { id, taskId: a.task.taskId, text: answer.slice(-8000),
        question: { id: 'host-q:' + id, taskId: a.task.taskId, holder: '', expiresAt: 0 } };
      this.outbox.push(message);
      this.routeQuestion(message);
      return;
    }
    const superior = this.approverOf(doc, a.research.id, a.task.taskId);
    if (!superior) return;
    const node = doc.nodes.find((n) => n.taskId === a.task.taskId);
    const zh = this.lang() === 'zh';
    const title = node?.title ? (zh ? `（${node.title}）` : ` (${node.title})`) : '';
    const snippet = lastSaid ? (zh ? `\n最后回复：${lastSaid}` : `\nLast message: ${lastSaid}`) : '';
    try {
      this.tell(
        superior.task.taskId,
        zh
          ? `【成员完成】${a.task.alias}${title} 已完成本轮工作（未主动汇报）。${snippet}\n请检查结果（research_read）并决定下一步推进。`
          : `[Member finished] ${a.task.alias}${title} finished its turn without reporting back.${snippet}\nReview its output (research_read) and decide the next step.`,
      );
    } catch {
      // Best-effort notification.
    }
  }

  private routeQuestion(m: PendingDelivery): void {
    const q = m.question!;
    const asker = this.agent(m.taskId);
    const doc = asker && this.researchGet(asker.research.id);
    const node = doc?.nodes.find(n => n.taskId === m.taskId);
    const next = asker && doc && node && this.approverOf(doc, asker.research.id, m.taskId, q.holder || undefined, userDecides(m.text));
    q.holder = next?.task.taskId ?? '';
    q.expiresAt = next ? Date.now() + reviewTimeoutMs(next.lead) : 0;
    this.saveOutbox();
    if (!next || !node || !asker) return;
    const text = this.lang() === 'zh'
      ? `【提问 ${q.id}】${asker.task.alias} 在问：${m.text}\n用 research_tell（to "${node.id}"，reply_to "${q.id}"）答复，或用 research_approve（request "${q.id}"，decision ask_user）上交。`
      : `[Question ${q.id}] ${asker.task.alias} asks: ${m.text}\nAnswer with research_tell (to "${node.id}", reply_to "${q.id}") or escalate with research_approve (request "${q.id}", decision ask_user).`;
    this.tell(q.holder, text, undefined, undefined, q.id);
  }

  /** A Codex agent: its thread is in Codex's daemon here (no run of the app's). */
  private onDaemon(a: { protocol: RunProtocol; runId?: string; sessionId?: string }): boolean {
    return a.protocol === 'codex' && !a.runId && !!a.sessionId;
  }

  /** Resume parameters for a Codex daemon thread so research MCP tools stay attached if reloaded offline. */
  private codexResumeParams(a: ReturnType<HostResearch['agents']>[number]): Rec {
    const cwd = a.task.cwd || a.research.dir;
    const mode = (a.task.permissionMode ?? this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode;
    return {
      ...(cwd ? { cwd } : {}),
      ...codexPolicy(mode),
      ...(a.lead && !a.task.handsOn ? { sandbox: 'read-only' } : cwd ? workspaceSandbox(cwd, 'host') : {}),
      ...(!a.research.plain
        ? {
            config: {
              mcp_servers: {
                research: {
                  command: 'python3',
                  args: [this.bridge()],
                  env: { AMW_TASK_ID: a.task.taskId, ...runtimeToolsEnv() },
                  default_tools_approval_mode: 'approve',
                },
              },
            },
          }
        : {}),
    };
  }

  // ------------------------------------------------------------------ for remote access (a phone, while the app is away)

  /** An agent here as a phone sees it: the phase of its turn, what it said, and what it waits on. */
  lookAt(taskId: string): { phase: import('../shared/research-health').RunPhase; said: string[]; activity?: { text: string; kind?: string }; requests: Array<{ key: string; headline: string; details?: string; options: Array<{ id: string; label: string; kind?: string }> }> } | undefined {
    const a = this.agent(taskId);
    if (!a) return undefined;
    if (this.onDaemon(a)) {
      const t = this.daemon.threads.get(a.sessionId!);
      if (!t) void this.daemon.follow(a.sessionId!, this.codexResumeParams(a)).catch(() => {});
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

  /**
   * Who sits above `askerTaskId` (or `fromTaskId` when escalating) in `doc`:
   * experiment → its aspect's agent → research lead → undefined (the user).
   */
  private approverOf(
    doc: ResearchDoc,
    researchId: string,
    askerTaskId: string,
    fromTaskId?: string,
    forUser = false,
  ): ReturnType<HostResearch['agents']>[number] | undefined {
    const all = this.agents().filter((x) => x.research.id === researchId);
    const next = nextReviewer(doc, askerTaskId, (id) =>
      all.some((x) => x.task.taskId === id && x.task.status !== 'failed'), fromTaskId, forUser);
    return next ? all.find((x) => x.task.taskId === next) : undefined;
  }

  /** v0.26 stored bare request IDs (reusable across runs) and untyped prompts.
   * Bind only live requests. A previous handoff alone is not proof of authority. */
  private upgradeDeliveries(): void {
    const base = this.paths.base;
    const legacy = !existsSync(join(base, 'review-routes.json')) && existsSync(join(base, 'routed.json'));
    if (!legacy && this.outbox.every(m => m.id)) return;
    // The host can start before the desktop writes its watch file.
    if (legacy && !this.watch()) {
      this.upgradePending = true;
      return;
    }
    this.upgradePending = false;
    const prompts = new Map<string, PendingDelivery>();
    const oldNotices = new Set<PendingDelivery>();
    for (const m of this.outbox) {
      if (m.id) continue;
      m.id = randomUUID();
      const id = /^(?:\[Permission request(?: \(escalated by .*?\))?\]|【权限请求(?:（来自 .*? 转交）)?】)[\s\S]*research_approve(?: \(|（)request: "(run:[^"]+)"/.exec(m.text)?.[1];
      if (!id) continue;
      oldNotices.add(m);
      prompts.set(id, m);
    }
    if (legacy || prompts.size) {
      const ids = new Set(readJson<string[]>(join(base, 'routed.json'), []));
      const escalated = new Set<string>();
      const inbox = join(base, 'inbox.jsonl');
      if (existsSync(inbox)) for (const line of readFileSync(inbox, 'utf8').split('\n')) {
        try {
          const item = JSON.parse(line) as InboxItem;
          if (item.kind === 'ask_user' && item.request) escalated.add(item.request);
        } catch { /* skip incomplete lines */ }
      }
      for (const a of this.agents()) {
        if (a.lead || a.research.plain) continue;
        const prefix = 'run:' + a.task.taskId + ':';
        const candidates = [...ids].filter(id => id.startsWith(prefix));
        if (!candidates.length) continue;
        const run = a.runId && this.follower(a.runId, a.protocol);
        if (run) run.poll();
        for (const id of candidates) {
          const key = this.routeKey(a, id);
          if (!legacy && !this.routed.has(key)) continue;
          if (!run) {
            if (this.onDaemon(a) && escalated.has(id)) this.routed.set(key, {});
            continue;
          }
          const request = run.requests.get(id.slice(prefix.length))?.request;
          if (!request) continue;
          const prompt = prompts.get(id);
          const doc = this.researchGet(a.research.id);
          const holder = prompt?.taskId;
          const forUser = request.highRisk || userDecides([request.headline, request.tool?.command].filter(Boolean).join('\n'));
          // The route file may already have been written before a crash saving the outbox.
          if (this.routed.has(key)) {
            if (prompt && this.routed.get(key)?.holder === holder) prompt.reviewKey = key;
            continue;
          }
          if (!escalated.has(id) && prompt && holder && doc && prompt.text.includes(request.headline) &&
              reviewAuthority(doc, a.task.taskId, holder, holder, 'answer') === 'assigned' &&
              (holder === doc.leadTaskId || !forUser)) {
            this.routed.set(key, { holder, expiresAt: Date.now() + reviewTimeoutMs(holder === doc.leadTaskId) });
            prompt.reviewKey = key;
          } else this.routed.set(key, {});
        }
      }
      this.saveRoutes();
    }
    this.outbox = this.outbox.filter(m => !oldNotices.has(m) || m.reviewKey);
    this.saveOutbox();
  }

  private routeKey(a: ReturnType<HostResearch['agents']>[number], id: string): string {
    // Provider request numbers can repeat in a new run.
    return JSON.stringify([a.research.id, a.runId ?? a.sessionId, id]);
  }

  /** Drop completed requests, including those the desktop or phone answered independently.
   * An unfollowed daemon is not evidence that its requests have been resolved. */
  private pruneRoutes(): void {
    if (!this.routed.size) return;
    if (!this.watch()) return;
    const agents = this.agents();
    const before = this.routed.size;
    for (const key of this.routed.keys()) {
      const [researchId, run, request] = JSON.parse(key) as [string, string, string];
      const agent = agents.find((a) => a.research.id === researchId && (a.runId ?? a.sessionId) === run);
      const pending = agent?.runId ? this.followers.get(run)?.requests : this.daemon.threads.get(run)?.requests;
      if (!agent || (pending && !pending.has(request.slice(`run:${agent.task.taskId}:`.length)))) this.routed.delete(key);
    }
    if (before !== this.routed.size) this.saveRoutes();
  }

  private setRoute(key: string, holder: string | undefined, doc: ResearchDoc): void {
    this.routed.set(key, holder ? { holder, expiresAt: Date.now() + reviewTimeoutMs(holder === doc.leadTaskId) } : {});
    this.saveRoutes();
  }

  private saveRoutes(): void {
    writeJson(join(this.paths.base, 'review-routes.json'), [...this.routed]);
  }

  /** Best-effort helper to append one decision record to the research's `.research/approvals.jsonl`. */
  private appendHostApproval(
    a: ReturnType<HostResearch['agents']>[number],
    decidedBy: string,
    decidedByTaskId: string | undefined,
    headline: string,
    decision: ResearchApprovalDecision,
    reason?: string,
    sideChannel?: boolean,
  ): void {
    try {
      const doc = this.researchGet(a.research.id);
      const node = doc?.nodes.find((n) => n.taskId === a.task.taskId);
      appendApproval(this.project(a.research), {
        id: `ap-${randomUUID().slice(0, 8)}`,
        at: new Date().toISOString(),
        taskId: a.task.taskId,
        alias: a.task.alias,
        ...(node ? { nodeId: node.id, nodeTitle: node.title } : {}),
        decidedBy,
        ...(decidedByTaskId ? { decidedByTaskId } : {}),
        ...(sideChannel ? { sideChannel: true } : {}),
        kind: 'approval',
        headline: headline.slice(0, 300),
        decision,
        ...(reason ? { reason: reason.slice(0, 400) } : {}),
      });
    } catch {
      // Best-effort log on host.
    }
  }

  /**
   * Quiet offline side-channel approval on a Codex daemon thread (ephemeral read-only fork).
   * Keeps the lead's main conversation completely clean while the desktop app is closed; if the
   * side channel fails, escalates cleanly to the user queue without injecting into main chat.
   */
  private tryDaemonSideApprove(
    a: ReturnType<HostResearch['agents']>[number],
    to: ReturnType<HostResearch['agents']>[number],
    requestId: string,
    headline: string,
    command: string | undefined,
    forUser: boolean,
  ): void {
    const prev = this.sideApprovalQueue.get(to.task.taskId) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        if (!to.sessionId) return;
        const doc = this.researchGet(a.research.id);
        const node = doc?.nodes.find((n) => n.taskId === a.task.taskId);
        const notes = this.researchNotes(a.research.id);
        const recentApprovals = approvalSummaryForLead(this.researchApprovals(a.research.id).slice(-20), this.lang());
        const memRaw = notes.memory?.text.trim() ?? '';
        const memTail = memRaw.length > 3000 ? `…(older entries omitted)\n${memRaw.slice(-3000)}` : memRaw;
        const upLabel = to.lead ? 'the user' : 'the team lead';
        const what = command && !headline.includes(command) ? `${headline}\n$ ${command}` : headline;
        const prompt = [
          'You are quietly reviewing a team member’s permission request on a read-only side channel while the desktop app is offline (this will NOT appear in your main conversation).',
          doc ? `Research: "${doc.title}" — Goal: ${doc.goal || '(none)'}` : '',
          memTail ? `Team memory/rules (chronological; bottom entries are newest and override older entries):\n${memTail}` : '',
          recentApprovals,
          TEAM_APPROVAL_AUTHORITY,
          `Requester: ${a.task.alias}${node ? ` (node "${node.title}")` : ''}`,
          `Request:\n${what.slice(0, 1500)}`,
          forUser ? 'NOTE: This request needs explicit user authority because of risk, external resources, accounts, or spend. If the newest team memory authorizes this action/resource directly or delegates this class of approvals to the lead, decide within that scope and its limits; otherwise return "ask_user".' : '',
          `Policy:\n- "allow" if authorized by newest team memory${forUser ? ' (explicit authorization or a matching user-delegated class is required).' : ', OR within research scope and reversible.'}\n- "deny" ONLY if clearly unsafe beyond the user's authorization or contradicting the user's latest prohibition.\n- "ask_user" to escalate to ${upLabel} when authorization remains ambiguous or conflicting, or the action exceeds the user\'s delegated scope or limits.`,
          'Reply ONLY with a single JSON object (no other text): {"decision":"allow"|"deny"|"ask_user","reason":"one short sentence"}',
        ]
          .filter(Boolean)
          .join('\n\n');
        const destructive = isDestructiveCommand(command || headline);
        const externalMutation = forUser || /\b(gdocs|gslides|gdrive|gmail|slack|notion|linear)\b|\bgh\s+(pr|issue|release)\b/i.test(`${headline}\n${command ?? ''}`);
        let parsed: { decision: 'allow' | 'deny' | 'ask_user'; reason?: string } | null = null;
        let lastErr = '';
        try {
          const raw = await this.daemon.askSide(to.sessionId, prompt, 90_000);
          parsed = parseSideApprovalJson(raw);
          if (!parsed) lastErr = 'side review did not return valid JSON';
        } catch (error) {
          lastErr = (error as Error).message || String(error);
        }
        if (!parsed) {
          const reason = `Offline side-channel unavailable (${lastErr.slice(0, 140)}); left for manual approval.`;
          try {
            await this.researchApprove(to.task.taskId, requestId, 'ask_user', reason, { sideChannel: true });
          } catch {
            // An expired or reassigned review must not generate a second escalation.
          }
          return;
        }
        if (parsed.decision === 'deny' && !destructive && externalMutation) {
          parsed = {
            decision: 'ask_user',
            reason: parsed.reason ? `Side-channel wanted to deny (${parsed.reason}); escalating to user instead of hard-blocking.` : 'Escalating to user instead of hard-blocking.',
          };
        }
        try {
          await this.researchApprove(to.task.taskId, requestId, parsed.decision, parsed.reason, { sideChannel: true });
        } catch {
          // Request may have already been answered or expired while reviewing.
        }
      });
    this.sideApprovalQueue.set(to.task.taskId, run);
    void run.finally(() => {
      if (this.sideApprovalQueue.get(to.task.taskId) === run) this.sideApprovalQueue.delete(to.task.taskId);
    });
  }

  /** A permission request of an agent here, passed up its research hierarchy (once) unless kept for the user. */
  private passOn(a: ReturnType<HostResearch['agents']>[number], key: string, headline: string, highRisk = false, command?: string): void {
    const id = `run:${a.task.taskId}:${key}`;
    // A plain agent (not in a team) has no lead: its requests wait for the user (the phone, or the app).
    if (a.lead || a.research.plain) return;
    const route = this.routeKey(a, id);
    const previous = this.routed.get(route);
    if (previous && (!previous.holder || Date.now() < (previous.expiresAt ?? 0))) return;
    const doc = this.researchGet(a.research.id);
    if (!doc) return;
    const node = doc.nodes.find((n) => n.taskId === a.task.taskId);
    const forUser = highRisk || userDecides([headline, command].filter(Boolean).join('\n'));
    const to = this.approverOf(doc, a.research.id, a.task.taskId, previous?.holder, forUser);
    this.setRoute(route, to?.task.taskId, doc);
    if (!to) {
      if (forUser || previous?.holder) {
        this.noteForApp({ researchId: a.research.id, kind: 'ask_user', taskId: a.task.taskId, request: id, text: headline });
        this.recordActivity({ kind: 'ask_user', researchId: a.research.id, taskId: a.task.taskId, alias: a.task.alias, headline });
      }
      return;
    }
    if (this.onDaemon(to) && to.sessionId) {
      this.tryDaemonSideApprove(a, to, id, headline, command, forUser);
      return;
    }
    const zh = this.lang() === 'zh';
    const up = to.lead ? (zh ? '交给用户' : 'leave it to the user') : zh ? '交给负责人' : 'pass it to the lead';
    const flag = forUser ? (zh ? '（看起来需要用户决定：除非研究记忆中已明确允许，否则请往上交）' : ' (this looks like a user decision: escalate unless already allowed in team memory)') : '';
    const where = node?.title ? (zh ? ` [节点：${node.title}]` : ` [node: ${node.title}]`) : '';
    this.tell(
      to.task.taskId,
      zh
        ? `【权限请求】${a.task.alias} 想要：${headline}${where}${flag}。用 research_approve（request: "${id}"，decision: allow / deny / ask_user）决定；拿不准就 ask_user ${up}。`
        : `[Permission request] ${a.task.alias} wants to: ${headline}${where}${flag}. Decide with research_approve (request: "${id}", decision: allow / deny / ask_user); when unsure, ask_user to ${up}.`,
      route,
    );
  }

  private planMonitor(m: Monitor): void {
    const owner = m.taskId ? this.agent(m.taskId) : undefined;
    if (!owner || owner.research.plain || (owner.task.permissionMode ?? this.watch()?.defaults?.permissionMode) === 'ask') return;
    const doc = this.researchGet(owner.research.id);
    const lead = doc?.leadTaskId ? this.agent(doc.leadTaskId) : undefined;
    if (!doc || !lead?.lead || lead.research.id !== owner.research.id) return;
    planTeamMonitor(m, owner.task, doc, owner.research.id, lead.task, this.watch()?.host);
  }

  private notifyMonitor(m: Monitor): void {
    if (!m.teamReview || !m.taskId) return;
    const owner = this.agent(m.taskId);
    if (!owner) return;
    try {
      this.tell(m.teamReview.lead, monitorRequest(m, owner.task.alias, this.lang() === 'zh'));
    } catch {
      this.monitorUpdate(m.id, { approved: false }, 'user');
      delete m.teamReview;
    }
  }

  // ------------------------------------------------------------------ telling agents

  /**
   * A message for an agent: written into its run as a turn when it is between turns (and the app away), queued
   * while it works; an agent whose CLI has stopped is started again on its conversation with it.
   */
  tell(taskId: string, text: string, reviewKey?: string, reply?: TeamQuestion, questionNotice?: string): 'sent' | 'queued' | 'started' {
    if (!this.agent(taskId)) throw new Error('That agent is not on this machine.');
    const m: PendingDelivery = { id: randomUUID(), taskId, text, reviewKey, reply, questionNotice };
    return this.enqueue(m);
  }

  private enqueue(m: PendingDelivery): 'sent' | 'queued' | 'started' {
    this.outbox.push(m);
    this.saveOutbox();
    return this.deliverQueued(m);
  }

  private saveOutbox(): void {
    writeJson(join(this.paths.base, 'outbox.json'), this.outbox);
  }

  private finishDelivery(m: PendingDelivery, acknowledged = false): void {
    if (m.reply && !acknowledged && this.outbox.some(x => x.question?.id === m.reply?.id)) {
      this.outbox = this.outbox.filter(x => x !== m && x.question?.id !== m.reply?.id);
    } else if (m.reply && !acknowledged) {
      // Keep a receipt until the desktop has closed exactly this question.
      m.settled = true;
      m.text = '';
      delete m.retryAt;
    } else this.outbox = this.outbox.filter(x => x !== m);
    this.saveOutbox();
  }

  private retryDelivery(m: PendingDelivery, error: unknown): void {
    m.attempts = (m.attempts ?? 0) + 1;
    m.retryAt = Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(6, m.attempts));
    this.saveOutbox();
    console.error('Team message delivery deferred', m.id, error instanceof Error ? error.message : String(error));
  }

  private deliveringAsync(m: PendingDelivery, send: Promise<unknown>, handoff = false): void {
    this.delivering.add(m.taskId);
    void send.then((result) => {
      if (handoff && result !== true) throw new Error('Desktop did not acknowledge delivery');
      this.finishDelivery(m, handoff);
    }).catch((error) => this.retryDelivery(m, error)).finally(() => this.delivering.delete(m.taskId));
  }

  private deliverQueued(newMessage?: PendingDelivery): 'sent' | 'queued' | 'started' {
    if (this.upgradePending) return 'queued';
    let result: 'sent' | 'queued' | 'started' = 'queued';
    const seen = new Set(this.delivering);
    for (const m of [...this.outbox]) {
      if (m.questionNotice && !this.outbox.some(q => q.question?.id === m.questionNotice && q.question?.holder === m.taskId)) {
        this.finishDelivery(m, true);
        continue;
      }
      if (m.reviewKey) {
        const route = this.routed.get(m.reviewKey);
        if (!currentReviewer(route?.holder, m.taskId, route?.expiresAt)) {
          this.finishDelivery(m, true);
          continue;
        }
      }
      if (!this.link?.linked && (m.settled || m.offered || m.question)) {
        if (m.offered && !m.settled) seen.add(m.taskId);
        continue;
      }
      // A local review must not block handing later ordinary messages to the desktop.
      if (this.link?.linked && m.reviewKey) continue;
      if (seen.has(m.taskId)) continue;
      seen.add(m.taskId);
      if ((m.retryAt ?? 0) > Date.now()) continue;
      try {
        if (this.link?.linked) {
          // The desktop independently follows native approval requests.
          if (!this.link.request) continue;
          if (m.questionNotice && this.outbox.some(x => x.question?.id === m.questionNotice)) continue;
          // Transfer any undelivered reviewer prompt with the question itself.
          if (m.question && this.delivering.has(m.question.holder)) continue;
          const notice = m.question && this.outbox.find(x => x.questionNotice === m.question?.id && x.taskId === m.question?.holder)?.text;
          m.offered = true;
          this.saveOutbox();
          this.deliveringAsync(m, this.link.request('team.delivery', notice ? { ...m, notice } : m, 15_000), true);
          continue;
        }
        const a = this.agent(m.taskId);
        if (!a) continue;
        let message = m.text;
        if (m.roundTeam) {
          const team = this.researchGet(m.roundTeam);
          if (!team) continue;
          if (!canReview(team) || (m.goalRevision && m.goalRevision !== team.plan?.revision) || team.leadTaskId !== m.taskId || !a.lead || a.research.id !== m.roundTeam ||
              ['failed', 'disconnected'].includes(a.task.status)) {
            this.finishDelivery(m, true);
            continue;
          }
          if (a.task.status === 'waiting_for_user') continue;
          message += '\n' + modeText(team.policy?.mode, this.lang());
        }
        if (m.reply && !this.questionFor(m.taskId, m.reply.holder, m.reply.id)) {
          this.finishDelivery(m, true);
          continue;
        }
        if (this.onDaemon(a)) {
          const t = this.daemon.threads.get(a.sessionId!);
          if (t?.idle) this.deliveringAsync(m, t.give(message));
          else if (!t) void this.daemon.follow(a.sessionId!, this.codexResumeParams(a)).catch(() => {});
          continue;
        }
        const dir = a.runId && join(this.paths.runs, a.runId);
        if (!dir || !existsSync(dir) || existsSync(join(dir, 'exit'))) {
          this.deliveringAsync(m, this.startAgain(a, message));
          if (m === newMessage) result = 'started';
          continue;
        }
        const f = this.follower(a.runId!, a.protocol);
        f.poll();
        if (!f.idle || this.appNear(a.runId!) || !a.sessionId) continue;
        writeToRun(dir, turnLine(a.protocol, a.sessionId, message, 2_100_000_000 + Math.floor(Math.random() * 1e8)));
        f.phase = 'working';
        this.finishDelivery(m);
        if (m === newMessage) result = 'sent';
      } catch (error) {
        this.retryDelivery(m, error);
      }
    }
    return result;
  }

  /** An agent whose CLI is not running here: started again on its conversation, with `message` as its turn. */
  private async startAgain(a: ReturnType<HostResearch['agents']>[number], message: string): Promise<void> {
    const pending = this.launched().find((l) => l.task.taskId === a.task.taskId && l.plain && !l.runId && !l.sessionId);
    if (pending) return this.startPlain(pending, message);
    const doc = this.researchGet(a.research.id);
    if (!doc) throw new Error('The research is gone.');
    const node = doc.nodes.find((n) => n.taskId === a.task.taskId);
    const role = a.lead ? 'lead' : node?.type === 'experiment' ? 'experiment' : 'aspect';
    const sandboxDirs = a.task.worktree?.parentRepo ? [`${a.task.worktree.parentRepo.replace(/\/+$/, '')}/.git`] : [];
    const additionalDirectories = doc.policy?.extraDirs ?? [];
    const got = await launch(
      {
        provider: a.task.provider,
        taskId: a.task.taskId,
        readOnly: a.lead && !a.task.handsOn,
        cwd: a.task.cwd || a.research.dir,
        instructions: roleInstructions(doc, role, a.task.taskId, this.lang(), this.researchNotes(a.research.id)),
        message,
        ...(a.sessionId ? { resume: a.sessionId } : {}),
        ...(a.task.model ? { model: a.task.model } : {}),
        permissionMode: (a.task.permissionMode ?? this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode,
        ...(additionalDirectories.length ? { additionalDirectories } : {}),
        ...(sandboxDirs.length ? { sandboxDirs } : {}),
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
    return [...researchTools(this, { kind: 'agent', taskId }), ...monitorTools(this, { kind: 'agent', taskId })];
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

  checkGoal(id: string, now: number, looks: Map<string, RunLook>): void {
    if (this.link?.linked) return;
    const doc = this.researchGet(id);
    if (!doc?.plan || !doc.leadTaskId || !canReview(doc)) return;
    const lead = this.agent(doc.leadTaskId);
    if (!lead?.lead || lead.research.id !== id || lead.research.questions?.length) return;
    const ids = activeResearchTaskIds(doc);
    const monitors = this.effectiveMonitors();
    if (this.outbox.some(m => ids.includes(m.taskId)) ||
        monitors.some(m => m.taskId && ids.includes(m.taskId) && awaitingTeamLead(m)) ||
        monitoring(doc.plan, ids, monitors, this.monitorRunner.readings)) return;
    let last = 0;
    for (const taskId of ids) {
      const look = looks.get(taskId);
      if (!look) {
        if (isFinishedExperimentTask(doc, taskId)) continue;
        return;
      }
      if (look.appNear || look.phase !== 'idle' || look.gone) return;
      if (look.exit) {
        if (isFinishedExperimentTask(doc, taskId)) {
          last = Math.max(last, look.lastOutputAt);
          continue;
        }
        return;
      }
      if (taskId === doc.leadTaskId && !look.running) return;
      last = Math.max(last, look.lastOutputAt);
    }
    const reminder = goalReminder(doc, now, last, this.lang() === 'zh');
    if (reminder) this.researchSave(id, { ...doc, plan: reminder.plan }, undefined, { round: reminder.round });
  }

  researchSave(id: string, doc: ResearchDoc, by?: string, opts?: { round?: string }): ResearchDoc {
    const r = this.research(id);
    if (!r) throw new Error('That research is not on this machine.');
    const next = { ...doc, updatedAt: new Date().toISOString() };
    writeResearch(this.project(r), next);
    if (opts?.round && canReview(next) && next.leadTaskId && next.leadTaskId !== by) {
      const lead = this.agent(next.leadTaskId);
      if (lead?.lead && lead.research.id === id && !['failed', 'disconnected'].includes(lead.task.status)) {
        this.enqueue({ id: randomUUID(), taskId: next.leadTaskId, text: opts.round, roundTeam: id, goalRevision: next.plan?.revision });
        if (by && this.approverOf(next, id, by)?.task.taskId === next.leadTaskId) this.markReported(by);
      }
    }
    return next;
  }

  private questionFor(taskId: string, holder: string, id: string): TeamQuestion | undefined {
    const asker = this.agent(taskId);
    if (!asker || asker.research.plain || this.agent(holder)?.research.id !== asker.research.id) return;
    const doc = this.researchGet(asker.research.id);
    const q = this.outbox.find(m => m.question?.id === id && !m.offered)?.question ??
      asker.research.questions?.find(x => x.id === id && x.taskId === taskId);
    if (q?.taskId !== taskId) return;
    if (q && doc && currentReviewer(q.holder, holder, q.expiresAt) &&
        reviewAuthority(doc, taskId, q.holder, holder, 'answer') === 'assigned') return q;
  }

  private markReported(fromTaskId: string): void {
    const fromAgent = this.agent(fromTaskId);
    const turns = fromAgent
      ? this.onDaemon(fromAgent)
        ? (this.daemon.threads.get(fromAgent.sessionId!)?.completedTurns ?? 0)
        : fromAgent.runId
          ? this.follower(fromAgent.runId, fromAgent.protocol).completedTurns
          : 0
      : 0;
    this.toldAtTurn.set(fromTaskId, turns);
  }

  async researchTell(fromTaskId: string | undefined, toTaskId: string, text: string, replyTo?: string): Promise<string> {
    const reply = replyTo && fromTaskId ? this.questionFor(toTaskId, fromTaskId, replyTo) : undefined;
    if (replyTo !== undefined && (!reply || !text.trim() || this.outbox.some(m => m.reply?.id === replyTo)))
      throw new Error('No open delegated question here. Check the connected workspace.');
    const to = this.agent(toTaskId);
    if (!to) throw new Error('That agent is not in a research on this machine.');
    if (fromTaskId) this.markReported(fromTaskId);
    const from = fromTaskId ? this.agent(fromTaskId)?.task.alias : undefined;
    const zh = this.lang() === 'zh';
    const how = this.tell(toTaskId, teamMessage(from, text, zh, replyTo), undefined, reply);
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
      this.recordActivity({ kind: 'started', researchId: id, taskId, alias, headline: node.title });
      return task;
    }
    const sandboxDirs = worktree?.parentRepo ? [`${worktree.parentRepo.replace(/\/+$/, '')}/.git`] : [];
    const additionalDirectories = linked.policy?.extraDirs ?? [];
    const got = await launch(
      {
        provider,
        taskId,
        cwd,
        instructions: roleInstructions(linked, role, taskId, lang, notes),
        message: researchBrief(linked, node, lang, opts.message, notes),
        permissionMode: (this.watch()?.defaults?.permissionMode ?? 'auto') as PermissionMode,
        ...(this.watch()?.defaults?.models?.[provider] ? { model: this.watch()!.defaults!.models![provider] } : {}),
        ...(additionalDirectories.length ? { additionalDirectories } : {}),
        ...(sandboxDirs.length ? { sandboxDirs } : {}),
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
    this.recordActivity({ kind: 'started', researchId: id, taskId, alias, headline: node.title });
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
    const dir = join(dirname(this.paths.base), 'bin');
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

  researchPendingApprovals(id: string): PendingResearchApproval[] {
    const doc = this.researchGet(id);
    if (!doc) return [];
    const monitors = this.effectiveMonitors().filter(awaitingTeamLead);
    return this.agents().filter((agent) => agent.research.id === id).flatMap((agent) => {
      const pending: PendingResearchApproval[] = monitors
        .filter((m) => canReviewMonitor(m, agent.task, doc, id, doc.leadTaskId,
          (agent.task.permissionMode ?? this.watch()?.defaults?.permissionMode) === 'ask', this.watch()?.host))
        .map((m) => pendingMonitor(m, agent.task.alias));
      const assignment = (key: string) => {
        const request = `run:${agent.task.taskId}:${key}`;
        const delegatedTo = this.routed.get(this.routeKey(agent, request))?.holder;
        return { id: request, delegatedTo, leadCanReview: leadCanReview(doc, agent.task.taskId, delegatedTo) };
      };
      if (this.onDaemon(agent)) {
        for (const [key, request] of this.daemon.threads.get(agent.sessionId!)?.requests ?? []) {
          pending.push({ ...assignment(key), alias: agent.task.alias, headline: request.headline, details: request.command });
        }
      } else if (agent.runId) {
        const follower = this.follower(agent.runId, agent.protocol);
        follower.poll();
        for (const [key, request] of follower.requests) {
          pending.push({ ...assignment(key), alias: agent.task.alias, headline: request.request.headline, details: request.request.tool?.command, highRisk: request.request.highRisk });
        }
      }
      return pending;
    });
  }

  async researchApprove(holderTaskId: string, requestId: string, decision: 'allow' | 'deny' | 'ask_user' | 'not_a_question', note?: string, meta?: { sideChannel?: boolean }): Promise<string> {
    if (this.link?.linked) throw new Error('The desktop now handles this request.');
    if (requestId.startsWith('host-q:')) {
      const pending = this.outbox.find(m => m.question?.id === requestId && !m.offered);
      if (!pending || !this.questionFor(pending.taskId, holderTaskId, requestId) ||
          this.outbox.some(m => m.reply?.id === requestId)) throw new Error('No open question waiting on you.');
      if (decision === 'ask_user') {
        this.routeQuestion(pending);
        return pending.question?.holder ? 'Passed to the lead.' : 'Left for the user.';
      }
      if (decision !== 'not_a_question') throw new Error('Answer this question with research_tell and reply_to.');
      this.finishDelivery(pending, true);
      return 'Closed: not a question.';
    }
    const zh0 = this.lang() === 'zh';
    const by0 = this.agent(holderTaskId)?.task.alias ?? 'the lead';
    if (requestId.startsWith('mon:')) {
      const m = this.effectiveMonitors().find((x) => x.teamReview?.request === requestId);
      const owner = m?.taskId ? this.agent(m.taskId) : undefined;
      const doc = owner && this.researchGet(owner.research.id);
      if (!m || !owner || !doc || decision === 'not_a_question' ||
          !canReviewMonitor(m, owner.task, doc, owner.research.id, holderTaskId,
            (owner.task.permissionMode ?? this.watch()?.defaults?.permissionMode) === 'ask', this.watch()?.host))
        throw new Error('No monitor request waiting on you.');
      const headline = `Monitor "${m.title}": $ ${m.command}`;
      try {
        const node = doc.nodes.find((n) => n.taskId === owner.task.taskId);
        appendApproval(this.project(owner.research), {
          id: `ap-${randomUUID().slice(0, 8)}`,
          at: new Date().toISOString(),
          taskId: owner.task.taskId,
          alias: owner.task.alias,
          ...(node ? { nodeId: node.id, nodeTitle: node.title } : {}),
          decidedBy: by0,
          decidedByTaskId: holderTaskId,
          kind: 'approval',
          headline: headline.slice(0, 300),
          decision,
          ...(note ? { reason: note.slice(0, 400) } : {}),
        });
      } catch {
        // Best-effort log on host.
      }
      if (decision === 'ask_user') {
        this.monitorUpdate(m.id, { approved: false }, 'user');
        this.recordActivity({ kind: 'ask_user', researchId: owner?.research.id, taskId: owner?.task.taskId, alias: owner?.task.alias, decidedBy: by0, headline });
        return zh0 ? '已留给用户：桌面端回来时会问用户。' : 'Left for the user: they are asked when the app is back.';
      }
      if (decision === 'allow') {
        this.monitorUpdate(m.id, { approved: true }, 'user');
        this.recordActivity({ kind: 'approved', researchId: owner?.research.id, taskId: owner?.task.taskId, alias: owner?.task.alias, decidedBy: by0, headline, ...(note ? { detail: note } : {}) });
        return zh0 ? `已批准监控（${by0} 的决定）："${m.title}"，现在开始运行。` : `Allowed monitor (${by0}'s decision): "${m.title}", running now.`;
      }
      this.monitorDelete(m.id);
      this.recordActivity({ kind: 'denied', researchId: owner?.research.id, taskId: owner?.task.taskId, alias: owner?.task.alias, decidedBy: by0, headline, ...(note ? { detail: note } : {}) });
      return zh0 ? `已拒绝并移除监控（${by0} 的决定）："${m.title}"。` : `Denied and removed monitor (${by0}'s decision): "${m.title}".`;
    }

    const m = /^run:([^:]+):(.+)$/.exec(requestId);
    const a = m ? this.agent(m[1]) : undefined;
    const checkReview = () => {
      if (!a) throw new Error('No agent for this request.');
      const doc = this.researchGet(a.research.id);
      const route = this.routeKey(a, requestId);
      const assignment = this.routed.get(route);
      if (assignment?.expiresAt && assignment.expiresAt <= Date.now())
        throw new Error('This review expired. Wait for the next handoff.');
      const holder = assignment?.holder;
      if (!doc || this.agent(holderTaskId)?.research.id !== a.research.id ||
          !reviewAuthority(doc, a.task.taskId, holder, holderTaskId, decision, note, meta?.sideChannel))
        throw new Error('No request waiting on you. Reclaiming an escalation requires a lead authorization note.');
      if (decision === 'not_a_question') throw new Error('This is a permission request: allow, deny or ask_user.');
      return decision;
    };
    const recordHostApproval = (headline: string) => {
      if (!a) return;
      if (decision !== 'ask_user') {
        this.routed.delete(this.routeKey(a, requestId));
        this.saveRoutes();
      }
      this.appendHostApproval(a, by0, holderTaskId, headline, decision, note, meta?.sideChannel);
    };
    const escalateOrLeave = (headline: string, command?: string): string => {
      if (a && decision === 'ask_user') {
        const doc = this.researchGet(a.research.id);
        const up = doc ? this.approverOf(doc, a.research.id, a.task.taskId, holderTaskId) : undefined;
        if (doc) this.setRoute(this.routeKey(a, requestId), up?.task.taskId, doc);
        if (up) {
          if (this.onDaemon(up) && up.sessionId) {
            this.tryDaemonSideApprove(a, up, requestId, headline, command, userDecides(headline));
            return zh0 ? `已转交给 ${up.task.alias}（旁路审批）。` : `Passed to ${up.task.alias} (side-channel).`;
          }
          this.tell(
            up.task.taskId,
            zh0
              ? `【权限请求（来自 ${by0} 转交）】${a.task.alias} 想要：${headline}${note ? `（说明：${note}）` : ''}。用 research_approve（request: "${requestId}"，decision: allow / deny / ask_user）决定；拿不准就交给用户（ask_user）。`
              : `[Permission request (escalated by ${by0})] ${a.task.alias} wants to: ${headline}${note ? ` (note: ${note})` : ''}. Decide with research_approve (request: "${requestId}", decision: allow / deny / ask_user); when unsure, leave it to the user (ask_user).`,
            this.routeKey(a, requestId),
          );
          return zh0 ? `已转交给 ${up.task.alias}。` : `Passed to ${up.task.alias}.`;
        }
      }
      if (a) {
        this.noteForApp({ researchId: a.research.id, kind: 'ask_user', taskId: a.task.taskId, request: requestId, text: note });
        this.recordActivity({ kind: 'ask_user', researchId: a.research.id, taskId: a.task.taskId, alias: a.task.alias, decidedBy: by0, headline, ...(note ? { detail: note } : {}) });
      }
      return zh0 ? '已留给用户：桌面端回来时会问用户。' : 'Left for the user: they are asked when the app is back.';
    };
    if (m && a && this.onDaemon(a)) {
      const req = this.daemon.threads.get(a.sessionId!)?.requests.get(m[2]);
      if (!req) throw new Error('That request is no longer waiting.');
      checkReview();
      if (decision === 'ask_user') {
        recordHostApproval(req.headline);
        return escalateOrLeave(req.headline, req.command);
      }
      req.answer(decision === 'allow');
      recordHostApproval(req.headline);
      this.recordActivity({ kind: decision === 'allow' ? 'approved' : 'denied', researchId: a.research.id, taskId: a.task.taskId, alias: a.task.alias, decidedBy: by0, headline: req.headline, ...(note ? { detail: note } : {}) });
      return zh0 ? `已${decision === 'allow' ? '允许' : '拒绝'}（${by0} 的决定）：${req.headline}` : `${decision === 'allow' ? 'Allowed' : 'Denied'} (${by0}'s decision): ${req.headline}`;
    }
    if (!m || !a?.runId) throw new Error('No such request waits here (requests are named like run:<agent>:<key>).');
    const f = this.follower(a.runId, a.protocol);
    f.poll();
    const req = f.requests.get(m[2]);
    if (!req) throw new Error('That request is no longer waiting.');
    const action = checkReview();
    if (action === 'ask_user') {
      recordHostApproval(req.request.headline);
      return escalateOrLeave(req.request.headline, req.request.tool?.command);
    }
    const opt = reviewOption(req.request.options, action);
    if (!opt) throw new Error(`Request ${requestId} has no ${decision} option; use ask_user.`);
    writeToRun(join(this.paths.runs, a.runId), req.request.answer(opt.id));
    recordHostApproval(req.request.headline);
    f.markAnswered(m[2]);
    this.recordActivity({ kind: decision === 'allow' ? 'approved' : 'denied', researchId: a.research.id, taskId: a.task.taskId, alias: a.task.alias, decidedBy: by0, headline: req.request.headline, ...(note ? { detail: note } : {}) });
    return zh0 ? `已${decision === 'allow' ? '允许' : '拒绝'}（${by0} 的决定）：${req.request.headline}` : `${decision === 'allow' ? 'Allowed' : 'Denied'} (${by0}'s decision): ${req.request.headline}`;
  }

  // ------------------------------------------------------------------ MonitorHost (offline monitors on this machine)

  private monitorChanges(): HostMonitorChanges {
    return readJson<HostMonitorChanges>(join(this.paths.base, 'monitors.json'), { upserted: [], deleted: [] });
  }

  private saveMonitorChanges(changes: HostMonitorChanges): void {
    mkdirSync(this.paths.base, { recursive: true });
    writeJson(join(this.paths.base, 'monitors.json'), changes);
  }

  /** Effective list of monitors on this machine: desktop's watch.json merged with offline additions/edits/deletions. */
  effectiveMonitors(): Monitor[] {
    const changes = this.monitorChanges();
    const deleted = new Set(changes.deleted);
    const map = new Map<string, Monitor>();
    for (const m of this.watch()?.monitors ?? []) if (!deleted.has(m.id)) map.set(m.id, m);
    for (const m of changes.upserted) if (!deleted.has(m.id)) map.set(m.id, m);
    return [...map.values()];
  }

  private syncMonitorsFromWatch(): void {
    const saved = readJson<Record<string, MonitorReading>>(join(this.paths.base, 'monitor-readings.json'), {});
    const fromWatch = this.watch()?.monitorReadings ?? {};
    if (!this.monitorsRestored) {
      this.monitorRunner.restore({ ...fromWatch, ...saved });
      this.monitorsRestored = true;
    } else if (Object.keys(fromWatch).length) {
      this.monitorRunner.restore(fromWatch);
    }
  }

  private saveMonitorReadingsSoon(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastReadingsSave < 15_000) return;
    this.lastReadingsSave = now;
    try {
      mkdirSync(this.paths.base, { recursive: true });
      writeJson(join(this.paths.base, 'monitor-readings.json'), this.monitorRunner.persisted());
    } catch {
      // Best-effort persistence.
    }
  }

  private onHostMonitorAlert(m: Monitor, alert: MonitorAlert, reading: MonitorReading): void {
    this.saveMonitorReadingsSoon(true);
    const owner = m.taskId ? this.agent(m.taskId) : undefined;
    const main = mainRow(reading.view);
    const value = main ? `${main.value}${main.max ? `/${main.max}` : ''}${main.unit ? ` ${main.unit}` : ''}` : '';
    const what: Record<MonitorAlert, string> = {
      done: 'has finished',
      stalled: `has not changed for ${m.stallMin} minutes`,
      failing: `failed ${reading.failures} times in a row`,
      warn: 'reports a warning',
      error: 'reports an error',
    };
    const detail = [value && `Latest value: ${value}.`, reading.error && `Error: ${reading.error}`, reading.view?.text && `Output:\n${reading.view.text}`].filter(Boolean).join('\n');
    this.recordActivity({
      kind: 'monitor_alert',
      researchId: owner?.research.id,
      taskId: m.taskId,
      alias: owner?.task.alias,
      headline: `${m.title} · ${alert}`,
      ...(detail ? { detail: detail.slice(0, 300) } : {}),
    });
    if (!m.wake || !m.taskId || !owner) return;
    try {
      this.tell(m.taskId, `[Monitor "${m.title}"] It ${what[alert]}.${detail ? `\n${detail}` : ''}\nLook into it if it needs anything; otherwise carry on.`);
    } catch {
      // Best-effort wake.
    }
  }

  monitorCreate(i: { title: string; command: string; host?: string; cwd?: string; intervalSec?: number; taskId?: string; stallMin?: number; wake?: boolean; by?: 'user' | 'agent'; caller?: string }): Monitor {
    const owner = i.taskId ? this.agent(i.taskId) : undefined;
    const host = this.watch()?.host;
    const by = i.by ?? 'agent';
    const m: Monitor = {
      id: newMonitorId(),
      title: i.title.trim().slice(0, 80) || 'Monitor',
      command: i.command.trim(),
      ...(host ? { host } : {}),
      ...(i.cwd ?? owner?.task.cwd ? { cwd: i.cwd ?? owner?.task.cwd } : {}),
      intervalSec: Math.max(MIN_INTERVAL_SEC, Math.round(i.intervalSec ?? 30)),
      ...(i.taskId ? { taskId: i.taskId } : {}),
      createdBy: by,
      approved: by === 'user',
      ...(i.stallMin !== undefined ? { stallMin: i.stallMin } : {}),
      ...(i.wake ? { wake: true } : {}),
      createdAt: new Date().toISOString(),
    };
    if (!m.command) throw new Error('A monitor needs a command.');
    if (by === 'agent' && i.caller === m.taskId) this.planMonitor(m);
    const changes = this.monitorChanges();
    changes.deleted = changes.deleted.filter((id) => id !== m.id);
    changes.upserted = [...changes.upserted.filter((x) => x.id !== m.id), m];
    this.saveMonitorChanges(changes);
    this.notifyMonitor(m);
    if (m.approved) void this.monitorRunner.runOne(m);
    return m;
  }

  monitorUpdate(id: string, patch: Partial<Monitor>, by: 'user' | 'agent' = 'user', caller?: string): Monitor {
    const existing = this.effectiveMonitors().find((x) => x.id === id);
    if (!existing) throw new Error('No such monitor.');
    const commandChanged = (patch.command !== undefined && patch.command.trim() !== existing.command) || ('host' in patch && patch.host !== existing.host) || ('cwd' in patch && patch.cwd !== existing.cwd);
    const updated: Monitor = {
      ...existing,
      ...patch,
      title: patch.title !== undefined ? patch.title.trim().slice(0, 80) || existing.title : existing.title,
      command: patch.command !== undefined ? patch.command.trim() : existing.command,
      intervalSec: patch.intervalSec !== undefined ? Math.max(MIN_INTERVAL_SEC, Math.round(patch.intervalSec)) : existing.intervalSec,
    };
    if (commandChanged) this.monitorRunner.forget(id);
    const reviewChanged = commandChanged || existing.intervalSec !== updated.intervalSec || patch.approved !== undefined;
    if (reviewChanged) {
      delete updated.teamReview;
      if (by === 'agent') {
        updated.approved = false;
        if (caller === updated.taskId) this.planMonitor(updated);
      }
    }
    const changes = this.monitorChanges();
    changes.deleted = changes.deleted.filter((x) => x !== id);
    changes.upserted = [...changes.upserted.filter((x) => x.id !== id), updated];
    this.saveMonitorChanges(changes);
    if (reviewChanged) this.notifyMonitor(updated);
    if (updated.approved && !updated.paused && (commandChanged || patch.approved)) void this.monitorRunner.runOne(updated);
    return updated;
  }

  monitorDelete(id: string): void {
    const changes = this.monitorChanges();
    changes.upserted = changes.upserted.filter((x) => x.id !== id);
    if (!changes.deleted.includes(id)) changes.deleted.push(id);
    this.saveMonitorChanges(changes);
    this.monitorRunner.forget(id);
  }

  snapshot(): { monitors?: Monitor[]; monitorReadings?: Record<string, MonitorReading> } {
    this.syncMonitorsFromWatch();
    return {
      monitors: this.effectiveMonitors(),
      monitorReadings: Object.fromEntries(this.monitorRunner.readings),
    };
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
