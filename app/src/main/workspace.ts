import { canReview, goalReminder, isFinishedExperimentTask, monitoring } from '../shared/research-goal';
import { randomUUID } from 'node:crypto';
import { ALLOW_FOLDER, allowedProgram, autoAllow, isDestructiveCommand, programOf } from './providers/acp-approvals';
import { AUTO_CLASSIFIER_SCHEMA, AUTO_CLASSIFIER_SYSTEM, buildAutoClassifyPrompt, parseAutoClassifyJson, type AutoClassifyInput } from './providers/acp-classifier';
import { z } from 'zod';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import nodePath, { basename, dirname, join, posix, resolve, sep } from 'node:path';
import type { ModelOption,
  AgentProvider,
  AttentionItem,
  AwayBriefing,
  AwayBriefingItem,
  AwayRun,
  CoordinatorEntry,
  DispatchResult,
  FilePreview,
  GitChange,
  ForkPoint,
  MemoryCandidate,
  MemoryRecord,
  MemoryScope,
  MemorySyncStatus,
  NativeSessionInfo,
  PermissionMode,
  PinnedContext,
  Project,
  ProviderCapabilities,
  CodexRemoteControl,
  RemoteHostStatus,
  RouteDecision,
  SessionRecord,
  Settings,
  Task,
  ToolCallInfo,
  TranscriptItem,
  TransientKind,
  WorkspaceSnapshot, BtwEntry, ImageRef, AgentStatus, TaskUsage, ProviderLimits, LimitWindow } from '../shared/types';
import { accountKey, CODING_PROVIDERS, commandsFor, commandsKey, findSlashCommand, isProviderHidden, type CodingProvider, type UpdateState } from '../shared/types';
import { acpAgent, isAcpProvider } from '../shared/acp-agents';
import { clipOutput, type FileDiff } from '../shared/content';
import { CARRY_NOTE, conversationCopy, parseCopy, type SaidLine } from '../shared/conversation-copy';
import { IDLE_AFTER_MS, overviewVisibility, statusGroup, type Group } from '../shared/agent-order';
import { asksUser, clip, headlineFor, summaryFor, userDecides } from './attention';
import { detectSignIn, signInHost } from './signin';
import { deltaSize, instructionsFor, memoryDelta, memoryForTask, memoryUpdateText, seenOf } from './memory';
import {
  detectContextDrop,
  MAX_PIN_CHARS,
  MAX_PINS_PER_TASK,
  MAX_TOTAL_PIN_CHARS,
  pinsDelta,
  pinsDeltaSize,
  pinsReanchorText,
  pinsSeenOf,
  pinsUpdateText,
  pinTitleFromBody,
} from './pins';
import { bodyHash, candidatesFrom, importCandidates, LOCAL, markCandidates, MEMORY_SCAN_SCRIPT, parseScanOutput, syncUserMemory, tombstone } from './memory-import';
import type { OpenAiClient } from './openai';
import type { LocalStt } from './stt/local';
import { STT_MODEL, ROUTER_MODEL } from './openai';
import type { Delivery, HistoryImage, ProviderAdapter, ProviderEvent, ProviderSession } from './providers/types';
import { AttachmentStore, MAX_IMAGES } from './attachments';
import { removeChatDocument, uploadChatDocument, uploadsFolder } from './chat-uploads';
import { downloadCommand, existingNames, makeFolder, moveEntry, restoreOnHost, trashOnHost, uploadToFolder, type OnConflict } from './folder-upload';
import { authInvalidated, planLimited, transientKind } from './retry';
import { ACCOUNT_SWITCH_PROMPT, AWAY_PROMPT, CONTINUE_PROMPT, DEFAULT_RETRY, RECONNECT_PROMPT, RETRY_LABEL, RETRY_PROMPT, retryDelayMs, type RetryPolicy } from './retry';
import { restartRemoteCodexDaemon } from './login';
import { decideDeterministic, decideRoute, type RouteContext } from './router';
import { aliasFor, JsonStore } from './store';
import { ALIAS_PROBLEM_TEXT, aliasProblem, normalizeAlias } from '../shared/agent-name';
import { cleanLabel, labelLang, labelPrompt, labelRequest, labelRetry, needsNewLabel, titleLabel } from './label';
import { MAIN_AGENT_PROMPT, pickMainProvider, workspaceTools } from './main-agent';
import { gitRoot, repoOf, WorktreeService } from './worktree';
import { GROUPING_PROMPT, GROUPING_UPDATE_NOTE, GROUPING_VERSION, mergeGrouping, parseGrouping, turnsDigest, turnsOf, type MapGrouping } from '../shared/session-map';
import { checkContained, isHardPrivate, isInside, localPath, readLocal, readLocalAssets, readRemote, readRemoteAssets, remoteHome, statRemote, workDirs, type PreviewWhere } from './preview';
import { listDirScript, listLocalDir, parseListDir, type DirEntry } from './file-tree';
import { ASSET_LIMITS, inlineAssets } from './html-assets';
import { gitChangesScript, gitDiffScript, parseGitChanges, parseGitDiff } from './git-changes';
import { run } from './util/exec';
import { DISTILL_SYSTEM, distillPrompt, parseDistill } from './memory-distill';
import { chapterDue, chapterStart, IDLE_NEW } from '../shared/chapters';
import { browsePath, matchFiles, mentionText, splitMentions, type FileMatch } from '../shared/file-match';
import { agentRefName, findAgentIn } from '../shared/agent-ref';
import { peekRun, runAnswered, stopRun, writeRun, type RemoteRunner } from './util/detached';
import { automaticRunApproval, protocolOf, readLine, readOutput, readTranscriptEvents } from './away-run';
import { HEALTH_DEFAULTS, judgeAgent, leadReport, type AgentLook, type HealthConfig, type HealthFinding, type HealthKind } from '../shared/research-health';
import type { WatchFile } from '../runtime/research-runtime';
import type { RuntimeActivity } from '../runtime/host';
import { clearRuntimeState, ensureBridge, hostRuntimeDir, hostRuntimeTools, ensureRuntimeAt, linkRuntime, readHealth, runtimeBundle, takeRuntimeState, writeWatch, type RuntimeLink } from './research-watch';
import { MemoryWriteback, notesFor, ownerOf, plan as planWriteback, renderNotes, type BackupEntry, type TargetKind, type TargetState, type WriteResult } from './memory-writeback';
import { parseRemoteScan, remoteScanScript, scanLocal, SkillLibrary, type FoundSkill } from './skills';
import { readResearch, sampleResearch, writeResearch, writeSampleNotes } from './research';
import { ResearchFiles } from './research-files';
import { aboutPrefix, coordinatorTools, leadBrief, modeText, researchBrief, researchTools, roleInstructions } from './research-tools';
import { moveClaudeSession } from './research-move';
import { activeResearchTaskIds, approvalDeltaForAgent, approvalSummaryForLead, aspectOf, childrenOf, formatValue, isResearchDir, nextResearchColor, parseResearchId, parseSideApprovalJson, removeNode, RESEARCH_COLORS, researchColor, researchId, routeFor, taskIdsOf, TEAM_APPROVAL_AUTHORITY, updateNode, type PendingResearchApproval, type ResearchApprovalDecision, type ResearchApprovalRecord, type ResearchCleanupCandidate, type ResearchDoc, type ResearchNotes, type ResearchRetireResult, type ResearchSessionRef, type ResearchSummary } from '../shared/research';
import { loadKeychainKeys, openInTerminal, shq, sshConnect, sshError, sshHostEntries, sshHosts, sshProbe, sshRun, sshRunInput, sshRunner, sshSpawn, unlockKeys, type SshHostEntry } from './util/ssh';
import { settleStops } from './util/detached';
import { monitorTools } from './monitor-tools';
import { currentReviewer, teamMessage, leadCanReview, nextReviewer, reviewAuthority, reviewOption, reviewTimeoutMs } from '../shared/team-routing';
import { canReviewMonitor, monitorRequest, pendingMonitor, planTeamMonitor, teamMonitorEligible } from './team-monitors';
import { PHONE_NOTICE_NOTE, phoneNoticeTool, plainText, type PhoneNotice } from './phone-notice';
import { isNotificationMutedFor, shouldNotifyFinishForTask } from '../shared/floating';
import { MIN_INTERVAL_SEC, MonitorRunner, newMonitorId, runMonitorBatch, runMonitorCommand } from './monitors';
import { awaitingTeamLead, mainRow, parseMonitorOutput, type Monitor, type MonitorAlert, type MonitorReading, type MonitorView } from '../shared/monitors';

/** Words that clearly approve (zh / en). */
const APPROVAL = /(批准|允许|同意|可以|行吧|没问题|好的|确认|执行吧|跑吧|(?:^|[\s，,。！!])行(?:$|[\s，,。！!吧啊的])|\b(yes|yep|allow|approve|approved|go ahead|ok|okay|sure|do it|confirm)\b)/i;

/** "不行 / 别 / don't": never read as approval. */
const NEGATION = /(不|别|没|勿|\b(no|not|don'?t|never|deny|stop)\b)/i;

const now = () => new Date().toISOString();
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30) || 'task';

interface LiveSession {
  retired?: boolean;
  localId: string;
  session: ProviderSession;
  turnActive: boolean;
  /**
   * Connected in the background when the user opened the agent's page, and not used since. Its
   * start-up is not activity: it must not move the agent in the sidebar, flag it or clear it.
   * Holds the status it had, to go back to if the session ends unused.
   */
  warm?: { status: AgentStatus };
  /** The "Resumed native session" note of a background connect, held back until the session is used. */
  resumeNote?: string;
  /** Its place in a research when it connected (research:role); a new place means connecting again (roleInstructions). */
  role?: string;
  /** Started with its project's research tools. Without them while the project has a research (its tree had not
   *  arrived from the host yet), it connects again with its next message to get them. */
  researchTools?: boolean;
  /** When it was last connected to or sent to (ms): a research agent idle for long is disconnected. */
  lastUsed?: number;
  /** Guards against overlapping mid-turn compaction pin re-anchor steers. */
  reanchoringPins?: boolean;
  /** Timestamp (ms) of the last handled compaction so trailing usage drops never double-trigger re-injection. */
  lastCompactionAt?: number;
  /** Active non-skill slash command for the current turn (e.g. "/compact", "/usage"). */
  slashCommand?: string;
  /** Previous task summary saved before a control slash command so transient progress restores cleanly. */
  slashPrevSummary?: string;
  /** Whether the current turn emitted an assistant reply or tool call (e.g. "/review"). */
  slashTurnSawReply?: boolean;
  /** Whether the current turn emitted explicit command feedback (stdout or status divider). */
  slashTurnSawFeedback?: boolean;
}

/** How long an agent starting on an SSH host waits for its project's research tree before starting without its tools. */
const RESEARCH_FETCH_MS = 20_000;
/** How long a settled request stays in the workspace after it was answered, dismissed or expired. */
const SETTLED_KEPT_MS = 24 * 60 * 60_000;

/** Resolves with `p`, or rejects after `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))]);
}

/** A `!command` the user typed is stopped after this long. */
/** A command run with `!`: stopped after this long unless Settings › Advanced says otherwise. */
const SHELL_TIMEOUT_MS = 10 * 60_000;
/** How much of a command's output goes to the agent with the next message. */
const SHELL_CONTEXT_CHARS = 20_000;

/** The two shared-folder warnings; the renderer translates them by the same shapes (bits.tsx warningText). */
const SHARES_FOLDER = /^Shares a writable directory with .+ — edits are not isolated\.$/;
const ORIGINAL_FOLDER = /^Uses its original directory, shared with .+ — not isolated\.$/;

/** Claude Code's own markup for a `!command` and its output in a user turn. */

export function shellContext(command: string, stdout: string, stderr: string): string {
  const cut = (s: string) => (s.length > SHELL_CONTEXT_CHARS ? `…${s.slice(-SHELL_CONTEXT_CHARS)}` : s);
  return `<bash-input>${command}</bash-input>\n<bash-stdout>${cut(stdout.trimEnd())}</bash-stdout><bash-stderr>${cut(stderr.trimEnd())}</bash-stderr>`;
}

export interface WorkspaceOptions {
  dataDir: string;
  /** A monitor's alert showed (the app tells the user: a system notification). */
  onMonitorAlert?: (m: Monitor, alert: MonitorAlert, reading: MonitorReading) => void;
  /** An agent or team finished a turn (automatic desktop notification, aligned with phone push). */
  onFinishNotify?: (info: { kind: 'task' | 'research'; id: string; taskId: string; title: string; subtitle?: string; body: string; failed: boolean }) => void;
  /** An agent opened a user-facing attention item (approval, question, sign-in, or error). */
  onAttentionNotify?: (info: { taskId: string; title: string; subtitle?: string; kind: 'approval' | 'question' | 'signin' | 'error'; headline: string; body: string; highRisk?: boolean }) => void;
  /** Monitors are not run (tests that do not need them). */
  noMonitors?: boolean;
  adapters: Partial<Record<AgentProvider, ProviderAdapter>>;
  openai?: OpenAiClient;
  log?: (...args: unknown[]) => void;
  /** Moves a file on this computer to the system's Trash (Electron's shell.trashItem); deleting from the file tree needs it. */
  trashItem?: (path: string) => Promise<void>;
  demo?: boolean;
  localStt?: LocalStt;
  /** Folders whose sessions are the app's own (test scratch repos) and never offered for import. */
  hiddenSessionDirs?: string[];
  /** Automatic retries of turns that failed because the model was busy (tests use short waits). */
  retry?: Partial<RetryPolicy>;
  /** A research's agent with nothing to do is disconnected after this long (it connects again when used). */
  researchIdleMs?: number;
  /** What a research's lead was passed goes to the user if not dealt with in this long (default 30 min). */
  delegateMs?: number;
  /** What an aspect's agent was passed goes to the lead if not dealt with in this long (default 20 min). */
  aspectDelegateMs?: number;
  /** Enables side-channel approval evaluation even for the mock provider (for unit tests). */
  sideApproval?: boolean;
  /** Optional override for the ACP Auto-Mode intent classifier (for deterministic unit tests). */
  autoClassifier?: (input: AutoClassifyInput) => Promise<{ decision: 'allow' | 'ask'; reason?: string } | null>;
  /** How commands reach an SSH host for runs left there (tests: a local shell). Default: ssh. */
  remoteRunner?: (host: string) => RemoteRunner;
  /** How often a run left on a host is read while the app is back (ms). */
  awayPollMs?: number;
  /** Research health checks: how often (ms; 0 = never), and their thresholds. */
  health?: { everyMs?: number; config?: Partial<HealthConfig> };
  /** Where the research runtime's code is (research-runtime.cjs; default: beside the main process). */
  runtimeDir?: string;
  /** Home folder whose native memory files this computer's scan reads (tests); default $HOME. */
  home?: string;
  /** Replaces the CLIs' one-shot answers for background jobs (tests). */
  backgroundModel?: (system: string, prompt: string) => Promise<string>;
  /** How long a label stands before new work may rewrite it (tests use 0). */
  labelRefreshMs?: number;
  /** Waits between attempts to reach a host again after its connection went (ms; the last repeats). */
  reconnectMs?: number[];
  /** Stops trying (quietly) after this long without reaching the host; waking up or a message starts again. */
  reconnectGiveUpMs?: number;
  /** Waits between background probes of an unreachable enabled SSH host (ms; the last repeats). */
  hostRetryMs?: number[];
  /** Maximum idle live sessions kept open per SSH host before LRU eviction (protects sshd MaxSessions). */
  maxIdleRemotePerHost?: number;
  /** Restarts a host's Codex app-server daemon after an account switch (overridden in tests). */
  restartCodexDaemon?: (host: string) => Promise<void>;
}

class SessionRecycledError extends Error {
  constructor() {
    super('Session closed during startup. Please reconnect before sending.');
  }
}

/**
 * The local backend (spec 03): task + session registry, durable attention queue,
 * routing, scoped memory and provider lifecycle. Framework-free so it can be
 * tested without Electron; the Electron layer only forwards IPC and events.
 */
export class Workspace {
  readonly store: JsonStore;
  private live = new Map<string, LiveSession>(); // taskId -> live provider session
  /** Remote Control links, for the live session that turned it on (gone with that session). */
  /** Remote Control per agent while its session lives: a Claude session's link, or a Codex agent's pairing. */
  private remote = new Map<string, { localId: string; url?: string; codex?: CodexRemoteControl }>();
  /** `!command` output not yet handed to the agent (providers without their own shell). */
  private shellOutput = new Map<string, string[]>();
  private connecting = new Map<string, Promise<LiveSession>>();
  /** Connects under way in the background (opening a page), whose failures stay quiet. */
  private warming = new Set<string>();
  private capabilities: ProviderCapabilities[] = [];
  private hostStatus = new Map<string, RemoteHostStatus>();
  private capsSeq = 0;
  private changeListeners = new Set<() => void>();
  /** item === null means "the whole transcript was replaced; reload it". */
  private transcriptListeners = new Set<(taskId: string, item: TranscriptItem | null) => void>();
  private worktrees: WorktreeService;
  /** Images sent with messages (and read back from history). */
  readonly attachments: AttachmentStore;
  private log: (...args: unknown[]) => void;
  private retryPolicy: RetryPolicy;
  /** taskId → the try in progress or waiting (2 = first retry) of the last instruction, and its timer while waiting. */
  private retries = new Map<string, { attempt: number; timer?: NodeJS.Timeout }>();
  /** Hosts whose connection went, with their agents to connect again (true: it was working, carry on). */
  private reconnects = new Map<string, { attempt: number; since: number; timer?: NodeJS.Timeout; tasks: Map<string, boolean> }>();
  /** Hosts currently executing `runReconnect`, to avoid recursive re-arming from `checkHost`. */
  private reconnectingHosts = new Set<string>();
  /** Background re-probe timers for enabled SSH hosts currently marked `unreachable`. */
  private hostRetries = new Map<string, { attempt: number; timer?: NodeJS.Timeout }>();
  /** Debounced host re-probe timer after wake / screen unlock / network-online events. */
  private wakeHostTimer?: NodeJS.Timeout;
  /** Retry timers for `backFromDaemon` tasks waiting for their host to become reachable. */
  private daemonTimers = new Map<string, NodeJS.Timeout>();
  /** Most recently opened remote task per host, warmed automatically once that host becomes reachable. */
  private pendingRemoteWarm = new Map<string, string>();

  /** The skill library loaded into every agent the app starts (see skills.ts). */
  readonly skills: SkillLibrary;
  private writeback: MemoryWriteback;

  constructor(private opts: WorkspaceOptions) {
    this.store = new JsonStore(opts.dataDir);
    this.skills = new SkillLibrary(opts.dataDir);
    this.writeback = new MemoryWriteback(opts.dataDir, opts.home);
    this.worktrees = new WorktreeService(join(opts.dataDir, 'worktrees'));
    this.attachments = new AttachmentStore(join(opts.dataDir, 'attachments'));
    this.log = opts.log ?? (() => {});
    this.retryPolicy = { ...DEFAULT_RETRY, ...opts.retry };
    this.applyModels();
    this.recoverAfterRestart();
    // Seed currently running tasks so auto-finish notifications only fire for turns that end after launch.
    for (const t of this.store.data.tasks) {
      if (t.status === 'running' || t.status === 'starting' || !!t.retry) this.autoNotifyWorking.set(t.taskId, Date.now());
    }
    for (const q of this.store.data.teamQueue ?? []) this.retryTeamQueue(q.taskId, 2000);
    // Preserve the original handoff deadline across restarts.
    for (const a of this.store.data.attention) if (a.state === 'open' && a.kind === 'question' && a.delegatedTo) this.armDelegation(a.id, true);
    // Agents left working on their hosts when the app last quit: their runs are read again.
    const leftHosts = new Set<string>();
    for (const t of this.store.data.tasks) {
      if (t.awayRun) {
        leftHosts.add(t.awayRun.host);
        setTimeout(() => void this.watchAway(t.taskId), 0);
      }
      if (t.onDaemon) {
        leftHosts.add(t.onDaemon.host);
        setTimeout(() => void this.backFromDaemon(t.taskId), 0);
      }
    }
    if (leftHosts.size) this.ensureBriefing([...leftHosts]);
    this.migrateLabels();
    this.refreshSharedFolders();
    // Relabelling waits for the CLIs to be detected (refreshCapabilities), so the user's own Claude Code
    // or Codex writes the labels rather than a fallback; tests hand in a model directly.
    if (opts.backgroundModel) setTimeout(() => this.relabelStale(), 0);
    this.idleSweep = setInterval(() => void this.closeIdleResearchAgents(), Math.min(60_000, Math.max(20, (opts.researchIdleMs ?? 15 * 60_000) / 4)));
    const healthMs = opts.health?.everyMs ?? this.healthConfig().intervalMin * 60_000;
    if (healthMs > 0) {
      this.healthTimer = setInterval(() => void this.checkHealth(), healthMs);
      this.healthTimer.unref?.();
      // Catch up immediately on launch when there are remote projects/tasks rather than waiting for the first 5-min tick.
      if (this.store.data.projects.some((p) => !!p.host) || this.store.data.tasks.some((t) => !!t.host)) {
        const initial = setTimeout(() => {
          if (!this.shuttingDown) void this.checkHealth();
        }, 1500);
        initial.unref?.();
      }
    }
    this.idleSweep.unref?.();
    // Readings from before a restart: shown again, alerts already given not given again.
    this.monitors.restore(this.store.data.monitorReadings ?? {});
    if (!opts.noMonitors) this.monitors.start();
  }

  private idleSweep?: NodeJS.Timeout;

  /**
   * A research has many agents, most of them done most of the time: each kept connected holds a CLI process (and
   * on a host an SSH session: sshd allows 10 per connection) and goes down with the connection. One with nothing to
   * do for a while is disconnected quietly; it keeps its status, and the next message (or research message)
   * connects it again with its conversation.
   */
  private async closeIdleResearchAgents(): Promise<void> {
    const idleMs = this.opts.researchIdleMs ?? 15 * 60_000;
    const cutoff = Date.now() - idleMs;
    for (const [taskId, live] of [...this.live]) {
      const t = this.findTask(taskId);
      if (!t || t === this.store.data.mainAgent || live.turnActive || this.connecting.has(taskId) || this.hasOpenNative(taskId)) continue;
      if (['running', 'starting'].includes(t.status) || t.retry) continue;
      if (!(t.researchAgent || t.researchManager || this.researchPlace(t))) continue;
      if (Date.parse(t.updatedAt) > cutoff || (live.lastUsed ?? 0) > cutoff) continue;
      this.live.delete(taskId);
      await live.session.close().catch(() => {});
      // Releasing an idle process must not make a planned team look manually stopped.
      if (t.status === 'idle' && !this.isPlannedActiveTeam(t)) t.status = 'disconnected';
      this.log('closed idle research agent', taskId);
      this.changed();
    }
  }

  /**
   * Rewrites every agent's shared-folder warning from who is in its folder now, so all sharers are
   * named on every side (an imported session too) and an agent that was removed is no longer named.
   * With nobody else there, the agent's own reason for having no worktree (cwdNote) shows instead.
   * Warnings saved by older versions carry that reason in the text itself: it is moved to cwdNote once.
   */
  private refreshSharedFolders(): void {
    const tasks = this.store.data.tasks;
    for (const t of tasks) {
      const w = t.sharedCwdWarning;
      if (!w || t.cwdNote) continue;
      if (ORIGINAL_FOLDER.test(w)) t.keptOriginalFolder = true;
      else if (!SHARES_FOLDER.test(w)) t.cwdNote = w;
    }
    const isReadOnlyLead = (t: Task) => !t.handsOn && this.researchPlace(t)?.role === 'lead';
    const isActiveWriter = (t: Task) => !t.setAside && !isReadOnlyLead(t);
    for (const t of tasks) {
      if (!isActiveWriter(t)) {
        t.sharedCwdWarning = t.cwdNote;
        continue;
      }
      const others = tasks.filter((o) => o !== t && isActiveWriter(o) && o.cwd === t.cwd && o.host === t.host).map((o) => o.alias);
      const names = others.join(', ');
      t.sharedCwdWarning = !others.length
        ? t.cwdNote
        : t.keptOriginalFolder
          ? `Uses its original directory, shared with ${names} — not isolated.`
          : `Shares a writable directory with ${names} — edits are not isolated.`;
    }
  }

  /** A label stands this long before the agent's newer work may rewrite it. */
  private get labelRefreshMs(): number {
    return this.opts.labelRefreshMs ?? 30 * 60_000;
  }

  private relabelTried = new Set<string>();

  /**
   * Once, on updating: every agent's name from an older version becomes the task's title, shortened,
   * and is marked for a model to label the work (all of them, in the background, most recently used
   * first). Only names the user set since names were marked stay.
   */
  private migrateLabels(): void {
    const d = this.store.data;
    if ((d.labelsVersion ?? 0) >= 1) return;
    for (const t of d.tasks) {
      if (!needsNewLabel(t)) continue;
      t.name = titleLabel(t.title, labelLang(t.alias)) ?? t.alias;
      t.nameSource = 'auto';
      t.labelStale = true;
    }
    d.labelsVersion = 1;
    this.store.save();
  }

  /** Rewrites every stale label, most recently used agents first (the background queue takes one at a time). */
  private relabelStale(): void {
    const stale = this.store.data.tasks
      .filter((t) => t.labelStale && !this.relabelTried.has(t.taskId))
      .sort((a, b) => Date.parse(b.lastUserActivityAt ?? b.updatedAt) - Date.parse(a.lastUserActivityAt ?? a.updatedAt));
    for (const t of stale) this.relabelFromHistory(t);
  }

  /** A model labels a stale agent from its title and the user's first messages. Once per run. */
  private relabelFromHistory(t: Task): void {
    if (!t.labelStale || this.relabelTried.has(t.taskId) || !this.canLabel()) return;
    this.relabelTried.add(t.taskId);
    const id = t.taskId;
    const said = this.store
      .transcript(t.taskId)
      .filter((i) => i.role === 'user' && i.text.trim())
      .slice(0, 4)
      .map((i) => i.text.replace(/\s+/g, ' ').slice(0, 300));
    // Only a label written counts: after a failure (no CLI yet, a bad key) the next chance tries again.
    void this.refineLabel(t, [t.title, ...said].join('\n')).then((ok) => {
      if (!ok) this.relabelTried.delete(id);
    });
  }

  /**
   * Keeps an automatic label current: when a turn ends, if the user has sent the agent a couple of
   * messages since its label was written and it has stood a while, a model relabels it from the
   * user's latest messages and the agent's latest report.
   */
  private maybeRefreshLabel(t: Task): void {
    if (t.nameSource !== 'auto' || t.labelStale || (t.saidSinceLabel ?? 0) < 2 || !this.canLabel()) return;
    if (Date.now() - Date.parse(t.labelAt ?? t.createdAt) < this.labelRefreshMs) return;
    const recent = this.store
      .transcript(t.taskId)
      .filter((i) => i.role === 'user' && i.text.trim())
      .slice(-4)
      .map((i) => i.text.replace(/\s+/g, ' ').slice(0, 300));
    t.saidSinceLabel = 0;
    void this.refineLabel(t, [`Latest work (label this, not the earlier work):`, ...recent, t.summary ? `Latest report: ${t.summary}` : ''].filter(Boolean).join('\n'));
  }

  /** Whether any model can write a label right now. */
  private canLabel(): boolean {
    return !this.opts.demo && (!!this.backgroundAsk() || !!this.opts.openai);
  }

  private keyInfo: WorkspaceSnapshot['voice']['openaiKey'] = { source: null };

  /** Swaps the OpenAI client at runtime (key added, changed or removed in Settings). */
  setOpenAi(client: OpenAiClient | undefined, info: WorkspaceSnapshot['voice']['openaiKey']): void {
    this.opts.openai = client;
    this.keyInfo = info;
    this.applyModels();
    this.changed();
  }

  openAi(): OpenAiClient | undefined {
    return this.opts.openai;
  }

  openAiInfo(): WorkspaceSnapshot['voice']['openaiKey'] {
    return this.keyInfo;
  }

  /** The on-device model in use, if one is selected and downloaded. */
  private localModelId(): string | undefined {
    const m = /^local:(.+)$/.exec(this.store.data.settings.sttModel ?? '')?.[1];
    return m && this.opts.localStt?.installed(m) ? m : undefined;
  }

  private sttReady(): boolean {
    return !!this.localModelId() || !!this.opts.openai;
  }

  /** Speech → text with the chosen model: on-device, or OpenAI with agent names as a spelling hint. */
  async transcribe(audio: Uint8Array, mimeType: string): Promise<string> {
    const tasks = this.store.data.tasks;
    const local = this.localModelId();
    if (local) return this.opts.localStt!.transcribe(local, audio, tasks.map((t) => t.alias));
    if (!this.opts.openai) throw new Error('Speech-to-text is not configured. Download a local model in Settings › Voice, or add an OpenAI key. Typed input still works.');
    const hint = ['Agent Workspace.', ...tasks.map((t) => `${t.alias}${t.name !== t.alias ? ` (${t.name})` : ''}: ${t.title}.`)].join(' ');
    return this.opts.openai.transcribe(audio, mimeType, hint);
  }

  private applyModels(): void {
    const ai = this.opts.openai;
    const s = this.store.data.settings;
    if (!ai) return;
    if (!process.env.AMW_STT_MODEL) ai.sttModel = s.sttModel && !s.sttModel.startsWith('local:') ? s.sttModel : STT_MODEL;
    if (!process.env.AMW_ROUTER_MODEL) ai.routerModel = s.routerModel || ROUTER_MODEL;
  }

  // ---------------------------------------------------------------- lifecycle

  /** Nothing is connected after a restart: be honest about it. */
  private recoverAfterRestart(): void {
    const d = this.store.data;
    // Questions read from replies under earlier rules: kept only if the reply still asks the user something, in a
    // turn the user started (one another agent started, marked or saying 【来自 …】/[From …], answered that agent).
    for (const a of d.attention) {
      // (Native questions carry a request id; they are left alone here.)
      if (a.state !== 'open' || a.kind !== 'question' || a.providerRequestId || a.questions?.length || a.delegatedTo || a.id.startsWith('host-q:')) continue;
      const askedBy = this.store.transcript(a.taskId).findLast((i) => i.role === 'user');
      const fromAgent = askedBy?.via === 'main' || askedBy?.via === 'agent' || /^(?:【来自 |\[From )/.test(askedBy?.text ?? '');
      if (fromAgent || !asksUser(a.details || a.headline)) {
        Object.assign(a, { state: 'resolved', resolvedAt: now(), resolution: fromAgent ? 'A reply to another agent, not a question for you.' : 'Not a question for you.' });
        const t = d.tasks.find((x) => x.taskId === a.taskId);
        if (t?.status === 'waiting_for_user' && !d.attention.some((x) => x.taskId === t.taskId && x.state === 'open' && (x.kind === 'question' || x.providerRequestId))) t.status = 'done';
      }
    }
    // A question the agent asked (natively) stays open: it is answered in a message now, which the resumed
    // session reads with what it asked; the agent still waits on the user. (Approvals expire below.)
    for (const a of d.attention)
      if (a.state === 'open' && a.providerRequestId && a.kind === 'question') {
        a.providerRequestId = undefined;
        a.sessionLocalId = undefined;
        a.questions = undefined;
        a.options = undefined;
      }
    for (const t of [...d.tasks, ...(d.mainAgent ? [d.mainAgent] : [])]) {
      this.handBackRetry(t);
      this.endSubtasks(t, 'The app restarted.');
      if (t.awayRun) {
        // Its CLI kept working on the host: watched when the app is up (watchAway), its requests asked again.
        for (const a of d.attention) if (a.taskId === t.taskId && a.state === 'open' && a.providerRequestId?.startsWith('away:')) Object.assign(a, { state: 'expired', resolvedAt: now(), resolution: 'Asked again.' });
        t.status = 'running';
        continue;
      }
      if (t.onDaemon) {
        // Its turn went on in its host's Codex daemon: connected again (backFromDaemon), which asks again what waits.
        for (const a of d.attention) if (a.taskId === t.taskId && a.state === 'open' && a.providerRequestId) Object.assign(a, { state: 'expired', resolvedAt: now(), resolution: 'Asked again.' });
        t.status = 'running';
        continue;
      }
      if (['running', 'starting'].includes(t.status) || (t.status === 'waiting_for_user' && this.hasOpenNative(t.taskId))) {
        t.status = 'disconnected';
        t.summary = t.summary ? `${t.summary} (app restarted — resume to continue)` : 'App restarted — resume to continue';
      }
    }
    // A sign-in a command was waiting on went with its session.
    for (const a of d.attention) if (a.state === 'open' && a.kind === 'signin') Object.assign(a, { state: 'expired', resolvedAt: now(), resolution: 'The app restarted.' });
    // A lost connection to a host is no error to keep (they reconnect when used): earlier ones, from
    // before agents reconnected by themselves, leave the waiting list.
    for (const t of d.tasks) {
      if (!t.host) continue;
      let cleared = false;
      for (const a of d.attention)
        if (a.taskId === t.taskId && a.state === 'open' && a.kind === 'error' && this.connectionLost(t, `${a.headline} ${a.details ?? ''}`)) {
          a.state = 'resolved';
          a.resolvedAt = now();
          a.resolution = 'Connection errors are not kept; the agent reconnects when used.';
          cleared = true;
        }
      if (t.status === 'failed' && (cleared || this.connectionLost(t, t.lastError))) {
        t.status = 'disconnected';
        t.summary = `Not connected to ${t.host}. Reconnects when you send a message.`;
      }
    }
    // A side question still unanswered when the app quit will not be answered now.
    for (const list of Object.values(d.btw ?? {}))
      for (const e of list) if (!e.answer && !e.error) e.error = 'The app quit before this was answered.';
    // Native approvals die with the provider process: never shown as still answerable.
    for (const a of d.attention) {
      if (a.state === 'open' && a.providerRequestId) {
        a.state = 'expired';
        a.resolvedAt = now();
        a.resolution = 'The provider process ended (app restart) before this was answered.';
      }
    }
    // Settled requests go after a day: no view lists them, and how each was settled stays in the
    // conversations. Kept for good, they grew workspace.json by megabytes, and every save and every
    // update sent to the window carried them.
    const keptSince = Date.now() - SETTLED_KEPT_MS;
    d.attention = d.attention.filter((a) => a.state === 'open' || Date.parse(a.resolvedAt ?? a.createdAt) >= keptSince);
    this.store.save();
  }

  /**
   * Looks at the CLIs on this computer again, and (unless `localOnly`) at the SSH hosts, quietly: their
   * rows keep the last result meanwhile. The first-run guide polls with `localOnly` while the user
   * installs or signs in here; hosts have their own slower recheck.
   */
  async refreshCapabilities(opts: { localOnly?: boolean } = {}): Promise<void> {
    // Looks overlap (a recheck while the guide polls, a sign-in ending): the latest one started wins, never an older one finishing late.
    const seq = ++this.capsSeq;
    const caps: ProviderCapabilities[] = [];
    for (const a of Object.values(this.opts.adapters)) {
      if (!a) continue;
      try {
        // Fork support comes from the adapter itself, so the renderer offers it for every provider that has it.
        const canReplay = !acpAgent(a.provider)?.resumeOnly;
        caps.push({ ...(await a.capabilities()), fork: canReplay && !!(a.forkSession && a.forkPoints), forkElsewhere: canReplay && !!(a.readHistory && a.forkPoints) });
      } catch (error) {
        this.log('capabilities failed', a.provider, error);
      }
    }
    if (seq !== this.capsSeq) return;
    this.capabilities = caps;
    this.syncMainAgent();
    this.changed();
    if (!opts.localOnly) void this.refreshHosts({ quiet: true });
    // The CLIs are known now: stale labels from older versions can be rewritten.
    this.relabelStale();
  }

  // ---------------------------------------------------------------- remote hosts

  /** Hosts enabled in Settings that are still in ~/.ssh/config. */
  private enabledHosts(): string[] {
    const known = sshHosts();
    return (this.store.data.settings.remoteHosts ?? []).filter((h) => known.includes(h));
  }

  requireHost(host: string): void {
    if (!this.enabledHosts().includes(host)) throw new Error(`${host} is not enabled in Settings › Remote machines.`);
  }

  /** Background check of every enabled host (keys saved in the Keychain are reloaded first). */
  async refreshHosts(opts: { quiet?: boolean } = {}): Promise<void> {
    const hosts = this.enabledHosts();
    if (!hosts.length) return;
    await loadKeychainKeys();
    await Promise.all(hosts.map((h) => this.checkHost(h, opts).catch((error) => this.log('host check failed', h, error))));
  }

  /** Whether `host` is reachable without prompting, and Claude Code / Codex there. Never prompts. */
  /**
   * Probes a host. `quiet` (a background look, e.g. while the user installs an agent there): the
   * last result stays on screen meanwhile and the UI hears only of a change, so nothing flickers.
   */
  async checkHost(host: string, opts: { quiet?: boolean } = {}): Promise<RemoteHostStatus> {
    const prev = this.hostStatus.get(host);
    const quiet = !!opts.quiet && !!prev && prev.ssh !== 'checking';
    if (!quiet) {
      this.hostStatus.set(host, { host, ssh: 'checking', capabilities: prev?.capabilities ?? [] });
      this.changed();
    }
    const probe = await sshProbe(host);
    const capabilities =
      probe.state === 'ok'
        ? await Promise.all(
            Object.values(this.opts.adapters)
              .filter((a): a is ProviderAdapter => !!a?.remote && !!a.hostCapabilities)
              .map((a) => a.hostCapabilities!(host).catch((error): ProviderCapabilities => ({ provider: a.provider, available: false, detail: (error as Error).message, createSession: false, resumeHistorical: false, importHistory: false, attachExternalRunning: false, readOnlyMonitor: false, structuredApprovals: false, structuredQuestions: false }))),
          )
        : [];
    const status: RemoteHostStatus = { host, ssh: probe.state, error: probe.error, capabilities, checkedAt: now() };
    const same = (a?: RemoteHostStatus) => !!a && JSON.stringify({ ...a, checkedAt: undefined }) === JSON.stringify({ ...status, checkedAt: undefined });
    if (this.enabledHosts().includes(host)) this.hostStatus.set(host, status);
    if (!quiet || !same(prev)) this.changed();
    if (status.ssh === 'ok') {
      this.clearHostRetry(host);
      // A machine that just became reachable may hold user memory, remote runtime activity, or paused monitors.
      if (prev?.ssh !== 'ok') {
        void this.syncMemory();
        this.monitors.retryHost(host);
        if ((this.opts.health?.everyMs ?? this.healthConfig().intervalMin * 60_000) > 0) void this.checkHealth();
      }
      this.onHostReachable(host);
    } else if (status.ssh === 'unreachable' && !this.shuttingDown && this.enabledHosts().includes(host)) {
      this.scheduleHostRetry(host);
    } else {
      this.clearHostRetry(host);
    }
    return status;
  }

  private clearHostRetry(host: string): void {
    const st = this.hostRetries.get(host);
    if (st?.timer) clearTimeout(st.timer);
    this.hostRetries.delete(host);
  }

  /** Bounded-backoff probe loop for an enabled host that came back `unreachable` (e.g. offline at launch or Wi-Fi/VPN drop). */
  private scheduleHostRetry(host: string): void {
    if (this.shuttingDown || !this.enabledHosts().includes(host)) {
      this.clearHostRetry(host);
      return;
    }
    const st = this.hostRetries.get(host) ?? { attempt: 0 };
    if (st.timer) return;
    const waits = this.opts.hostRetryMs ?? [10_000, 30_000, 60_000, 120_000, 300_000];
    const delay = waits[Math.min(st.attempt, waits.length - 1)];
    st.attempt++;
    st.timer = setTimeout(() => {
      st.timer = undefined;
      if (this.shuttingDown || !this.enabledHosts().includes(host)) {
        this.hostRetries.delete(host);
        return;
      }
      void loadKeychainKeys()
        .catch(() => {})
        .then(() => this.checkHost(host, { quiet: true }))
        .catch((error) => this.log('host retry check failed', host, error));
    }, delay);
    st.timer.unref?.();
    this.hostRetries.set(host, st);
  }

  /** Wakes up any tasks, away runs, daemon sessions, or opened remote pages waiting on `host`. */
  private onHostReachable(host: string): void {
    if (this.shuttingDown) return;
    const gaveUp = this.givenUp.get(host);
    if (gaveUp) {
      this.givenUp.delete(host);
      for (const id of gaveUp) {
        const task = this.findTask(id);
        if (task && task.status === 'disconnected' && !this.live.has(id)) this.scheduleReconnect(task, false);
      }
    }
    const rec = this.reconnects.get(host);
    if (rec && !this.reconnectingHosts.has(host)) {
      rec.attempt = 0;
      this.armReconnect(host, 50);
    }
    for (const [taskId, timer] of [...this.daemonTimers]) {
      const task = this.findTask(taskId);
      if (task?.onDaemon?.host !== host) continue;
      clearTimeout(timer);
      this.daemonTimers.delete(taskId);
      void this.backFromDaemon(taskId);
    }
    for (const [taskId, timer] of [...this.awayTimers]) {
      const task = this.findTask(taskId);
      if (task?.awayRun?.host !== host) continue;
      clearTimeout(timer);
      this.awayTimers.delete(taskId);
      void this.watchAway(taskId);
    }
    const warmId = this.pendingRemoteWarm.get(host);
    if (warmId) {
      this.pendingRemoteWarm.delete(host);
      this.warm(warmId);
    }
  }

  setHostEnabled(host: string, enabled: boolean): void {
    if (!sshHosts().includes(host)) throw new Error(`${host} is not a Host in ~/.ssh/config.`);
    const d = this.store.data.settings;
    d.remoteHosts = [...new Set([...(d.remoteHosts ?? []).filter((h) => h !== host), ...(enabled ? [host] : [])])];
    if (enabled) void loadKeychainKeys().then(() => this.checkHost(host)).catch((error) => this.log('host check failed', host, error));
    else {
      this.clearHostRetry(host);
      this.pendingRemoteWarm.delete(host);
      this.hostStatus.delete(host);
    }
    this.changed();
  }

  /**
   * User-initiated: unlocks the host's key (passphrase to ssh-add and the Keychain) or
   * logs in with a password / 2FA / new host key through a native prompt; the login is
   * then shared by every session on that host.
   */
  async connectHost(host: string): Promise<RemoteHostStatus> {
    this.requireHost(host);
    const state = this.hostStatus.get(host)?.ssh;
    const r = state === 'needs_key' ? await unlockKeys(host) : await sshConnect(host);
    const status = await this.checkHost(host);
    if (!r.ok && status.ssh !== 'ok') throw new Error(r.error);
    return status;
  }

  async openHostTerminal(host: string): Promise<void> {
    this.requireHost(host);
    await openInTerminal(host);
  }

  /** Throws when `provider` is known not to work on `host`. */
  private requireOnHost(provider: AgentProvider, host: string): void {
    this.requireHost(host);
    if (!this.opts.adapters[provider]?.remote) throw new Error(`${provider} agents cannot run on SSH hosts.`);
    const status = this.hostStatus.get(host);
    const cap = status?.capabilities.find((c) => c.provider === provider);
    if (status && status.ssh !== 'ok' && status.ssh !== 'checking') throw new Error(status.error ?? `Cannot reach ${host}.`);
    if (cap && !cap.available) throw new Error(cap.detail ?? `${provider} is not installed on ${host}.`);
    const acp = acpAgent(provider);
    if (cap?.auth?.loggedIn === false) throw new Error(`${acp?.label ?? (provider === 'claude' ? 'Claude Code' : 'Codex')} on ${host} is not signed in. Sign in there once (${acp?.login ?? (provider === 'claude' ? 'claude' : 'codex login')}), then recheck.`);
  }

  async shutdown(): Promise<void> {
    clearInterval(this.memSync.timer);
    this.memSync.started = false;
    // Detach first so close-time events are dropped; restart recovery then marks state honestly.
    for (const r of this.retries.values()) clearTimeout(r.timer);
    this.retries.clear();
    clearInterval(this.idleSweep);
    this.monitors.stop();
    this.saveReadings();
    for (const r of this.reconnects.values()) clearTimeout(r.timer);
    this.reconnects.clear();
    for (const r of this.hostRetries.values()) if (r.timer) clearTimeout(r.timer);
    this.hostRetries.clear();
    if (this.wakeHostTimer) clearTimeout(this.wakeHostTimer);
    this.wakeHostTimer = undefined;
    for (const r of this.runtimeRetries.values()) if (r.timer) clearTimeout(r.timer);
    this.runtimeRetries.clear();
    if (this.wakeRuntimeTimer) clearTimeout(this.wakeRuntimeTimer);
    this.wakeRuntimeTimer = undefined;
    for (const t of this.awayTimers.values()) clearTimeout(t);
    this.awayTimers.clear();
    for (const t of this.daemonTimers.values()) clearTimeout(t);
    this.daemonTimers.clear();
    this.pendingRemoteWarm.clear();
    if (this.healthTimer) clearInterval(this.healthTimer);
    for (const timer of this.watchTimers.values()) clearTimeout(timer);
    this.watchTimers.clear();
    this.shuttingDown = true;
    for (const timer of this.teamTimers.values()) clearTimeout(timer);
    this.teamTimers.clear();
    this.store.data.lastClosedAt = now();
    const sessions = [...this.live.entries()];
    this.live.clear();
    const leads: Array<[string, LiveSession]> = [];
    for (const [taskId, l] of sessions) {
      // A Codex agent at work on a host: its daemon there goes on with the turn by itself; connected again on start.
      const t = this.findTask(taskId);
      if (t?.host && t.provider === 'codex' && l.turnActive && t !== this.store.data.mainAgent) {
        t.onDaemon = { host: t.host, since: now() };
        t.summary = `Working on ${t.host} while the app is closed.`;
        this.store.save();
        await l.session.close().catch(() => {});
        continue;
      }
      // An agent at work on an SSH host keeps working there: its run is left, and picked up when the app is back.
      if (this.leaveRunning(taskId, l)) continue;
      if (this.leadOnHost(taskId)) leads.push([taskId, l]);
      else await l.session.close().catch(() => {});
    }
    // A research's lead on a host with agents still at work there (detached run OR Codex daemon) is left too,
    // between turns: the research runtime there tells it what goes wrong or what needs approval while the app is away.
    for (const [taskId, l] of leads) {
      const place = this.researchPlace(this.findTask(taskId)!);
      const busy =
        !!place &&
        taskIdsOf(this.researchGet(place.id) ?? ({ nodes: [] } as unknown as ResearchDoc)).some((id) => {
          if (id === taskId) return false;
          const peer = this.findTask(id);
          return !!peer?.awayRun || !!peer?.onDaemon;
        });
      if (busy && this.leaveRunning(taskId, l, true)) continue;
      await l.session.close().catch(() => {});
    }
    // What the runtimes look after from now on (the runs just left).
    await Promise.race([this.syncRuntimes(false), new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
    // The links go with the app: from now on each runtime acts on its own.
    for (const link of this.runtimeLinks.values()) link.close();
    this.runtimeLinks.clear();
    // CLIs on hosts run detached from their connection: their stops have to reach the host before we go.
    await settleStops();
    this.store.flush();
  }

  // ---------------------------------------------------------------- agents left working on their hosts

  /** Runs left on hosts being read, by task. */
  private awayTimers = new Map<string, NodeJS.Timeout>();
  /** Debounced watch.json sync timers per SSH host. */
  private watchTimers = new Map<string, NodeJS.Timeout>();
  /** Per-task incremental transcript counter for live catch-up of detached runs (`awayRun`). */
  private awayTranscriptSeq = new Map<string, { seq: number; lastAssistantId?: string }>();
  /** Accumulated "while you were away" briefing state for the current desktop session. */
  private briefingState?: {
    since: string;
    hosts: Set<string>;
    started: AwayBriefingItem[];
    completed: AwayBriefingItem[];
    approvals: AwayBriefingItem[];
    alerts: AwayBriefingItem[];
    seenKeys: Set<string>;
  };
  private briefingDismissed = false;

  private ensureBriefing(hosts: string[] = []): NonNullable<Workspace['briefingState']> {
    if (!this.briefingState) {
      const oldest = this.store.data.tasks
        .map((t) => t.awayRun?.since ?? t.onDaemon?.since)
        .filter((s): s is string => !!s)
        .sort()[0];
      this.briefingState = {
        since: this.store.data.lastClosedAt ?? oldest ?? now(),
        hosts: new Set(hosts),
        started: [],
        completed: [],
        approvals: [],
        alerts: [],
        seenKeys: new Set(),
      };
    } else {
      for (const h of hosts) this.briefingState.hosts.add(h);
    }
    return this.briefingState;
  }

  private pushBriefing(
    bucket: 'started' | 'completed' | 'approvals' | 'alerts',
    key: string,
    item: AwayBriefingItem,
    host?: string,
  ): void {
    const b = this.ensureBriefing(host ? [host] : []);
    if (b.seenKeys.has(`${bucket}:${key}`)) return;
    b.seenKeys.add(`${bucket}:${key}`);
    b[bucket].push(item);
    if (b[bucket].length > 50) b[bucket].splice(0, b[bucket].length - 50);
  }

  dismissBriefing(): void {
    this.briefingDismissed = true;
    this.changed();
  }

  private buildBriefing(summaries?: ResearchSummary[]): AwayBriefing | undefined {
    if (this.briefingDismissed || !this.briefingState) return undefined;
    const b = this.briefingState;
    const hosts = [...b.hosts];
    const pinned = new Set(this.store.data.settings.overviewPinned ?? []);
    const hidden = new Set(this.store.data.settings.overviewHidden ?? []);
    const visible = overviewVisibility(summaries ?? this.researchSummaries(), pinned, this.store.data.tasks, hidden);
    const active: AwayBriefingItem[] = this.store.data.tasks
      .filter((t) => {
        if (!t.host) return false;
        const rid = this.researchPlace(t)?.id;
        return visible(t.taskId, rid) && (!!t.awayRun || !!t.onDaemon || (b.hosts.has(t.host) && t.status === 'running'));
      })
      .map((t) => ({
        taskId: t.taskId,
        alias: t.alias,
        host: t.host,
        researchId: this.researchPlace(t)?.id,
        text: t.name || t.title || t.alias,
        detail: t.summary || undefined,
      }));
    const waiting: AwayBriefingItem[] = this.store.data.attention
      .filter((a) => a.state === 'open' && !a.delegatedTo && a.kind !== 'completion')
      .flatMap((a) => {
        const t = this.findTask(a.taskId);
        if (!t?.host || !b.hosts.has(t.host)) return [];
        const rid = this.researchPlace(t)?.id;
        if (!visible(t.taskId, rid)) return [];
        return [{ at: a.createdAt, taskId: t.taskId, alias: t.alias, host: t.host, researchId: rid, text: a.headline, kind: a.kind }];
      });
    const started = b.started.filter((x) => visible(x.taskId, x.researchId));
    const completed = b.completed.filter((x) => visible(x.taskId, x.researchId));
    const approvals = b.approvals.filter((x) => visible(x.taskId, x.researchId));
    const alerts = b.alerts.filter((x) => visible(x.taskId, x.researchId));
    const total = active.length + started.length + completed.length + approvals.length + waiting.length + alerts.length;
    if (!total) return undefined;
    return {
      since: b.since,
      hosts,
      active,
      started,
      completed,
      approvals,
      waiting,
      alerts,
    };
  }

  /** Debounced push of a host's watch.json whenever remote agents, researches, or monitors change. */
  private scheduleWatchSync(host?: string): void {
    if (!host || this.shuttingDown || !this.runtimeLinks.has(host)) return;
    const prev = this.watchTimers.get(host);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.watchTimers.delete(host);
      if (this.shuttingDown || !this.runtimeLinks.has(host)) return;
      const researches = this.healthResearches().filter((r) => r.host === host);
      if (!researches.length && !this.remoteHosts && !(this.store.data.monitors ?? []).some((m) => m.host === host)) return;
      void writeWatch(this.runnerFor(host), this.watchFile(researches, host)).catch((error) => this.log('research runtime watch sync', host, error));
    }, 2000);
    timer.unref?.();
    this.watchTimers.set(host, timer);
  }

  /** Streams incremental assistant/user/tool items parsed from an active detached run into the task's transcript. */
  private ingestAwayTranscript(taskId: string, runId: string, protocol: AwayRun['protocol'], lines: string[]): void {
    let state = this.awayTranscriptSeq.get(taskId);
    if (!state) {
      state = { seq: 0 };
      this.awayTranscriptSeq.set(taskId, state);
    }
    const items = this.store.transcript(taskId);
    for (const line of lines) {
      if (!line.trim()) continue;
      for (const ev of readTranscriptEvents(protocol, line)) {
        if (ev.kind === 'assistant_text') {
          if (ev.append && state.lastAssistantId) {
            const existing = items.find((x) => x.id === state!.lastAssistantId);
            if (existing && existing.role === 'assistant') {
              this.upsertTranscript(taskId, { ...existing, text: `${existing.text}${ev.text}`, streaming: true });
              continue;
            }
          }
          const id = `away:${runId}:a:${++state.seq}`;
          state.lastAssistantId = ev.append ? id : undefined;
          this.upsertTranscript(taskId, { id, taskId, role: 'assistant', text: ev.text, ...(ev.append ? { streaming: true } : {}), createdAt: now() });
        } else if (ev.kind === 'user_text') {
          state.lastAssistantId = undefined;
          const id = `away:${runId}:u:${++state.seq}`;
          this.upsertTranscript(taskId, { id, taskId, role: 'user', text: ev.text, via: 'agent', createdAt: now() });
        } else if (ev.kind === 'tool_start') {
          state.lastAssistantId = undefined;
          const id = ev.callId ? `away:${runId}:t:${ev.callId}` : `away:${runId}:t:${++state.seq}`;
          const tool: ToolCallInfo = {
            name: ev.name,
            title: ev.label,
            kind: ev.toolKind,
            locations: [],
            content: ev.command ? [{ type: 'terminal', command: ev.command, output: '' }] : [],
          };
          this.upsertTranscript(taskId, { id, taskId, role: 'tool', text: '', toolLabel: ev.label, toolStatus: 'running', tool, createdAt: now() });
        } else if (ev.kind === 'tool_end' && ev.callId) {
          const id = `away:${runId}:t:${ev.callId}`;
          const existing = items.find((x) => x.id === id && x.role === 'tool');
          if (existing) {
            const prevContent = existing.tool?.content ?? [];
            const content = ev.output
              ? prevContent.length === 1 && prevContent[0].type === 'terminal'
                ? [{ ...prevContent[0], output: clipOutput(ev.output) }]
                : [...prevContent, { type: 'text' as const, text: ev.output }]
              : prevContent;
            this.upsertTranscript(taskId, { ...existing, toolStatus: ev.status }, { content });
          }
        }
      }
    }
  }

  private runnerFor(host: string): RemoteRunner {
    return this.opts.remoteRunner ? this.opts.remoteRunner(host) : sshRunner(host);
  }

  /**
   * The app quits: an agent working on an SSH host (a turn under way, or a request it waits on) is left
   * running there instead of being stopped. Returns whether it was.
   */
  private leaveRunning(taskId: string, l: LiveSession, idle = false): boolean {
    const task = this.findTask(taskId);
    if (!task?.host || task === this.store.data.mainAgent || !(idle || l.turnActive || this.hasOpenNative(taskId)) || !l.session.leave) return false;
    const protocol = protocolOf(task.provider);
    if (!protocol) return false;
    const run = l.session.leave();
    if (!run) return false;
    // What it waits on now (a request on its card): asked again from the run when the app is back.
    const pending: Array<{ key: string; line: string }> = [];
    for (const line of run.recent) {
      const ev = readLine(protocol, line);
      if (ev?.kind === 'request' && !run.answered.includes(ev.request.key.slice(ev.request.key.indexOf(':') + 1)) && !pending.some((x) => x.key === ev.request.key)) pending.push({ key: ev.request.key, line });
    }
    task.awayRun = { host: task.host, runId: run.runId, offset: run.offset, protocol, since: now(), ...(pending.length ? { pending } : {}), ...(idle && !l.turnActive ? { idle: true } : {}) };
    if (task.awayRun.idle) {
      // Between turns: nothing to show; picked up quietly when the app is back (unless it was given a turn).
      this.store.save();
      return true;
    }
    task.status = 'running';
    task.summary = `Working on ${task.host} while the app is closed.`;
    // Its requests were for this session; they are asked again from the run when the app is back.
    for (const a of this.store.data.attention) if (a.taskId === taskId && a.state === 'open' && a.providerRequestId) Object.assign(a, { state: 'expired', resolvedAt: now(), resolution: 'Asked again when the app is back.' });
    this.appendSystem(taskId, `The app was closed; ${task.alias} kept working on ${task.host}.`);
    this.store.save();
    return true;
  }

  /**
   * A Codex agent left at work in its host's daemon: connected again (its thread resumed). Still at work, its turn
   * goes on here (and what waits on an answer is asked again); finished meanwhile, it says so.
   */
  private async backFromDaemon(taskId: string): Promise<void> {
    const prevTimer = this.daemonTimers.get(taskId);
    if (prevTimer) {
      clearTimeout(prevTimer);
      this.daemonTimers.delete(taskId);
    }
    const task = this.findTask(taskId);
    const left = task?.onDaemon;
    if (!task || !left) return;
    try {
      await this.connect(taskId, true);
    } catch (error) {
      task.summary = `Working on ${left.host}; not reachable now (${clip((error as Error).message, 80)}).`;
      this.changed();
      // Tried again in a while (the host down, the network gone), or immediately when checkHost recovers.
      if (!this.shuttingDown && task.onDaemon === left) {
        const timer = setTimeout(() => void this.backFromDaemon(taskId), 30_000);
        timer.unref?.();
        this.daemonTimers.set(taskId, timer);
      }
      return;
    }
    task.onDaemon = undefined;
    if (this.live.get(taskId)?.turnActive) task.status = 'running';
    else {
      task.status = 'done';
      task.summary = `${task.alias} finished on ${left.host} while the app was closed.`;
      task.updatedAt = now();
      this.appendSystem(taskId, task.summary);
      this.pushBriefing('completed', `${taskId}:${left.since}`, { at: task.updatedAt, taskId, alias: task.alias, host: left.host, researchId: this.researchPlace(task)?.id, text: task.name || task.title || task.alias, detail: task.summary }, left.host);
    }
    this.store.save();
    this.changed();
  }

  /** Reads an agent's run left on its host: what it did, what it asks, and whether its turn ended. */
  private async watchAway(taskId: string): Promise<void> {
    this.awayTimers.delete(taskId);
    const task = this.findTask(taskId);
    const away = task?.awayRun;
    if (!task || !away) return;
    const again = (ms: number) => void this.awayTimers.set(taskId, setTimeout(() => void this.watchAway(taskId), ms));
    let state;
    try {
      state = await peekRun(this.runnerFor(away.host), away.runId, away.offset);
    } catch (error) {
      task.summary = `Working on ${away.host}; not reachable now (${clip((error as Error).message, 80)}).`;
      this.changed();
      return again(Math.max(this.opts.awayPollMs ?? 10_000, 30_000));
    }
    if (task.awayRun !== away) return;
    if (state.gone) return void this.finishAway(taskId, 'gone');
    const text = (away.carry ?? '') + state.output;
    const read = readOutput(away.protocol, away.carry ?? '', state.output);
    // What the runtime there answered while the app was away: research tool calls, and requests answered from a
    // phone. Those are not asked again.
    const needAnswered = read.events.some((e) => (e.kind === 'blocked' && e.key) || e.kind === 'request') || !!away.pending?.length;
    let answered = new Set<string>();
    if (needAnswered) {
      try {
        answered = await runAnswered(this.runnerFor(away.host), away.runId);
      } catch (error) {
        // Do not advance the cursor or re-ask until the host confirms which decisions it already made.
        this.log('reading offline approvals', taskId, error);
        return again(this.opts.awayPollMs ?? 10_000);
      }
      if (this.shuttingDown || task.awayRun !== away) return;
    }
    away.offset = state.offset;
    away.carry = read.carry;
    const completeLines = text.split('\n').slice(0, -1);
    if (completeLines.length) this.ingestAwayTranscript(taskId, away.runId, away.protocol, completeLines);
    // Requests are kept as their lines, to be asked again after another restart.
    for (const line of completeLines) {
      const ev = line.trim() ? readLine(away.protocol, line) : undefined;
      if (ev?.kind === 'request' && !answered.has(ev.request.key) && !(away.pending ?? []).some((x) => x.key === ev.request.key)) (away.pending ??= []).push({ key: ev.request.key, line });
    }
    if (answered.size) {
      away.pending = away.pending?.filter((x) => !answered.has(x.key));
      for (const a of this.store.data.attention)
        if (a.taskId === taskId && a.state === 'open' && a.providerRequestId?.startsWith('away:') && answered.has(a.providerRequestId.slice('away:'.length))) this.closeAttention(a, 'resolved', 'Answered on the host.');
    }
    // A turn that ended may be followed by another (the research runtime there told it to carry on, or told the
    // lead something): it is over when its last turn is.
    let ended: { ok: boolean; text?: string } | undefined;
    let worked = false;
    for (const e of read.events) {
      if (e.kind === 'activity') (task.summary = `On ${away.host}: ${e.text}`), (ended = undefined), (worked = true);
      else if (e.kind === 'request') (ended = undefined), (worked = true);
      else if (e.kind === 'blocked' && e.key && answered.has(e.key)) (ended = undefined), (worked = true);
      else if (e.kind === 'blocked') return void this.finishAway(taskId, 'blocked', e.what);
      else if (e.kind === 'done') ended = e;
    }
    // (Left between turns and given one meanwhile, it did work: connected again like any agent that did.)
    if (ended) return void this.finishAway(taskId, away.idle && ended.ok && !worked ? 'idle' : ended.ok ? 'done' : 'failed', ended.text);
    if (worked && away.idle) {
      // Given a turn while the app was away: watched like any agent left at work.
      away.idle = undefined;
      task.status = 'running';
    }
    this.askAway(task);
    if (state.exit !== null) return void this.finishAway(taskId, 'exited', `exit ${state.exit}`);
    // Left between turns and still between them: nothing happened; taken back.
    if (away.idle) return void this.finishAway(taskId, 'idle');
    this.store.save();
    this.changed();
    again(this.opts.awayPollMs ?? 3_000);
  }

  /** Each request a left run waits on, on the agent's card (once). */
  private askAway(task: Task): void {
    const away = task.awayRun;
    if (!away) return;
    for (const p of [...(away.pending ?? [])]) {
      const id = `away:${p.key}`;
      if (this.store.data.attention.some((a) => a.taskId === task.taskId && a.providerRequestId === id && a.state === 'open')) continue;
      const ev = readLine(away.protocol, p.line);
      if (ev?.kind !== 'request') continue;
      // What the app allows without asking (what only looks, in "auto"; a program allowed for this session).
      const allow = automaticRunApproval(ev.request, task.permissionMode ?? this.store.data.settings.permissionMode ?? 'auto', this.sessionPrograms(task));
      if (allow) {
        away.pending = (away.pending ?? []).filter((x) => x !== p);
        void writeRun(this.runnerFor(away.host), away.runId, ev.request.answer(allow.id)).catch((error) => this.log('answer a left run', task.taskId, error));
        continue;
      }
      this.addAttention({ taskId: task.taskId, sessionLocalId: 'away', providerRequestId: id, kind: 'approval', headline: clip(ev.request.headline, 200), details: ev.request.details, options: ev.request.options, highRisk: ev.request.highRisk });
      task.status = 'waiting_for_user';
      task.summary = `On ${away.host}, waiting for your approval: ${clip(ev.request.headline, 120)}`;
    }
  }

  /** An answer to a request of a run left on its host: written to the run in its protocol. */
  private async answerAway(task: Task, providerRequestId: string, decision: string): Promise<void> {
    const away = task.awayRun;
    const key = providerRequestId.slice('away:'.length);
    const slot = away?.pending?.find((x) => x.key === key);
    const ev = slot && away ? readLine(away.protocol, slot.line) : undefined;
    if (!away || !slot || ev?.kind !== 'request') throw new Error('That request is no longer waiting.');
    await writeRun(this.runnerFor(away.host), away.runId, ev.request.answer(decision));
    away.pending = (away.pending ?? []).filter((x) => x !== slot);
    task.status = 'running';
    task.summary = `Working on ${away.host}.`;
    this.store.save();
  }

  /**
   * A run left on its host is over for the app (its turn ended, it stopped at something only the app could
   * answer, the user interrupted it): it is stopped there, and the agent connected again as usual, which brings
   * what it did into the conversation. Messages sent meanwhile go then.
   */
  private async finishAway(taskId: string, why: 'done' | 'failed' | 'blocked' | 'exited' | 'gone' | 'interrupted' | 'idle', detail?: string): Promise<void> {
    const task = this.findTask(taskId);
    const away = task?.awayRun;
    if (!task || !away) return;
    const timer = this.awayTimers.get(taskId);
    if (timer) clearTimeout(timer);
    this.awayTimers.delete(taskId);
    this.awayTranscriptSeq.delete(taskId);
    task.awayRun = undefined;
    // Clear streaming flag on any live-caught-up away transcript bubbles before reconnect replaces history.
    for (const it of this.store.transcript(taskId)) if (it.id.startsWith('away:') && it.streaming) it.streaming = false;
    for (const a of this.store.data.attention) if (a.taskId === taskId && a.state === 'open' && a.providerRequestId?.startsWith('away:')) this.closeAttention(a, 'expired', 'The run on the host ended.');
    await stopRun(this.runnerFor(away.host), away.runId);
    const note: Record<typeof why, string> = {
      done: `${task.alias} finished on ${away.host} while the app was closed.`,
      failed: `${task.alias}'s turn on ${away.host} ended with an error while the app was closed${detail ? `: ${clip(detail, 200)}` : ''}.`,
      blocked: `${task.alias} stopped on ${away.host} at ${detail ?? 'something only the app could answer'} while the app was closed; it goes on now.`,
      exited: `${task.alias}'s CLI on ${away.host} ended (${detail ?? 'exited'}).`,
      gone: `${task.alias}'s run on ${away.host} is gone (the host was restarted or it was cleaned up).`,
      interrupted: `Stopped ${task.alias}'s work on ${away.host}.`,
      idle: '',
    };
    if (why === 'idle') {
      // Left between turns, nothing to tell: connected again as usual when used.
      task.status = 'disconnected';
      this.changed();
      return;
    }
    task.status = why === 'done' ? 'done' : why === 'failed' ? 'failed' : 'disconnected';
    task.summary = note[why];
    task.updatedAt = now();
    if (why === 'done') {
      this.pushBriefing('completed', `${taskId}:${away.runId}`, { at: task.updatedAt, taskId, alias: task.alias, host: away.host, researchId: this.researchPlace(task)?.id, text: task.name || task.title || task.alias, detail: detail ? clip(detail, 180) : undefined }, away.host);
    } else if (why === 'failed' || why === 'exited' || why === 'gone') {
      this.pushBriefing('alerts', `${taskId}:${away.runId}:${why}`, { at: task.updatedAt, taskId, alias: task.alias, host: away.host, researchId: this.researchPlace(task)?.id, text: note[why], kind: why }, away.host);
    }
    this.changed();
    // Connected again in the background: its conversation, with what it did on the host, comes back into view
    // (the native history replaces what is shown, so the note follows it).
    await this.connect(taskId, true).catch((error) => {
      this.log('reconnect after away run failed', taskId, error);
      if (this.connectionLost(task, (error as Error)?.message)) {
        this.scheduleReconnect(task, why === 'blocked' && !away.queued?.length);
      }
    });
    this.appendSystem(taskId, note[why]);
    this.changed();
    // Stopped only for the app's own tools: it goes on by itself (unless the user has said something meanwhile).
    if (why === 'blocked' && !away.queued?.length) {
      const live = this.live.get(taskId);
      if (live) {
        this.claim(taskId, live);
        task.summary = 'Carrying on with the turn it was doing on the host.';
        await live.session.send(AWAY_PROMPT).catch((error) => this.turnFailed(task, (error as Error).message, undefined, 1));
      }
    }
    for (const q of away.queued ?? []) await this.send(taskId, q.text, q.via, { keepAsks: q.keepAsks ?? q.via === 'agent', reviewId: q.reviewId });
  }

  onChange(cb: () => void): () => void {
    this.changeListeners.add(cb);
    return () => this.changeListeners.delete(cb);
  }

  onTranscript(cb: (taskId: string, item: TranscriptItem | null) => void): () => void {
    this.transcriptListeners.add(cb);
    return () => this.transcriptListeners.delete(cb);
  }

  /** For state owned outside the workspace (local model downloads) that the snapshot reports. */
  notifyChanged(): void {
    this.changedThrottled();
  }

  /** Each task's status group as last seen, to stamp `statusSince` when it changes. */
  private seenGroup = new Map<string, Group>();

  /**
   * Stamps `statusSince` on tasks whose status moved to another group (waiting / working / rest).
   * Runs before every save and snapshot, so the many places that set a status need not know.
   * The first look after launch only records the group: a stamp from the last run stays valid.
   */
  private stampStatus(): void {
    for (const t of this.store.data.tasks) {
      const g = statusGroup(t.status);
      const seen = this.seenGroup.get(t.taskId);
      if (seen !== undefined && seen !== g) t.statusSince = now();
      else if (!t.statusSince) t.statusSince = t.updatedAt || t.createdAt;
      this.seenGroup.set(t.taskId, g);
    }
  }

  /** Tracks tasks observed working (startedAt ms) so turn completions fire automatic desktop banners. */
  private autoNotifyWorking = new Map<string, number>();

  private checkAutoFinishNotifications(): void {
    const d = this.store.data;
    const tasks = d.tasks;
    const liveIds = new Set(tasks.map((t) => t.taskId));
    for (const id of [...this.autoNotifyWorking.keys()]) {
      if (!liveIds.has(id)) this.autoNotifyWorking.delete(id);
    }
    const ended: Array<{ task: Task; since: number }> = [];
    for (const t of tasks) {
      if (t.status === 'running' || t.status === 'starting' || !!t.retry) {
        if (!this.autoNotifyWorking.has(t.taskId)) this.autoNotifyWorking.set(t.taskId, Date.now());
        continue;
      }
      const since = this.autoNotifyWorking.get(t.taskId);
      if (since === undefined) continue;
      // Still mid-turn waiting for an approval/answer: keep tracking until the full turn settles.
      if (t.status === 'waiting_for_user') continue;
      this.autoNotifyWorking.delete(t.taskId);
      if (t.status === 'done' || t.status === 'failed') ended.push({ task: t, since });
    }
    if (!ended.length || !this.opts.onFinishNotify) return;
    if (d.settings.notifications?.notifyOnFinish === false) return;
    const research = this.researchSummaries();
    const view = { tasks, projects: d.projects, research, settings: d.settings };
    const leadToTeam = new Map<string, ResearchSummary>();
    for (const r of research) if (r.leadTaskId) leadToTeam.set(r.leadTaskId, r);
    const attentionNotifiesErrors = d.settings.notifications?.notifyOnAttention !== false;
    for (const { task: t, since } of ended) {
      // Errors already fire an attention banner when notifyOnAttention is enabled; avoid duplicate banners.
      if (t.status === 'failed' && attentionNotifiesErrors) continue;
      if (!shouldNotifyFinishForTask(view, t.taskId)) continue;
      const failed = t.status === 'failed';
      const team = leadToTeam.get(t.taskId);
      const projObj = d.projects.find((p) => p.projectId === t.projectId);
      const subtitle = projObj ? (projObj.host ? `${projObj.host}:${projObj.name}` : projObj.name) : t.host || undefined;
      const label = team ? team.title : t.name || t.title || t.alias;
      const drafted = !failed ? this.phoneNotices.get(t.taskId) : undefined;
      const useDraft = drafted && drafted.at >= since;
      const latestReply = (() => {
        const items = this.store.transcript(t.taskId);
        for (let i = items.length - 1; i >= 0; i--) {
          if (items[i].role === 'assistant' && items[i].text.trim()) return items[i].text;
        }
        return undefined;
      })();
      const rawBody = useDraft
        ? drafted.body
        : failed
          ? (t.lastError ?? '')
          : (latestReply || d.sessionMaps?.[t.taskId]?.tasks.at(-1)?.title || t.summary || t.title || '');
      this.opts.onFinishNotify({
        kind: team ? 'research' : 'task',
        id: team ? team.id : t.taskId,
        taskId: t.taskId,
        title: useDraft ? drafted.title : label,
        subtitle,
        body: plainText(rawBody).slice(0, 200),
        failed,
      });
    }
  }

  private changed(): void {
    this.stampStatus();
    this.checkAutoFinishNotifications();
    this.store.save();
    for (const cb of this.changeListeners) cb();
  }

  private updateState?: UpdateState;
  /** The updater's state, shown in the snapshot (main/updater.ts). */
  setUpdate(state: UpdateState): void {
    this.updateState = state;
    this.changed();
  }

  // ---------------------------------------------------------------- research (trees kept in a project's repos)
  // A research is named by its id (shared/research.ts researchId): its project's for the one at the
  // project's root, "<project>::<folder>" for one in a folder (a project holding several repositories).

  /** The research files: .research/ on this Mac, or fetched from and written to the project's SSH host. */
  private researchFiles = new ResearchFiles(
    (id) => this.researchProject(id),
    (projectId) => this.project(projectId),
    () => {
      this.researchIndex.clear();
      this.researchIds.clear();
      this.changed();
    },
    (...args) => this.log(...args),
  );
  /** Each research's summary (who is in it), read once and kept current on save. */
  private researchIndex = new Map<string, ResearchSummary | null>();
  /** Each project's researches, found once. */
  private researchIds = new Map<string, string[]>();

  /** The project a research id names, its root moved to the research's folder. */
  private researchProject(id: string): Project {
    const { projectId, dir } = parseResearchId(id);
    const p = this.project(projectId);
    if (!dir) return p;
    if (!isResearchDir(dir)) throw new Error(`Not a folder a research can be in: ${dir}`);
    return { ...p, projectId: id, rootPath: p.host ? `${p.rootPath.replace(/\/+$/, '')}/${dir}` : join(p.rootPath, dir) };
  }

  private summarize(id: string, doc: ResearchDoc | null): ResearchSummary | null {
    if (!doc) return null;
    const n = this.researchFiles.notes(id);
    const notesAt = [n.summary?.updatedAt, n.ui?.updatedAt, n.memory?.updatedAt, ...Object.values(n.aspects).map((x) => x.updatedAt), ...Object.values(n.views ?? {}).map((x) => x.updatedAt)].filter((x): x is string => !!x).sort().at(-1);
    const { projectId, dir } = parseResearchId(id);
    const local = this.localize(doc);
    let membershipChanged = false;
    for (const taskId of taskIdsOf(local)) {
      const task = this.findTask(taskId);
      if (!task || task.projectId !== projectId || (task.researchId === id && task.researchAgent)) continue;
      task.researchId = id;
      task.researchAgent = true;
      membershipChanged = true;
    }
    if (membershipChanged) this.store.save();
    const summary = { id, projectId, ...(dir ? { dir } : {}), ...(doc.color != null ? { color: doc.color } : {}), title: doc.title, ...(local.leadTaskId ? { leadTaskId: local.leadTaskId } : {}), taskIds: taskIdsOf(local), updatedAt: doc.updatedAt, notesAt };
    const project = this.project(projectId);
    if (project.host) {
      const cached = this.store.data.researchCache ?? [];
      const entry = { summary, host: project.host, rootPath: project.rootPath };
      if (JSON.stringify(cached.find((item) => item.summary.id === id)) !== JSON.stringify(entry)) {
        this.store.data.researchCache = [...cached.filter((item) => item.summary.id !== id), entry];
        this.store.save();
      }
    }
    return summary;
  }

  private researchSummaries(): ResearchSummary[] {
    const out: ResearchSummary[] = [];
    for (const p of this.store.data.projects) {
      let ids = this.researchIds.get(p.projectId);
      if (!ids) {
        ids = this.researchFiles.ids(p.projectId);
        this.researchIds.set(p.projectId, ids);
      }
      for (const id of ids) {
        if (!this.researchIndex.has(id)) this.researchIndex.set(id, this.summarize(id, this.researchFiles.doc(id)));
        const r = this.researchIndex.get(id);
        if (r) out.push(r);
      }
    }
    return out;
  }

  private indexResearch(projectId: string, doc: ResearchDoc | null): void {
    this.researchIndex.set(projectId, this.summarize(projectId, doc));
    this.changed();
  }

  /** Resolves when the research can be read as it is (pending writes done; an SSH host's fetched). */
  researchReady(projectId: string): Promise<void> {
    return this.researchFiles.ready(projectId);
  }

  researchGet(projectId: string): ResearchDoc | null {
    const doc = this.researchFiles.doc(projectId);
    return doc ? this.localize(doc) : null;
  }

  /**
   * The tree with its agents as this app knows them. Its files name each agent by the id of the app that wrote them
   * last; another app (another computer, the test window beside the installed one) has its own agent on the same
   * conversation: a node whose agent is not known here gets the agent here on its noted conversation. Read only:
   * nothing is written for it, so two apps on one research do not keep rewriting each other's ids.
   */
  private localize(doc: ResearchDoc): ResearchDoc {
    let bySession: Map<string, string> | undefined;
    const local = (taskId: string | undefined, ref: ResearchSessionRef | undefined): string | undefined => {
      if (!taskId || !ref || this.findTask(taskId)) return undefined;
      bySession ??= new Map(
        this.store.data.tasks.flatMap((t) => {
          const id = this.currentSession(t)?.nativeSessionId;
          return id ? [[`${t.provider}|${t.host ?? ''}|${id}`, t.taskId] as const] : [];
        }),
      );
      return bySession.get(`${ref.provider}|${ref.host ?? ''}|${ref.id}`);
    };
    // (Not stamped: the tree has not changed.)
    const lead = local(doc.leadTaskId, doc.leadSession);
    let changed = !!lead;
    const nodes = doc.nodes.map((n) => {
      const t = local(n.taskId, n.session);
      if (!t) return n;
      changed = true;
      return { ...n, taskId: t };
    });
    return changed ? { ...doc, ...(lead ? { leadTaskId: lead } : {}), nodes } : doc;
  }

  /** For the page: once ready (an SSH host's research is fetched first). */
  async researchLoad(projectId: string): Promise<ResearchDoc | null> {
    await this.researchReady(projectId);
    // Its agents' conversations noted where they are known here, and taken up again where they are not.
    await this.researchSessions(projectId).catch((error) => this.log('research sessions', projectId, error));
    const doc = this.researchGet(projectId);
    const failure = this.researchFiles.failure(parseResearchId(projectId).projectId);
    if (!doc && failure) throw new Error(failure);
    this.researchIndex.set(projectId, this.summarize(projectId, doc));
    return doc;
  }

  async researchRefresh(projectId: string): Promise<void> {
    try {
      const ids = await this.researchFiles.refresh(projectId);
      const project = this.project(projectId);
      if (project.host && this.store.data.researchCache) this.store.data.researchCache = this.store.data.researchCache.filter((entry) => entry.summary.projectId !== projectId || ids.includes(entry.summary.id));
    } finally {
      this.researchIndex.clear();
      this.researchIds.delete(projectId);
      this.changed();
    }
  }

  /** An agent's conversation as any app can find it, or none until it has one. */
  private sessionRef(t: Task): ResearchSessionRef | undefined {
    const id = this.currentSession(t)?.nativeSessionId;
    return id ? { provider: t.provider, id, ...(t.host ? { host: t.host } : {}), cwd: t.cwd, name: t.name, title: t.title } : undefined;
  }

  private sessionsBusy = new Set<string>();

  /**
   * A research's agents and their conversations, kept together in its files so it can be opened in another app
   * (another computer, a newer version): a node's agent known here gets its conversation noted (when it has none
   * noted); one not known here is taken up again from its noted conversation (an agent here already on that
   * conversation, or a new one continuing it), on this computer or on the project's host alike.
   */
  async researchSessions(id: string): Promise<void> {
    if (this.sessionsBusy.has(id)) return;
    this.sessionsBusy.add(id);
    try {
      let doc = this.researchGet(id);
      if (!doc) return;
      const { projectId } = parseResearchId(id);
      const project = this.project(projectId);
      const bySession = (ref: ResearchSessionRef) =>
        this.store.data.tasks.find((t) => t.provider === ref.provider && (t.host ?? undefined) === (ref.host ?? undefined) && this.currentSession(t)?.nativeSessionId === ref.id);
      const takeUp = (ref: ResearchSessionRef, manager: boolean): Task | undefined => {
        // Only a conversation on the machine the project is on, with a CLI this app has.
        if ((ref.host ?? undefined) !== (project.host ?? undefined) || !this.opts.adapters[ref.provider]) return undefined;
        const found = bySession(ref);
        if (found) return found;
        const ids = this.newTaskIds();
        const t = this.addTask(ids, {
          projectId,
          provider: ref.provider,
          host: project.host,
          cwd: ref.cwd,
          name: ref.name?.trim() || ids.alias,
          nameSource: ref.name ? 'user' : 'auto',
          title: ref.title?.trim() || ids.alias,
          status: 'disconnected',
          summary: 'Taken up again from the team. Send a message to continue.',
          session: { nativeSessionId: ref.id, integrationMode: 'resumed' },
          keepsOriginalFolder: true,
        });
        t.researchAgent = true;
        if (manager) t.researchManager = true;
        return t;
      };
      // (Only an agent the research still names and this app does not know is taken up; one taken out stays out.)
      const differs = (a: ResearchSessionRef | undefined, b: ResearchSessionRef) => a?.id !== b.id || a.provider !== b.provider || a.cwd !== b.cwd;
      let next = doc;
      const lead = doc.leadTaskId ? this.findTask(doc.leadTaskId) : undefined;
      if (lead) {
        const ref = this.sessionRef(lead);
        if (ref && differs(doc.leadSession, ref)) next = { ...next, leadSession: ref };
      } else if (doc.leadTaskId && doc.leadSession) {
        const t = takeUp(doc.leadSession, true);
        if (t) next = { ...next, leadTaskId: t.taskId };
      }
      for (const n of doc.nodes) {
        if (!n.taskId) continue;
        const t = this.findTask(n.taskId);
        if (t) {
          const ref = this.sessionRef(t);
          if (ref && differs(n.session, ref)) next = updateNode(next, n.id, { session: ref });
        } else if (n.session) {
          const back = takeUp(n.session, n.type === 'aspect');
          if (back) next = updateNode(next, n.id, { taskId: back.taskId });
        }
      }
      if (next !== doc) {
        doc = { ...next, updatedAt: new Date().toISOString() };
        this.researchSave(id, doc);
        this.changed();
      }
      // Its agents' conversations shown before they are resumed (as a continued session's are): those taken up
      // here, and any not shown yet. Once each per run; read on their machine, in the background.
      for (const taskId of taskIdsOf(doc)) {
        const t = this.findTask(taskId);
        const native = t ? this.currentSession(t)?.nativeSessionId : undefined;
        if (!t || !native || this.previewed.has(taskId) || this.live.has(taskId) || this.store.transcript(taskId).length) continue;
        this.previewed.add(taskId);
        void this.previewHistory(t, t.provider, native);
      }
    } finally {
      this.sessionsBusy.delete(id);
    }
  }

  /** Research agents whose conversation has been read for showing in this run. */
  private previewed = new Set<string>();

  /** An agent of a research started a conversation (or a new one): noted in the research, where any app can find it. */
  private noteSession(task: Task): void {
    const place = this.researchPlace(task);
    const ref = this.sessionRef(task);
    if (!place || !ref) return;
    const doc = this.researchGet(place.id);
    if (!doc) return;
    const same = (r?: ResearchSessionRef) => r?.id === ref.id && r.provider === ref.provider && r.cwd === ref.cwd;
    if (place.role === 'lead') {
      if (!same(doc.leadSession)) this.researchSave(place.id, { ...doc, leadSession: ref, updatedAt: new Date().toISOString() });
      return;
    }
    const n = doc.nodes.find((x) => x.taskId === task.taskId);
    if (n && !same(n.session)) this.researchSave(place.id, updateNode(doc, n.id, { session: ref }));
  }

  researchSave(projectId: string, doc: ResearchDoc, by?: string, opts?: { silent?: boolean; round?: string }): ResearchDoc {
    const before = this.researchGet(projectId);
    this.researchFiles.saveDoc(projectId, doc);
    this.indexResearch(projectId, doc);
    if (before && !opts?.silent) this.reportUp(projectId, before, doc, by, opts?.round);
    const p = this.store.data.projects.find((x) => x.projectId === parseResearchId(projectId).projectId);
    if (p?.host) this.scheduleWatchSync(p.host);
    return doc;
  }

  /**
   * What happens in one part of a research reaches the agent over it, by itself: an experiment's result goes
   * to its aspect's agent; an aspect's changed takeaway goes to the lead. Never to the agent that made the change.
   */
  private reportUp(teamId: string, before: ResearchDoc, after: ResearchDoc, by?: string, round?: string): void {
    const zh = this.language() === 'zh';
    if (!canReview(after)) return;
    const done = (s: string) => s === 'pass' || s === 'fail' || s === 'unclear' || s === 'error';
    const lead = after.leadTaskId && this.findTask(after.leadTaskId);
    const leadMessages: string[] = [];
    const tell = (taskId: string | undefined, text: string) => {
      if (!taskId || taskId === by || !this.findTask(taskId)) return;
      if (round && taskId === after.leadTaskId) {
        leadMessages.push(text);
        return;
      }
      void this.send(taskId, text, 'text', { keepAsks: true }).catch(() => {});
    };
    const byAspect = new Map<string, string[]>();
    for (const e of after.nodes.filter((n) => n.type === 'experiment' && done(n.status))) {
      const was = before.nodes.find((n) => n.id === e.id);
      if (was && done(was.status) && was.value === e.value && was.takeaway === e.takeaway) continue;
      const method = after.nodes.find((n) => n.id === e.parent);
      const aspect = after.nodes.find((n) => n.id === method?.parent);
      if (!aspect || !method) continue;
      const result = [e.status, e.value != null ? formatValue(aspect.metric, e.value) : '', e.takeaway ?? e.findings?.at(-1)?.text ?? ''].filter(Boolean).join(' · ');
      byAspect.set(aspect.id, [...(byAspect.get(aspect.id) ?? []), `[${e.id}] ${method.title} / ${e.title}: ${result}`]);
    }
    for (const [aspectId, lines] of byAspect) {
      const aspect = after.nodes.find((n) => n.id === aspectId)!;
      // A method whose experiments all have their results now (some were still running before): time for the notes, unless the policy says not to.
      const whole = after.policy?.autoNotes === false ? [] : after.nodes.filter((m) => m.type === 'method' && m.parent === aspectId).filter((m) => {
        const now = childrenOf(after, m.id);
        return now.length > 0 && now.every((e) => done(e.status)) && childrenOf(before, m.id).some((e) => e.status === 'running');
      });
      const notes = whole.map((m) => (zh ? `「${m.title}」这一批 ${childrenOf(after, m.id).length} 个实验都有结果了。可以用 research_notes 更新「${aspect.title}」的笔记。` : `All ${childrenOf(after, m.id).length} experiments of "${m.title}" have their results. You may want to update the notes for "${aspect.title}" (research_notes).`));
      // To the aspect's agent; with none (the lead runs this aspect itself), to the lead.
      const to = aspect.taskId && this.findTask(aspect.taskId) ? aspect.taskId : after.leadTaskId;
      const instruction = round && to !== after.leadTaskId
        ? zh ? '负责人将统一安排下一轮。请更新结论并向负责人提出建议，避免重复启动实验。' : 'The lead coordinates the next round. Update the takeaways and send recommendations to the lead without launching duplicate work.'
        : zh ? '据此决定下一步，并用 research_update 更新这个方面和方法的结论。' : 'Decide what follows and keep this aspect’s and the method’s takeaways current (research_update).';
      tell(to, [zh ? `「${aspect.title}」里有实验出结果了：` : `Results came in under "${aspect.title}":`, ...lines, instruction, ...notes].join('\n'));
    }
    for (const a of after.nodes.filter((n) => n.type === 'aspect' && n.takeaway)) {
      if (before.nodes.find((n) => n.id === a.id)?.takeaway === a.takeaway) continue;
      tell(after.leadTaskId, zh ? `「${a.title}」的结论更新了：${a.takeaway}` : `The takeaway of "${a.title}" changed: ${a.takeaway}`);
    }
    // One follow-up even when the lead also manages this aspect. Wait for its current turn.
    if (round && lead && lead.taskId !== by && !['failed', 'disconnected'].includes(lead.status)
        && !this.project(lead.projectId).archived) {
      const text = [...leadMessages, round].join('\n\n');
      (this.store.data.teamQueue ??= []).push({ id: randomUUID(), taskId: lead.taskId, text, via: 'text', roundTeam: teamId, goalRevision: after.plan?.revision });
      this.store.save();
      this.retryTeamQueue(lead.taskId, 0);
    }
  }

  // Notes: .research/summary.md (the lead's) and notes/<aspect>.md (each aspect's agent's).
  researchNotes(projectId: string): ResearchNotes {
    return this.researchFiles.notes(projectId);
  }

  async researchLoadNotes(projectId: string): Promise<ResearchNotes> {
    await this.researchReady(projectId);
    return this.researchNotes(projectId);
  }

  // Approvals log: .research/approvals.jsonl (shared across local & SSH).
  researchApprovals(projectId: string): ResearchApprovalRecord[] {
    return this.researchFiles.approvals(projectId);
  }

  researchPendingApprovals(id: string): PendingResearchApproval[] {
    const doc = this.researchGet(id);
    if (!doc) return [];
    const monitors = (this.store.data.monitors ?? []).flatMap((m) => {
      if (!awaitingTeamLead(m) || m.teamReview?.researchId !== id || m.teamReview.lead !== doc.leadTaskId || !m.taskId) return [];
      const owner = this.findTask(m.taskId);
      return owner && canReviewMonitor(m, owner, doc, id, doc.leadTaskId, this.permissionModeOf(owner) === 'ask') ? [pendingMonitor(m, owner.alias)] : [];
    });
    return monitors.concat(this.store.data.attention.flatMap<PendingResearchApproval>((item) => {
      if (item.state !== 'open' || item.kind !== 'approval' || !item.providerRequestId) return [];
      const task = this.findTask(item.taskId);
      if (!task || this.researchPlace(task)?.id !== id) return [];
      return [{
        id: item.id,
        alias: task.alias,
        headline: item.headline,
        details: [item.details, ...(item.preview ?? []).flatMap((content) => content.type === 'terminal' ? [content.command] : [])].filter(Boolean).join('\n'),
        delegatedTo: item.delegatedTo,
        highRisk: item.highRisk,
        leadCanReview: leadCanReview(doc, task.taskId, item.delegatedTo),
      }];
    }));
  }

  async researchLoadApprovals(projectId: string): Promise<ResearchApprovalRecord[]> {
    await this.researchReady(projectId);
    return this.researchApprovals(projectId);
  }

  private recordResearchApproval(
    researchIdVal: string,
    entry: Omit<ResearchApprovalRecord, 'id' | 'at'> & { id?: string; at?: string },
  ): void {
    const rec: ResearchApprovalRecord = {
      id: entry.id ?? `ap-${randomUUID().slice(0, 8)}`,
      at: entry.at ?? now(),
      taskId: entry.taskId,
      alias: entry.alias,
      ...(entry.nodeId ? { nodeId: entry.nodeId } : {}),
      ...(entry.nodeTitle ? { nodeTitle: entry.nodeTitle } : {}),
      decidedBy: entry.decidedBy,
      ...(entry.decidedByTaskId ? { decidedByTaskId: entry.decidedByTaskId } : {}),
      ...(entry.sideChannel ? { sideChannel: true } : {}),
      kind: entry.kind,
      headline: clip(entry.headline, 300),
      ...(entry.details ? { details: clip(entry.details, 600) } : {}),
      decision: entry.decision,
      ...(entry.reason ? { reason: clip(entry.reason, 400) } : {}),
    };
    try {
      this.researchFiles.appendApproval(researchIdVal, rec);
    } catch (error) {
      this.log('research approval log write failed', researchIdVal, error);
    }
  }

  /** Inspects team members to find candidates for retirement/cleanup (excluding the lead). */
  async researchCleanupCandidates(researchIdVal: string): Promise<ResearchCleanupCandidate[]> {
    await this.researchReady(researchIdVal);
    const doc = this.researchGet(researchIdVal);
    if (!doc) return [];
    const nowMs = Date.now();
    const entries = doc.nodes.filter((n) => n.taskId && n.taskId !== doc.leadTaskId);
    const out = await Promise.all(
      entries.map(async (n): Promise<ResearchCleanupCandidate | null> => {
        const t = this.findTask(n.taskId!);
        if (!t) return null;
        const busy =
          t.status === 'running' ||
          t.status === 'starting' ||
          t.status === 'waiting_for_user' ||
          this.store.data.attention.some((a) => a.taskId === t.taskId && a.state === 'open' && a.kind !== 'completion');
        const lastActivityAt = t.updatedAt || t.createdAt;
        const idleDays = Math.max(0, Math.floor((nowMs - (Date.parse(lastActivityAt) || nowMs)) / 86_400_000));
        const own = this.ownWorktree(t);
        const pending = own ? await this.worktrees.pending(own).catch(() => ({ changes: 1, commits: 0 })) : { changes: 0, commits: 0 };
        const category = busy
          ? 'running_or_waiting'
          : n.type === 'aspect'
            ? 'idle_aspect'
            : pending.changes > 0 || pending.commits > 0
              ? 'dirty_experiment'
              : 'clean_experiment';
        return {
          nodeId: n.id,
          nodeType: n.type,
          nodeTitle: n.title,
          nodeStatus: n.status,
          ...(n.archived ? { archived: true } : {}),
          taskId: t.taskId,
          alias: t.alias,
          provider: t.provider,
          taskStatus: t.status,
          lastActivityAt,
          idleDays,
          hasWorktree: !!own,
          ...(own ? { worktreePath: own.path } : {}),
          uncommitted: pending.changes,
          unmerged: pending.commits,
          category,
        };
      }),
    );
    const rank = { clean_experiment: 0, dirty_experiment: 1, idle_aspect: 2, running_or_waiting: 3 } as const;
    return out
      .filter((x): x is ResearchCleanupCandidate => !!x)
      .sort((a, b) => rank[a.category] - rank[b.category] || b.idleDays - a.idleDays);
  }

  /**
   * Retires one or more team members: stops & removes their tasks and cleans up their worktrees (only when
   * clean unless `forceWorktree` is set), while preserving node results, metrics, findings and provenance
   * (or optionally archiving / deleting the nodes).
   */
  async researchRetire(
    researchIdVal: string,
    opts: { nodeIds: string[]; forceWorktree?: boolean; archiveNodes?: boolean; deleteNodes?: boolean; stopRunning?: boolean },
  ): Promise<ResearchRetireResult> {
    await this.researchReady(researchIdVal);
    let doc = this.researchGet(researchIdVal);
    if (!doc) throw new Error('This project has no research.');
    const d = this.store.data;
    const retired: ResearchRetireResult['retired'] = [];
    const skipped: ResearchRetireResult['skipped'] = [];
    let archivedCount = 0;
    let deletedCount = 0;

    const isTaskBusy = (t: Task) =>
      t.status === 'running' ||
      t.status === 'starting' ||
      t.status === 'waiting_for_user' ||
      d.attention.some((a) => a.taskId === t.taskId && a.state === 'open' && a.kind !== 'completion');

    const cleanupTask = async (nodeId: string, t: Task): Promise<{ worktreeRemoved: boolean; worktreeKept?: string }> => {
      await this.stop(t.taskId).catch(() => {});
      const own = this.ownWorktree(t);
      let worktreeRemoved = false;
      let worktreeKept: string | undefined;
      if (own) {
        const pending = await this.worktrees.pending(own).catch(() => ({ changes: 1, commits: 0 }));
        if (opts.forceWorktree || (pending.changes === 0 && pending.commits === 0)) {
          await this.worktrees
            .removeForce(own)
            .then(() => {
              worktreeRemoved = true;
            })
            .catch((e) => {
              worktreeKept = e instanceof Error ? e.message : String(e);
            });
        } else {
          worktreeKept = `${pending.changes} uncommitted, ${pending.commits} unmerged`;
        }
      }
      d.sessions = d.sessions.filter((s) => s.taskId !== t.taskId);
      this.store.dropTranscript(t.taskId);
      d.tasks = d.tasks.filter((x) => x.taskId !== t.taskId);
      if (d.settings.overviewPinned?.includes(t.taskId)) d.settings.overviewPinned = d.settings.overviewPinned.filter((id) => id !== t.taskId);
      if (d.settings.overviewHidden?.includes(t.taskId)) d.settings.overviewHidden = d.settings.overviewHidden.filter((id) => id !== t.taskId);
      if (d.settings.overviewOrder?.includes(t.taskId)) d.settings.overviewOrder = d.settings.overviewOrder.filter((id) => id !== t.taskId);
      d.attention = d.attention.filter((a) => a.taskId !== t.taskId);
      d.memory = d.memory.filter((m) => !(m.scope === 'task' && m.scopeId === t.taskId));
      if (d.carried) delete d.carried[t.taskId];
      if (d.btw) delete d.btw[t.taskId];
      this.health.delete(t.taskId);
      retired.push({ nodeId, alias: t.alias, worktreeRemoved, ...(worktreeKept ? { worktreeKept } : {}) });
      return { worktreeRemoved, worktreeKept };
    };

    const subtreeOf = (rootId: string): string[] => {
      const ids = new Set<string>([rootId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const n of doc!.nodes) {
          if (n.parent && ids.has(n.parent) && !ids.has(n.id)) {
            ids.add(n.id);
            grew = true;
          }
        }
      }
      return [...ids];
    };

    for (const nodeId of [...new Set(opts.nodeIds)]) {
      const n = doc.nodes.find((x) => x.id === nodeId);
      if (!n) {
        skipped.push({ nodeId, reason: 'node not found' });
        continue;
      }
      if (n.taskId && n.taskId === doc.leadTaskId) {
        skipped.push({ nodeId, reason: 'cannot retire the team lead' });
        continue;
      }
      const targetIds = opts.deleteNodes ? subtreeOf(nodeId) : [nodeId];
      const targetTasks = targetIds
        .map((id) => {
          const node = doc!.nodes.find((x) => x.id === id);
          const task = node?.taskId ? this.findTask(node.taskId) : undefined;
          return task ? { nodeId: id, task } : null;
        })
        .filter((x): x is { nodeId: string; task: Task } => !!x);

      const busy = !opts.stopRunning ? targetTasks.find((x) => isTaskBusy(x.task)) : undefined;
      if (busy) {
        skipped.push({ nodeId, alias: busy.task.alias, reason: 'still running or waiting for input' });
        continue;
      }

      const wasFailed = targetTasks.some((x) => x.task.status === 'failed');
      for (const { nodeId: subId, task } of targetTasks) await cleanupTask(subId, task);

      if (opts.deleteNodes) {
        doc = removeNode(doc, nodeId);
        deletedCount++;
      } else {
        const hadTask = targetTasks.length > 0;
        doc = updateNode(doc, nodeId, {
          taskId: undefined,
          session: undefined,
          ...(n.status === 'running' ? { status: wasFailed ? 'error' : 'unclear' } : {}),
          ...(hadTask ? { retiredAt: now() } : {}),
          ...(opts.archiveNodes ? { archived: true } : {}),
        });
        if (opts.archiveNodes && !n.archived) archivedCount++;
      }
    }

    this.researchSave(researchIdVal, doc, undefined, { silent: true });
    this.refreshSharedFolders();
    this.store.save();
    this.changed();
    return { retired, skipped, archivedCount, deletedCount };
  }

  /** When the summary was last asked for, per research (the research's policy says how often at most). */
  private summaryAsked = new Map<string, number>();

  researchWriteNote(projectId: string, scope: string, text: string): void {
    this.researchFiles.saveNote(projectId, scope, text);
    const doc = this.researchFiles.doc(projectId);
    this.indexResearch(projectId, doc);
    if (scope === 'summary' || scope === 'ui' || scope === 'memory' || scope.startsWith('view:') || !doc) return;
    // An aspect's notes moved: the lead folds them into the summary, as often as the policy allows.
    const every = (doc.policy?.summaryEvery ?? 30) * 60_000;
    const lead = doc.leadTaskId ? this.findTask(doc.leadTaskId) : undefined;
    const last = this.summaryAsked.get(projectId) ?? 0;
    if (!canReview(doc) || !every || !lead || Date.now() - last < every) return;
    this.summaryAsked.set(projectId, Date.now());
    const zh = this.language() === 'zh';
    const aspect = doc.nodes.find((n) => n.id === scope)?.title ?? scope;
    void this.send(lead.taskId, zh ? `「${aspect}」的笔记更新了。请用 research_overview 看各方面的笔记，再用 research_notes 把总结（scope "summary"）更新成现在的情况。` : `The notes for "${aspect}" changed. Read the aspects' notes (research_overview) and bring the summary up to date with research_notes (scope "summary").`, 'text', { keepAsks: true }).catch(() => {});
  }

  // ResearchHost: what the research tools need.
  researchList(): Array<{ id: string; projectId: string; project: string; dir?: string; title: string; taskIds: string[] }> {
    return this.researchSummaries().map((r) => ({ id: r.id, projectId: r.projectId, project: this.store.data.projects.find((p) => p.projectId === r.projectId)?.name ?? r.projectId, ...(r.dir ? { dir: r.dir } : {}), title: r.title, taskIds: r.taskIds }));
  }

  allProjects(): Array<{ projectId: string; name: string }> {
    return this.store.data.projects.map((p) => ({ projectId: p.projectId, name: p.name }));
  }

  findTaskById(taskId: string): Task | undefined {
    return this.findTask(taskId);
  }

  language(): 'en' | 'zh' {
    return this.store.data.settings.language === 'zh' ? 'zh' : 'en';
  }

  /** The provider a research starts agents with: mock agents in the demo or a workspace with nothing else; else the first signed-in CLI. */
  private async researchProvider(id?: string, nodeId?: string): Promise<AgentProvider> {
    // Right after launch the CLIs may not be checked yet: checked now rather than refused.
    if (!this.capabilities.length) await this.refreshCapabilities({ localOnly: true });
    // The one chosen for its aspect, else for the research (the user's choice; whether it can start there is checked then).
    const doc = id ? this.researchGet(id) : null;
    const node = doc && nodeId ? doc.nodes.find((n) => n.id === nodeId) : undefined;
    const aspect = node && doc ? (node.type === 'aspect' ? node : aspectOf(doc, node)) : undefined;
    const wanted = aspect?.provider ?? doc?.policy?.provider;
    if (wanted && this.opts.adapters[wanted]) return wanted;
    const onlyMock = Object.keys(this.opts.adapters).every((k) => k === 'mock');
    // Else the user's preferred CLI (as for any new agent), not always Claude Code first.
    if (!this.opts.demo && !onlyMock) {
      const preferred = this.preferredProvider();
      if (preferred && this.opts.adapters[preferred]) return preferred;
    }
    const order: AgentProvider[] = this.opts.demo || onlyMock ? ['mock', ...CODING_PROVIDERS] : CODING_PROVIDERS;
    const p = order.find((x) => this.opts.adapters[x] && (x === 'mock' || this.providerReady(x)));
    if (!p) throw new Error('No available coding agent to start the team. Check the connections in Settings.');
    return p;
  }

  /** Whether an agent is one of a research's (its lead, an aspect's or an experiment's agent). */
  private inAnyResearch(taskId: string): boolean {
    return this.researchSummaries().some((r) => r.taskIds.includes(taskId));
  }

  /** An agent's place in a research: its lead, an aspect's agent, an experiment's, or none. */
  private researchRole(id: string, taskId: string): 'lead' | 'aspect' | 'experiment' | 'none' {
    const doc = this.researchGet(id);
    if (!doc) return 'none';
    if (doc.leadTaskId === taskId) return 'lead';
    const n = doc.nodes.find((x) => x.taskId === taskId);
    return n ? (n.type === 'aspect' ? 'aspect' : 'experiment') : 'none';
  }

  /** What a session is told of its place (a new one connects again): the research, the role, a lead's leave to edit. */
  private placeKey(task: Task, place: { id: string; role: string }): string {
    return `${place.id}:${place.role}${place.role === 'lead' && task.handsOn ? ':hands-on' : ''}`;
  }

  /** The code an agent's folder holds now: its commit, branch and whether it has uncommitted changes (here or on its host). */
  async codeAt(taskId: string): Promise<{ commit?: string; branch?: string; dirty?: boolean; cwd: string; host?: string } | undefined> {
    const t = this.findTask(taskId);
    if (!t) return undefined;
    const script = `cd ${shq(t.cwd)} 2>/dev/null || exit 3; git rev-parse --short HEAD 2>/dev/null || echo; git rev-parse --abbrev-ref HEAD 2>/dev/null || echo; git status --porcelain 2>/dev/null | head -n 1`;
    const r = t.host ? await sshRun(t.host, `sh -c ${shq(script)}`, 20_000) : await run('sh', ['-c', script]);
    const base = { cwd: t.cwd, ...(t.host ? { host: t.host } : {}) };
    if (r.code !== 0) return base;
    const [commit, branch, dirty] = r.stdout.split('\n');
    return { ...base, ...(commit?.trim() ? { commit: commit.trim() } : {}), ...(branch?.trim() && branch.trim() !== 'HEAD' ? { branch: branch.trim() } : {}), ...(commit?.trim() ? { dirty: !!dirty?.trim() } : {}) };
  }

  /** A research's lead the user asked to do the work itself (or done with it): from its next message. */
  researchHandsOn(taskId: string, on: boolean): string {
    const t = this.task(taskId);
    t.handsOn = on || undefined;
    this.refreshSharedFolders();
    this.changed();
    return on ? 'From your next message you can edit files. Turn it off when the work the user asked for is done.' : 'From your next message you edit no files again.';
  }

  /** The agent's place in its project's research, if it has one: which research, and as what. */
  /** An agent working inside a team other than its lead (the coordinator reaches it through the lead). */
  teamWorker(taskId: string): { team: string; lead?: string } | undefined {
    const task = this.findTask(taskId);
    if (!task || task === this.store.data.mainAgent) return undefined;
    const place = this.researchPlace(task);
    if (!place || place.role === 'lead') return undefined;
    const doc = this.researchGet(place.id);
    if (!doc) return undefined;
    const lead = doc.leadTaskId ? this.findTask(doc.leadTaskId) : undefined;
    return { team: doc.title, ...(lead ? { lead: lead.alias } : {}) };
  }

  private researchPlace(task: Task): { id: string; role: 'lead' | 'aspect' | 'experiment' } | undefined {
    for (const r of this.researchSummaries()) {
      if (r.projectId !== task.projectId) continue;
      const role = this.researchRole(r.id, task.taskId);
      if (role !== 'none') return { id: r.id, role };
    }
    return undefined;
  }

  private readonly answeringQuestions = new Set<string>();

  private delegatedQuestion(taskId: string, id: string, holder: string): AttentionItem | undefined {
    return this.store.data.attention.find((a) =>
      a.id === id && a.taskId === taskId && a.state === 'open' && a.kind === 'question' &&
      a.delegatedTo === holder && !a.providerRequestId && !a.members);
  }

  async researchTell(fromTaskId: string | undefined, toTaskId: string, text: string, replyTo?: string): Promise<string> {
    const to = this.findTask(toTaskId);
    if (!to) throw new Error('That agent is gone.');
    const from = fromTaskId ? this.findTask(fromTaskId) : undefined;
    const zh = this.language() === 'zh';
    const message = teamMessage(from?.alias, text, zh, replyTo);
    if (replyTo !== undefined) {
      const question = from && this.delegatedQuestion(toTaskId, replyTo, from.taskId);
      if (!from || !text.trim() || !question || !currentReviewer(question.delegatedTo, from.taskId, question.delegatedUntil))
        throw new Error('No open question from that agent is delegated to you under this id.');
      if (to.awayRun) throw new Error('The agent is away. Retry the answer when it reconnects.');
      if (this.answeringQuestions.has(replyTo)) throw new Error('An answer is already in flight.');
      this.answeringQuestions.add(replyTo);
      try {
        const r = await this.send(toTaskId, message, 'agent', { answer: { id: replyTo, holder: from.taskId, alias: from.alias } });
        if (!r.ok) throw new Error(r.error ?? 'Not delivered.');
        return to.alias;
      } finally {
        this.answeringQuestions.delete(replyTo);
      }
    }
    const r = await this.send(toTaskId, message, from ? 'agent' : 'text', { keepAsks: true });
    if (!r.ok) throw new Error(r.error ?? 'Not delivered.');
    return r.queued ? `${to.alias} (its machine cannot be reached right now; the message goes out when it can)` : to.alias;
  }

  /** For a research kept in a folder of its project: which folder its agents work on. */
  private researchWhere(id: string): string {
    const { dir } = parseResearchId(id);
    if (!dir) return '';
    return this.language() === 'zh' ? `这个研究是关于项目里的 ${dir}/ 目录的，你就在这个目录里工作（项目根目录是上一级）。\n\n` : `This research is about the folder ${dir}/ of the project, and you work in it (the project's root is one level up).\n\n`;
  }

  /** Starts an agent for a node (an aspect's, or an experiment's in its own worktree), briefed, and links it. */
  async researchStartAgent(projectId: string, nodeId: string, opts: { isolate: boolean; message?: string; provider?: AgentProvider }): Promise<Task> {
    await this.researchReady(projectId);
    const doc = this.researchGet(projectId);
    const node = doc?.nodes.find((n) => n.id === nodeId);
    if (!doc || !node) throw new Error('That node is not in the research.');
    // The CLI asked for (a variant meant for one), else its aspect's or the research's.
    const provider = opts.provider && this.opts.adapters[opts.provider] ? opts.provider : await this.researchProvider(projectId, nodeId);
    const aspect = node.type === 'aspect' ? node : doc.nodes.find((n) => n.id === doc.nodes.find((m) => m.id === node.parent)?.parent);
    const zh = this.language() === 'zh';
    const task = await this.createTask({
      projectId: parseResearchId(projectId).projectId,
      provider,
      title: node.type === 'aspect' ? (zh ? `${node.title}（团队）` : `${node.title} (team)`) : `${aspect?.title ?? ''} · ${node.title}`,
      isolate: opts.isolate,
      researchAgent: true,
      ...(node.type === 'aspect' ? { researchManager: true } : {}),
      ...(parseResearchId(projectId).dir ? { subdir: parseResearchId(projectId).dir } : {}),
      ...(provider === 'mock' ? { mockScript: 'work' } : {}),
    });
    // Linked before its first message, so its session starts knowing its place (roleInstructions); on the freshest
    // copy, as the tree may have changed while the agent was made.
    const fresh = this.researchGet(projectId)!;
    this.researchSave(projectId, updateNode(fresh, nodeId, { taskId: task.taskId, ...(node.status === 'idea' ? { status: 'running' as const } : {}) }));
    const r = await this.send(task.taskId, `${this.researchWhere(projectId)}${researchBrief(doc, node, this.language(), opts.message, this.researchNotes(projectId))}`, 'initial');
    if (!r.ok) throw new Error(r.error);
    return task;
  }

  /** The research's lead: the agent the user lays the tree out with and talks to about all of it. Started by the first message to it. */
  async researchStartLead(projectId: string, message: string): Promise<Task> {
    await this.researchReady(projectId);
    const doc = this.researchGet(projectId);
    if (!doc) throw new Error('This project has no research.');
    const zh = this.language() === 'zh';
    const leadProvider = await this.researchProvider(projectId);
    const task = await this.createTask({
      projectId: parseResearchId(projectId).projectId,
      provider: leadProvider,
      title: zh ? `${doc.title}（团队负责人）` : `${doc.title} (team lead)`,
      isolate: false,
      researchManager: true,
      ...(parseResearchId(projectId).dir ? { subdir: parseResearchId(projectId).dir } : {}),
      ...(leadProvider === 'mock' ? { mockScript: 'work' } : {}),
    });
    // The lead before its first message: its session starts knowing it leads (roleInstructions).
    this.researchSave(projectId, { ...this.researchGet(projectId)!, leadTaskId: task.taskId, updatedAt: new Date().toISOString() });
    const existingApprovals = this.researchApprovals(projectId);
    if (existingApprovals.length) task.approvalSeenAt = existingApprovals.at(-1)!.at;
    const r = await this.send(task.taskId, `${this.researchWhere(projectId)}${leadBrief(doc, this.language(), message, this.researchNotes(projectId), existingApprovals)}`, 'initial');
    if (!r.ok) throw new Error(r.error);
    return task;
  }

  /**
   * The box on the research page: to the agent of the nearest node over what is selected (an aspect
   * with no agent yet: this message starts it), or to the research's lead (started by its first message).
   */
  async researchMessage(projectId: string, nodeIds: string[], text: string, images?: ImageRef[]): Promise<{ taskId: string; alias: string }> {
    await this.researchReady(projectId);
    const doc = this.researchGet(projectId);
    if (!doc) throw new Error('This project has no research.');
    const nodes = nodeIds.map((id) => doc.nodes.find((n) => n.id === id)).filter((n): n is NonNullable<typeof n> => !!n);
    const route = routeFor(doc, nodes);
    const lang = this.language();
    const deliver = async (taskId: string, body: string) => {
      const r = await this.send(taskId, body, 'text', { images });
      if (!r.ok) throw new Error(r.error ?? 'Not delivered.');
      return { taskId, alias: this.findTask(taskId)?.alias ?? '' };
    };
    if (route.kind === 'experiment') return deliver(route.node.taskId!, text);
    const start = async (t: Task) => {
      // Images come with a first message only through send: right after it starts.
      if (images?.length) await this.send(t.taskId, '', 'text', { images });
      return { taskId: t.taskId, alias: t.alias };
    };
    if (route.kind === 'aspect') {
      const prefix = aboutPrefix(route.about, doc, lang, false);
      const agent = route.aspect.taskId ? this.findTask(route.aspect.taskId) : undefined;
      if (!agent) return start(await this.researchStartAgent(projectId, route.aspect.id, { isolate: false, message: `${prefix}${text}` }));
      return deliver(agent.taskId, `${prefix}${text}`);
    }
    const prefix = aboutPrefix(route.about, doc, lang, false);
    const lead = doc.leadTaskId ? this.findTask(doc.leadTaskId) : undefined;
    if (!lead) return start(await this.researchStartLead(projectId, `${prefix}${text}`));
    return deliver(lead.taskId, `${prefix}${text}`);
  }

  /** Ends a research: its agents are ordinary agents of the project again; its files stay, renamed (ResearchFiles.dissolve). */
  async researchDissolve(id: string): Promise<{ kept: string }> {
    await this.researchReady(id);
    const doc = this.researchGet(id);
    if (!doc) throw new Error('No research.');
    const members = new Set(taskIdsOf(doc));
    const kept = await this.researchFiles.dissolve(id);
    if (this.store.data.researchCache) this.store.data.researchCache = this.store.data.researchCache.filter((entry) => entry.summary.id !== id);
    for (const task of this.store.data.tasks) {
      if (task.researchId ? task.researchId !== id : !members.has(task.taskId)) continue;
      task.researchAgent = undefined;
      task.researchManager = undefined;
      task.researchId = undefined;
    }
    this.researchIndex.delete(id);
    this.researchIds.delete(parseResearchId(id).projectId);
    this.changed();
    return { kept };
  }

  /** The CLI a research's agents start on, or an aspect's (null: back to the research's, or the default). */
  async researchSetProvider(id: string, nodeId: string | undefined, provider: AgentProvider | null): Promise<void> {
    await this.researchReady(id);
    const doc = this.researchGet(id);
    if (!doc) throw new Error('No research.');
    if (provider && !this.opts.adapters[provider]) throw new Error(`${providerName(provider)} is not available here.`);
    if (nodeId) {
      const n = doc.nodes.find((x) => x.id === nodeId && x.type === 'aspect');
      if (!n) throw new Error('A CLI is chosen for the research or one of its aspects.');
      this.researchSave(id, updateNode(doc, nodeId, { provider: provider ?? undefined }));
    } else this.researchSave(id, { ...doc, policy: { ...doc.policy, provider: provider ?? undefined }, updatedAt: new Date().toISOString() });
  }

  /**
   * A research's agent goes on in another CLI: a new agent there continues its conversation (the fork onto
   * another CLI, in the same folder) and takes its place in the tree; the old one is set aside.
   */
  async researchSwitchAgent(id: string, taskId: string, provider: AgentProvider): Promise<Task> {
    await this.researchReady(id);
    const role = this.researchRole(id, taskId);
    if (role === 'none') throw new Error('That agent is not in this research.');
    const src = this.task(taskId);
    if (src.provider === provider) return src;
    if (src.host) this.requireOnHost(provider, src.host);
    const t = await this.forkTask(taskId, { provider, isolate: false, name: src.name });
    src.researchId = id;
    t.researchId = id;
    t.title = src.title;
    t.researchAgent = true;
    if (src.researchManager) t.researchManager = true;
    // The folder (its worktree, if it had one) is the new agent's now.
    t.worktree = src.worktree;
    src.worktree = undefined;
    const doc = this.researchGet(id)!;
    const node = doc.nodes.find((n) => n.taskId === taskId);
    this.researchSave(id, role === 'lead' ? { ...doc, leadTaskId: t.taskId, updatedAt: new Date().toISOString() } : updateNode(doc, node!.id, { taskId: t.taskId }));
    await this.stop(taskId).catch(() => {});
    src.setAside = true;
    const zh = this.language() === 'zh';
    this.appendSystem(taskId, zh ? `已换到 ${providerName(provider)}：由 ${t.alias} 接着做。` : `Moved to ${providerName(provider)}: ${t.alias} carries on.`);
    this.changed();
    return t;
  }

  /** A folder research's agents that still work at the project root (started before its agents ran in its folder). */
  researchAgentsAtRoot(id: string): Task[] {
    const { projectId, dir } = parseResearchId(id);
    if (!dir) return [];
    const doc = this.researchGet(id);
    if (!doc) return [];
    return this.researchAgentsAtRootFromIds(projectId, dir, taskIdsOf(doc));
  }

  private researchAgentsAtRootFromIds(projectId: string, dir: string | undefined, taskIds: string[]): Task[] {
    if (!dir || taskIds.length === 0) return [];
    const root = this.project(projectId).rootPath.replace(/\/+$/, '');
    return taskIds
      .map((t) => this.findTask(t))
      .filter((t): t is Task => !!t && !t.worktree && t.cwd.replace(/\/+$/, '') === root);
  }

  /**
   * Moves them into the research's folder with their conversations: a Claude session is copied to the folder's
   * place, without the root's memory it was given (research-move.ts); a Codex thread just resumes there. One that is
   * working, or that a question of its CLI waits on, is left for later.
   */
  async researchMoveAgents(id: string): Promise<{ moved: string[]; busy: string[] }> {
    await this.researchReady(id);
    const { projectId, dir } = parseResearchId(id);
    if (!dir) throw new Error('This research is the whole project: its agents already work there.');
    const project = this.project(projectId);
    const root = project.rootPath.replace(/\/+$/, '');
    const target = project.host ? `${root}/${dir}` : join(root, dir);
    const moved: string[] = [];
    const busy: string[] = [];
    for (const task of this.researchAgentsAtRoot(id)) {
      const live = this.live.get(task.taskId);
      if (this.connecting.has(task.taskId) || live?.turnActive || ['running', 'starting'].includes(task.status) || this.hasOpenNative(task.taskId)) {
        busy.push(task.alias);
        continue;
      }
      const native = this.currentSession(task)?.nativeSessionId;
      if (task.provider === 'claude' && native) await moveClaudeSession(task.host, native, task.cwd, target);
      if (live) {
        this.live.delete(task.taskId);
        await live.session.close().catch(() => {});
      }
      task.cwd = target;
      const s = this.currentSession(task);
      if (s) s.cwd = target;
      this.appendSystem(task.taskId, this.language() === 'zh' ? `已移到团队文件夹 ${target}，对话保留；项目根目录的记忆不再带上。` : `Moved into the team's folder ${target} with its conversation; the project root's memory no longer comes with it.`);
      moved.push(task.alias);
      if (live) this.warm(task.taskId);
    }
    this.changed();
    return { moved, busy };
  }

  /** The conversations as the lead is asked to bring them in: read each, lay out a few broad aspects, attach. */
  private bringIn(tasks: Task[]): string {
    const names = tasks.map((t) => `${t.alias}${t.title ? ` (${t.title})` : ''}`).join(', ');
    return this.language() === 'zh'
      ? `请把这些已有的对话整理进这个研究：${names}。先用 research_read 读每个对话，按内容定出少数几个大的方面和各自的方法（同类的放在一起；为某个方法做的前期验证放在该方法下面），把得到的数字和结论记到实验上（research_record，含一句话结论），再用 research_attach 把每个对话挂到它对应的节点。最后写一份总结（research_notes，scope "summary"），并用一两句话告诉我整理成了什么样。`
      : `Bring these existing conversations into this research: ${names}. Read each with research_read; lay out a few broad aspects and their methods from what they did (things of one kind together; an early check for a method goes under that method); record the numbers and conclusions on experiments (research_record, with a one-line takeaway); attach each conversation to its node with research_attach. Then write the summary (research_notes, scope "summary") and tell me in a line or two what it came to.`;
  }

  /** A research made from conversations the user picked: created, then its lead reads them and builds the tree. */
  async researchFromTasks(projectId: string, taskIds: string[], title?: string, dir?: string): Promise<{ researchId: string }> {
    const tasks = taskIds.map((id) => this.findTask(id)).filter((t): t is Task => !!t);
    if (!tasks.length) throw new Error('Pick at least one conversation.');
    if (tasks.some((t) => t.projectId !== projectId)) throw new Error('A research holds conversations of one project.');
    const name = title?.trim() || tasks[0].title || tasks[0].alias;
    await this.researchCreate(projectId, name, '', false, dir);
    const d = dir?.trim().replace(/^\.\/+|\/+$/g, '');
    const id = researchId(projectId, d || undefined);
    await this.researchStartLead(id, this.bringIn(tasks));
    return { researchId: id };
  }

  /** More conversations into a research that exists: its lead is asked (and started if it has none yet). */
  async researchAddTasks(id: string, taskIds: string[]): Promise<void> {
    await this.researchReady(id);
    const doc = this.researchGet(id);
    if (!doc) throw new Error('No research.');
    const taken = new Set(taskIdsOf(doc));
    const tasks = taskIds.map((t) => this.findTask(t)).filter((t): t is Task => !!t && !taken.has(t.taskId) && t.projectId === parseResearchId(id).projectId);
    if (!tasks.length) throw new Error('Those conversations are already in it, or belong to another project.');
    const lead = doc.leadTaskId ? this.findTask(doc.leadTaskId) : undefined;
    if (!lead) await this.researchStartLead(id, this.bringIn(tasks));
    else {
      const r = await this.send(lead.taskId, this.bringIn(tasks), 'text');
      if (!r.ok) throw new Error(r.error ?? 'Not delivered.');
    }
  }

  /** The page puts a template in place as a node's view (to be edited from there, by an agent or by hand). */
  async researchSetView(id: string, key: string, text: string): Promise<void> {
    await this.researchReady(id);
    const doc = this.researchGet(id);
    if (!doc) throw new Error('No research.');
    if (key !== 'goal' && !doc.nodes.some((n) => n.id === key)) throw new Error('That node is not in the research.');
    this.researchWriteNote(id, `view:${key}`, text);
  }

  /** A research at the project's root, or in one of its folders (`dir`, relative). */
  async researchCreate(projectId: string, title: string, goal: string, sample: boolean, dir?: string): Promise<ResearchDoc> {
    const d = dir?.trim().replace(/^\.\/+|\/+$/g, '');
    if (d && !isResearchDir(d)) throw new Error(`Not a folder in the project: ${dir}`);
    const id = researchId(projectId, d || undefined);
    const used = this.researchSummaries().map((r) => (r.color != null ? r.color : RESEARCH_COLORS.indexOf(researchColor(r) as (typeof RESEARCH_COLORS)[number])));
    const created = await this.researchFiles.create(id, title, goal, sample, this.language());
    const doc = { ...created, color: nextResearchColor(used) };
    this.researchFiles.saveDoc(id, doc);
    this.researchIds.delete(projectId);
    this.indexResearch(id, doc);
    return doc;
  }

  /** Current persisted settings (O(1) read without rebuilding a full WorkspaceSnapshot). */
  settings(): Settings {
    return this.store.data.settings;
  }

  snapshot(): WorkspaceSnapshot {
    this.stampStatus();
    const d = this.store.data;
    const research = this.researchSummaries();
    const projectById = new Map(d.projects.map((p) => [p.projectId, p]));
    // An earlier failed lookup can leave an empty list in the workspace index.
    for (const project of d.projects) if (project.host) this.researchFiles.retryFailed(project.projectId);
    const liveIds = new Set(research.map((team) => team.id));
    const cached = (d.researchCache ?? []).filter((entry) => {
      if (liveIds.has(entry.summary.id)) return false;
      const project = projectById.get(entry.summary.projectId);
      return !!project && project.host === entry.host && project.rootPath === entry.rootPath;
    });
    const researchTaskProjects = new Set<string>();
    for (const task of d.tasks) {
      if (task.researchAgent || task.researchManager || task.researchId) researchTaskProjects.add(task.projectId);
    }
    const cachedProjects = new Set(cached.map((entry) => entry.summary.projectId));
    const researchPending: Array<{ projectId: string; error?: string }> = [];
    for (const project of d.projects) {
      if (!project.host) continue;
      const hasCached = cachedProjects.has(project.projectId);
      if (!researchTaskProjects.has(project.projectId) && !hasCached) continue;
      const failure = this.researchFiles.failure(project.projectId);
      if (this.researchFiles.loading(project.projectId) || !!failure || hasCached) {
        researchPending.push({ projectId: project.projectId, ...(failure ? { error: failure } : {}) });
      }
    }
    const sttAvailable = this.sttReady();
    const liveRemote = this.liveRemote();
    const remoteControl: Record<string, string> = {};
    const codexRemote: Record<string, CodexRemoteControl> = {};
    for (const [id, r] of liveRemote) {
      if (r.url) remoteControl[id] = r.url;
      if (r.codex) codexRemote[id] = r.codex;
    }
    const awayBriefing = this.buildBriefing(research);
    return {
      research: [...research, ...cached.map((entry) => ({ ...entry.summary, cached: true }))].map((r) => {
        const atRoot = this.researchAgentsAtRootFromIds(r.projectId, r.dir, r.taskIds).length;
        return atRoot ? { ...r, atRoot } : r;
      }),
      researchPending,
      projects: d.projects,
      tasks: d.tasks,
      sessions: d.sessions,
      // A research agent's request its lead is deciding is the lead's for now, not the user's.
      attention: d.attention.filter((a) => !(a.state === 'open' && a.delegatedTo)),
      memory: d.memory,
      memorySync: { running: this.memSync.running, last: d.memorySync },
      memoryShare: Object.fromEntries(Object.entries(d.settings.memoryLinks ?? {}).map(([h, l]) => [h, { ...l, ...this.shareResults.get(h), paused: this.writeback.targets(h).filter((t) => t.paused).map((t) => ({ kind: t.kind, why: t.paused! })) }])),
      coordinator: d.coordinator.slice(-50),
      capabilities: this.capabilities,
      remoteHosts: this.enabledHosts().map((host) => this.hostStatus.get(host) ?? { host, ssh: 'checking', capabilities: [] }),
      settings: d.settings,
      voice: {
        sttAvailable,
        routerLlmAvailable: !!this.opts.openai,
        sttModel: this.localModelId() ? d.settings.sttModel : this.opts.openai?.sttModel,
        routerModel: this.opts.openai?.routerModel,
        // Meeting-style: the mic is open from launch unless disabled (tests, kiosk use).
        autoListen: sttAvailable && process.env.AMW_NO_AUTOLISTEN !== '1' && d.settings.autoListen,
        cloudAvailable: !!this.opts.openai,
        openaiKey: this.keyInfo,
        localModels: this.opts.localStt?.states() ?? [],
      },
      dataDir: this.opts.dataDir,
      main: d.mainAgent,
      demo: !!this.opts.demo,
      connectedTaskIds: [...this.live.keys()].filter((id) => !this.connecting.has(id)),
      connectingTaskIds: [...this.connecting.keys()],
      remoteControl,
      codexRemote,
      // Read from the cached groupings only: nothing is asked of a model to fill it.
      limits: d.limits ?? {},
      commands: d.commandsByAccount,
      update: this.updateState,
      workTitles: Object.fromEntries(Object.entries(d.sessionMaps ?? {}).flatMap(([id, g]) => (g.version === GROUPING_VERSION && g.tasks.length ? [[id, g.tasks.at(-1)!.title]] : []))),
      ...(this.health.size ? { researchHealth: Object.fromEntries(this.health) } : {}),
      preferredProvider: this.preferredProvider(),
      monitors: d.monitors ?? [],
      monitorReadings: Object.fromEntries(this.monitors.readings),
      ...(awayBriefing ? { awayBriefing } : {}),
    };
  }

  // ---------------------------------------------------------------- monitors

  /** Monitors (main/monitors.ts): their commands run on schedule; readings are kept in memory and shown. */
  readonly monitors = new MonitorRunner({
    list: () => this.store.data.monitors ?? [],
    exec: (command, o) => runMonitorCommand(command, o),
    execBatch: (host, items, timeoutMs) => runMonitorBatch(host, items, timeoutMs),
    // Reconnecting, or found unreachable: its monitors wait instead of failing.
    hostDown: (host) => this.reconnects.has(host) || ['unreachable', 'needs_key', 'needs_login', 'unknown_host_key'].includes(this.hostStatus.get(host)?.ssh ?? ''),
    onReading: () => {
      this.shown();
      this.saveReadingsSoon();
    },
    onAlert: (m, alert, reading) => {
      this.monitorAlert(m, alert, reading);
      // Kept at once: after a restart the same alert is not given again.
      this.saveReadings();
    },
  });

  private readingsTimer?: NodeJS.Timeout;
  /** Readings are kept across restarts (not saved with every reading: once a minute, and on alerts and quitting). */
  private saveReadingsSoon(): void {
    if (this.readingsTimer) return;
    this.readingsTimer = setTimeout(() => this.saveReadings(), 60_000);
    this.readingsTimer.unref?.();
  }

  private saveReadings(): void {
    clearTimeout(this.readingsTimer);
    this.readingsTimer = undefined;
    const ids = new Set((this.store.data.monitors ?? []).map((m) => m.id));
    this.store.data.monitorReadings = Object.fromEntries(Object.entries(this.monitors.persisted()).filter(([id]) => ids.has(id)));
    this.store.save();
  }

  /** Shown without saving: a change only the snapshot carries (monitor readings). */
  private shown(): void {
    for (const cb of this.changeListeners) cb();
  }

  private monitorAlert(m: Monitor, alert: MonitorAlert, reading: MonitorReading): void {
    this.opts.onMonitorAlert?.(m, alert, reading);
    const task = m.taskId ? this.findTask(m.taskId) : undefined;
    if (!task || !m.wake) return;
    // Told to its agent, which can look into it (restart a job that stopped, report one that finished).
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
    void this.send(task.taskId, `[Monitor "${m.title}"] It ${what[alert]}.${detail ? `\n${detail}` : ''}\nLook into it if it needs anything; otherwise carry on.`, 'agent').catch((e) => this.log('monitor wake', e));
  }

  /** Where an agent's monitor runs: its machine and folder. */
  private monitorPlace(taskId?: string): { host?: string; cwd?: string } {
    const t = taskId ? this.findTask(taskId) : undefined;
    if (taskId && !t) throw new Error('No such agent.');
    return t ? { ...(t.host ? { host: t.host } : {}), cwd: t.cwd } : {};
  }

  /** Who was asked by the user to set a monitor up, and when ('main': the main agent, for the workspace's own). */
  private monitorAsks = new Map<string, number>();
  /** What the user asked an agent for runs without asking back (for a while after they asked). */
  private askedFor(caller?: string): boolean {
    const at = caller ? this.monitorAsks.get(caller) : undefined;
    return !!at && Date.now() - at < 30 * 60_000;
  }

  /**
   * "Watch how many queries are done": said to the agent the monitor is for (it knows its job, its files and
   * its machine). It sets the monitor up with its tools.
   */
  async monitorAsk(i: { taskId: string; text: string }): Promise<{ to: string; queued: boolean }> {
    const target = this.findTask(i.taskId);
    if (!target) throw new Error('No such agent.');
    const toMain = target === this.store.data.mainAgent;
    this.monitorAsks.set(toMain ? 'main' : target.taskId, Date.now());
    const zh = this.language() === 'zh';
    const what = i.text.trim();
    const text = zh ? `添加一个监控（monitor_watch）：${what}` : `Add a monitor (monitor_watch): ${what}`;
    const queued = ['running', 'starting'].includes(target.status);
    await this.send(target.taskId, text, 'text');
    return { to: target.alias, queued };
  }

  private routeTeamMonitor(m: Monitor, caller?: string): void {
    if (!m.taskId || caller !== m.taskId) return;
    const owner = this.findTask(m.taskId);
    const place = owner && this.researchPlace(owner);
    if (!owner || !place) return;
    const doc = this.researchGet(place.id);
    // A recent request to add a monitor cannot authorize arbitrary recurring team commands.
    if (m.approved) m.approved = !!doc && teamMonitorEligible(m, owner, doc) && this.permissionModeOf(owner) !== 'ask';
    if (m.approved || this.permissionModeOf(owner) === 'ask') return;
    if (!doc?.leadTaskId) return;
    const lead = this.findTask(doc.leadTaskId);
    if (!lead || lead.projectId !== owner.projectId) return;
    planTeamMonitor(m, owner, doc, place.id, lead);
    const review = m.teamReview;
    if (!review) return;
    void this.send(lead.taskId, monitorRequest(m, owner.alias, this.language() === 'zh'), 'agent', { keepAsks: true }).catch((error) => {
      if (m.teamReview !== review) return;
      delete m.teamReview;
      this.log('monitor delegation failed', m.id, error);
      this.changed();
      if (m.host) this.scheduleWatchSync(m.host);
    });
  }

  monitorCreate(i: { title: string; command: string; host?: string; cwd?: string; intervalSec?: number; taskId?: string; stallMin?: number; wake?: boolean; by?: 'user' | 'agent'; caller?: string }): Monitor {
    const place = this.monitorPlace(i.taskId);
    const by = i.by ?? 'user';
    const m: Monitor = {
      id: newMonitorId(),
      title: i.title.trim().slice(0, 80) || 'Monitor',
      command: i.command.trim(),
      ...(i.host ?? place.host ? { host: i.host ?? place.host } : {}),
      ...(i.cwd ?? place.cwd ? { cwd: i.cwd ?? place.cwd } : {}),
      intervalSec: Math.max(MIN_INTERVAL_SEC, Math.round(i.intervalSec ?? 30)),
      ...(i.taskId ? { taskId: i.taskId } : {}),
      createdBy: by,
      // What an agent asks to run on a schedule waits for the user's yes, unless the user asked it for one.
      approved: by === 'user' || this.askedFor(i.caller),
      ...(i.stallMin !== undefined ? { stallMin: i.stallMin } : {}),
      ...(i.wake ? { wake: true } : {}),
      createdAt: new Date().toISOString(),
    };
    if (!m.command) throw new Error('A monitor needs a command.');
    this.store.data.monitors = [...(this.store.data.monitors ?? []), m];
    if (by === 'agent') this.routeTeamMonitor(m, i.caller);
    this.changed();
    if (m.approved) void this.monitors.runOne(m);
    if (m.host) this.scheduleWatchSync(m.host);
    return m;
  }

  monitorUpdate(id: string, patch: Partial<Pick<Monitor, 'title' | 'command' | 'host' | 'cwd' | 'intervalSec' | 'paused' | 'approved' | 'stallMin' | 'wake' | 'pinned' | 'onCard'>>, by: 'user' | 'agent' = 'user', caller?: string): Monitor {
    const m = (this.store.data.monitors ?? []).find((x) => x.id === id);
    if (!m) throw new Error('No such monitor.');
    const commandChanged = (patch.command !== undefined && patch.command.trim() !== m.command) || ('host' in patch && patch.host !== m.host) || ('cwd' in patch && patch.cwd !== m.cwd);
    const interval = m.intervalSec;
    Object.assign(m, patch);
    if (patch.title !== undefined) m.title = patch.title.trim().slice(0, 80) || m.title;
    if (patch.command !== undefined) m.command = patch.command.trim();
    if (patch.intervalSec !== undefined) m.intervalSec = Math.max(MIN_INTERVAL_SEC, Math.round(patch.intervalSec));
    for (const k of ['host', 'cwd'] as const) if (k in patch && !patch[k]) delete m[k];
    if (commandChanged) this.monitors.forget(m.id);
    if (commandChanged || interval !== m.intervalSec || patch.approved !== undefined) {
      delete m.teamReview;
      if (by === 'agent') {
        m.approved = this.askedFor(caller);
        this.routeTeamMonitor(m, caller);
      }
    }
    this.changed();
    if (m.approved && !m.paused && (commandChanged || patch.approved)) void this.monitors.runOne(m);
    if (m.host) this.scheduleWatchSync(m.host);
    return m;
  }

  /** The order the user dragged them into (ids not listed keep their place after these). */
  monitorReorder(ids: string[]): void {
    const all = this.store.data.monitors ?? [];
    const rank = new Map(ids.map((id, n) => [id, n]));
    this.store.data.monitors = [...all].sort((a, b) => (rank.get(a.id) ?? ids.length + all.indexOf(a)) - (rank.get(b.id) ?? ids.length + all.indexOf(b)));
    this.changed();
  }

  monitorDelete(id: string): void {
    const prev = (this.store.data.monitors ?? []).find((m) => m.id === id);
    this.store.data.monitors = (this.store.data.monitors ?? []).filter((m) => m.id !== id);
    this.monitors.forget(id);
    this.changed();
    if (prev?.host) this.scheduleWatchSync(prev.host);
  }

  async monitorRunNow(id: string): Promise<MonitorReading> {
    const m = (this.store.data.monitors ?? []).find((x) => x.id === id);
    if (!m) throw new Error('No such monitor.');
    if (!m.approved) throw new Error('Allow this monitor first.');
    return this.monitors.runOne(m);
  }

  /** A command tried before it is saved: what it prints, as it would show. */
  async monitorTry(i: { command: string; host?: string; cwd?: string; taskId?: string }): Promise<{ ok: boolean; view?: MonitorView; error?: string }> {
    const place = this.monitorPlace(i.taskId);
    const r = await runMonitorCommand(i.command, { host: i.host ?? place.host, cwd: i.cwd ?? place.cwd, timeoutMs: 20_000 });
    const ok = r.code === 0;
    return { ok, ...(r.stdout.trim() || ok ? { view: parseMonitorOutput(r.stdout.slice(-64 * 1024)) } : {}), ...(ok ? {} : { error: (r.stderr.trim() || `Exited with ${r.code}`).slice(0, 500) }) };
  }

  /** Monitors of an agent (by its tools). */
  monitorsOf(taskId: string): Monitor[] {
    return (this.store.data.monitors ?? []).filter((m) => m.taskId === taskId);
  }

  // ---------------------------------------------------------------- research health

  /** Each research agent's problem found by the checks, until it works again (shown on its node). */
  private health = new Map<string, { kind: HealthKind; detail: string; at: string }>();
  private healthTimer?: NodeJS.Timeout;
  private healthBusy = false;
  /** The research runtime on each host (this run of the app): started, linked, with its tools' bridge there. */
  private runtimes = new Map<string, Promise<{ bridge: string }>>();
  private runtimeLinks = new Map<string, RuntimeLink>();
  private runtimeRetries = new Map<string, { attempt: number; timer?: NodeJS.Timeout }>();
  private wakeRuntimeTimer?: NodeJS.Timeout;
  private shuttingDown = false;

  /**
   * A host's research runtime, ready: started (with this version), linked to this app (the research tools the
   * agents there call through it are run here while the app is connected), and the tools' MCP bridge put there.
   * Tried again on the next use after a failure (a host down now, a node fetched later).
   */
  private hostResearch(host: string): Promise<{ bridge: string }> {
    let p = this.runtimes.get(host);
    if (!p) {
      const bundle = runtimeBundle(this.opts.runtimeDir);
      if (!bundle) return Promise.reject(new Error('The research runtime is not built.'));
      const runner = this.runnerFor(host);
      p = (async () => {
        const at = await ensureRuntimeAt(runner, bundle);
        const bridge = await ensureBridge(runner);
        this.linkRuntime(host, runner, at);
        return { bridge };
      })();
      p.catch(() => this.runtimes.delete(host));
      this.runtimes.set(host, p);
    }
    return p;
  }

  /** Tears down any potentially stale pre-disconnect runtime link for `host` and re-establishes it cleanly. */
  private async refreshHostRuntime(host: string): Promise<void> {
    if (this.shuttingDown) return;
    const prev = this.runtimeLinks.get(host);
    this.runtimeLinks.delete(host);
    this.runtimes.delete(host);
    prev?.close();
    await this.hostResearch(host);
  }

  /** Whether `host` currently has any research, monitor, or remote-access agent needing a runtime link. */
  private hostNeedsRuntime(host: string): boolean {
    if (this.healthResearches().some((r) => r.host === host)) return true;
    const enabled = new Set(this.enabledHosts());
    if ((this.store.data.monitors ?? []).some((m) => m.host === host && enabled.has(host))) return true;
    if (this.remoteHosts && this.remoteAgentHosts().includes(host)) return true;
    return false;
  }

  /** Bounded-backoff reconnect loop for a dropped host runtime link so Wi-Fi/VPN drops never leave the link dead. */
  private scheduleRuntimeReconnect(host: string): void {
    if (this.shuttingDown || !this.hostNeedsRuntime(host)) {
      this.runtimeRetries.delete(host);
      return;
    }
    const st = this.runtimeRetries.get(host) ?? { attempt: 0 };
    if (st.timer) clearTimeout(st.timer);
    const waits = [3_000, 6_000, 12_000, 25_000, 30_000];
    const delay = waits[Math.min(st.attempt, waits.length - 1)];
    st.attempt++;
    st.timer = setTimeout(() => {
      st.timer = undefined;
      if (this.shuttingDown || !this.hostNeedsRuntime(host) || this.runtimeLinks.has(host)) {
        this.runtimeRetries.delete(host);
        return;
      }
      void this.hostResearch(host).then(
        () => {
          this.runtimeRetries.delete(host);
          void this.syncRuntimes(true).catch(() => {});
        },
        () => this.scheduleRuntimeReconnect(host),
      );
    }, delay);
    st.timer.unref?.();
    this.runtimeRetries.set(host, st);
  }

  /** The link to a host's runtime: kept while the app runs, re-established with bounded backoff whenever it drops. */
  private linkRuntime(host: string, runner: RemoteRunner, at: { node: string; file: string }): void {
    const prevRetry = this.runtimeRetries.get(host);
    if (prevRetry?.timer) clearTimeout(prevRetry.timer);
    this.runtimeRetries.delete(host);
    this.runtimeLinks.get(host)?.close();
    const link = linkRuntime(runner, at, (method, params) => this.answerRuntime(method, params, host));
    this.runtimeLinks.set(host, link);
    void link.ended.then(() => {
      if (this.runtimeLinks.get(host) !== link || this.shuttingDown) return;
      this.runtimeLinks.delete(host);
      this.runtimes.delete(host);
      this.scheduleRuntimeReconnect(host);
    });
  }

  /** What a host's runtime asks of the app: an agent's research tools, and its calls to them. */
  private async answerRuntime(method: string, params: Record<string, unknown>, host?: string): Promise<unknown> {
    if (method === 'team.delivery' && host) return this.acceptTeamDelivery(host, params);
    const taskId = String(params.task ?? '');
    if (!this.findTask(taskId)) throw new Error('This agent is not known to the app.');
    // Its research tools, and its monitor tools (answered here: monitors run from the app).
    const tools = [...researchTools(this, { kind: 'agent', taskId }), ...monitorTools(this, { kind: 'agent', taskId }), ...this.noticeTools(taskId)];
    if (method === 'tools') return tools.map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(t.schema) }));
    if (method !== 'call') throw new Error(`Unknown request ${method}.`);
    const name = String(params.name ?? '');
    const tool = tools.find((t) => t.name === name || name.endsWith(`_${t.name}`) || name.endsWith(`__${t.name}`));
    if (!tool) return { text: `Unknown tool: ${name}`, isError: true };
    const parsed = tool.schema.safeParse(params.arguments ?? {});
    if (!parsed.success) return { text: `Invalid arguments: ${parsed.error.message}`, isError: true };
    try {
      return { text: await tool.run(parsed.data as Record<string, unknown>) };
    } catch (error) {
      return { text: (error as Error).message || String(error), isError: true };
    }
  }

  // ---------------------------------------------------------------- phone notices
  /** Set by remote access: some paired phone has notifications on, so agents draft their own (from their next start). */
  private phoneNoticesOn = false;
  private phoneNotices = new Map<string, PhoneNotice>();

  setPhoneNotices(on: boolean): void {
    this.phoneNoticesOn = on;
  }

  /** The notification an agent last drafted (notify_phone), if any. */
  phoneNotice(taskId: string): PhoneNotice | undefined {
    return this.phoneNotices.get(taskId);
  }

  private noticeTools(taskId: string) {
    return this.phoneNoticesOn ? [phoneNoticeTool((n) => this.phoneNotices.set(taskId, { ...n, at: Date.now() }))] : [];
  }

  private healthConfig(): HealthConfig {
    return { ...HEALTH_DEFAULTS, ...this.opts.health?.config };
  }

  /** A research's lead working on an SSH host. */
  private leadOnHost(taskId: string): boolean {
    const t = this.findTask(taskId);
    return !!t?.host && this.researchPlace(t)?.role === 'lead';
  }

  /** Each research and where it is: its host (or undefined: this computer), its folder there, its lead. */
  private healthResearches(): Array<{ id: string; projectId: string; host?: string; dir: string; lead?: string; taskIds: string[] }> {
    return this.researchSummaries().flatMap((r) => {
      const p = this.store.data.projects.find((x) => x.projectId === r.projectId);
      if (!p) return [];
      const doc = this.researchGet(r.id);
      const dir = r.dir ? (p.host ? `${p.rootPath.replace(/\/+$/, '')}/${r.dir}` : join(p.rootPath, r.dir)) : p.rootPath;
      return [{ id: r.id, projectId: r.projectId, ...(p.host ? { host: p.host } : {}), dir, ...(doc?.leadTaskId ? { lead: doc.leadTaskId } : {}), taskIds: doc ? activeResearchTaskIds(doc) : r.taskIds }];
    });
  }

  private isPlannedActiveTeam(t: Task): boolean {
    const place = this.researchPlace(t);
    return !!place && this.researchGet(place.id)?.plan?.state === 'active';
  }

  private async checkGoal(id: string, now: number): Promise<void> {
    const initial = this.researchGet(id);
    if (!initial?.plan || !canReview(initial)) return;
    const project = this.project(parseResearchId(id).projectId);
    if (project.archived || (project.host && !this.runtimeLinks.has(project.host))) return;
    await this.researchReady(id);
    if (this.shuttingDown || this.researchFiles.failure(project.projectId) || (project.host && !this.runtimeLinks.has(project.host))) return;
    const doc = this.researchGet(id);
    if (!doc?.plan || !doc.leadTaskId) return;
    const ids = activeResearchTaskIds(doc);
    const d = this.store.data;
    if (d.teamQueue?.some(q => ids.includes(q.taskId)) ||
        d.monitors?.some(m => m.taskId && ids.includes(m.taskId) && awaitingTeamLead(m)) ||
        d.attention.some(a => a.state === 'open' && a.kind !== 'completion' && ids.includes(a.taskId)) ||
        monitoring(doc.plan, ids, d.monitors ?? [], this.monitors.readings)) return;
    let last = 0;
    for (const taskId of ids) {
      const t = this.findTask(taskId);
      if (!t || t.retry || t.awayRun || this.live.get(taskId)?.turnActive) return;
      const ready = ['idle', 'done'].includes(t.status) || (t.status === 'disconnected' && isFinishedExperimentTask(doc, taskId));
      if (!ready) return;
      last = Math.max(last, Date.parse(t.updatedAt));
    }
    const reminder = goalReminder(doc, now, last, this.language() === 'zh');
    if (reminder) this.researchSave(id, { ...doc, plan: reminder.plan }, undefined, { round: reminder.round });
  }

  /**
   * One round of health checks. A research on this computer is checked here; one on an SSH host by the research
   * runtime there (started if need be, told which runs to look after), whose findings are read back. Problems are
   * shown on the agents' nodes, and what nobody has dealt with yet is told to the research's lead.
   */
  async checkHealth(): Promise<void> {
    if (this.healthBusy) return;
    this.healthBusy = true;
    try {
      const all = this.healthResearches();
      // Here: a research on this computer, and the Codex agents of one on a host (they run in Codex's daemon there,
      // which the app follows while it is connected; the runtime there follows them when the app is away).
      for (const r of all) {
        const found = this.localFindings(r, !!r.host);
        if (!found.length && r.lead) await this.checkGoal(r.id, Date.now()).catch(error => this.log('goal check failed', error));
        if (found.length || !r.host) this.handleFindings(r, found, false);
      }
      await this.syncRuntimes(true);
    } catch (error) {
      this.log('health check failed', error);
    } finally {
      this.healthBusy = false;
    }
  }

  /**
   * The research runtimes on hosts: started there, told which runs to look after, and (`read`) what they found
   * read back. Before quitting it only tells them (the runs being left).
   */
  private async syncRuntimes(read: boolean): Promise<void> {
    const byHost = new Map<string, ReturnType<Workspace['healthResearches']>>();
    for (const r of this.healthResearches()) if (r.host) byHost.set(r.host, [...(byHost.get(r.host) ?? []), r]);
    // Hosts with active monitors also get their runtime synced so monitors keep running while the desktop app is away.
    const enabled = new Set(this.enabledHosts());
    for (const m of this.store.data.monitors ?? []) if (m.host && enabled.has(m.host) && !byHost.has(m.host)) byHost.set(m.host, []);
    // Remote access: every host with agents gets its runtime (a phone reaches them there while the app is away).
    if (this.remoteHosts) for (const host of this.remoteAgentHosts()) if (!byHost.has(host)) byHost.set(host, []);
    const bundle = runtimeBundle(this.opts.runtimeDir);
    if (!bundle) return;
    await Promise.all(
      [...byHost].map(async ([host, researches]) => {
        const runner = this.runnerFor(host);
        try {
          await this.hostResearch(host);
        } catch (error) {
          this.log('research runtime not started', host, error);
          return;
        }
        if (read) await this.takeOver(host, runner).catch((error) => this.log('research runtime take over', host, error));
        await writeWatch(runner, this.watchFile(researches, host)).catch((error) => this.log('research runtime watch', host, error));
        if (!read) return;
        const offsets = (this.store.data.healthOffsets ??= {});
        const got = await readHealth(runner, researches.map((r) => ({ dir: r.dir, offset: offsets[`${host}\u0000${r.dir}`] ?? 0 }))).catch(() => []);
        for (const g of got) {
          const r = researches.find((x) => x.dir === g.dir);
          offsets[`${host}\u0000${g.dir}`] = g.offset;
          if (r && g.findings.length) this.handleFindings(r, g.findings, true);
        }
        this.store.save();
      }),
    );
  }

  /**
   * What the research runtime on a host did while the app was away, taken over now: agents it started become
   * agents here (watched in their runs until their turn ends, then connected as usual), agents it started again
   * go on here; what only the app can do (switching an agent's CLI, the lead going hands-on) is done; the lead is
   * told what happened.
   */
  private takingOver = new Map<string, Promise<void>>();

  private takeOver(host: string, runner: RemoteRunner): Promise<void> {
    const running = this.takingOver.get(host);
    if (running) return running;
    const job = this.importRuntimeState(host, runner).finally(() => this.takingOver.delete(host));
    this.takingOver.set(host, job);
    return job;
  }

  private async importRuntimeState(host: string, runner: RemoteRunner): Promise<void> {
    const { launched, inbox, activity, monitorChanges, monitorReadings } = await takeRuntimeState(runner);
    const hasMonitorChanges = monitorChanges.upserted.length > 0 || monitorChanges.deleted.length > 0;
    const hasMonitorReadings = Object.keys(monitorReadings).length > 0;
    if (!launched.length && !inbox.length && !activity.length && !hasMonitorChanges && !hasMonitorReadings) return;
    const zh = this.language() === 'zh';
    const notes = new Map<string, string[]>();
    const say = (researchId: string, line: string) => notes.set(researchId, [...(notes.get(researchId) ?? []), line]);
    const taken: string[] = [];
    for (const l of launched) {
      const protocol = protocolOf(l.task.provider);
      if (!protocol) continue;
      let task = this.findTask(l.task.taskId);
      if (task) {
        // Started again there on its conversation: it goes on in that run, watched until its turn ends.
        const live = this.live.get(task.taskId);
        if (live?.turnActive) continue;
        if (live) {
          this.live.delete(task.taskId);
          await live.session.close().catch(() => {});
        }
        const s = this.currentSession(task);
        if (s && l.sessionId && s.nativeSessionId !== l.sessionId) s.nativeSessionId = l.sessionId;
      } else {
        // Started there for a node (or from a phone, in a folder there): an agent here now, under the name it was given (unless it is taken).
        let projectId = l.task.projectId;
        if (l.plain && !this.store.data.projects.some((p) => p.projectId === projectId)) {
          const dir = l.plain.dir.replace(/\/+$/, '');
          const known = this.store.data.projects.find((p) => p.host === host && p.rootPath.replace(/\/+$/, '') === dir);
          projectId = known?.projectId ?? (await this.addProject(dir, undefined, host)).projectId;
        }
        const free = !aliasProblem(l.task.alias, this.store.data.tasks, l.task.taskId);
        task = this.addTask(
          { taskId: l.task.taskId, alias: free ? l.task.alias : this.newTaskIds().alias },
          {
            projectId,
            provider: l.task.provider,
            host,
            cwd: l.task.cwd,
            ...(l.task.worktree ? { worktree: l.task.worktree } : {}),
            name: l.task.name,
            title: l.task.title,
            status: 'running',
            summary: zh ? `在 ${host} 上开始的（桌面端不在时）` : `Started on ${host} while the app was away`,
            ...(l.sessionId ? { session: { nativeSessionId: l.sessionId, integrationMode: 'resumed' as const } } : {}),
          },
        );
        if (!l.plain) {
          task.researchAgent = true;
          say(l.researchId, zh ? `开了 ${task.alias}（${task.name}）` : `started ${task.alias} (${task.name})`);
        }
        this.pushBriefing(
          'started',
          `${task.taskId}:${l.createdAt}`,
          { at: l.createdAt, taskId: task.taskId, alias: task.alias, host, researchId: l.plain ? undefined : l.researchId, text: task.name || task.title || task.alias },
          host,
        );
      }
      if (!l.plain) {
        task.researchAgent = true;
        task.researchId = l.researchId;
      }
      if (l.plain && !l.runId && !l.sessionId) {
        // Made from a phone, not given a message yet: an agent here that starts with its first one.
        taken.push(l.task.taskId);
        task.status = 'idle';
        continue;
      }
      taken.push(l.runId || l.sessionId);
      task.status = 'running';
      if (!l.runId) {
        // A Codex thread in its daemon there: connected again here (its turn comes along live).
        task.onDaemon = { host, since: l.createdAt };
        setTimeout(() => void this.backFromDaemon(task!.taskId), 0);
        continue;
      }
      task.awayRun = { host, runId: l.runId, offset: 0, protocol, since: l.createdAt };
      setTimeout(() => void this.watchAway(task!.taskId), 0);
    }
    for (const item of inbox) {
      const t = this.findTask(item.taskId);
      if (!t) continue;
      try {
        if (item.kind === 'switch' && item.provider) {
          await this.researchSwitchAgent(item.researchId, item.taskId, item.provider);
          say(item.researchId, zh ? `${t.alias} 换到了 ${providerName(item.provider)}` : `moved ${t.alias} to ${providerName(item.provider)}`);
        } else if (item.kind === 'hands_on') {
          this.researchHandsOn(item.taskId, !!item.on);
          say(item.researchId, zh ? `${t.alias} ${item.on ? '开始亲自动手' : '不再亲自动手'}` : `${t.alias} ${item.on ? 'now works hands-on' : 'no longer works hands-on'}`);
        } else if (item.kind === 'allow_program' && item.program) {
          this.allowProgram(t, item.program);
        } else if (item.kind === 'ask_user') say(item.researchId, zh ? `${t.alias} 的一个权限请求留给了用户` : `left a permission request of ${t.alias} for the user`);
      } catch (error) {
        this.log('research runtime inbox', item, error);
      }
    }
    // Merge offline monitor changes & readings gathered on the host while the desktop app was closed.
    if (hasMonitorChanges) {
      const deleted = new Set(monitorChanges.deleted);
      let list = (this.store.data.monitors ?? []).filter((m) => !deleted.has(m.id));
      for (const id of deleted) this.monitors.forget(id);
      for (const up of monitorChanges.upserted) {
        if (deleted.has(up.id)) continue;
        const normalized = { ...up, host: up.host ?? host };
        const idx = list.findIndex((m) => m.id === normalized.id);
        if (idx === -1) list = [...list, normalized];
        else list[idx] = normalized;
      }
      this.store.data.monitors = list;
    }
    if (hasMonitorReadings && this.monitors.mergeRemote(monitorReadings)) {
      this.saveReadings();
    }
    // Feed structured offline activity into the catch-up briefing.
    for (const ev of activity) this.ingestRuntimeActivity(host, ev);
    this.store.save();
    this.store.flush(true);
    await clearRuntimeState(runner, taken, inbox.length, { activityCount: activity.length, clearMonitors: hasMonitorChanges });
    for (const [researchId, lines] of notes) {
      const lead = this.researchGet(researchId)?.leadTaskId;
      if (lead && this.findTask(lead)) this.appendSystem(lead, (zh ? '桌面端不在时，团队在主机上：' : 'While the app was away, the team on the host: ') + lines.join(zh ? '；' : '; '));
    }
    this.store.save();
    this.changed();
  }

  private ingestRuntimeActivity(host: string, ev: RuntimeActivity): void {
    const key = `${ev.at}:${ev.kind}:${ev.taskId ?? ''}:${ev.headline ?? ''}`;
    const base: AwayBriefingItem = {
      at: ev.at,
      taskId: ev.taskId,
      alias: ev.alias ?? (ev.taskId ? this.findTask(ev.taskId)?.alias : undefined),
      host,
      researchId: ev.researchId,
      text: ev.headline || ev.alias || ev.kind,
      detail: ev.detail,
      kind: ev.kind,
    };
    if (ev.kind === 'started') this.pushBriefing('started', key, base, host);
    else if (ev.kind === 'completed') this.pushBriefing('completed', key, base, host);
    else if (ev.kind === 'approved' || ev.kind === 'denied') {
      const label = ev.decidedBy ? `${ev.decidedBy} → ${ev.kind === 'approved' ? 'allowed' : 'denied'}` : ev.kind;
      this.pushBriefing('approvals', key, { ...base, detail: ev.detail ? `${label}: ${ev.detail}` : label }, host);
    } else if (ev.kind === 'health' || ev.kind === 'retried' || ev.kind === 'monitor_alert' || ev.kind === 'ask_user') {
      this.pushBriefing('alerts', key, base, host);
    }
  }

  /** What a host's runtime looks after: its researches' agents there, with their runs and sessions. */
  /** The hosts (enabled) that have agents: where remote access needs a runtime. */
  remoteAgentHosts(): string[] {
    const enabled = new Set(this.enabledHosts());
    return [...new Set(this.store.data.tasks.filter((t) => t.host && enabled.has(t.host)).map((t) => t.host!))];
  }

  /** Remote access is on: hosts' runtimes look after every agent there, not only teams' (watchFile). */
  remoteHosts = false;

  /** Turns that on or off, and tells the runtimes at once. */
  async setRemoteHosts(on: boolean): Promise<void> {
    this.remoteHosts = on;
    await this.syncRuntimes(false).catch((error) => this.log('remote access: runtimes', error));
  }

  /** Remote access's settings for a host's runtime (relay, token, phones' keys), written there privately (never on a command line). */
  async writeRemoteConfig(host: string, config: unknown | null): Promise<void> {
    this.requireHost(host);
    const dir = hostRuntimeDir();
    const r = config
      ? await sshRunInput(host, `sh -c ${shq(`umask 077 && mkdir -p ${dir} && cat > ${dir}/remote.json.tmp && mv ${dir}/remote.json.tmp ${dir}/remote.json`)}`, Buffer.from(JSON.stringify(config)), 30_000)
      : await sshRun(host, `sh -c ${shq(`rm -f ${dir}/remote.json`)}`, 20_000);
    if (r.code !== 0) throw new Error(sshError(host, r.stderr));
  }

  private watchFile(researches: ReturnType<Workspace['healthResearches']>, host?: string): WatchFile {
    const d = this.store.data;
    // Remote access: the host's other agents too, by project (not teams: no health checks or lead there).
    const inTeams = new Set(researches.flatMap((r) => [...(r.lead ? [r.lead] : []), ...r.taskIds]));
    const plain = this.remoteHosts && host
      ? d.projects
          .filter((p) => p.host === host)
          .map((p) => ({ p, tasks: d.tasks.filter((t) => t.projectId === p.projectId && t.host === host && !inTeams.has(t.taskId)) }))
          .filter((x) => x.tasks.length)
      : [];
    const agentOf = (t: Task, lead = false) => {
      const protocol = protocolOf(t.provider);
      if (!protocol) return [];
      const runId = this.live.get(t.taskId)?.session.run?.()?.runId ?? t.awayRun?.runId;
      const sessionId = this.currentSession(t)?.nativeSessionId;
      return [{ taskId: t.taskId, alias: t.alias, protocol, ...(runId ? { runId } : {}), ...(sessionId ? { sessionId } : {}), ...(lead ? { lead: true } : {}), task: { ...t, awayRun: undefined, memorySeen: undefined, injectedMemoryIds: undefined, subtasks: undefined, usage: undefined } }];
    };
    const targetHost = researches[0]?.host ?? host;
    const hostMonitors = targetHost ? (d.monitors ?? []).filter((m) => m.host === targetHost) : [];
    const persistedReadings = hostMonitors.length ? this.monitors.persisted() : {};
    const hostReadings = Object.fromEntries(hostMonitors.flatMap((m) => (persistedReadings[m.id] ? [[m.id, persistedReadings[m.id]]] : [])));
    const preferred = this.preferredProvider();
    // Preserve the most recently used model per provider on this host so offline-spawned agents match user choices.
    const hostModels: Partial<Record<string, string>> = {};
    for (const t of [...d.tasks].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))) {
      if (t.model && (!targetHost || t.host === targetHost) && !hostModels[t.provider]) hostModels[t.provider] = t.model;
    }
    return {
      version: 1,
      language: this.language() === 'zh' ? 'zh' : 'en',
      config: this.healthConfig(),
      ...(targetHost ? { host: targetHost } : {}),
      aliases: d.tasks.map((t) => t.alias),
      defaults: {
        ...(preferred ? { provider: preferred } : {}),
        permissionMode: d.settings.permissionMode ?? 'auto',
        ...(Object.keys(hostModels).length ? { models: hostModels } : {}),
      },
      ...(hostMonitors.length ? { monitors: hostMonitors } : {}),
      ...(Object.keys(hostReadings).length ? { monitorReadings: hostReadings } : {}),
      researches: [...researches.map((r): WatchFile['researches'][number] => ({
        id: r.id,
        dir: r.dir,
        projectId: r.projectId,
        project: d.projects.find((p) => p.projectId === r.projectId)?.name ?? r.projectId,
        ...(parseResearchId(r.id).dir ? { sub: parseResearchId(r.id).dir } : {}),
        usage: (() => {
          try {
            return this.researchUsage(r.id);
          } catch {
            return undefined;
          }
        })(),
        questions: d.attention.flatMap((a) => {
          if (a.kind !== 'question' || a.state !== 'open' || !a.delegatedTo || !a.delegatedUntil || a.providerRequestId || a.members ||
              !r.taskIds.includes(a.taskId) || this.findTask(a.taskId)?.host !== r.host || this.findTask(a.delegatedTo)?.host !== r.host) return [];
          return [{ id: a.id, taskId: a.taskId, holder: a.delegatedTo, expiresAt: a.delegatedUntil }];
        }),
        agents: [...new Set([...(r.lead ? [r.lead] : []), ...r.taskIds])].flatMap((taskId) => {
          const t = this.findTask(taskId);
          const protocol = t ? protocolOf(t.provider) : undefined;
          if (!t || !protocol || t.host !== r.host) return [];
          const runId = this.live.get(taskId)?.session.run?.()?.runId ?? t.awayRun?.runId;
          const sessionId = this.currentSession(t)?.nativeSessionId;
          return [{ taskId, alias: t.alias, protocol, ...(runId ? { runId } : {}), ...(sessionId ? { sessionId } : {}), ...(taskId === r.lead ? { lead: true } : {}), task: { ...t, awayRun: undefined, memorySeen: undefined, injectedMemoryIds: undefined, subtasks: undefined, usage: undefined } }];
        }),
      })), ...plain.map(({ p, tasks }): WatchFile['researches'][number] => ({ id: `plain:${p.projectId}`, plain: true, dir: p.rootPath, projectId: p.projectId, project: p.name, agents: tasks.flatMap((t) => agentOf(t)) }))],
    };
  }

  /** The checks for a research on this computer, from what the app knows of its agents. */
  private localFindings(r: { id: string; lead?: string; taskIds: string[] }, codexOnHost = false): HealthFinding[] {
    const cfg = this.healthConfig();
    const nowMs = Date.now();
    const out: HealthFinding[] = [];
    for (const taskId of r.taskIds) {
      const t = this.findTask(taskId);
      if (!t || taskId === r.lead) continue;
      if (codexOnHost ? !(t.host && t.provider === 'codex') : !!t.host) continue;
      const items = this.store.transcript(taskId);
      const lastOutputAt = Math.max(Date.parse(t.updatedAt) || 0, Date.parse(items.at(-1)?.createdAt ?? '') || 0);
      // (One passed to the lead is the lead's to answer, and reaches the user by itself if it does not.)
      const asks = this.store.data.attention.filter((a) => a.taskId === taskId && a.state === 'open' && a.kind !== 'completion' && a.kind !== 'error' && !a.delegatedTo);
      let look: AgentLook | undefined;
      if (t.status === 'failed' && !this.retries.has(taskId) && !planLimited(t.lastError ?? '')) look = { phase: 'failed', lastOutputAt: Date.parse(t.statusSince ?? t.updatedAt) || nowMs, ...(t.lastError ? { text: clip(t.lastError, 300) } : {}) };
      else if (asks.length) look = { phase: 'waiting', lastOutputAt: Math.min(...asks.map((a) => Date.parse(a.createdAt) || nowMs)), text: clip(asks[0].headline, 200), requestKey: asks[0].id };
      else if ((t.status === 'running' || t.status === 'starting') && this.live.has(taskId)) look = { phase: 'working', lastOutputAt };
      if (!look) continue;
      const judged = judgeAgent(look, nowMs, cfg);
      if (judged) out.push({ at: new Date(nowMs).toISOString(), researchId: r.id, taskId, alias: t.alias, kind: judged.kind, detail: judged.detail, key: judged.key, by: 'app' });
    }
    return out;
  }

  /**
   * Findings for a research: each shown on its agent's node; told to the lead (one message), unless already dealt
   * with: on a host while the app was away (the runtime told the agent to carry on, or the lead), which goes into
   * the lead's conversation as a note instead. Each problem once.
   */
  private handleFindings(r: { id: string; host?: string; dir: string; lead?: string }, findings: HealthFinding[], fromHost: boolean): void {
    const reported = (this.store.data.healthReported ??= {});
    const fresh = findings.filter((f) => {
      const seen = (reported[f.taskId] ??= []);
      if (!fromHost && seen.includes(f.key)) return false;
      if (!seen.includes(f.key)) seen.push(f.key);
      if (seen.length > 20) seen.splice(0, seen.length - 20);
      return true;
    });
    if (!fresh.length) return;
    for (const f of fresh) {
      if (this.findTask(f.taskId)) this.health.set(f.taskId, { kind: f.kind, detail: f.detail, at: f.at });
      if (fromHost && r.host) {
        this.pushBriefing('alerts', `health:${f.taskId}:${f.key}`, { at: f.at, taskId: f.taskId, alias: f.alias, host: r.host, researchId: r.id, text: `${f.alias}: ${f.detail}`, kind: f.kind }, r.host);
      }
    }
    if (!fromHost && !r.host) {
      try {
        mkdirSync(join(r.dir, '.research'), { recursive: true });
        appendFileSync(join(r.dir, '.research', 'health.jsonl'), fresh.map((f) => `${JSON.stringify(f)}\n`).join(''));
      } catch {
        /* the folder is gone */
      }
    }
    this.store.save();
    this.changed();
    const lead = r.lead && this.findTask(r.lead) ? r.lead : undefined;
    if (!lead) return;
    const zh = this.language() === 'zh';
    const handled = fresh.filter((f) => f.action);
    if (handled.length)
      this.appendSystem(
        lead,
        (zh ? '桌面端不在时的健康检查：' : 'Health checks while the app was away: ') +
          handled.map((f) => `${f.alias} — ${f.detail}${f.action === 'continued' ? (zh ? '（已让它接着做）' : ' (told to carry on)') : zh ? '（已告诉负责人）' : ' (lead told)'}`).join('; '),
      );
    // What nobody has dealt with: a passing error on a connected agent is retried by the app itself.
    const open = fresh.filter((f) => !f.action && !(f.kind === 'failed' && fromHost && transientKind(f.detail)));
    if (open.length) void this.send(lead, leadReport(open, zh ? 'zh' : 'en', false), 'text', { keepAsks: true }).catch(() => {});
  }

  transcript(taskId: string): TranscriptItem[] {
    return this.store.transcript(taskId);
  }

  // ---------------------------------------------------------------- projects

  async addProject(rootPath: string, name?: string, host?: string, opts?: { create?: boolean }): Promise<Project> {
    if (host) return this.addRemoteProject(host, rootPath, name, opts);
    const path = resolve(rootPath === '~' || rootPath.startsWith('~/') ? homedir() + rootPath.slice(1) : rootPath);
    let created = false;
    if (existsSync(path)) {
      if (!statSync(path).isDirectory()) throw new Error(`Not a directory: ${path}`);
    } else if (opts?.create) {
      mkdirSync(path, { recursive: true });
      created = true;
    } else {
      throw new Error(`Not a directory: ${path}`);
    }
    // A brand-new folder created by the user stays its own project instead of collapsing into an ancestor git repo.
    const root = created ? path : ((await gitRoot(path)) ?? path);
    const existing = this.store.data.projects.find((p) => !p.host && p.rootPath === root);
    if (existing) return existing;
    const project: Project = {
      projectId: `p-${randomUUID().slice(0, 8)}`,
      name: name?.trim() || basename(root),
      rootPath: root,
      isGitRepo: created ? false : !!(await gitRoot(root)),
      createdAt: now(),
    };
    this.store.data.projects.push(project);
    this.changed();
    return project;
  }

  /** A folder on an SSH host; agents there run that host's own CLI. */
  private async addRemoteProject(host: string, rootPath: string, name?: string, opts?: { create?: boolean }): Promise<Project> {
    this.requireHost(host);
    const path = rootPath.trim().replace(/\/+$/, '') || '/';
    if (!path.startsWith('/') && path !== '~' && !path.startsWith('~/')) throw new Error(`Use an absolute path on ${host} (or one starting with ~/).`);
    let r: { code: number | null; stdout: string; stderr: string };
    if (opts?.create) {
      const script = [
        `d=${shq(path)}`,
        'case "$d" in "~"|"~/"*) d="$HOME${d#?}";; esac',
        'if [ -e "$d" ] && [ ! -d "$d" ]; then printf "__AMW_NOTDIR__\\n"; exit 4; fi',
        'existed=1',
        'if [ ! -d "$d" ]; then existed=0; mkdir -p -- "$d" || exit 1; fi',
        'cd -- "$d" && printf "__AMW_DIR__%s\\n" "$(pwd -P)" && printf "__AMW_EXISTED__%s\\n" "$existed" && printf "__AMW_GIT__%s\\n" "$(git rev-parse --show-toplevel 2>/dev/null)"',
      ].join('; ');
      r = await sshRun(host, `sh -c ${shq(script)}`);
    } else {
      const dir = path === '~' ? '~' : path.startsWith('~/') ? `~/${shq(path.slice(2))}` : shq(path);
      // Markers: a login shell may print a banner before our output.
      r = await sshRun(host, `cd ${dir} && printf '__AMW_DIR__%s\\n' "$(pwd -P)" && printf '__AMW_EXISTED__1\\n' && printf '__AMW_GIT__%s\\n' "$(git rev-parse --show-toplevel 2>/dev/null)"`);
    }
    if (r.code === 255) throw new Error(sshError(host, r.stderr));
    if (r.stdout.includes('__AMW_NOTDIR__')) throw new Error(`Not a directory on ${host}: ${path}`);
    const found = /__AMW_DIR__(.*)/.exec(r.stdout)?.[1]?.trim();
    if (r.code !== 0 || !found) throw new Error(opts?.create ? `Could not create folder on ${host}: ${path}` : `Not a directory on ${host}: ${path}`);
    const existed = /__AMW_EXISTED__([01])/.exec(r.stdout)?.[1] !== '0';
    const git = /__AMW_GIT__(.*)/.exec(r.stdout)?.[1]?.trim();
    const root = existed ? (git || found) : found;
    const existing = this.store.data.projects.find((p) => p.host === host && p.rootPath === root);
    if (existing) return existing;
    const project: Project = {
      projectId: `p-${randomUUID().slice(0, 8)}`,
      name: name?.trim() || basename(root),
      rootPath: root,
      host,
      isGitRepo: existed ? !!git : false,
      createdAt: now(),
    };
    this.store.data.projects.push(project);
    this.changed();
    return project;
  }

  sshHosts(): SshHostEntry[] {
    return sshHostEntries();
  }

  // ---------------------------------------------------------------- tasks

  /** A worker task, or the main agent. */
  private findTask(taskId: string): Task | undefined {
    const d = this.store.data;
    return d.tasks.find((x) => x.taskId === taskId) ?? (d.mainAgent?.taskId === taskId ? d.mainAgent : undefined);
  }

  private task(taskId: string): Task {
    const t = this.findTask(taskId);
    if (!t) throw new Error(`Unknown task ${taskId}`);
    return t;
  }

  private project(projectId: string): Project {
    const p = this.store.data.projects.find((x) => x.projectId === projectId);
    if (!p) throw new Error(`Unknown project ${projectId}`);
    return p;
  }

  /** A new agent's id and alias, taken when its caller first needs them (create names a worktree after the id). */
  private newTaskIds(): { taskId: string; alias: string } {
    const d = this.store.data;
    const used = new Set(d.tasks.map((t) => t.alias));
    let alias = aliasFor(d.aliasCounter++, d.settings.language);
    for (let i = 0; used.has(alias) && i < 1000; i++) alias = aliasFor(d.aliasCounter++, d.settings.language);
    return { taskId: `t-${randomUUID().slice(0, 8)}`, alias };
  }

  /**
   * Adds a new agent, and the session record of the saved conversation it continues, if any. Create,
   * import and fork all come through here, so aliases, session records and shared-folder warnings stay
   * the same for each; what differs between them is passed in. The caller saves (`changed`) once it
   * has said what it needs to.
   */
  private addTask(
    ids: { taskId: string; alias: string },
    o: {
      projectId: string;
      provider: AgentProvider;
      host?: string;
      cwd: string;
      worktree?: Task['worktree'];
      name: string;
      nameSource?: Task['nameSource'];
      title: string;
      status: Task['status'];
      summary: string;
      /** The saved conversation it continues; none for an agent that starts fresh. */
      session?: { nativeSessionId: string; integrationMode: SessionRecord['integrationMode'] };
      /** Why it edits a folder it did not ask to share (no worktree); a sharer's warning replaces it, as the larger risk. */
      cwdWarning?: string;
      /** An imported session keeps the folder it was started in, and is warned about sharing in those words. */
      keepsOriginalFolder?: boolean;
      /** Names an unnamed agent after its work (create and import); a fork takes its name from the original. */
      label?: { title: string; instruction?: string; refine?: boolean };
      permissionMode?: PermissionMode;
      forkedFrom?: Task['forkedFrom'];
      mockScript?: string;
    },
  ): Task {
    const d = this.store.data;
    const { taskId, alias } = ids;
    const record: SessionRecord | undefined = o.session && {
      localId: `s-${randomUUID().slice(0, 8)}`,
      taskId,
      provider: o.provider,
      nativeSessionId: o.session.nativeSessionId,
      cwd: o.cwd,
      integrationMode: o.session.integrationMode,
      createdAt: now(),
    };
    const task: Task = {
      taskId,
      alias,
      name: o.name,
      nameSource: o.nameSource,
      projectId: o.projectId,
      title: o.title,
      provider: o.provider,
      status: o.status,
      summary: o.summary,
      cwd: o.cwd,
      host: o.host,
      worktree: o.worktree,
      cwdNote: o.cwdWarning,
      keptOriginalFolder: o.keepsOriginalFolder || undefined,
      sessionLocalId: record?.localId,
      permissionMode: o.permissionMode,
      forkedFrom: o.forkedFrom,
      mockScript: o.mockScript,
      createdAt: now(),
      updatedAt: now(),
    };
    if (record) d.sessions.push(record);
    d.tasks.push(task);
    this.refreshSharedFolders();
    if (o.label) this.autoLabel(task, o.label.title, o.label.instruction, { refine: o.label.refine });
    return task;
  }

  async createTask(args: {
    projectId: string;
    provider: AgentProvider;
    /** What the task is; empty when the user starts an agent without saying yet (its first message says). */
    title?: string;
    /** Who chose `name` (default: the user, who typed it). */
    nameSource?: 'auto' | 'user';
    name?: string;
    instruction?: string;
    isolate: boolean;
    mockScript?: string;
    /** A research's lead or an aspect's agent (Task.researchManager). */
    researchManager?: boolean;
    /** A folder of the project to work in (a research kept in a folder: its agents work there, with their own CLI memory). */
    subdir?: string;
    /** Started by a research (Task.researchAgent). */
    researchAgent?: boolean;
    /** Images that go with the first instruction (the main agent passing on the user's). */
    images?: ImageRef[];
    /** Optional per-task permission mode applied before the first instruction runs. */
    permissionMode?: PermissionMode;
  }): Promise<Task> {
    const project = this.project(args.projectId);
    if (!this.opts.adapters[args.provider]) throw new Error(`Provider ${args.provider} is not available.`);
    if (project.host) this.requireOnHost(args.provider, project.host);
    if (project.archived) this.restoreArchivedProject(project);
    const ids = this.newTaskIds();
    const { taskId } = ids;
    if (args.subdir && !isResearchDir(args.subdir)) throw new Error(`Not a folder of the project: ${args.subdir}`);
    const at = (base: string, sub?: string) => (!sub ? base : project.host ? `${base.replace(/\/+$/, '')}/${sub}` : join(base, sub));
    // Where it works: the project's folder, or one of its folders (a research's); isolated, a worktree of the
    // repository that folder is in (the project's own, or one inside it), here or on the project's host.
    const target = at(project.rootPath, args.subdir);
    let cwd = target;
    let worktree: Task['worktree'];
    let sharedCwdWarning: string | undefined;
    if (args.isolate) {
      const slug = `${slugify(args.name || args.title || args.instruction?.slice(0, 60) || 'agent')}-${taskId.slice(2)}`;
      try {
        const repo = await repoOf(project.host, target);
        if (repo) {
          worktree = project.host ? await this.worktrees.createRemote(project.host, repo.root, slug) : await this.worktrees.create(repo.root, project.projectId, slug);
          cwd = at(worktree.path, repo.prefix || undefined);
        }
      } catch (error) {
        sharedCwdWarning = `Worktree not created (${(error as Error).message}); this task edits ${cwd}${project.host ? ` on ${project.host}` : ''} directly.`;
      }
    }
    const title = (args.title ?? '').trim() || (args.instruction ?? '').trim().slice(0, 80);
    const task = this.addTask(ids, {
      projectId: project.projectId,
      provider: args.provider,
      host: project.host,
      cwd,
      worktree,
      name: args.name?.trim() || ids.alias,
      nameSource: args.name?.trim() ? (args.nameSource ?? 'user') : 'auto',
      title,
      status: 'idle',
      summary: 'Not started yet.',
      cwdWarning: sharedCwdWarning,
      label: !args.name?.trim() && title ? { title: args.title ?? '', instruction: args.instruction } : undefined,
      mockScript: args.mockScript,
    });
    if (args.researchManager) task.researchManager = true;
    if (args.researchAgent || args.researchManager) task.researchAgent = true;
    if (args.permissionMode) task.permissionMode = args.permissionMode;
    this.changed();
    if (args.instruction?.trim()) {
      const r = await this.send(taskId, args.instruction, 'initial', { images: args.images });
      if (!r.ok) throw new Error(r.error);
    }
    return task;
  }

  /** Shows an imported session's past conversation right away, before anything is resumed. */
  /** Shows a saved conversation before it is resumed, and returns it (undefined when it could not be read). */
  private async previewHistory(task: Task, provider: AgentProvider, nativeSessionId: string): Promise<TranscriptItem[] | undefined> {
    const adapter = this.opts.adapters[provider];
    if (!adapter?.readHistory || acpAgent(provider)?.resumeOnly) return undefined;
    try {
      const events = await adapter.readHistory(nativeSessionId, task.cwd, task.host);
      if (this.live.has(task.taskId) || !this.store.data.tasks.includes(task)) return undefined; // resumed meanwhile, or removed
      const items: TranscriptItem[] = [];
      for (const e of events) {
        if (e.type !== 'transcriptItem') continue;
        const copied = copiedItems(task.taskId, e);
        if (copied) {
          items.push(...copied);
          continue;
        }
        const i = items.findIndex((h) => h.id === e.itemId);
        const item = mergeItem(i === -1 ? undefined : items[i], { id: e.itemId, taskId: task.taskId, role: e.role, text: e.text, toolLabel: e.toolLabel, toolStatus: e.toolStatus, createdAt: now() }, e.tool);
        if (i === -1) items.push(item);
        else items[i] = item;
      }
      if (!items.length) return items;
      // A preview: long sessions show their latest part; resuming restores everything.
      this.store.setTranscript(task.taskId, items.slice(-400));
      for (const cb of this.transcriptListeners) cb(task.taskId, null);
      const last = [...items].reverse().find((x) => x.role === 'assistant' && x.text.trim());
      if (last) task.summary = summaryFor(last.text);
      this.changed();
      return items;
    } catch (error) {
      this.log('history preview failed', provider, error);
      return undefined;
    }
  }

  /**
   * Gives an unnamed agent a label for its work: its title, shortened, now; then, unless `refine` is
   * false, a model's label from the title and instruction. A name the user sets always wins.
   */
  private autoLabel(task: Task, title: string, instruction = '', opts: { refine?: boolean } = {}): void {
    const stopgap = titleLabel(title, labelLang(task.alias)) ?? titleLabel(instruction, labelLang(task.alias));
    if (stopgap) task.name = stopgap;
    task.nameSource = 'auto';
    if (opts.refine !== false) void this.refineLabel(task, `${title}\n${instruction}`.trim());
  }

  /** Replaces an automatic label with a model's label for `text`, unless the name changed meanwhile. */
  private refineLabel(task: Task, text: string): Promise<boolean> {
    if (!text.trim() || this.opts.demo) return Promise.resolve(false);
    // No model to ask yet (the CLIs are still being detected right after launch, or signed out): the
    // stopgap stays for now and is marked, so detecting them (or opening the agent) names it then.
    if (!this.canLabel()) {
      task.labelStale = true;
      return Promise.resolve(false);
    }
    const lang = labelLang(task.alias);
    const auto = task.name;
    const project = this.store.data.projects.find((p) => p.projectId === task.projectId)?.name;
    return this.suggestLabel(project ? `Project (do not repeat it): ${project}\n${text}` : text, lang)
      .then((label) => {
        const t = this.store.data.tasks.find((x) => x.taskId === task.taskId);
        if (!t || t.name !== auto || t.nameSource === 'user') return false;
        // Nothing usable came back: keep the stopgap, marked for a later try.
        if (!label) {
          t.labelStale = true;
          return false;
        }
        t.name = label;
        t.nameSource = 'auto';
        t.labelStale = undefined;
        t.labelAt = now();
        t.saidSinceLabel = 0;
        this.changed();
        return true;
      })
      .catch((error) => {
        this.log('label suggestion failed', error);
        const t = this.store.data.tasks.find((x) => x.taskId === task.taskId);
        if (t && t.nameSource !== 'user' && t.name === auto) t.labelStale = true;
        return false;
      });
  }

  /**
   * A few words for one of the user's long messages to the main agent (its lanes show them),
   * from the user's own CLI in the background, kept so each message is asked about once.
   * Undefined when no model can answer (the lanes show the message, shortened).
   */
  async shortLabel(text: string): Promise<string | undefined> {
    const key = text.trim().slice(0, 2000);
    const kept = this.store.data.shortLabels?.[key];
    if (kept) return kept;
    if (this.opts.demo) return undefined;
    const lang = this.store.data.settings.language === 'zh' ? 'zh' : 'en';
    const label = await this.suggestLabel(key, lang).catch(() => undefined);
    if (!label) return undefined;
    const all = { ...(this.store.data.shortLabels ?? {}), [key]: label };
    // Bounded: the oldest go first.
    const keys = Object.keys(all);
    this.store.data.shortLabels = keys.length > 500 ? Object.fromEntries(keys.slice(-500).map((k) => [k, all[k]])) : all;
    this.store.save();
    return label;
  }

  /** A label from the user's own Claude Code or Codex (no extra key), else OpenAI when configured. */
  private async suggestLabel(text: string, lang: 'en' | 'zh'): Promise<string | undefined> {
    const ask = this.backgroundAsk();
    if (ask) {
      try {
        const prompt = labelRequest(text);
        const first = await ask(labelPrompt(lang), prompt);
        const label = cleanLabel(first, lang);
        if (label) return label;
        const second = cleanLabel(await ask(labelPrompt(lang), `${prompt}\n\n${labelRetry(lang, first)}`), lang);
        if (second) return second;
      } catch (error) {
        this.log('background label failed', error);
      }
    }
    const ai = this.opts.openai;
    return ai ? cleanLabel(await ai.suggestLabel(text, lang), lang) : undefined;
  }

  /**
   * One-shot answers for background jobs from the user's own CLI, one at a time: the main agent's
   * provider first, then any installed and signed-in one. Undefined when none can answer.
   */
  private backgroundAsk(): ((system: string, prompt: string) => Promise<string>) | undefined {
    const model = this.opts.backgroundModel;
    if (model) return (system, prompt) => this.serial(() => model(system, prompt));
    const setting = this.store.data.settings.mainAgent;
    const order: Array<'claude' | 'codex'> = setting === 'claude' || setting === 'codex' ? [setting, setting === 'claude' ? 'codex' : 'claude'] : ['claude', 'codex'];
    const adapter = order.map((p) => (this.providerReady(p) ? this.opts.adapters[p] : undefined)).find((a) => a?.oneShot);
    if (!adapter?.oneShot) return undefined;
    return (system, prompt) => this.serial(() => adapter.oneShot!(system, prompt));
  }

  private backgroundQueue: Promise<unknown> = Promise.resolve();

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const result = this.backgroundQueue.then(job);
    this.backgroundQueue = result.catch(() => {});
    return result;
  }

  permissionModeOf(task: Task): PermissionMode {
    return task.permissionMode ?? this.store.data.settings.permissionMode ?? 'auto';
  }

  /** Changes one agent's permission mode; a live session switches without restarting. */
  async setPermissionMode(taskId: string, mode: PermissionMode): Promise<void> {
    const t = this.task(taskId);
    t.permissionMode = mode;
    t.updatedAt = now();
    this.changed();
    await this.live.get(taskId)?.session.setPermissionMode?.(mode);
  }

  // ---------------------------------------------------------------- session map

  /**
   * The session's turns grouped into tasks, with titles, by a model (the background labeller): which
   * turns worked toward one goal is a judgement about meaning. Cached per agent with the number of
   * turns it covers; asked again only when there are new turns. Null with no model at hand (the map
   * then groups by structure).
   */
  async sessionMapGrouping(taskId: string): Promise<MapGrouping | null> {
    const items = this.store.transcript(taskId);
    const turns = turnsOf(items).length;
    const cache = (this.store.data.sessionMaps ??= {});
    const cached = cache[taskId] as MapGrouping | undefined;
    const current = cached?.version === GROUPING_VERSION ? cached : undefined;
    if (!turns) return null;
    if (current && current.turns === turns) return current;
    if (!this.canLabel()) return current ?? null;
    const ask = this.backgroundAsk();
    if (!ask) return current ?? null;
    const pending = this.mapAsks.get(taskId);
    if (pending) return pending;
    const job = (async () => {
      try {
        // Few new turns: only the latest task is looked at again (earlier ones stay as they were);
        // many, or none cached yet: the whole session.
        const last = current?.tasks.at(-1);
        let grouping: MapGrouping | null;
        if (current && last && turns - current.turns <= 15) {
          const note = GROUPING_UPDATE_NOTE(last.start, current.tasks.slice(0, -1).map((t) => t.title));
          const fresh = parseGrouping(await ask(GROUPING_PROMPT, `${note}\n\n${turnsDigest(items, last.start)}`), turns, last.start);
          grouping = fresh ? mergeGrouping(current, fresh) : null;
        } else grouping = parseGrouping(await ask(GROUPING_PROMPT, turnsDigest(items)), turns);
        if (grouping) {
          cache[taskId] = grouping;
          // Its last task's title is what the sidebar and header show for the agent: send a new snapshot.
          this.changed();
        }
        return grouping ?? current ?? null;
      } catch (error) {
        this.log('session map grouping failed', error);
        return current ?? null;
      } finally {
        this.mapAsks.delete(taskId);
      }
    })();
    this.mapAsks.set(taskId, job);
    return job;
  }

  private mapAsks = new Map<string, Promise<MapGrouping | null>>();

  // ---------------------------------------------------------------- side questions ("btw")

  /** This agent's side questions, oldest first. */
  btwList(taskId: string): BtwEntry[] {
    return this.store.data.btw?.[taskId] ?? [];
  }

  /**
   * Asks the agent a side question: answered from its conversation so far (Claude Code's side
   * questions; a read-only side thread in Codex), never entering that conversation or interrupting a
   * turn under way. Starts its session if needed. Resolves with the entry, answered or failed.
   */
  async askBtw(taskId: string, question: string): Promise<BtwEntry> {
    const task = this.task(taskId);
    const all = (this.store.data.btw ??= {});
    const list = (all[taskId] ??= []);
    const entry: BtwEntry = { id: `b-${randomUUID().slice(0, 8)}`, question: question.trim(), askedAt: now() };
    const history = list.filter((e) => e.answer).map((e) => ({ question: e.question, response: e.answer! }));
    list.push(entry);
    all[taskId] = list.slice(-20);
    this.store.save();
    try {
      const live = this.live.get(taskId) ?? (await this.connect(taskId));
      if (!live.session.askSide) throw new Error(`${providerName(task.provider)} does not take side questions.`);
      entry.answer = await live.session.askSide(entry.question, history);
    } catch (error) {
      entry.error = (error as Error).message;
    }
    entry.answeredAt = now();
    this.store.save();
    return entry;
  }

  clearBtw(taskId: string): void {
    if (this.store.data.btw) delete this.store.data.btw[taskId];
    this.store.save();
  }

  /**
   * The user did something with this agent: it moves up in the sidebar, and (unless it was only renamed)
   * comes out of the archive.
   */
  private touched(t: Task, unarchive = true): void {
    t.lastUserActivityAt = now();
    if (unarchive) {
      t.setAside = undefined;
      const p = this.store.data.projects.find((x) => x.projectId === t.projectId);
      if (p?.archived) this.restoreArchivedProject(p);
    }
    // An old role name: label the work now that it is in use again.
    if (t.labelStale) this.relabelFromHistory(t);
  }

  private isProjectArchived(projectId: string): boolean {
    return !!this.store.data.projects.find((p) => p.projectId === projectId)?.archived;
  }

  private idleWindowMs(): number {
    const idleDays = this.store.data.settings.idleAfterDays;
    return idleDays === undefined ? IDLE_AFTER_MS : idleDays === 0 ? Infinity : idleDays * 86_400_000;
  }

  /**
   * Clears `project.archived` and restores each non-set-aside agent's pre-archive activity clock:
   * agents that were active before `archivedAt` keep their pre-archive recency (not folded into idle
   * just because time passed while archived), while agents that were already inactive or individually
   * `setAside` stay inactive / archived.
   */
  private restoreArchivedProject(p: Project): void {
    const archivedAtMs = p.archivedAt ? Date.parse(p.archivedAt) || 0 : 0;
    p.archived = undefined;
    p.archivedAt = undefined;
    if (!archivedAtMs) return;
    const nowMs = Date.now();
    if (nowMs <= archivedAtMs) return;
    const idleMs = this.idleWindowMs();
    for (const t of this.store.data.tasks) {
      if (t.projectId !== p.projectId || t.setAside) continue;
      const lastActive = Math.max(Date.parse(t.lastUserActivityAt ?? t.createdAt) || 0, Date.parse(t.updatedAt) || 0);
      const ageBeforeArchive = Math.max(0, archivedAtMs - lastActive);
      // Only preserve recency for agents that were active before the project was archived;
      // agents that were already inactive (>= idleMs) stay inactive.
      if (ageBeforeArchive < idleMs) {
        t.lastUserActivityAt = new Date(nowMs - ageBeforeArchive).toISOString();
      }
    }
  }

  /**
   * The user opened this agent's view. Looking is not working with it, so the order stays as it is
   * (a click must not reshuffle the list under the pointer); an old name is relabelled now, though.
   */
  /**
   * Archive (or unarchive): out of the project's list and the Overview, into the sidebar's Archived
   * section, until it asks, fails or is messaged. Nothing is stopped; it is about what the user is
   * paying attention to. (Stored as `setAside`.)
   */
  setAside(taskId: string, on: boolean): void {
    const t = this.task(taskId);
    if (this.store.data.mainAgent?.taskId === taskId) throw new Error('The main agent cannot be archived.');
    t.setAside = on || undefined;
    if (!on) {
      const p = this.store.data.projects.find((x) => x.projectId === t.projectId);
      if (p?.archived) this.restoreArchivedProject(p);
    }
    this.refreshSharedFolders();
    this.changed();
  }

  markViewed(taskId: string): void {
    const t = this.findTask(taskId);
    if (t?.labelStale) this.relabelFromHistory(t);
    // Seen: its result is no longer new (the dot turns grey). It stays where it is; seeing is not setting aside.
    if (t?.unread) {
      t.unread = undefined;
      this.changed();
    }
  }

  rename(taskId: string, name: string): void {
    const t = this.task(taskId);
    this.touched(t, false);
    t.name = name.trim() || t.alias;
    // Cleared, the name is the app's to choose again.
    t.nameSource = name.trim() ? 'user' : 'auto';
    t.labelStale = undefined;
    t.updatedAt = now();
    this.changed();
  }

  /**
   * The agent's name (its alias, the handle the user says or types). One agent per name, case
   * apart, and none of the router's words. What was already said under the old name stays as it was.
   */
  renameAgent(taskId: string, alias: string): void {
    const t = this.task(taskId);
    if (taskId.startsWith('t-main-')) throw new Error('The main agent keeps its name.');
    const next = normalizeAlias(alias);
    const problem = aliasProblem(next, this.store.data.tasks, taskId);
    if (problem) throw new Error(ALIAS_PROBLEM_TEXT[problem]);
    const before = t.alias;
    if (next === before) return;
    // No label of its own yet: its name was the label, and follows.
    if (t.name === before) t.name = next;
    t.alias = next;
    // Forks name where they came from by the name it has now.
    for (const o of this.store.data.tasks) if (o.forkedFrom?.taskId === taskId) o.forkedFrom = { ...o.forkedFrom, alias: next };
    this.touched(t, false);
    t.updatedAt = now();
    this.changed();
  }

  renameProject(projectId: string, name: string): Project {
    const p = this.project(projectId);
    const next = name.replace(/\s+/g, ' ').trim();
    if (!next) throw new Error('A project name cannot be empty.');
    if (next === p.name) return p;
    p.name = next.slice(0, 200);
    this.changed();
    return p;
  }

  /**
   * Archive (or unarchive) an entire project: folds all its agents and teams into the sidebar's
   * Archived section without stopping running sessions or wiping per-agent `setAside` flags.
   * On unarchive: preserves each agent's pre-archive active/inactive/setAside state (freezing the
   * idle clock while archived so previously active agents do not become idle while archived, while
   * previously inactive or individually archived agents stay inactive / archived).
   */
  archiveProject(projectId: string, on: boolean): Project {
    const p = this.project(projectId);
    if (on) {
      if (!p.archived) {
        p.archived = true;
        p.archivedAt = now();
      }
      this.changed();
      return p;
    }
    const wasManuallyArchived = !!p.archived;
    if (wasManuallyArchived) {
      this.restoreArchivedProject(p);
    } else {
      // Auto-archived project (all tasks individually set aside, or all idle past idleAfterDays):
      // bring it back without disturbing individually set-aside agents unless every agent was set aside.
      const mine = this.store.data.tasks.filter((t) => t.projectId === projectId);
      if (mine.length && mine.every((t) => t.setAside)) {
        for (const t of mine) t.setAside = undefined;
      }
      const activeMine = mine.filter((t) => !t.setAside);
      const idleMs = this.idleWindowMs();
      const nowMs = Date.now();
      if (activeMine.length && activeMine.every((t) => nowMs - Math.max(Date.parse(t.lastUserActivityAt ?? t.createdAt) || 0, Date.parse(t.updatedAt) || 0) >= idleMs)) {
        const latest = [...activeMine].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))[0];
        if (latest) latest.lastUserActivityAt = now();
      }
    }
    this.changed();
    return p;
  }

  /**
   * What deleting an agent (remove with `purge`) would take with it, for its confirmation: whether it can be
   * deleted at all, and what its worktree holds that is not saved elsewhere.
   */
  async removeInfo(taskId: string): Promise<{ canDelete: boolean; changes: number; commits: number }> {
    const t = this.task(taskId);
    const none = { changes: 0, commits: 0 };
    if (this.store.data.mainAgent?.taskId === taskId || t.researchAgent) return { canDelete: false, ...none };
    const own = this.ownWorktree(t);
    const pending = own ? await this.worktrees.pending(own).catch(() => none) : none;
    return { canDelete: !!own || this.ownSessions(t).length > 0, ...pending };
  }

  /** The agent's worktree, unless another agent works in it too. */
  private ownWorktree(t: Task): Task['worktree'] {
    return t.worktree && !this.store.data.tasks.some((o) => o.taskId !== t.taskId && o.worktree?.path === t.worktree!.path) ? t.worktree : undefined;
  }

  /** The agent's saved conversations that no other agent continues (an imported session may be in two). */
  private ownSessions(t: Task): SessionRecord[] {
    const d = this.store.data;
    // (Records of agents already removed stay behind; only agents still here count.)
    const live = new Set(d.tasks.map((x) => x.taskId));
    const others = new Set(d.sessions.filter((s) => s.taskId !== t.taskId && live.has(s.taskId) && s.nativeSessionId).map((s) => `${s.provider}:${s.nativeSessionId}`));
    const seen = new Set<string>();
    return d.sessions.filter((s) => {
      const key = `${s.provider}:${s.nativeSessionId}`;
      if (s.taskId !== t.taskId || !s.nativeSessionId || others.has(key) || seen.has(key) || !this.opts.adapters[s.provider]?.deleteSession) return false;
      seen.add(key);
      return true;
    });
  }

  /**
   * Stops the agent and takes it out of the workspace. Its worktree and its conversation in the CLI stay
   * (continue it with "Continue a session"), unless `purge`: then both are deleted, changes and all.
   */
  async remove(taskId: string, opts: { purge?: boolean } = {}): Promise<string> {
    const t = this.task(taskId);
    if (opts.purge && !(await this.removeInfo(taskId)).canDelete) throw new Error(`${t.alias} cannot be deleted, only removed.`);
    await this.stop(taskId);
    let note = t.worktree ? `Task removed; its worktree is kept at ${t.worktree.path}.` : 'Task removed.';
    const d = this.store.data;
    if (opts.purge) {
      const failed: string[] = [];
      for (const s of this.ownSessions(t))
        await this.opts.adapters[s.provider]!.deleteSession!(s.nativeSessionId, s.cwd, t.host).catch((e) => failed.push(`${providerName(s.provider)} session ${s.nativeSessionId}: ${(e instanceof Error ? e.message : String(e))}`));
      // The worktree and its branch go too, changes and all (the confirmation said how many).
      const own = this.ownWorktree(t);
      if (own) await this.worktrees.removeForce(own).catch((e) => failed.push(`worktree ${own.path}: ${e instanceof Error ? e.message : String(e)}`));
      d.sessions = d.sessions.filter((s) => s.taskId !== taskId);
      this.store.dropTranscript(taskId);
      note = `Task deleted with its saved conversation${own ? ' and its worktree' : ''}${failed.length ? `. Not deleted: ${failed.join('; ')}` : ''}.`;
    }
    d.tasks = d.tasks.filter((x) => x.taskId !== taskId);
    if (d.settings.overviewPinned?.includes(taskId)) d.settings.overviewPinned = d.settings.overviewPinned.filter((id) => id !== taskId);
    if (d.settings.overviewHidden?.includes(taskId)) d.settings.overviewHidden = d.settings.overviewHidden.filter((id) => id !== taskId);
    if (d.settings.overviewOrder?.includes(taskId)) d.settings.overviewOrder = d.settings.overviewOrder.filter((id) => id !== taskId);
    // Unlink from any research tree (clearing both taskId & session so researchSessions never resurrects it).
    for (const r of this.researchSummaries()) {
      if (r.projectId !== t.projectId || !r.taskIds.includes(taskId)) continue;
      const doc = this.researchGet(r.id);
      if (!doc) continue;
      let next = doc;
      if (next.leadTaskId === taskId) next = { ...next, leadTaskId: undefined, leadSession: undefined, updatedAt: now() };
      for (const n of next.nodes) {
        if (n.taskId === taskId) next = updateNode(next, n.id, { taskId: undefined, session: undefined, retiredAt: now() });
      }
      if (next !== doc) this.researchSave(r.id, next);
    }
    this.refreshSharedFolders();
    d.attention = d.attention.filter((a) => a.taskId !== taskId);
    d.memory = d.memory.filter((m) => !(m.scope === 'task' && m.scopeId === taskId));
    if (d.carried) delete d.carried[taskId];
    this.coordinatorSay(note);
    this.changed();
    return note;
  }

  // ---------------------------------------------------------------- sessions

  private currentSession(task: Task): SessionRecord | undefined {
    return this.store.data.sessions.find((s) => s.localId === task.sessionLocalId);
  }

  /**
   * Connects the task to its provider: resumes the recorded native session, or creates one.
   * Anything but a background connect is a use of the session: a warm one stops being quiet.
   */
  private connect(taskId: string, background = false): Promise<LiveSession> {
    const pending = this.connecting.get(taskId);
    if (pending) {
      if (background) return pending;
      // A background connect that fails says nothing; asked for by the user, try again out loud.
      const quiet = this.warming.has(taskId);
      return pending.then(
        (l) => this.claim(taskId, l),
        (error) => {
          // A foreground send already waited for this timeout. Leave retry to the user.
          if (!quiet || error instanceof SessionRecycledError || /timed out/i.test(String(error))) throw error;
          return this.connect(taskId);
        },
      );
    }
    const existing = this.live.get(taskId);
    if (existing && existing.session.isConnected?.() !== false) return Promise.resolve(background ? existing : this.claim(taskId, existing));
    if (existing) {
      this.live.delete(taskId);
      this.expireNative(taskId, existing.localId, 'The provider session disconnected.');
      void existing.session.close().catch((error) => this.log('closing disconnected session failed', taskId, error));
    }
    if (background) this.warming.add(taskId);
    const p = this.doConnect(taskId, background).finally(() => {
      this.connecting.delete(taskId);
      this.warming.delete(taskId);
      this.shown();
    });
    this.connecting.set(taskId, p);
    this.shown();
    return background ? p : p.then((l) => this.claim(taskId, l));
  }

  /** A session connected in the background is being used: from now on it is like any other. */
  private claim(taskId: string, live: LiveSession): LiveSession {
    if (!live.warm) return live;
    live.warm = undefined;
    if (live.resumeNote) this.appendSystem(taskId, live.resumeNote);
    live.resumeNote = undefined;
    return live;
  }

  /**
   * The user opened this agent's page: connect it now, in the background, so the first message
   * does not wait for the session to start. Opening is not using: the agent keeps its place, its
   * set-aside flag, unread mark, summary and status, and a failure stays quiet (sending surfaces it).
   * Only sessions there is something to resume; not the main agent (its chapters start their own
   * sessions). Remote agents warm only once their SSH host is reachable, and stay within a per-host
   * idle session cap (LRU eviction) so sshd's MaxSessions is never exhausted.
   */
  warm(taskId: string): void {
    const t = this.findTask(taskId);
    if (!t || t === this.store.data.mainAgent || this.live.has(taskId) || this.connecting.has(taskId)) return;
    if (t.awayRun || t.onDaemon) return;
    if (!this.opts.adapters[t.provider] || !this.currentSession(t)?.nativeSessionId) return;
    if (t.host) {
      this.pendingRemoteWarm.set(t.host, taskId);
      if (this.hostStatus.get(t.host)?.ssh !== 'ok') return;
      this.pendingRemoteWarm.delete(t.host);
      this.trimIdleRemoteSessions(t.host, taskId);
    }
    void this.connect(taskId, true).catch((error) => this.log('background connect failed', taskId, error));
  }

  /** Evicts least-recently-used idle remote sessions on `host` before opening a new one, staying safely under sshd MaxSessions. */
  private trimIdleRemoteSessions(host: string, keepTaskId?: string): void {
    const maxIdle = Math.max(1, this.opts.maxIdleRemotePerHost ?? 4);
    const idle: Array<{ taskId: string; live: LiveSession; task: Task }> = [];
    for (const [id, live] of this.live) {
      if (id === keepTaskId) continue;
      const t = this.findTask(id);
      if (!t || t.host !== host || t === this.store.data.mainAgent) continue;
      if (live.turnActive || this.connecting.has(id) || this.hasOpenNative(id)) continue;
      if (['running', 'starting'].includes(t.status) || t.retry) continue;
      idle.push({ taskId: id, live, task: t });
    }
    if (idle.length < maxIdle) return;
    idle.sort((a, b) => (a.live.lastUsed ?? 0) - (b.live.lastUsed ?? 0));
    const toEvict = idle.slice(0, idle.length - maxIdle + 1);
    for (const { taskId, live, task } of toEvict) {
      this.live.delete(taskId);
      void live.session.close().catch(() => {});
      if (task.status === 'idle') task.status = 'disconnected';
      this.log('evicted idle remote session for SSH budget', taskId, host);
    }
    if (toEvict.length) this.changed();
  }

  private async doConnect(taskId: string, background = false): Promise<LiveSession> {
    const task = this.task(taskId);
    // Still working on its host from before the app was closed: connected again once that turn is over.
    if (task.awayRun) throw new Error(`${task.alias} is still working on ${task.awayRun.host}; it connects again when that turn is over.`);
    if (task.host) this.trimIdleRemoteSessions(task.host, taskId);
    const adapter = this.opts.adapters[task.provider];
    if (!adapter) throw new Error(`Provider ${task.provider} is not available.`);
    const prev = this.currentSession(task);
    // What a background connect leaves as it found it, whatever start-up does.
    const before = background ? { status: task.status, summary: task.summary, lastError: task.lastError, updatedAt: task.updatedAt } : undefined;
    const resumeId = prev?.nativeSessionId || undefined;
    const allowedPrograms = resumeId ? this.sessionPrograms(task) : [];
    const allowedFolders = resumeId && task.allowFolders && this.sessionGrantApplies(task, task.allowFolders.session) ? task.allowFolders.folders : [];
    const approvedActions = resumeId ? this.sessionApprovedItems(task) : [];
    const record: SessionRecord = {
      localId: `s-${randomUUID().slice(0, 8)}`,
      taskId,
      provider: task.provider,
      nativeSessionId: resumeId ?? '',
      cwd: task.cwd,
      integrationMode: resumeId ? 'resumed' : 'managed',
      createdAt: now(),
    };
    this.store.data.sessions.push(record);
    task.sessionLocalId = record.localId;
    if (!before) {
      task.status = 'starting';
      task.lastError = undefined;
    }
    const isMain = task === this.store.data.mainAgent;
    const injected = this.memoryGiven(task);
    task.injectedMemoryIds = injected.map((m) => m.id);
    task.memorySeen = seenOf(injected);
    // Keep per-task pins strictly append-only at the conversation tail (never injected into
    // developerInstructions / systemPrompt) so adding, editing, unpinning, or reconnecting/resuming
    // a session never mutates token-0 prefix bytes or invalidates the model's KV / prompt cache.
    if (!isMain && task.pinsSeen === undefined) task.pinsSeen = {};
    this.changed();

    const skills = isMain ? undefined : await this.skillsFor(task);
    // Its project's researches are known before it starts, so it gets their tools: a host's are listed, then
    // their trees fetched (right after the app starts, none is in memory yet, and the agent would start without).
    if (!isMain) {
      await this.researchFiles.listed(task.projectId).catch(() => {});
      await Promise.all(this.researchFiles.ids(task.projectId).map((id) => withTimeout(this.researchFiles.ready(id), RESEARCH_FETCH_MS).catch(() => {})));
    }
    const inResearch = !isMain && this.researchSummaries().some((r) => r.projectId === task.projectId);
    // On a host: the research tools are an MCP server there, through the research runtime (on that machine, with
    // the app or without it). Without the runtime there (it could not start), they are served from here as before.
    const runtimeTools = hostRuntimeTools();
    const resolveHostResearch = async (host: string) => {
      let lastErr: unknown;
      for (const delay of [0, 500, 1500]) {
        if (delay) await new Promise((r) => setTimeout(r, delay));
        try {
          return await this.hostResearch(host);
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr;
    };
    const researchMcp = inResearch && task.host ? await resolveHostResearch(task.host).then((r) => ({ command: 'python3', args: [r.bridge], env: { AMW_TASK_ID: task.taskId, ...(runtimeTools ? { AMW_RUNTIME_TOOLS: runtimeTools } : {}) } }), (error) => (this.log('research tools served from the app', task.host, error), undefined)) : undefined;
    // A research's lead and aspect agents hand work out through the research (research_try: agents the page shows
    // and the user can talk to), so they go without the CLI's own hidden sub-agents.
    // (Known from how it was started, or, for a conversation attached later, from its place in the tree.)
    const manages = inResearch && (!!task.researchManager || this.researchSummaries().some((r) => r.projectId === task.projectId && ['lead', 'aspect'].includes(this.researchRole(r.id, task.taskId))));
    // Its place in a research and how it works there, with every connect (an attached conversation never had a brief).
    const place = isMain ? undefined : this.researchPlace(task);
    const doc = place ? this.researchGet(place.id) : null;
    // Files attached for an agent on a host wait in one folder there, which its CLI may read without asking.
    const uploads = task.host && !isMain ? await this.uploadsFolderOn(task.host) : undefined;
    const extraDirs = [...(place && doc?.policy?.extraDirs?.length ? doc.policy.extraDirs : []), ...(uploads ? [uploads] : [])];
    // Git worktrees point their `.git` file at the main repository's `.git` dir outside the worktree;
    // exposing that `.git` dir to the CLI's terminal sandbox (without auto-allowing direct file edits)
    // lets local git commands run natively inside Antigravity's sandbox without BypassSandbox prompts.
    const sandboxDirs =
      !isMain && task.worktree?.parentRepo
        ? [task.host ? `${task.worktree.parentRepo.replace(/\/+$/, '')}/.git` : join(task.worktree.parentRepo, '.git')]
        : [];
    const roleText = place && doc ? roleInstructions(doc, place.role, task.taskId, this.language(), this.researchNotes(place.id)) : undefined;
    const history: TranscriptItem[] = [];
    let replaying = true;
    const session = adapter.createSession(
      {
        cwd: task.cwd,
        taskId: task.taskId,
        host: task.host,
        title: task.title,
        resumeNativeSessionId: resumeId,
        // The main agent gets its role and the workspace tools; it never edits code itself.
        developerInstructions: isMain
          ? [MAIN_AGENT_PROMPT, instructionsFor(task, injected)].filter(Boolean).join('\n\n')
          : [roleText, instructionsFor(task, injected), this.phoneNoticesOn ? PHONE_NOTICE_NOTE : ''].filter(Boolean).join('\n\n') || undefined,
        mockScript: task.mockScript,
        model: task.model,
        effort: task.effort,
        permissionMode: isMain ? 'ask' : this.permissionModeOf(task),
        tools: isMain ? [...workspaceTools(this), ...coordinatorTools(this), ...monitorTools(this, { kind: 'main', taskId: task.taskId })] : undefined,
        // In a project with a research, any agent may read the tree; what it may change is decided per call (its place in it).
        // Every agent can keep an eye on a long job it started (monitors), here or on its host (served the same way).
        extraTools: [...(inResearch ? researchTools(this, { kind: 'agent', taskId: task.taskId }) : []), ...monitorTools(this, { kind: 'agent', taskId: task.taskId }), ...this.noticeTools(task.taskId)],
        ...(researchMcp ? { researchMcp } : {}),
        ...(manages ? { disallowedTools: ['Agent', 'Task'] } : {}),
        // A research's lead plans and hands work out; it edits files only when the user asked it to (research_hands_on).
        ...(place?.role === 'lead' && !task.handsOn ? { noEdits: true } : {}),
        // The tree, notes and views are changed through the research tools, never by editing the files; and a
        // research's agents never write the CLI's own memory (kept by folder, read by every session there):
        // what holds for the research goes in its memory (research_memory).
        // Folders its research works in besides its own (scratch space on another disk).
        // and the host's uploads folder (attached files).
        ...(extraDirs.length ? { additionalDirectories: extraDirs } : {}),
        ...(sandboxDirs.length ? { sandboxDirs } : {}),
        ...(allowedPrograms.length ? { allowPrograms: allowedPrograms } : {}),
        ...(allowedFolders.length ? { allowFolders: allowedFolders } : {}),
        ...(inResearch ? { denyEdit: ['**/.research/**', ...(task.researchAgent || manages || this.inAnyResearch(task.taskId) ? ['~/.claude/projects/**/memory/**', '~/.claude/**/CLAUDE.md', '~/.codex/**', '~/.gemini/**', '~/.config/opencode/**'] : [])] } : {}),
        skills,
        // As the interactive CLI has them (each use still asks first). The browser is the user's own
        // Chrome, on this Mac; the main agent only coordinates.
        chrome: !isMain && !task.host,
        artifacts: !isMain,
      },
      (event) => {
        if (replaying && event.type === 'transcriptItem' && event.history) {
          const copied = copiedItems(taskId, event);
          if (copied) {
            for (const c of copied) if (!history.some((h) => h.id === c.id)) history.push(c);
            return;
          }
          const prev = history.findIndex((h) => h.id === event.itemId);
          const images = this.historyImages(event.images, task.host);
          const item = mergeItem(prev === -1 ? undefined : history[prev], { id: event.itemId, taskId, role: event.role, text: event.text, ...(images ? { images } : {}), toolLabel: event.toolLabel, toolStatus: event.toolStatus, createdAt: now() }, event.tool);
          if (prev === -1) history.push(item);
          else history[prev] = item;
          return;
        }
        this.handleEvent(taskId, record.localId, event);
      },
    );
    const live: LiveSession = { localId: record.localId, session, turnActive: false, lastUsed: Date.now(), researchTools: inResearch, ...(before ? { warm: { status: before.status } } : {}), ...(place ? { role: this.placeKey(task, place) } : {}) };
    this.live.set(taskId, live);
    try {
      await session.start();
      if (this.live.get(taskId) !== live) throw new SessionRecycledError();
    } catch (error) {
      // Account changes and explicit stops can retire the session during startup.
      // A late completion must not deliver a pending message or replace cached history.
      if (live.retired || error instanceof SessionRecycledError) {
        if (task.sessionLocalId === record.localId && task.status === 'starting') {
          task.status = 'disconnected';
          this.changed();
        }
        throw new SessionRecycledError();
      }
      this.live.delete(taskId);
      if (before) {
        // Nothing the user asked for failed: no error, no attention; the agent is as it was.
        this.store.data.sessions = this.store.data.sessions.filter((s) => s !== record);
        task.sessionLocalId = prev?.localId;
        Object.assign(task, before);
        this.changed();
        throw error;
      }
      const message = (error as Error).message;
      task.lastError = message;
      if (this.connectionLost(task, message)) {
        // The host is out of reach for now: tried again by itself, no error to dismiss.
        this.scheduleReconnect(task, false);
        this.changed();
        throw error;
      }
      task.status = 'failed';
      task.unread = true;
      task.summary = `Could not ${resumeId ? 'resume' : 'start'} the ${providerName(task.provider)} session: ${clip(message, 140)}`;
      if (!this.trouble(task, 'failed', message)) this.addAttention({ taskId, kind: 'error', headline: task.summary, details: message });
      this.changed();
      throw error;
    } finally {
      replaying = false;
    }
    if (resumeId && record.nativeSessionId === resumeId && record.integrationMode === 'resumed') {
      if (allowedPrograms.length) task.allowPrograms = { session: record.localId, programs: allowedPrograms };
      if (allowedFolders.length) task.allowFolders = { session: record.localId, folders: allowedFolders };
      if (approvedActions.length) task.approvedActions = { session: record.localId, items: approvedActions };
    }
    const note = history.length ? `Resumed native ${task.provider} session ${record.nativeSessionId} (${history.length} items restored).` : resumeId ? `Resumed native ${task.provider} session ${resumeId}.` : undefined;
    // The native session is authoritative for history; replace the display cache with it.
    if (history.length) {
      this.store.setTranscript(taskId, [...history, ...(note && !before ? [{ id: `sys-${randomUUID()}`, taskId, role: 'system' as const, text: note, createdAt: now() }] : [])]);
      for (const cb of this.transcriptListeners) cb(taskId, null);
    } else if (note && !before) {
      this.appendSystem(taskId, note);
    }
    if (before) {
      // Only "Not connected" is no longer true; a failure, a report or a question stays as it was.
      live.resumeNote = note;
      task.updatedAt = before.updatedAt;
      if (task.status === 'disconnected') task.status = 'idle';
      if (task.host) this.scheduleWatchSync(task.host);
      this.changed();
      return live;
    }
    // Connected by the user's hand: no longer waiting to be reconnected.
    this.dropReconnect(taskId);
    this.resolveConnectionErrors(taskId);
    if (task.status === 'starting') task.status = 'idle';
    task.summary = resumeId ? 'Session resumed with its previous conversation.' : task.summary;
    if (task.host) this.scheduleWatchSync(task.host);
    this.changed();
    return live;
  }

  async resume(taskId: string): Promise<void> {
    await this.connect(taskId);
  }

  /**
   * Picks up what was said elsewhere meanwhile (a session the user went on with in the terminal or
   * another Claude Code / Codex app): the live session, which knows nothing of it, is closed quietly and the native session
   * resumed again in the background, which replays its history into the view. Like opening the page,
   * it changes nothing else about the agent. Not while it is working or waiting on the user.
   */
  async sync(taskId: string): Promise<void> {
    const t = this.task(taskId);
    if (t === this.store.data.mainAgent) throw new Error('The main agent has no session to sync.');
    if (!this.currentSession(t)?.nativeSessionId) throw new Error('This agent has no session to sync yet.');
    const l = this.live.get(taskId);
    if (this.connecting.has(taskId)) throw new Error('Still connecting; try again in a moment.');
    if (l && (l.turnActive || this.hasOpenNative(taskId))) throw new Error('Busy: sync when it has finished and nothing waits on you.');
    if (l) {
      this.live.delete(taskId);
      await l.session.close().catch(() => {});
    }
    await this.connect(taskId, true);
  }

  async stop(taskId: string): Promise<void> {
    if (this.findTask(taskId)?.awayRun) return this.finishAway(taskId, 'interrupted');
    const daemonTimer = this.daemonTimers.get(taskId);
    if (daemonTimer) {
      clearTimeout(daemonTimer);
      this.daemonTimers.delete(taskId);
    }
    for (const [host, warmId] of this.pendingRemoteWarm) if (warmId === taskId) this.pendingRemoteWarm.delete(host);
    this.cancelRetry(taskId);
    this.dropReconnect(taskId);
    const l = this.live.get(taskId);
    if (!l) return;
    l.retired = true;
    this.live.delete(taskId);
    await l.session.close().catch(() => {});
    const t = this.findTask(taskId);
    if (t) {
      t.status = 'disconnected';
      t.summary = 'Stopped. Resume to continue the same native session.';
      this.expireNative(taskId, l.localId, 'Session stopped before this was answered.');
      this.changed();
    }
  }

  async interrupt(taskId: string): Promise<void> {
    const target = this.findTask(taskId);
    const place = target && this.researchPlace(target);
    if (place?.role === 'lead') {
      const doc = this.researchGet(place.id);
      if (doc?.plan?.state === 'active') {
        this.researchSave(place.id, { ...doc, plan: { ...doc.plan, state: 'paused', changed: Date.now(), revision: randomUUID() } });
      }
    }
    if (this.findTask(taskId)?.awayRun) return this.finishAway(taskId, 'interrupted');
    const l = this.live.get(taskId);
    if (!l) throw new Error('This task is not connected.');
    if (this.cancelRetry(taskId)) {
      // Nothing runs between tries; stopping means not trying again.
      const task = this.task(taskId);
      task.status = 'idle';
      task.summary = 'Interrupted. Waiting for your next instruction.';
      this.appendSystem(taskId, 'Automatic retry cancelled.');
      this.changed();
      return;
    }
    await l.session.interrupt();
  }

  /** Per-task cooldown for automatic credential recovery so broken accounts never loop. */
  private authRecoverAt = new Map<string, number>();

  /** All workspace tasks (including the main agent when present) matching `(provider, host)`. */
  private tasksForAccount(provider: AgentProvider, host?: string): Task[] {
    const all = [...this.store.data.tasks, ...(this.store.data.mainAgent ? [this.store.data.mainAgent] : [])];
    return all.filter((t) => t.provider === provider && (t.host ?? undefined) === (host ?? undefined));
  }

  /** Clears cached account quota limits for `(provider, host)` after an account switch or sign-out. */
  private clearAccountLimits(provider: AgentProvider, host?: string): void {
    const key = accountKey({ provider, host });
    if (this.store.data.limits && key in this.store.data.limits) {
      delete this.store.data.limits[key];
      this.store.save();
    }
  }

  /** Recycles idle live sessions for `(provider, host)` so subprocesses reload fresh credentials from disk. */
  private async recycleAccountSessions(provider: AgentProvider, host?: string, opts?: { includeTaskId?: string }): Promise<number> {
    let recycled = 0;
    for (const t of this.tasksForAccount(provider, host)) {
      const live = this.live.get(t.taskId);
      if (!live) continue;
      if (live.turnActive && t.taskId !== opts?.includeTaskId) continue;
      live.retired = true;
      this.live.delete(t.taskId);
      await live.session.close().catch(() => {});
      if (t.status === 'idle' && !this.isPlannedActiveTeam(t)) t.status = 'disconnected';
      recycled++;
    }
    if (provider === 'codex' && host) {
      await (this.opts.restartCodexDaemon ?? restartRemoteCodexDaemon)(host).catch(() => {});
    }
    return recycled;
  }

  /**
   * Called after signing in, switching accounts, or signing out on `(provider, host)`:
   * clears stale quota limits, refreshes capabilities, recycles stale subprocesses (and the remote
   * Codex daemon), and automatically resumes recently failed quota/auth turns when signed in.
   */
  async onAccountChanged(
    provider: CodingProvider,
    host?: string,
    opts: { resumeRecentFailed?: boolean; signedOut?: boolean } = {},
  ): Promise<{ recycled: number; resumed: number }> {
    const matching = this.tasksForAccount(provider, host);
    for (const t of matching) this.authRecoverAt.delete(t.taskId);
    this.clearAccountLimits(provider, host);
    const recycled = await this.recycleAccountSessions(provider, host);
    if (host) await this.checkHost(host, { quiet: true }).catch(() => {});
    else await this.refreshCapabilities({ localOnly: true }).catch(() => {});

    const cap = host
      ? this.hostStatus.get(host)?.capabilities.find((c) => c.provider === provider)
      : this.capabilities.find((c) => c.provider === provider);
    const signedIn = !opts.signedOut && !!cap?.available && cap.auth?.loggedIn !== false;
    let resumed = 0;
    if (signedIn && opts.resumeRecentFailed !== false) {
      const cutoff = Date.now() - 2 * 3600_000;
      for (const t of matching) {
        if (t === this.store.data.mainAgent || t.setAside || t.awayRun) continue;
        const recent = Date.parse(t.updatedAt) >= cutoff;
        const err = t.lastError ?? '';
        const authOrQuota = planLimited(err) || authInvalidated(err);
        if (t.status !== 'failed' || !recent || !authOrQuota) continue;
        try {
          this.cancelRetry(t.taskId);
          const live = await this.connect(t.taskId);
          if (live.turnActive) continue;
          for (const a of this.store.data.attention) {
            if (a.taskId === t.taskId && a.state === 'open' && a.kind === 'error') {
              this.closeAttention(a, 'resolved', 'Account switched; resuming.');
            }
          }
          t.lastError = undefined;
          t.summary = 'Continuing with the new account…';
          t.updatedAt = now();
          this.appendSystem(t.taskId, 'Account switched — reconnected with fresh credentials and continuing.');
          await live.session.send(ACCOUNT_SWITCH_PROMPT);
          resumed++;
        } catch (error) {
          this.log('auto-resume after account switch failed', t.taskId, error);
        }
      }
    }
    this.changed();
    return { recycled, resumed };
  }

  /**
   * Runs a failed turn again (the Retry button). The agent carries on from its own
   * history, so the instruction is not sent twice, and gets fresh automatic retries.
   */
  async retry(taskId: string): Promise<void> {
    const task = this.task(taskId);
    this.cancelRetry(taskId);
    // If the prior failure was auth-invalidated or quota-limited, recycle stale subprocesses / daemon
    // first so a newly switched account on disk is picked up immediately.
    if (authInvalidated(task.lastError ?? '') || planLimited(task.lastError ?? '')) {
      this.clearAccountLimits(task.provider, task.host);
      await this.recycleAccountSessions(task.provider, task.host, { includeTaskId: taskId });
    }
    const live = await this.connect(taskId);
    if (live.turnActive) return;
    for (const a of this.store.data.attention) if (a.taskId === taskId && a.state === 'open' && a.retryable) this.closeAttention(a, 'resolved', 'Retried.');
    task.lastError = undefined;
    task.summary = 'Retrying the failed turn…';
    this.appendSystem(taskId, 'Retrying the failed turn.');
    await live.session.send(CONTINUE_PROMPT);
    this.changed();
  }

  /**
   * Native sessions an agent in the workspace works on, so "Continue a session" does not offer
   * them twice. Only agents still here: a removed agent's session can be brought back.
   */
  private attachedSessionIds(): Set<string> {
    const here = new Set([...this.store.data.tasks.map((t) => t.taskId), ...(this.store.data.mainAgent ? [this.store.data.mainAgent.taskId] : [])]);
    return new Set(this.store.data.sessions.filter((s) => here.has(s.taskId) && s.nativeSessionId).map((s) => s.nativeSessionId));
  }

  async discoverSessions(projectId: string, provider: CodingProvider): Promise<NativeSessionInfo[]> {
    const adapter = this.opts.adapters[provider];
    if (!adapter) throw new Error(`Provider ${provider} is not available.`);
    const project = this.project(projectId);
    if (project.host && !adapter.remote) return [];
    const known = this.attachedSessionIds();
    const found = await adapter.discoverSessions({ cwd: project.rootPath, host: project.host });
    return found.filter((s) => !known.has(s.nativeSessionId));
  }

  /**
   * Recent Claude Code and Codex sessions saved on an SSH host (including those the
   * Claude and ChatGPT desktop apps created there through their SSH connections).
   */
  /**
   * The folders inside `dir` on this computer or on `host` (for typing a path with completion). `~` is the
   * home folder there. Returns the folder as resolved and its subfolders' names (dot-folders included;
   * the caller decides). A path that is not a folder gives no names.
   */
  /** Each agent folder's file list, kept briefly: an @-mention searches it on every keystroke. */
  private fileLists = new Map<string, { at: number; files: Promise<string[]> }>();

  /**
   * Files in an agent's folder (on its host) matching what is typed after @ in its message box. In a
   * git repository the files git knows (tracked and untracked, not ignored), otherwise a walk that
   * skips dependency and build folders; at most 50,000.
   */
  async searchFiles(taskId: string, query: string): Promise<FileMatch[]> {
    const task = this.previewTarget(taskId);
    const browse = browsePath(query);
    // The main agent has no folder of its own to search; it can still be given a file by its full path (~/ or /) to pass on.
    if (task === this.store.data.mainAgent) return browse && !browse.parent.startsWith('..') ? this.browseFiles(homedir(), undefined, browse.parent, browse.prefix) : [];
    if (browse) return this.browseFiles(task.cwd, task.host, browse.parent, browse.prefix);
    const key = `${task.host ?? ''}|${task.cwd}`;
    let entry = this.fileLists.get(key);
    if (!entry || Date.now() - entry.at > 15_000) {
      entry = { at: Date.now(), files: this.listFiles(task.cwd, task.host) };
      this.fileLists.set(key, entry);
      entry.files.catch(() => this.fileLists.delete(key));
    }
    // ./ is the agent's own folder, written explicitly: the same list, the paths kept as typed.
    if (query.startsWith('./')) return matchFiles(await entry.files, query.slice(2)).map((m) => ({ ...m, path: `./${m.path}` }));
    return matchFiles(await entry.files, query);
  }

  /** Each @agent in a message, as `@<its session file> (<name>'s conversation)`; left as written when it cannot be pointed to. */
  private async expandAgentMentions(task: Task, text: string): Promise<string> {
    if (!text.includes('@')) return text;
    const tasks = this.store.data.tasks;
    const parts = splitMentions(text, (ref) => !!findAgentIn(tasks, ref));
    if (!parts.some((p) => p.agent)) return text;
    const out: string[] = [];
    for (const p of parts) {
      const other = p.agent ? findAgentIn(tasks, p.agent) : undefined;
      const ref = other && other !== task ? await this.agentReference(task.taskId, other.taskId).catch(() => undefined) : undefined;
      out.push(ref ? `${mentionText(ref).trimEnd()} (${other!.name}'s conversation)` : p.text);
    }
    return out.join('');
  }

  /**
   * Another agent dropped on an agent's message box: the file its CLI keeps its conversation in,
   * as an @-mention, for this agent to read itself (nothing is copied or summarised). Both must be on
   * the same machine, since the path is read where the agent runs.
   */
  async agentReference(taskId: string, otherTaskId: string): Promise<FileMatch & { name: string }> {
    const task = this.task(taskId);
    const other = this.task(otherTaskId);
    if (other === task) throw new Error('That is this agent itself.');
    const where = (t: Task) => (t.host ? t.host : 'this computer');
    if ((other.host ?? '') !== (task.host ?? '')) throw new Error(`${other.alias} runs on ${where(other)} and ${task.alias} on ${where(task)}; its conversation can only be read on the same machine.`);
    const nativeSessionId = this.currentSession(other)?.nativeSessionId;
    if (!nativeSessionId) throw new Error(`${other.alias} has no saved conversation yet.`);
    const adapter = this.opts.adapters[other.provider];
    const file = adapter?.sessionFile ? await adapter.sessionFile(nativeSessionId, other.host) : undefined;
    if (!file) throw new Error(`${other.alias}'s conversation is not kept in a file that can be pointed to.`);
    const home = homedir();
    const path = !other.host && (file === home || file.startsWith(home + sep)) ? `~${file.slice(home.length)}`.split(sep).join('/') : file;
    return { path, dir: false, name: agentRefName(this.store.data.tasks, other) };
  }

  /** A folder of an agent's own (its folder, or one inside it) that files may be put in or taken from; its full path. */
  private ownFolderPath(t: Task, target: string): string {
    const p = t.host ? posix : nodePath;
    const abs = p.resolve(t.cwd, target);
    const roots = this.previewRoots(t);
    checkContained(abs, roots, p, { home: t.host ? remoteHome(t.host) : homedir() });
    if (!roots.some((r) => isInside(abs, r, p))) throw new Error('Files are put in and taken from the agent’s own folder.');
    return abs;
  }

  /** The names among `names` already in a folder of the agent's (to ask whether to replace them). */
  async existingNames(taskId: string, dir: string, names: string[]): Promise<string[]> {
    const t = this.previewTarget(taskId);
    if (t.host) this.requireHost(t.host);
    return existingNames(this.ownFolderPath(t, dir), names, t.host);
  }

  /** A file the user put in a folder of the agent's project (file tree): copied there; its path there. */
  async uploadToFolder(taskId: string, dir: string, file: { name: string; path?: string; bytes?: Uint8Array }, replace: boolean): Promise<string> {
    const t = this.previewTarget(taskId);
    if (t.host) this.requireHost(t.host);
    return uploadToFolder(this.ownFolderPath(t, dir), file, { replace, host: t.host });
  }

  /** A file or folder of the agent's moved into another of its folders, or renamed (the file tree); its new path. */
  async moveEntry(taskId: string, from: string, toDir: string, name: string, onConflict: OnConflict): Promise<string> {
    const t = this.previewTarget(taskId);
    if (t.host) this.requireHost(t.host);
    const src = this.ownFolderPath(t, from);
    if (this.previewRoots(t).includes(src)) throw new Error('The agent’s own folder stays where it is.');
    return moveEntry(src, this.ownFolderPath(t, toDir), name, onConflict, t.host);
  }

  /**
   * A file or folder of the agent's deleted from the file tree: on this computer into the system's Trash; on a
   * host into a trash folder there, returned so Undo can put it back.
   */
  async deleteEntry(taskId: string, path: string): Promise<{ trashed?: string }> {
    const t = this.previewTarget(taskId);
    if (t.host) this.requireHost(t.host);
    const abs = this.ownFolderPath(t, path);
    if (this.previewRoots(t).includes(abs)) throw new Error('The agent’s own folder stays where it is.');
    if (t.host) return { trashed: await trashOnHost(t.host, abs) };
    if (!this.opts.trashItem) throw new Error('Files cannot be moved to the Trash here.');
    if (!existsSync(abs)) throw new Error('That file is not there any more.');
    await this.opts.trashItem(abs);
    return {};
  }

  /** Undo of a deletion on a host: what went to its trash folder, back where it was. */
  async restoreEntry(taskId: string, trashed: string, path: string): Promise<void> {
    const t = this.previewTarget(taskId);
    if (!t.host) throw new Error('Files deleted on this computer are in the Trash.');
    this.requireHost(t.host);
    await restoreOnHost(t.host, trashed, this.ownFolderPath(t, path));
  }

  /** A new folder in one of the agent's (the file tree); its path. */
  async makeFolder(taskId: string, dir: string, name: string): Promise<string> {
    const t = this.previewTarget(taskId);
    if (t.host) this.requireHost(t.host);
    return makeFolder(this.ownFolderPath(t, dir), name, t.host);
  }

  /**
   * A file or folder of an agent on an SSH host, saved to `dest` on this computer (a folder as a .zip).
   * Streamed: large files are fine.
   */
  async downloadFromHost(taskId: string, path: string, dir: boolean, dest: string): Promise<void> {
    const t = this.previewTarget(taskId);
    if (!t.host) throw new Error('Files of agents on this computer are already here.');
    this.requireHost(t.host);
    const abs = this.ownFolderPath(t, path);
    const command = `sh -c ${shq(downloadCommand(abs, dir))}`;
    const { createWriteStream } = await import('node:fs');
    const { rm } = await import('node:fs/promises');
    const part = `${dest}.part`;
    await new Promise<void>((resolveDone, reject) => {
      const proc = sshSpawn(t.host!, command);
      const out = createWriteStream(part);
      let stderr = '';
      proc.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
      proc.stdout.pipe(out);
      proc.on('error', reject);
      proc.on('close', (code) => {
        out.end(() => (code === 0 ? resolveDone() : reject(new Error(sshError(t.host!, stderr) || `Could not download ${posix.basename(abs)}.`))));
      });
    }).catch(async (e) => {
      await rm(part, { force: true });
      throw e;
    });
    await (await import('node:fs/promises')).rename(part, dest);
  }

  /** The uploads folder on each host (chat-uploads), once known. */
  private uploadsFolders = new Map<string, string>();

  private async uploadsFolderOn(host: string): Promise<string | undefined> {
    const known = this.uploadsFolders.get(host);
    if (known) return known;
    const dir = await uploadsFolder(host);
    if (dir) this.uploadsFolders.set(host, dir);
    return dir;
  }

  /** A file attached to a message for an agent on an SSH host: copied there (chat-uploads); its path there. */
  async uploadFile(taskId: string, file: { name: string; path?: string; bytes?: Uint8Array }): Promise<string> {
    const { host } = this.task(taskId);
    if (!host) throw new Error('Files are uploaded only for agents on SSH hosts.');
    this.requireHost(host);
    return uploadChatDocument(host, file);
  }

  /** An uploaded file taken off a message before it was sent: removed from the host's uploads folder. */
  async removeUpload(taskId: string, path: string): Promise<void> {
    const { host } = this.task(taskId);
    if (!host) return;
    this.requireHost(host);
    await removeChatDocument(host, path);
  }

  /**
   * Files dropped on an agent's message box, as @-mentions: relative to the agent's folder when
   * inside it, else from ~ or /, a folder ending in /. The agent reads them where it is, so an agent
   * on an SSH host (the files are on this computer) refuses. The main agent gets full paths, to pass on.
   */
  droppedFiles(taskId: string, paths: string[]): FileMatch[] {
    const task = this.task(taskId);
    const main = task === this.store.data.mainAgent;
    if (task.host) throw new Error(`These files are on this computer; ${task.alias} runs on ${task.host} and cannot read them. Copy them there, or mention a file on ${task.host} with @.`);
    const home = homedir();
    return paths.map((p) => {
      const abs = resolve(p);
      let dir = false;
      try {
        dir = statSync(abs).isDirectory();
      } catch {
        /* gone already: mentioned as a file */
      }
      const inside = main ? undefined : abs === task.cwd ? '.' : abs.startsWith(task.cwd + sep) ? abs.slice(task.cwd.length + 1) : undefined;
      const shown = inside ?? (abs === home || abs.startsWith(home + sep) ? `~${abs.slice(home.length)}` : abs);
      const path = shown.split(sep).join('/');
      return { path: dir && !path.endsWith('/') ? `${path}/` : path, dir };
    });
  }

  /**
   * A folder outside the agent's own, browsed one level at a time from what is typed after @
   * (../, /, ~/): its entries starting with `prefix`, folders first, written as typed (../lib/a.ts).
   * Hidden entries only when the prefix starts with a dot.
   */
  private async browseFiles(cwd: string, host: string | undefined, parent: string, prefix: string): Promise<FileMatch[]> {
    let entries: Array<{ name: string; dir: boolean }> = [];
    if (host) {
      this.requireHost(host);
      const script = `cd -- ${shq(cwd)} 2>/dev/null; d=${shq(parent)}; case "$d" in "~"|"~/"*) d="$HOME\${d#?}";; esac; cd -- "$d" 2>/dev/null || exit 3; ls -1Ap | head -2000`;
      const r = await sshRun(host, `sh -c ${shq(script)}`, 15_000);
      if (r.code === 3) return [];
      if (r.code !== 0) throw new Error(sshError(host, r.stderr));
      entries = r.stdout.split('\n').filter(Boolean).map((l) => ({ name: l.replace(/\/$/, ''), dir: l.endsWith('/') }));
    } else {
      const abs = parent.startsWith('~/') ? join(homedir(), parent.slice(2)) : resolve(cwd, parent);
      try {
        entries = readdirSync(abs, { withFileTypes: true }).map((e) => ({
          name: e.name,
          dir: e.isDirectory() || (e.isSymbolicLink() && (() => { try { return statSync(join(abs, e.name)).isDirectory(); } catch { return false; } })()),
        }));
      } catch {
        return [];
      }
    }
    const want = prefix.toLowerCase();
    return entries
      .filter((e) => e.name.toLowerCase().startsWith(want) && (want.startsWith('.') || !e.name.startsWith('.')))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      .slice(0, 50)
      .map((e) => ({ path: `${parent}${e.name}${e.dir ? '/' : ''}`, dir: e.dir }));
  }

  private async listFiles(cwd: string, host?: string): Promise<string[]> {
    const MAX = 50_000;
    const SKIP = ['node_modules', '.git', 'dist', 'build', 'out', '.next', '.venv', 'venv', '__pycache__', 'target', '.cache'];
    if (host) {
      this.requireHost(host);
      const prune = SKIP.map((d) => `-name ${shq(d)}`).join(' -o ');
      const script = `cd -- ${shq(cwd)} || exit 3; if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then git ls-files -co --exclude-standard | head -${MAX}; else find . \\( ${prune} \\) -prune -o -type f -print 2>/dev/null | sed 's|^\\./||' | head -${MAX}; fi`;
      const r = await sshRun(host, `sh -c ${shq(script)}`, 20_000);
      if (r.code === 3) return [];
      if (r.code !== 0 && !r.stdout) throw new Error(sshError(host, r.stderr));
      return r.stdout.split('\n').filter(Boolean);
    }
    const git = await run('git', ['ls-files', '-co', '--exclude-standard'], { cwd, timeoutMs: 15_000 });
    if (git.code === 0) return git.stdout.split('\n').filter(Boolean).slice(0, MAX);
    const out: string[] = [];
    const walk = (dir: string, rel: string) => {
      if (out.length >= MAX) return;
      let entries: import('node:fs').Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= MAX) return;
        if (e.isDirectory()) {
          if (!SKIP.includes(e.name)) walk(join(dir, e.name), `${rel}${e.name}/`);
        } else if (e.isFile()) out.push(`${rel}${e.name}`);
      }
    };
    walk(cwd, '');
    return out;
  }

  async listDirs(dir: string, host?: string): Promise<{ dir: string; names: string[]; exists: boolean }> {
    if (!host) {
      const home = homedir();
      const abs = resolve(dir === '~' || dir.startsWith('~/') ? home + dir.slice(1) : dir);
      try {
        if (!existsSync(abs) || !statSync(abs).isDirectory()) return { dir: abs, names: [], exists: false };
        const names = readdirSync(abs, { withFileTypes: true })
          .filter((e) => e.isDirectory() || (e.isSymbolicLink() && (() => { try { return statSync(join(abs, e.name)).isDirectory(); } catch { return false; } })()))
          .map((e) => e.name)
          .sort((a, b) => a.localeCompare(b));
        return { dir: abs, names: names.slice(0, 500), exists: true };
      } catch {
        return { dir: abs, names: [], exists: false };
      }
    }
    this.requireHost(host);
    // On the machine: expand ~, list the subfolders (names ending in /), first line the folder as resolved.
    const script = `d=${shq(dir)}; case "$d" in "~"|"~/"*) d="$HOME\${d#?}";; esac; cd -- "$d" 2>/dev/null || exit 3; pwd; ls -1Ap | grep '/$' | head -500`;
    const r = await sshRun(host, `sh -c ${shq(script)}`, 15_000);
    if (r.code === 3) return { dir, names: [], exists: false };
    if (r.code !== 0) throw new Error(sshError(host, r.stderr));
    const [resolved, ...rest] = r.stdout.split('\n');
    return { dir: resolved.trim() || dir, names: rest.map((l) => l.replace(/\/$/, '')).filter(Boolean), exists: true };
  }

  /**
   * A project's folders a research can be kept in (one level down): which are repositories, which have one
   * already. For choosing where a new research goes; one round trip on a host.
   */
  async researchFolders(projectId: string): Promise<Array<{ name: string; git: boolean; research: boolean }>> {
    const p = this.project(projectId);
    if (!p.host) {
      const own = existsSync(join(p.rootPath, '.research', 'research.json')) ? [{ name: '', git: existsSync(join(p.rootPath, '.git')), research: true }] : [];
      try {
        return own.concat(readdirSync(p.rootPath, { withFileTypes: true })
          .filter((e) => !e.name.startsWith('.') && isResearchDir(e.name) && (e.isDirectory() || (e.isSymbolicLink() && (() => { try { return statSync(join(p.rootPath, e.name)).isDirectory(); } catch { return false; } })())))
          .map((e) => ({ name: e.name, git: existsSync(join(p.rootPath, e.name, '.git')), research: existsSync(join(p.rootPath, e.name, '.research', 'research.json')) }))
          .sort((a, b) => a.name.localeCompare(b.name))
          .slice(0, 500));
      } catch {
        return own;
      }
    }
    this.requireHost(p.host);
    const script = `cd ${shq(p.rootPath)} 2>/dev/null || exit 0; [ -f .research/research.json ] && { g=0; [ -e .git ] && g=1; printf '%s\\t1\\t.\\n' "$g"; }; for d in */; do d="\${d%/}"; [ -d "$d" ] || continue; g=0; r=0; [ -e "$d/.git" ] && g=1; [ -f "$d/.research/research.json" ] && r=1; printf '%s\\t%s\\t%s\\n' "$g" "$r" "$d"; done | head -500`;
    const r = await sshRun(p.host, `sh -c ${shq(script)}`, 20_000);
    if (r.code !== 0) throw new Error(sshError(p.host, r.stderr));
    return r.stdout
      .split('\n')
      .map((l) => l.split('\t'))
      .filter((x) => x.length === 3 && (x[2] === '.' || isResearchDir(x[2])))
      .map(([g, rs, name]) => ({ name: name === '.' ? '' : name, git: g === '1', research: rs === '1' }));
  }

  /**
   * A research already in a project's files (made elsewhere: another computer, another app, an earlier version):
   * the project looked at again, the research opened, its agents taken up again from its files.
   */
  async researchImport(projectId: string, dir?: string): Promise<{ researchId: string }> {
    const d = dir?.trim().replace(/^\.\/+|\/+$/g, '') || undefined;
    if (d && !isResearchDir(d)) throw new Error(`Not a folder a research can be in: ${d}`);
    this.researchFiles.forget(projectId);
    await this.researchFiles.listed(projectId);
    const id = researchId(projectId, d);
    if (!this.researchFiles.ids(projectId).includes(id)) throw new Error(d ? `${d} has no research.` : 'The project’s folder has no research.');
    await this.researchLoad(id);
    this.changed();
    return { researchId: id };
  }

  async discoverHostSessions(host: string): Promise<NativeSessionInfo[]> {
    this.requireHost(host);
    // Tests: the fixture's sessions on this host (see discoverAllSessions).
    if (process.env.AMW_DISCOVER_FIXTURE) return (JSON.parse(readFileSync(process.env.AMW_DISCOVER_FIXTURE, 'utf8')) as NativeSessionInfo[]).filter((s) => s.host === host);
    const known = this.attachedSessionIds();
    const caps = this.hostStatus.get(host)?.capabilities;
    const adapters = Object.values(this.opts.adapters).filter((a): a is ProviderAdapter => !!a?.remote && caps?.find((c) => c.provider === a.provider)?.available !== false);
    const results = await Promise.allSettled(adapters.map((a) => a.discoverSessions({ limit: 60, host })));
    if (results.length && results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason;
    const lists = results.map((r) => (r.status === 'fulfilled' ? r.value : []));
    return lists
      .flat()
      .filter((s) => s.cwd && !known.has(s.nativeSessionId))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }

  /**
   * Recent Claude Code and Codex sessions from every folder on this machine,
   * newest first, minus ones already imported and the app's own scratch dirs.
   */
  async discoverAllSessions(): Promise<NativeSessionInfo[]> {
    // Tests read a fixture (a JSON list) instead of this computer's real Claude Code / Codex sessions.
    if (process.env.AMW_DISCOVER_FIXTURE) return (JSON.parse(readFileSync(process.env.AMW_DISCOVER_FIXTURE, 'utf8')) as NativeSessionInfo[]).filter((s) => !s.host);
    const known = this.attachedSessionIds();
    const own = [this.opts.dataDir, ...(this.opts.hiddenSessionDirs ?? []), tmpdir(), '/var/folders', '/private/var/folders', '/private/tmp', '/tmp'].map((p) => resolve(p));
    const lists = await Promise.all(
      CODING_PROVIDERS.map(async (p) => {
        const adapter = this.opts.adapters[p];
        if (!adapter || !this.capabilities.find((c) => c.provider === p)?.available) return [];
        try {
          return await adapter.discoverSessions({ limit: 60 });
        } catch (error) {
          this.log('discover failed', p, error);
          return [];
        }
      }),
    );
    return lists
      .flat()
      .filter((s) => s.cwd && !known.has(s.nativeSessionId) && !own.some((dir) => resolve(s.cwd).startsWith(dir)))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }

  /** Adopts a provider session created outside the app (historical resume, not live attach). */
  async importSession(args: { projectId?: string; provider: CodingProvider; nativeSessionId: string; cwd: string; host?: string; title: string }): Promise<Task> {
    if (args.host) this.requireOnHost(args.provider, args.host);
    if (args.projectId) args = { ...args, host: this.project(args.projectId).host };
    else if (args.host) {
      const inside = this.store.data.projects.find((p) => p.host === args.host && (args.cwd === p.rootPath || args.cwd.startsWith(p.rootPath + '/')));
      args = { ...args, projectId: (inside ?? (await this.addProject(args.cwd, undefined, args.host))).projectId };
    } else {
      // From the machine-wide list: the session's folder becomes (or joins) a project.
      if (!existsSync(args.cwd)) throw new Error(`The session's folder no longer exists: ${args.cwd}`);
      const inside = this.store.data.projects.find((p) => !p.host && (args.cwd === p.rootPath || args.cwd.startsWith(p.rootPath + sep)));
      args = { ...args, projectId: (inside ?? (await this.addProject(args.cwd))).projectId };
    }
    const ids = this.newTaskIds();
    const title = clip(args.title, 120);
    const task = this.addTask(ids, {
      projectId: args.projectId!,
      provider: args.provider,
      host: args.host,
      cwd: args.cwd,
      name: ids.alias,
      title,
      status: 'disconnected',
      summary: 'Imported with its full history. Send a message to continue.',
      session: { nativeSessionId: args.nativeSessionId, integrationMode: 'resumed' },
      keepsOriginalFolder: true,
      // A keyword guess (or the project's name) now; the model refines it once it can read the conversation.
      label: { title, instruction: '', refine: false },
    });
    this.changed();
    void this.previewHistory(task, args.provider, args.nativeSessionId).then((items) => {
      const said = (items ?? [])
        .filter((i) => i.role === 'user' && i.text.trim())
        .slice(0, 4)
        .map((i) => i.text.replace(/\s+/g, ' ').slice(0, 300));
      void this.refineLabel(task, [task.title, ...said].join('\n'));
    });
    return task;
  }

  // ---------------------------------------------------------------- forking

  /** The task's saved conversation, if its provider can fork it here (onto another CLI: if it can read it back). */
  private forkSource(taskId: string, onto?: AgentProvider) {
    const task = this.task(taskId);
    if (task === this.store.data.mainAgent) throw new Error('The main agent cannot be forked.');
    const adapter = this.opts.adapters[task.provider];
    const elsewhere = !!onto && onto !== task.provider;
    // Onto another CLI, or on a host where the CLI cannot copy a session there, the conversation is read and
    // passed on as text (to the same CLI, or the other one).
    if (acpAgent(task.provider)?.resumeOnly) throw new Error(`${providerName(task.provider)} cannot replay conversations for a fork.`);
    const asText = elsewhere || task.provider === 'pi' || (!!task.host && !adapter?.forkOnHost);
    if (!adapter?.forkPoints || !(asText ? adapter.readHistory : adapter.forkSession))
      throw new Error(`${providerName(task.provider)} conversations cannot be forked${elsewhere ? ' onto another CLI' : ''} yet.`);
    if (elsewhere && !this.opts.adapters[onto]) throw new Error(`${providerName(onto)} is not available here.`);
    const nativeSessionId = this.currentSession(task)?.nativeSessionId;
    if (!nativeSessionId) throw new Error(`${task.alias} has no saved conversation to fork yet.`);
    return { task, adapter: adapter as Required<Pick<typeof adapter, 'forkPoints'>> & typeof adapter, nativeSessionId, asText };
  }

  /**
   * A saved conversation as said, for another CLI to continue: the transcript as shown (each message,
   * tools by their titles) up to just before the fork point's prompt, read back through the provider.
   */
  private async carryOver(src: Task, adapter: ProviderAdapter, nativeSessionId: string, upToMessageId?: string): Promise<{ items: TranscriptItem[]; lines: SaidLine[] }> {
    const events = await adapter.readHistory!(nativeSessionId, src.cwd, src.host);
    let items: TranscriptItem[] = [];
    for (const e of events) {
      if (e.type !== 'transcriptItem') continue;
      const copied = copiedItems(src.taskId, e);
      if (copied) {
        items.push(...copied);
        continue;
      }
      const i = items.findIndex((h) => h.id === e.itemId);
      const item = mergeItem(i === -1 ? undefined : items[i], { id: e.itemId, taskId: src.taskId, role: e.role, text: e.text, toolLabel: e.toolLabel, toolStatus: e.toolStatus, createdAt: now() }, e.tool);
      if (i === -1) items.push(item);
      else items[i] = item;
    }
    if (upToMessageId) {
      const points = await adapter.forkPoints!(nativeSessionId, src.cwd, src.host);
      const cut = forkCut(items, points, upToMessageId);
      if (cut === undefined) throw new Error('That point of the conversation was not found; fork it as it is now instead.');
      items = items.slice(0, cut);
    }
    const lines = items.flatMap((i): SaidLine[] => {
      if (i.role === 'user' || i.role === 'assistant') return i.text.trim() ? [{ role: i.role, text: i.text }] : [];
      if (i.role === 'tool') {
        const text = carriedTool(i);
        return text ? [{ role: 'tool', text }] : [];
      }
      return [];
    });
    if (!lines.length) throw new Error(`There is nothing to fork in ${src.alias}'s conversation yet.`);
    return { items, lines };
  }

  /** Where the task's conversation can be forked: before each of the user's earlier prompts, oldest first. */
  async forkPoints(taskId: string): Promise<ForkPoint[]> {
    const { task, adapter, nativeSessionId } = this.forkSource(taskId);
    return adapter.forkPoints(nativeSessionId, task.cwd, task.host);
  }

  /**
   * A new agent that continues a copy of this agent's conversation, from now or from just before
   * an earlier prompt; the original agent and its conversation are untouched. With `isolate`, the
   * copy works in its own worktree with the original's files as they are now: its last commit plus
   * its uncommitted changes (only the conversation is rewound, never files).
   */
  async forkTask(
    taskId: string,
    opts: { upToMessageId?: string; isolate: boolean; instruction?: string; name?: string; permissionMode?: PermissionMode; provider?: AgentProvider },
  ): Promise<Task> {
    const { task: src, adapter, nativeSessionId, asText } = this.forkSource(taskId, opts.provider);
    // Onto another CLI: a new agent there, given the conversation as text with its first message (so too on a
    // host whose CLI cannot copy a session there: the same CLI, given the conversation as text).
    const onto = opts.provider && opts.provider !== src.provider ? opts.provider : undefined;
    if (src.host && onto) this.requireOnHost(onto, src.host);
    // Mid-turn, the saved conversation can end on a tool call with no result yet.
    if (this.live.get(src.taskId)?.turnActive || ['running', 'starting'].includes(src.status))
      throw new Error(`${src.alias} is still working. Fork it once this turn ends.`);
    const project = this.project(src.projectId);
    const title = clip(`${src.title} (fork)`, 120);
    let cwd = src.cwd;
    let worktree: Task['worktree'];
    // Its own worktree of the repository the original works in (the project's, or one inside it; here or on its host).
    const repo = opts.isolate ? await repoOf(src.host, src.cwd) : null;
    if (repo) {
      const head = await this.worktrees.headOf(src.host, src.cwd).catch((e: Error) => {
        throw new Error(`${src.alias}: ${e.message}`);
      });
      const slug = `${slugify(`${src.name} fork`)}-${randomUUID().slice(0, 8)}`;
      worktree = src.host ? await this.worktrees.createRemote(src.host, repo.root, slug, head) : await this.worktrees.create(repo.root, project.projectId, slug, head);
      // The same subfolder as the original (an imported session can work in one), so its paths still hold.
      cwd = repo.prefix ? (src.host ? `${worktree.path}/${repo.prefix}` : join(worktree.path, repo.prefix)) : worktree.path;
    }
    let forkId = '';
    let carried: { items: TranscriptItem[]; lines: SaidLine[] } | undefined;
    try {
      if (asText) carried = await this.carryOver(src, adapter, nativeSessionId, opts.upToMessageId);
      else forkId = await adapter.forkSession!(nativeSessionId, { cwd: src.cwd, targetCwd: cwd, upToMessageId: opts.upToMessageId, title, ...(src.host ? { host: src.host } : {}) });
    } catch (error) {
      if (worktree) await this.worktrees.removeIfClean(worktree);
      throw error;
    }
    // After the fork exists, so a failed fork still leaves a clean worktree to remove. Its conversation
    // remembers the original's edits, so its files must have them too.
    const copied = worktree ? (src.host ? await this.worktrees.copyChangesRemote(src.host, src.cwd, worktree.path) : await this.worktrees.copyChanges(src.cwd, worktree.path)) : undefined;
    const ids = this.newTaskIds();
    const { taskId: newId, alias } = ids;
    const point = opts.upToMessageId ? 'from an earlier point' : 'as it is now';
    const on = onto ? ` on ${providerName(onto)}` : '';
    const task = this.addTask(ids, {
      projectId: src.projectId,
      provider: onto ?? src.provider,
      host: src.host,
      cwd,
      worktree,
      // A custom name is a voice handle, so the fork gets its own.
      name: opts.name?.trim() || (src.name === src.alias ? alias : this.forkName(src.name, labelLang(alias))),
      nameSource: 'auto',
      title,
      status: asText ? 'idle' : 'disconnected',
      summary: `Forked from ${src.alias}'s conversation ${point}${on}. Send a message to continue.`,
      session: asText ? undefined : { nativeSessionId: forkId, integrationMode: 'resumed' },
      permissionMode: 'permissionMode' in opts ? opts.permissionMode : src.permissionMode,
      forkedFrom: { taskId: src.taskId, alias: src.alias },
      mockScript: src.mockScript,
    });
    if (onto && !opts.isolate && !opts.upToMessageId && cwd === src.cwd) {
      const inherited = this.authorizationContextOf(src);
      const folders = src.allowFolders && this.sessionGrantApplies(src, src.allowFolders.session) ? src.allowFolders.folders : [];
      task.authorizationContext = {
        projectId: src.projectId, cwd: src.cwd, host: src.host, sourceTaskId: src.taskId,
        instructions: this.approvalUserMessages(src),
        grants: [
          ...(inherited?.grants ?? []),
          ...this.sessionPrograms(src).map((program) => `The user allowed ${program} commands for this conversation.`),
          ...folders.map((folder) => `The user allowed edits under ${folder} for this conversation.`),
        ],
      };
    }
    const notes = [
      `${alias} continues ${src.alias}'s conversation ${point}${on}${worktree ? ` in its own worktree (${worktree.branch}) with ${src.alias}'s files as they are now` : ''}.`,
      ...(copied?.error
        ? [`${src.alias}'s uncommitted changes were not fully copied (${copied.error}); check ${alias}'s files before relying on them.`]
        : copied?.files
          ? [`${src.alias}'s uncommitted changes were copied too (${copied.files} file${copied.files === 1 ? '' : 's'}).`]
          : []),
    ];
    this.coordinatorSay(`Forked ${src.alias} as ${alias}${on}. ${notes.join(' ')}`);
    if (carried) {
      // Shown as it was; the new CLI receives it with the first message.
      (this.store.data.carried ??= {})[newId] = carried.lines;
      this.store.setTranscript(newId, carried.items.slice(-400).map((i) => ({ ...i, taskId: newId, streaming: false })));
      for (const cb of this.transcriptListeners) cb(newId, null);
      const last = [...carried.items].reverse().find((x) => x.role === 'assistant' && x.text.trim());
      if (last) task.summary = summaryFor(last.text);
    }
    if (src.pins?.length) {
      const seen: NonNullable<Task['pinsSeen']> = {};
      task.pins = src.pins.map((p) => {
        const nextId = `pin-${randomUUID().slice(0, 8)}`;
        // Native forks share the parent's conversation history (and KV cache prefix), so pins
        // already synced in the parent stay marked seen instead of being redundantly re-sent.
        if (!asText && src.pinsSeen?.[p.id]) seen[nextId] = { ...src.pinsSeen[p.id] };
        return { ...p, id: nextId };
      });
      if (!asText) {
        task.pinsSeen = seen;
        if (src.pinsNeedReinject) task.pinsNeedReinject = true;
      }
    }
    this.changed();
    if (!asText && src.provider !== 'mock') void this.previewHistory(task, src.provider, forkId);
    const instruction = opts.instruction?.trim();
    // A fork with its own instruction is new work: label that work, not the original's.
    if (instruction && !opts.name?.trim()) void this.refineLabel(task, `${instruction}\n(branched off: ${src.name})`);
    if (instruction) {
      const r = await this.send(newId, instruction, 'text');
      // The fork itself exists, so keep it (failing here would invite a duplicate); keep the instruction to resend.
      if (!r.ok) {
        this.appendSystem(newId, `The first instruction was not sent. Resend it when ${alias} is reachable:\n\n${instruction}`);
        this.coordinatorSay(`${alias} was forked, but its first instruction was not delivered: ${r.error}`);
        this.changed();
      }
    }
    return task;
  }

  /** "Order API" -> "Order API fork" ("订单接口 分叉"), then "… 2", … — unique among the agents. */
  private forkName(name: string, lang: 'en' | 'zh'): string {
    const taken = new Set(this.store.data.tasks.map((t) => t.name.trim().toLowerCase()));
    const base = `${name.trim()} ${lang === 'zh' ? '分叉' : 'fork'}`;
    let candidate = base;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${base} ${n}`;
    return candidate;
  }

  /**
   * The memory a session of this task is given: its scope's notes, less user notes the CLI already reads
   * from its own files on a linked machine (unless a file there is paused and may be out of date: then
   * rather twice than missing; and only the notes that fit in those files).
   */
  private memoryGiven(task: Task, covered = new Map<string, Set<string>>()): MemoryRecord[] {
    const machine = task.host ?? LOCAL;
    // An ACP CLI reads its own rules file (shared/acp-agents.ts `memory`), if the app writes one there.
    const acp = acpAgent(task.provider);
    if (acp && !acp.memory) return memoryForTask(task, this.store.data.memory);
    const file = acp?.memory?.file ?? (task.provider === 'codex' ? '~/.codex/AGENTS.md' : '~/.claude/CLAUDE.md');
    // (Worked out once per machine and file when asked for many agents at once.)
    let inFiles = covered.get(`${machine}|${file}`);
    if (!inFiles) {
      const link = this.store.data.settings.memoryLinks?.[machine];
      const targets = this.writeback.targets(machine);
      // An ACP CLI's file is written only where its folder exists: only then does it hold the notes.
      const written = !acp?.memory || targets.some((t) => t.kind === acp.memory!.kind && t.added);
      const viaFiles = !!link && !link.unlinking && !targets.some((t) => t.paused) && written;
      inFiles = viaFiles ? notesFor(machine, file, this.store.data.memory).covered : new Set<string>();
      covered.set(`${machine}|${file}`, inFiles);
    }
    return memoryForTask(task, this.store.data.memory).filter((m) => !(m.scope === 'global' && inFiles.has(m.id)));
  }

  /** The agents a note reaches from their next message: those of its scope with a session to give it to. */
  memoryReach(id: string): Array<{ taskId: string; alias: string; idle: boolean }> {
    const m = this.store.data.memory.find((x) => x.id === id);
    if (!m) return [];
    const covered = new Map<string, Set<string>>();
    return [...this.store.data.tasks, ...(this.store.data.mainAgent ? [this.store.data.mainAgent] : [])]
      .filter((t) => !t.setAside && !this.isProjectArchived(t.projectId) && t.memorySeen && this.memoryGiven(t, covered).some((x) => x.id === id) && (!t.memorySeen[id] || t.memorySeen[id].at !== m.updatedAt))
      .map((t) => ({ taskId: t.taskId, alias: t.alias, idle: t.status !== 'running' && t.status !== 'starting' && !this.hasOpenNative(t.taskId) }));
  }

  /** "Tell them now": idle agents a note reaches get a short message (the update rides along with it). */
  async tellMemoryNow(id: string): Promise<number> {
    const zh = this.store.data.settings.language === 'zh';
    const idle = this.memoryReach(id).filter((r) => r.idle);
    for (const r of idle) await this.send(r.taskId, zh ? '我更新了工作区记忆，记下即可，不用做别的。' : 'I updated the workspace memory. Just note it; nothing else to do.', 'text');
    return idle.length;
  }

  // ---------------------------------------------------------------- messaging

  /**
   * To the main agent: the request the user had unfolded in "waiting on you" while writing, as a hint
   * of what the message answers. Not shown in the conversation; never an approval.
   */
  private openRequestNote(task: Task, attentionId?: string): string {
    if (!attentionId || task !== this.store.data.mainAgent) return '';
    const a = this.store.data.attention.find((x) => x.id === attentionId && x.state === 'open');
    const agent = a && this.findTask(a.taskId);
    if (!a || !agent || agent === task) return '';
    const kind = a.kind === 'approval' ? 'permission request' : a.kind;
    return `[Open request: the user had this unfolded while writing: request_id ${a.id} · ${agent.alias} · ${kind}: ${clip(a.headline, 200)}. Their message is most likely about it. This note is not their words and is not an approval.]`;
  }

  /**
   * Images in a user message read back from a CLI's history, kept in the app's store so the
   * conversation shows them. A file on an SSH host is not fetched (it shows as an image that
   * could not be kept); bytes from history and files on this computer are.
   */
  private historyImages(images: HistoryImage[] | undefined, host: string | undefined): ImageRef[] | undefined {
    if (!images?.length) return undefined;
    const refs = images
      .map((img) => ('data' in img ? this.attachments.saveFromHistory(img) : host ? undefined : this.attachments.saveFromHistory(img)))
      .map((r, i) => r ?? { id: '', mediaType: '', name: 'path' in images[i] ? basename((images[i] as { path: string }).path) : undefined });
    return refs;
  }

  /** Delivers text to exactly this task's native session. Never re-routed. */
  /**
   * `keepAsks`: not a reply (a notice the app sends on its own): what the agent asked the user stays open.
   * `answer`: one delegated question, rechecked before and after provider delivery.
   */
  async send(taskId: string, text: string, via: TranscriptItem['via'], opts: { interrupt?: boolean; images?: ImageRef[]; openRequest?: string; keepAsks?: boolean; reviewId?: string; draining?: boolean; answer?: { id: string; holder: string; alias: string } } = {}): Promise<DispatchResult> {
    const task = this.task(taskId);
    const reviewCurrent = () => !opts.reviewId || this.store.data.attention.some((a) =>
      a.id === opts.reviewId && a.state === 'open' && currentReviewer(a.delegatedTo, taskId, a.delegatedUntil));
    if (!reviewCurrent()) return { ok: false, taskId, error: 'Review no longer assigned.' };
    // Still working on its host from before the app was closed: ⌘↵ stops that and sends now; otherwise the
    // message waits and goes as soon as that turn is over.
    if (task.awayRun) {
      if (opts.interrupt) await this.finishAway(taskId, 'interrupted');
      else {
        (task.awayRun.queued ??= []).push({ text, via, keepAsks: opts.keepAsks, reviewId: opts.reviewId });
        this.appendSystem(taskId, `Will be sent when ${task.alias} finishes on ${task.awayRun.host}: ${clip(text, 200)}`);
        this.store.save();
        this.changed();
        return { ok: true, taskId, delivery: 'steer' };
      }
    }
    const images = opts.images?.length ? opts.images.slice(0, MAX_IMAGES) : undefined;
    const missing = images?.find((r) => !this.attachments.has(r.id));
    if (missing) return { ok: false, taskId, error: `Image ${missing.name ?? missing.id} is no longer stored; add it again.` };
    // What an image-only message is about, where a line of text is needed (summary, title, replies).
    const about = text.trim() || (images ? `[${images.length === 1 ? 'image' : `${images.length} images`}]` : '');
    if (task === this.store.data.mainAgent) {
      this.mainTurns++;
      // Back after a long pause, or a long chapter: start a new one before this message.
      const due = this.store.data.settings.mainChapters !== 'off' ? chapterDue(this.store.transcript(taskId), Date.now()) : null;
      if (due) await this.newMainChapter(due);
    }
    // A new message carries on from a failed turn by itself; no retry on top of it.
    this.cancelRetry(taskId);
    try {
      // Its place in a research changed since it connected (an earlier conversation attached, a lead let edit files),
      // or it started without its project's research tools (the tree had not arrived): it connects again.
      const was = this.live.get(taskId);
      if (was && !was.turnActive && !this.hasOpenNative(taskId) && task !== this.store.data.mainAgent) {
        const place = this.researchPlace(task);
        const missingTools = !was.researchTools && this.researchSummaries().some((r) => r.projectId === task.projectId);
        const staleAuth = authInvalidated(task.lastError ?? '') || planLimited(task.lastError ?? '');
        if ((place ? this.placeKey(task, place) : undefined) !== was.role || missingTools || staleAuth) {
          this.live.delete(taskId);
          await was.session.close().catch(() => {});
          if (staleAuth) {
            this.clearAccountLimits(task.provider, task.host);
            if (task.provider === 'codex' && task.host) {
              await (this.opts.restartCodexDaemon ?? restartRemoteCodexDaemon)(task.host).catch(() => {});
            }
          }
        }
      }
      const live = await this.connect(taskId);
      live.lastUsed = Date.now();
      const busy = live.turnActive;
      // A known slash command ("/compact", "/review", "/skill-name") must reach the CLI cleanly at position 0,
      // or the CLI reads it as ordinary text: memory updates, `!` output, open-request notes and carried history
      // wait for the next ordinary message. Paths like "/tmp is full" match nothing and stay ordinary messages.
      const matchedCommand =
        !images && via !== 'agent' && task !== this.store.data.mainAgent
          ? findSlashCommand(text, commandsFor(this.store.data.commandsByAccount, task))
          : undefined;
      const slash = !!matchedCommand;
      const controlCommand = !!matchedCommand && matchedCommand.kind !== 'skill';
      // Memory saved, changed or removed since the session was given its notes reaches it with this message.
      const given = this.memoryGiven(task);
      const delta = memoryDelta(given, task.memorySeen ?? seenOf(given.filter((m) => task.injectedMemoryIds?.includes(m.id))));
      const update = !slash && deltaSize(delta) ? memoryUpdateText(delta) : '';
      if (update) this.appendSystem(taskId, `Memory sent with this message: ${deltaSize(delta)}`, { memoryUpdate: [...delta.added.map((m) => m.body), ...delta.changed.map((m) => m.body), ...delta.removed.map((b) => `✕ ${b}`)] });
      // Per-task pinned context: re-anchored in full after compaction, or synced incrementally when edited mid-session.
      // Never prepend harness XML ahead of slash commands (/compact, /model, etc.), and claim pinsSeen/pinsNeedReinject
      // synchronously before awaiting send() so concurrent sends or mid-turn steers can never inject twice.
      const isSlash = /^\/[a-zA-Z0-9_-]/.test(text.trim());
      const activePins = task === this.store.data.mainAgent ? [] : (task.pins ?? []);
      let pinBlock = '';
      let pinNotice: { text: string; reason: 'compaction' | 'sync'; items: string[] } | undefined;
      const prevPinsSeen = task.pinsSeen;
      const prevPinsNeedReinject = task.pinsNeedReinject;
      if (!isSlash && task.pinsNeedReinject && activePins.length) {
        pinBlock = pinsReanchorText(activePins);
        pinNotice = {
          text: `Pinned context re-anchored after compaction: ${activePins.length}`,
          reason: 'compaction',
          items: activePins.map((p) => p.title),
        };
      } else if (!isSlash && task !== this.store.data.mainAgent) {
        const pDelta = pinsDelta(activePins, task.pinsSeen ?? {});
        if (pinsDeltaSize(pDelta)) {
          pinBlock = pinsUpdateText(pDelta);
          pinNotice = {
            text: `Pinned context synced with this message: ${pinsDeltaSize(pDelta)}`,
            reason: 'sync',
            items: [...pDelta.added.map((p) => p.title), ...pDelta.changed.map((p) => p.title), ...pDelta.removed.map((t) => `✕ ${t}`)],
          };
        }
      }
      if (pinBlock) {
        task.pinsSeen = pinsSeenOf(activePins);
        task.pinsNeedReinject = false;
      }
      // Side-channel team approval memory delta for leads & aspect managers (never shown in user chat UI).
      let approvalBlock = '';
      const prevApprovalSeenAt = task.approvalSeenAt;
      if (!isSlash && !slash) {
        const place = this.researchPlace(task);
        if (place && (place.role === 'lead' || place.role === 'aspect')) {
          const aDelta = approvalDeltaForAgent(this.researchApprovals(place.id), taskId, task.approvalSeenAt, place.role === 'lead', this.language());
          if (aDelta) {
            approvalBlock = aDelta.text;
            task.approvalSeenAt = aDelta.latestAt;
          }
        }
      }
      const item: TranscriptItem = {
        id: `u-${randomUUID()}`,
        taskId,
        role: 'user',
        text,
        ...(images ? { images } : {}),
        ...(matchedCommand ? { slashCommand: { name: matchedCommand.name, ...(matchedCommand.kind ? { kind: matchedCommand.kind } : {}) } } : {}),
        via,
        createdAt: now(),
        ...(busy ? { delivery: opts.interrupt ? 'interrupt' : 'steer' } : {}),
      };
      this.upsertTranscript(taskId, item);
      const authorization = this.authorizationContextOf(task);
      if (authorization && !slash && !opts.keepAsks && via !== 'agent' && via !== 'main' && text.trim()) authorization.instructions.push(text.trim());
      if (!slash && via !== 'agent' && via !== 'main') this.recheckConversationApprovals(task, live.localId);
      task.suggestion = undefined;
      // A new request starts a new set of sub-agents; ones still working (in the background) stay.
      // Not on every turn start: Claude Code starts turns of its own to report background sub-agents.
      if (!busy && task.subtasks) task.subtasks = task.subtasks.filter((s) => s.status === 'running').length ? task.subtasks.filter((s) => s.status === 'running') : undefined;
      // Commands the user ran with `!` since the last message reach the agent with this one.
      const ran = slash ? [] : this.shellOutput.get(taskId) ?? [];
      // The first message of a new chapter carries the hand-over (what is going on now) to the fresh session;
      // then any memory update, pinned context sync/re-anchor, commands run with `!`, and the message itself.
      const handover = task === this.store.data.mainAgent ? this.pendingHandover : undefined;
      this.pendingHandover = task === this.store.data.mainAgent ? undefined : this.pendingHandover;
      const openNote = slash ? undefined : this.openRequestNote(task, opts.openRequest);
      // An agent continuing a conversation from another CLI gets it with its first message.
      const carried = slash ? undefined : this.store.data.carried?.[taskId];
      // An agent mentioned by name (@结账页方案, dropped from the sidebar) reaches the CLI as the file its
      // conversation is in, to read; the conversation here keeps the short name.
      const message = slash
        ? await this.expandAgentMentions(task, text.trim())
        : [handover, update, pinBlock, approvalBlock, ...ran, openNote, await this.expandAgentMentions(task, text)].filter(Boolean).join('\n\n');
      live.slashCommand = controlCommand ? `/${matchedCommand.name}` : undefined;
      live.slashPrevSummary = controlCommand ? task.summary : undefined;
      live.slashTurnSawReply = false;
      live.slashTurnSawFeedback = false;
      const steerId = busy && !opts.interrupt ? randomUUID() : undefined;
      let delivery: Delivery;
      try {
        if (!reviewCurrent()) throw new Error('Review no longer assigned.');
        if (opts.answer && !this.delegatedQuestion(taskId, opts.answer.id, opts.answer.holder))
          throw new Error('The question is no longer delegated to you.');
        delivery = await live.session.send(carried ? conversationCopy(carried, `${CARRY_NOTE}\n\n${message}`) : message, {
          interrupt: opts.interrupt,
          ...(steerId ? { steerId } : {}),
          ...(images ? { images: images.map((r) => ({ path: this.attachments.path(r.id), mediaType: r.mediaType })) } : {}),
        });
      } catch (err) {
        if (pinBlock) {
          task.pinsSeen = prevPinsSeen;
          task.pinsNeedReinject = prevPinsNeedReinject;
        }
        if (approvalBlock) task.approvalSeenAt = prevApprovalSeenAt;
        throw err;
      }
      if (!slash) this.shellOutput.delete(taskId);
      if (carried) delete this.store.data.carried![taskId];
      if (update) {
        task.memorySeen = seenOf(given);
        task.injectedMemoryIds = given.map((m) => m.id);
      }
      if (pinNotice) {
        this.appendSystem(taskId, pinNotice.text, { pinUpdate: { reason: pinNotice.reason, items: pinNotice.items } });
      }
      if (delivery === 'turn' && item.delivery) this.upsertTranscript(taskId, { ...item, delivery: undefined });
      else if (delivery === 'steer' && steerId && live.session.cancelSteer) {
        this.upsertTranscript(taskId, {
          ...item,
          delivery: 'steer',
          steerId,
          steerPending: true,
          ...(live.session.flushSteer ? { steerCanFlush: true } : {}),
        });
      }
      // A delivered reply answers this task's heuristic asks (not native approvals, which need their own decision),
      // and takes the place of retrying a failed turn.
      if (opts.answer) {
        const a = this.delegatedQuestion(taskId, opts.answer.id, opts.answer.holder);
        if (a) this.closeAttention(a, 'resolved', `Answered by ${opts.answer.alias}: ${clip(about, 80)}`);
      } else if (!opts.keepAsks) {
        for (const a of this.store.data.attention)
          if (a.taskId === taskId && a.state === 'open' && !a.providerRequestId && !a.members && (a.kind !== 'error' || a.retryable) && !a.signIn?.running)
            this.closeAttention(a, 'resolved', `Replied: ${clip(about, 80)}`);
      }
      // Going again: no longer among its group's troubles.
      this.untrouble(taskId);
      live.turnActive = true;
      if (!this.hasOpenNative(taskId)) task.status = 'running';
      // Steering adds to the work in progress; the summary keeps describing it (as does a control slash command).
      if (delivery !== 'steer' && !controlCommand) task.summary = `Working on: ${clip(about, 120)}`;
      task.updatedAt = now();
      // Everything sent here comes from the user (typed, spoken, the main agent on their behalf).
      this.touched(task);
      // Started without saying what for: this first message is what the task is, and what its label describes.
      if (!task.title.trim() && delivery !== 'steer' && !controlCommand) {
        task.title = clip(about.replace(/\s+/g, ' ').trim(), 80);
        if (task.nameSource !== 'user' && text.trim()) this.autoLabel(task, task.title, text);
      }
      // The first instruction is what the first label describes; later messages may change the work.
      if (via !== 'initial') task.saidSinceLabel = (task.saidSinceLabel ?? 0) + 1;
      this.changed();
      return { ok: true, taskId, delivery };
    } catch (error) {
      const message = (error as Error).message;
      // A research's own message (a result reported up, research_tell) to an agent whose host cannot be reached:
      // it waits, and goes out when the host answers.
      if (opts.keepAsks && this.connectionLost(task, message)) {
        if (!opts.draining) {
          (this.store.data.teamQueue ??= []).push({ id: randomUUID(), taskId, text, via, reviewId: opts.reviewId });
          this.store.save();
          this.retryTeamQueue(taskId, 5000);
        }
        if (!this.live.has(taskId)) this.scheduleReconnect(task, false);
        this.changed();
        return { ok: true, taskId, queued: true };
      }
      this.appendSystem(taskId, `Message not delivered: ${message}`);
      this.changed();
      return { ok: false, taskId, error: message };
    }
  }

  /**
   * Runs a command the user typed as `!command` in the agent's folder (on its host), as in
   * the CLIs: no permission prompt, since the user typed it. Codex runs it in its own shell
   * and records it; otherwise it runs here and the output goes along with the next message.
   */
  async runShell(taskId: string, command: string): Promise<{ ok: boolean; error?: string }> {
    const task = this.task(taskId);
    if (task === this.store.data.mainAgent) return { ok: false, error: 'Commands run in an agent’s folder; the main agent has none. Open an agent first.' };
    // Codex has its own `!`; connecting for it is needed anyway. Others need no session to run a command.
    if (task.provider === 'codex' || this.live.get(taskId)?.session.shell) {
      try {
        const live = await this.connect(taskId);
        if (live.session.shell) {
          await live.session.shell(command, this.commandTimeoutMs());
          return { ok: true };
        }
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    }
    const id = `sh-${randomUUID()}`;
    const first = command.split('\n')[0];
    const terminal = { type: 'terminal' as const, command, cwd: task.cwd, output: '' };
    const tool: ToolCallInfo = { name: 'Bash', kind: 'execute', title: `! ${first}`, locations: [], content: [terminal], byUser: true };
    this.upsertTranscript(taskId, { id, taskId, role: 'tool', text: '', toolStatus: 'running', tool, createdAt: now() });
    this.changed();
    const timeoutMs = this.commandTimeoutMs();
    const r = task.host
      ? await sshRun(task.host, `cd ${shq(task.cwd)} && { ${command}\n}`, timeoutMs)
      : process.platform === 'win32'
        ? await run('cmd.exe', ['/d', '/s', '/c', command], { cwd: task.cwd, timeoutMs })
        : await run(process.env.SHELL || '/bin/sh', ['-lc', command], { cwd: task.cwd, timeoutMs });
    const output = [r.stdout, r.stderr].filter((s) => s.trim()).join('\n');
    this.upsertTranscript(taskId, { id, taskId, role: 'tool', text: '', toolStatus: r.code === 0 ? 'completed' : 'failed', createdAt: now() }, { content: [{ ...terminal, output: clipOutput(output), exitCode: r.code }] });
    const pending = this.shellOutput.get(taskId) ?? [];
    pending.push(shellContext(command, r.stdout, r.stderr));
    this.shellOutput.set(taskId, pending.slice(-5));
    this.changed();
    return { ok: true };
  }

  /**
   * Each CLI's model list (per machine): the last one read, or the read under way. It changes with the
   * CLI and with the account (a new plan, another sign-in), so the picker asks again each time it opens.
   */
  private modelLists = new Map<string, Promise<ModelOption[]>>();
  private modelReads = new Set<string>();

  /** The models this agent's CLI offers, for the picker in its header: the last list read, or (`fresh`) read again now. */
  listModels(taskId: string, fresh = false): Promise<ModelOption[]> {
    const task = this.task(taskId);
    const adapter = this.opts.adapters[task.provider];
    if (!adapter?.listModels) return Promise.resolve([]);
    const key = `${task.provider}|${task.host ?? ''}`;
    let list = this.modelLists.get(key);
    // One read at a time: a fresh ask while one is under way gets that one.
    if (!list || (fresh && !this.modelReads.has(key))) {
      // Some CLIs (ACP) offer their models per session: one not started yet is started quietly for it
      // (its own session, which its first message then uses; nothing is sent).
      const ask = adapter.listModels.bind(adapter);
      list = ask(task.host).catch(async (error) => {
        if (this.live.has(taskId) || !isAcpProvider(task.provider)) throw error;
        await this.connect(taskId, true);
        return ask(task.host);
      });
      const previous = this.modelLists.get(key);
      this.modelLists.set(key, list);
      this.modelReads.add(key);
      const read = list;
      // A failure is not kept: the last good list stays.
      read.then(
        () => this.modelReads.delete(key),
        () => {
          this.modelReads.delete(key);
          if (this.modelLists.get(key) === read) {
            if (previous) this.modelLists.set(key, previous);
            else this.modelLists.delete(key);
          }
        },
      );
    }
    return list;
  }

  /**
   * The model for this agent from its next turn (unset: the CLI's default). Kept on the
   * task, so a resumed session runs on it too; a running turn keeps its model.
   */
  /** Remote Control entries whose session is still the agent's live one (it ends with the session). */
  private liveRemote(): Array<[string, { localId: string; url?: string; codex?: CodexRemoteControl }]> {
    return [...this.remote].filter(([id, r]) => this.live.get(id)?.localId === r.localId);
  }

  /**
   * Remote Control for a local agent: on connects its session (starting it if needed) so a phone can
   * drive it; off disconnects the phone, the session keeps running here. Claude Code: the Claude app and
   * claude.ai/code (resolves with the link). Codex: the ChatGPT app, paired with a code (in the snapshot);
   * on again while on asks Codex for a fresh code. Agents on SSH hosts and the main agent go without.
   */
  async setRemoteControl(taskId: string, on: boolean): Promise<string | undefined> {
    const task = this.task(taskId);
    const codex = task.provider === 'codex';
    if ((task.provider !== 'claude' && task.provider !== 'mock' && !codex) || task.host || this.store.data.mainAgent?.taskId === taskId)
      throw new Error('Remote Control is for Claude Code and Codex agents on this computer.');
    let live = this.live.get(taskId);
    if (!live) {
      if (!on) return undefined;
      live = await this.connect(taskId);
    }
    if (!live.session.setRemoteControl) throw new Error('This session cannot turn on Remote Control.');
    const res = await live.session.setRemoteControl(on, task.name);
    if (!on) this.remote.delete(taskId);
    else if (codex) this.remote.set(taskId, { localId: live.localId, codex: res.codex });
    else this.remote.set(taskId, { localId: live.localId, url: res.url ?? 'https://claude.ai/code' });
    this.changed();
    return res.url;
  }

  /** Codex Remote Control: unpairs one of the devices paired with this computer. */
  async revokeRemoteDevice(taskId: string, clientId: string): Promise<void> {
    const live = this.live.get(taskId);
    const entry = this.remote.get(taskId);
    if (!live || !entry?.codex || entry.localId !== live.localId || !live.session.revokeRemoteDevice) throw new Error('Remote Control is not on for this agent.');
    await live.session.revokeRemoteDevice(clientId);
  }

  async setModel(taskId: string, model: string | undefined): Promise<void> {
    const task = this.task(taskId);
    task.model = model;
    if (!model) task.activeModel = undefined;
    task.updatedAt = now();
    const live = this.live.get(taskId);
    if (live?.session.setModel) await live.session.setModel(model);
    this.changed();
  }

  async setEffort(taskId: string, effort: string | undefined): Promise<void> {
    const task = this.task(taskId);
    task.effort = effort || undefined;
    task.updatedAt = now();
    const live = this.live.get(taskId);
    if (live?.session.setEffort) await live.session.setEffort(task.effort);
    this.changed();
  }

  /** The library for an agent on this computer, or its copy on the agent's host (copied when it changed). */
  private async skillsFor(task: Task): Promise<{ pluginDir: string; root: string } | undefined> {
    try {
      return task.host ? await this.skills.ensureOnHost(task.host) : this.skills.localLoad();
    } catch (error) {
      // The agent still starts, just without the workspace skills.
      this.appendSystem(task.taskId, `Workspace skills not loaded: ${(error as Error).message}`);
      return undefined;
    }
  }

  /** Last scan's results, so an import names a found skill by key rather than by path. */
  private foundSkills = new Map<string, FoundSkill>();

  /** Skills in the CLIs' own folders on this computer and on every reachable enabled host. */
  async scanSkills(): Promise<{ found: FoundSkill[]; errors: Array<{ host: string; error: string }> }> {
    const errors: Array<{ host: string; error: string }> = [];
    const found: FoundSkill[] = [...scanLocal()];
    await Promise.all(
      this.enabledHosts().map(async (host) => {
        if (this.hostStatus.get(host)?.ssh !== 'ok') return errors.push({ host, error: this.hostStatus.get(host)?.error ?? `${host} is not connected.` });
        const r = await sshRun(host, remoteScanScript(), 60_000);
        if (r.code !== 0) return errors.push({ host, error: r.code === 255 ? sshError(host, r.stderr) : `Could not list skills on ${host}.` });
        found.push(...parseRemoteScan(host, r.stdout));
      }),
    );
    this.foundSkills = new Map(found.map((f) => [f.key, f]));
    return { found, errors };
  }

  async importSkill(key: string): Promise<void> {
    const found = this.foundSkills.get(key);
    if (!found) throw new Error('That skill is no longer in the list. Scan again.');
    await this.skills.import(found);
    await this.skillsChanged();
  }

  async setSkillEnabled(name: string, enabled: boolean): Promise<void> {
    this.skills.setEnabled(name, enabled);
    await this.skillsChanged();
  }

  async removeSkill(name: string): Promise<void> {
    this.skills.remove(name);
    await this.skillsChanged();
  }

  /** After the library changed: copy it to hosts with running agents and tell running sessions. */
  async skillsChanged(): Promise<void> {
    const hosts = new Set<string>();
    for (const [taskId] of this.live) {
      const host = this.findTask(taskId)?.host;
      if (host) hosts.add(host);
    }
    for (const host of hosts) await this.skills.ensureOnHost(host).catch((e: Error) => this.log('skills sync', host, e.message));
    await Promise.all([...this.live.values()].map((l) => l.session.reloadSkills?.()));
    this.changed();
  }

  /**
   * A memory note drafted from one of the user's own messages, read with the conversation
   * around it (the user asked: "Remember" on that message). Only a draft: the user edits,
   * picks user or project memory and saves. Without a CLI to ask (or if it fails), the
   * draft is the message itself, marked so.
   */
  async distillMemory(taskId: string, itemId: string): Promise<{ title: string; body: string; scope: 'global' | 'project'; worth: boolean; reason: string; similar?: { id: string; title: string; body: string }; fallback?: string }> {
    const task = this.task(taskId);
    const items = this.store.transcript(taskId);
    const at = items.findIndex((i) => i.id === itemId);
    if (at === -1 || items[at].role !== 'user') throw new Error('That message is no longer in the conversation.');
    const message = items[at].text;
    const talk = (i: TranscriptItem) => (i.role === 'user' || i.role === 'assistant') && !!i.text.trim();
    const before = items.slice(0, at).filter(talk).slice(-6);
    const after = items.slice(at + 1).filter(talk).slice(0, 2);
    const project = this.store.data.projects.find((p) => p.projectId === task.projectId);
    const existing = this.store.data.memory
      .filter((m) => !m.sourceRemoved && (m.scope === 'global' || (m.scope === 'project' && m.scopeId === task.projectId)))
      .slice(-40)
      .map((m) => ({ id: m.id, scope: (m.scope === 'global' ? 'user' : 'project') as 'user' | 'project', title: m.title || m.body.split('\n')[0].slice(0, 80), text: m.body }));
    const raw = { title: message.split('\n')[0].slice(0, 60), body: message.trim(), scope: 'global' as const, worth: true, reason: '' };
    // The demo asks no model: a canned draft shows the shape of a real one.
    if (this.opts.demo)
      return {
        title: raw.title.replace(/\.$/, ''),
        body: `${message.trim()}\n\n**Why:** said while correcting the agent's work in this conversation.\n**How to apply:** follow it whenever this kind of change comes up again.`,
        scope: task.projectId && task !== this.store.data.mainAgent ? 'project' : 'global',
        worth: true,
        reason: 'A convention for this project (demo draft, no model asked).',
      };
    const ask = this.backgroundAsk();
    if (!ask) return { ...raw, fallback: 'No Claude Code or Codex is signed in to draft the note; here is your message to edit.' };
    try {
      const answer = await ask(
        DISTILL_SYSTEM,
        distillPrompt({
          message,
          around: [...before.map((i) => ({ role: i.role as 'user' | 'assistant', text: i.text })), { role: 'user', text: message, isTarget: true }, ...after.map((i) => ({ role: i.role as 'user' | 'assistant', text: i.text }))],
          existing,
          projectName: project?.name,
        }),
      );
      const r = parseDistill(answer, existing.map((e) => e.id));
      const similar = r.similarId ? this.store.data.memory.find((m) => m.id === r.similarId) : undefined;
      return {
        title: r.title || raw.title,
        body: r.body || raw.body,
        scope: r.scope === 'project' && task.projectId && task !== this.store.data.mainAgent ? 'project' : 'global',
        worth: r.worth,
        reason: r.reason,
        ...(similar ? { similar: { id: similar.id, title: similar.title || similar.body.split('\n')[0], body: similar.body } } : {}),
      };
    } catch (error) {
      this.log('distill failed', error);
      return { ...raw, fallback: `Could not draft the note (${(error as Error).message}); here is your message to edit.` };
    }
  }

  // ---------------------------------------------------------------- provider events

  /** Sub-agents still marked running end (as failed) when their agent's turn or session does. */
  private endSubtasks(task: Task, why: string): void {
    for (const s of task.subtasks ?? [])
      if (s.status === 'running') {
        s.status = 'failed';
        s.step = '';
        s.result ??= why;
        s.endedAt = now();
      }
  }

  handleEvent(taskId: string, sessionLocalId: string, event: ProviderEvent): void {
    const task = this.findTask(taskId);
    const live = this.live.get(taskId);
    // Late events from a replaced or stopped session must not touch the task.
    if (!task || task.sessionLocalId !== sessionLocalId || !live || live.localId !== sessionLocalId) {
      this.log('dropped stale event', taskId, sessionLocalId, event.type);
      return;
    }
    if (event.type === 'remoteControl') {
      // Pairing and connection news, not activity: kept beside the session, never on the task.
      const entry = this.remote.get(taskId);
      if (entry?.localId !== sessionLocalId) return;
      if (event.state) entry.codex = event.state;
      else this.remote.delete(taskId);
      return this.changed();
    }
    let quiet = false;
    if (live.warm) {
      // A background connect ending before it was used: back to "Not connected", nothing to report —
      // except when a remote host connection itself dropped, in which case schedule automatic reconnect.
      if (event.type === 'sessionFailed' || event.type === 'sessionDisconnected') {
        const reason = event.type === 'sessionFailed' ? event.error : event.reason;
        this.live.delete(taskId);
        this.expireNative(taskId, sessionLocalId, 'Provider session ended.');
        if (this.connectionLost(task, reason)) {
          task.lastError = reason;
          this.scheduleReconnect(task, false);
          return this.changed();
        }
        this.log('background session ended', taskId, reason);
        if (task.status === 'idle') task.status = live.warm.status;
        return this.changed();
      }
      // Its start-up (the model, its id, its slash commands, history) is not activity; anything else (a turn of its own) is.
      quiet = event.type === 'sessionStarted' || event.type === 'model' || event.type === 'commands' || (event.type === 'transcriptItem' && !!event.history);
      if (!quiet) this.claim(taskId, live);
    }
    if (!quiet) task.updatedAt = now();
    // The provider's own retry is over once anything else happens.
    if (task.retry?.by === 'provider' && event.type !== 'retrying') task.retry = undefined;
    switch (event.type) {
      case 'sessionStarted': {
        const rec = this.store.data.sessions.find((s) => s.localId === sessionLocalId);
        if (rec) {
          rec.nativeSessionId = event.nativeSessionId;
          rec.integrationMode = event.resumed ? 'resumed' : 'managed';
        }
        // A research's agent: its conversation noted in the research's files.
        if (task.researchAgent || task.researchManager || this.inAnyResearch(taskId)) this.noteSession(task);
        break;
      }
      case 'transcriptItem': {
        const images = this.historyImages(event.images, task.host);
        this.upsertTranscript(
          taskId,
          {
            id: event.itemId,
            taskId,
            role: event.role,
            text: event.text,
            ...(images ? { images } : {}),
            ...(event.commandOutput ? { commandOutput: event.commandOutput } : {}),
            toolLabel: event.toolLabel,
            toolStatus: event.toolStatus,
            streaming: false,
            createdAt: now(),
          },
          event.tool,
        );
        if (!event.history) {
          if (event.role === 'assistant' || event.role === 'tool') live.slashTurnSawReply = true;
          if (event.commandOutput) live.slashTurnSawFeedback = true;
        }
        if (event.role === 'assistant' && !event.history) task.summary = summaryFor(event.text);
        if (event.role === 'tool' && !event.history && this.watchSignIn(taskId, event.itemId)) break;
        return this.changedThrottled();
      }
      case 'outputDelta': {
        if (event.role === 'assistant' || event.role === 'tool') live.slashTurnSawReply = true;
        const items = this.store.transcript(taskId);
        let item = items.find((i) => i.id === event.itemId);
        if (!item) {
          item = { id: event.itemId, taskId, role: event.role, text: '', streaming: true, createdAt: now() };
          items.push(item);
        }
        const term = item.tool?.content.find((c) => c.type === 'terminal');
        if (term && term.type === 'terminal') term.output = clipOutput(term.output + event.delta);
        else item.text += event.delta;
        this.store.touchTranscript(taskId);
        this.emitTranscript(taskId, item);
        // Looked at as lines (or a link) arrive, not on every character.
        if (event.role === 'tool' && /\n|https?:|code/i.test(event.delta) && this.watchSignIn(taskId, event.itemId)) break;
        return;
      }
      case 'model':
        task.activeModel = event.model;
        break;
      case 'commands': {
        // Kept once per account and project (not on each agent): every agent there lists them, even before its session starts.
        if (!event.commands.length || task === this.store.data.mainAgent) return;
        const known = (this.store.data.commandsByAccount ??= {});
        if (JSON.stringify(known[commandsKey(task)]) === JSON.stringify(event.commands) && known[accountKey(task)]) return;
        known[commandsKey(task)] = known[accountKey(task)] = event.commands;
        return this.changedThrottled();
      }
      case 'suggestion':
        task.suggestion = clip(event.text, 500);
        break;
      case 'usage': {
        const live = this.live.get(taskId);
        // Fallback compaction detector for CLIs without explicit compacted events; ignore drops
        // within 30s of an already-handled compaction so trailing usage ticks never double-inject.
        const recentlyCompacted = Date.now() - (live?.lastCompactionAt ?? 0) < 30_000;
        if (!recentlyCompacted && task.pins?.length && detectContextDrop(task.usage?.context, event.context)) {
          if (live) live.lastCompactionAt = Date.now();
          task.pinsNeedReinject = true;
          if (live?.turnActive && live.session.steer) void this.reanchorPinsMidTurn(taskId, live);
        }
        task.usage = addUsage(task.usage, event);
        return this.changedThrottled();
      }
      case 'compacted': {
        const live = this.live.get(taskId);
        const tsNow = Date.now();
        if (event.postTokens) task.usage = addUsage(task.usage, { type: 'usage', context: event.postTokens });
        // Deduplicate rapid duplicate compaction boundary events for the same compaction.
        if (live && tsNow - (live.lastCompactionAt ?? 0) < 3_000) return this.changedThrottled();
        if (live) live.lastCompactionAt = tsNow;
        if (task.pins?.length) {
          task.pinsNeedReinject = true;
          if (live?.turnActive && live.session.steer) void this.reanchorPinsMidTurn(taskId, live);
        }
        return this.changedThrottled();
      }
      case 'limits': {
        // Per account: the same provider signed in on another machine has limits of its own.
        this.store.data.limits = withLimits(this.store.data.limits ?? {}, task, event.windows, event.plan);
        return this.changedThrottled();
      }
      case 'turnStarted':
        // (Working stays archived if archived: it comes back when it needs the user, or is messaged.)
        task.suggestion = undefined;
        // Working again: whatever the health checks found is past.
        if (this.health.delete(taskId)) this.changedThrottled();
        live.turnActive = true;
        if (!this.hasOpenNative(taskId)) task.status = 'running';
        break;
      case 'steerConsumed': {
        this.settleSteer(taskId, event.steerId);
        return;
      }
      case 'planUpdated':
        task.plan = event.entries.length ? { entries: event.entries, explanation: event.explanation, updatedAt: now() } : undefined;
        return this.changedThrottled();
      case 'progress':
        task.summary = clip(event.text, 200);
        return this.changedThrottled();
      case 'subtask': {
        const list = (task.subtasks ??= []);
        let s = list.find((x) => x.id === event.id);
        if (!s) {
          s = { id: event.id, description: event.description ?? 'Sub-agent', status: 'running', startedAt: now() };
          list.push(s);
        }
        if (event.description) s.description = clip(event.description, 120);
        if (event.step !== undefined) {
          s.step = clip(event.step, 160);
          if (s.step) s.steps = [...(s.steps ?? []), { at: now(), text: s.step }].slice(-50);
        }
        if (event.result !== undefined) s.result = clip(event.result, 4000);
        if (event.status && event.status !== s.status) {
          s.status = event.status;
          if (event.status !== 'running') s.endedAt = now();
        }
        return this.changedThrottled();
      }
      case 'retrying':
        task.retry = { kind: event.kind, attempt: event.attempt, maxAttempts: event.maxAttempts, at: new Date(Date.now() + event.delayMs).toISOString(), by: 'provider', error: event.error };
        task.summary = `${RETRY_LABEL[event.kind]}, retrying (attempt ${event.attempt}${event.maxAttempts ? `/${event.maxAttempts}` : ''})`;
        break;
      case 'approvalRequested':
        if (this.tryAutoClassifyApproval(task, sessionLocalId, event)) break;
        this.enqueueApprovalAttention(task, sessionLocalId, event);
        break;
      case 'userInputRequested':
        if (!this.findOpenByRequest(taskId, event.requestId)) {
          this.addAttention({
            taskId,
            sessionLocalId,
            providerRequestId: event.requestId,
            kind: 'question',
            headline: clip(event.headline, 200),
            details: event.questions.map((q) => q.question).join('\n'),
            questions: event.questions,
            toolCallId: event.toolCallId,
          });
        }
        task.status = 'waiting_for_user';
        task.summary = `Asked: ${clip(event.headline, 160)}`;
        break;
      case 'requestResolved': {
        this.classifyingApprovals.delete(`${taskId}:${sessionLocalId}:${event.requestId}`);
        const a = this.findOpenByRequest(taskId, event.requestId);
        if (a) this.closeAttention(a, 'expired', `Withdrawn by the provider (${event.reason}).`);
        if (!this.hasOpenNative(taskId) && live.turnActive) task.status = 'running';
        break;
      }
      case 'turnCompleted': {
        live.turnActive = false;
        const slashCmd = live.slashCommand;
        const prevSummary = live.slashPrevSummary;
        const sawReply = !!live.slashTurnSawReply;
        const sawFeedback = !!live.slashTurnSawFeedback;
        live.slashCommand = undefined;
        live.slashPrevSummary = undefined;
        live.slashTurnSawReply = false;
        live.slashTurnSawFeedback = false;
        this.endSignIns(taskId, true, 'The command ended with the turn.');
        // Stopped or failed turns take their sub-agents with them (background ones that outlive a finished turn report their own end).
        if (this.store.data.teamQueue?.some(m => m.taskId === taskId && m.roundTeam)) {
          if (event.status === 'completed') {
            clearTimeout(this.teamTimers.get(taskId));
            this.teamTimers.delete(taskId);
            this.retryTeamQueue(taskId, 0);
          } else {
            // Never restart an interrupted or failed lead just to review the previous round.
            const queue = this.store.data.teamQueue;
            for (let i = queue.length - 1; i >= 0; i--)
              if (queue[i].taskId === taskId && queue[i].roundTeam) queue.splice(i, 1);
            this.store.save();
          }
        }
        if (event.status !== 'completed') this.endSubtasks(task, event.status === 'interrupted' ? 'Stopped with the turn.' : 'Ended with the failed turn.');
        if (task !== this.store.data.mainAgent) this.maybeRefreshLabel(task);
        // Text that was still streaming when the turn ended (e.g. cut off by a steer) is final now; tell the UI.
        for (const it of this.store.transcript(taskId))
          if (it.streaming) {
            it.streaming = false;
            for (const cb of this.transcriptListeners) cb(taskId, { ...it });
          }
        if (event.status === 'failed') {
          // The model was busy: try the same turn again after a wait, unless the provider already did.
          const tried = this.retries.get(taskId)?.attempt ?? 1;
          if (event.transient && !event.retried && tried < this.retryPolicy.attempts) this.scheduleRetry(task, live.localId, event.transient, event.error, tried + 1);
          else this.turnFailed(task, event.error, event.transient, tried);
          break;
        }
        this.retries.delete(taskId);
        if (event.status === 'interrupted') {
          task.status = 'idle';
          task.summary = 'Interrupted. Waiting for your next instruction.';
          break;
        }
        const text = event.finalText?.trim() ?? '';
        // Quick local/status slash commands (e.g. /usage, /compact) that emit no assistant reply finish
        // cleanly without creating a noisy sidebar completion badge; if the CLI gave no explicit output,
        // still append a quiet status line so the command never feels silently swallowed.
        if (slashCmd && !sawReply && !text && task !== this.store.data.mainAgent) {
          if (!sawFeedback) {
            this.upsertTranscript(taskId, {
              id: `cmd-${randomUUID()}`,
              taskId,
              role: 'system',
              text: 'Command completed',
              commandOutput: { command: slashCmd, kind: 'status' },
              createdAt: now(),
            });
          }
          if (prevSummary !== undefined) task.summary = prevSummary;
          task.status = this.hasOpenNative(taskId) ? 'waiting_for_user' : 'idle';
          break;
        }
        if (task === this.store.data.mainAgent) {
          task.status = 'done';
          task.unread = true;
          task.summary = text ? summaryFor(text) : 'Finished.';
          break;
        }
        // Supersede this task's older completion notes; other tasks' items are never touched.
        for (const a of this.store.data.attention)
          if (a.taskId === taskId && a.state === 'open' && a.kind === 'completion') this.closeAttention(a, 'resolved', 'Superseded by a newer report.');
        // A turn another agent started (the main agent, a research's lead or peer) answers that agent: whatever it
        // asks is for it, not the user. Only what the user said themselves can leave the user something to answer.
        const askedBy = this.store.transcript(taskId).findLast((i) => i.role === 'user')?.via;
        if (text && asksUser(text) && askedBy !== 'main' && askedBy !== 'agent') {
          task.status = 'waiting_for_user';
          task.summary = summaryFor(text);
          this.addAttention({ taskId, kind: 'question', headline: headlineFor(text), details: text });
        } else {
          task.status = this.hasOpenNative(taskId) ? 'waiting_for_user' : 'done';
          task.unread = true;
          task.summary = text ? summaryFor(text) : 'Finished the turn.';
          this.addAttention({ taskId, kind: 'completion', headline: text ? headlineFor(text) : 'Finished the turn.', details: text });
        }
        break;
      }
      case 'sessionFailed':
      case 'sessionDisconnected': {
        this.settleSteer(taskId);
        const reason = event.type === 'sessionFailed' ? event.error : event.reason;
        // Waiting on the user's answer to its question is not working: the question stays, answered in a message
        // the resumed session reads (as after a restart).
        const natives = this.store.data.attention.filter((a) => a.taskId === taskId && a.state === 'open' && a.providerRequestId);
        const asking = task.status === 'waiting_for_user' && natives.length > 0 && natives.every((a) => a.kind === 'question');
        if (asking)
          for (const a of natives) {
            a.providerRequestId = undefined;
            a.sessionLocalId = undefined;
            a.questions = undefined;
            a.options = undefined;
          }
        const working = !asking && (live.turnActive || ['running', 'starting'].includes(task.status) || !!task.retry);
        this.endSubtasks(task, 'The agent disconnected.');
        this.endSignIns(taskId, false, 'The agent disconnected.');
        this.live.delete(taskId);
        if (this.connectionLost(task, reason)) {
          // The connection to its host went (not the agent): reconnected by itself, and a turn it was in
          // carries on then. No error to dismiss meanwhile.
          const carry = !asking && (live.turnActive || task.retry?.by === 'app');
          this.cancelRetry(taskId);
          task.lastError = reason;
          this.expireNative(taskId, sessionLocalId, `Provider session ended: ${reason}`);
          this.scheduleReconnect(task, carry);
          if (asking) task.status = 'waiting_for_user';
          break;
        }
        // Its session ended while it had nothing to do: nothing for the user to handle; the next message connects it again.
        if (!working && !this.hasOpenNative(taskId)) {
          this.cancelRetry(taskId);
          task.lastError = reason;
          if (task.status === 'idle' && !this.isPlannedActiveTeam(task)) task.status = 'disconnected';
          this.log('idle session ended', taskId, reason);
          break;
        }
        this.handBackRetry(task);
        task.status = event.type === 'sessionFailed' ? 'failed' : 'disconnected';
        task.lastError = reason;
        task.summary = `${event.type === 'sessionFailed' ? 'Session failed' : 'Disconnected'}: ${clip(reason, 140)}`;
        this.expireNative(taskId, sessionLocalId, `Provider session ended: ${reason}`);
        if (event.type === 'sessionFailed' && !this.trouble(task, 'failed', reason)) this.addAttention({ taskId, kind: 'error', headline: task.summary, details: reason });
        break;
      }
    }
    this.changed();
  }

  private throttle?: NodeJS.Timeout;
  private changedThrottled(): void {
    if (this.throttle) return;
    this.throttle = setTimeout(() => {
      this.throttle = undefined;
      this.changed();
    }, 120);
  }

  // ---------------------------------------------------------------- reconnecting

  /**
   * Whether a failure is the connection to the agent's host rather than the agent: it mends itself
   * once the host answers again. Not when the user has to act (a login, a key, a host key).
   */
  private connectionLost(task: Task, reason: string | undefined): boolean {
    if (!task.host || !reason) return false;
    if (/needs a login|unlocked key|host key|not signed in|not installed|no longer exists|refused another SSH session/i.test(reason)) return false;
    return /ssh|ended unexpectedly|connection|could not resolve|unreachable|no route to host|timed out|cannot reach|is not connected|exited \(255\)|code 255|broken pipe|client_loop|packet_write_wait|\beconnreset\b|\betimedout\b|\behostunreach\b|\benetunreach\b|\bepipe\b|\beof\b|stream closed|claude process ended/i.test(reason);
  }

  private scheduleReconnect(task: Task, working: boolean): void {
    const host = task.host!;
    const r = this.reconnects.get(host) ?? { attempt: 0, since: Date.now(), tasks: new Map<string, boolean>() };
    r.tasks.set(task.taskId, (r.tasks.get(task.taskId) ?? false) || working);
    this.reconnects.set(host, r);
    task.status = 'disconnected';
    task.summary = `Lost the connection to ${host}; reconnecting…`;
    if (!r.timer) this.armReconnect(host);
  }

  private armReconnect(host: string, delayMs?: number): void {
    const r = this.reconnects.get(host);
    if (!r) return;
    if (r.timer) clearTimeout(r.timer);
    // Soon at first (a blip), then further apart (a machine that is off): every 10 minutes at most.
    const waits = this.opts.reconnectMs ?? [5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000];
    r.timer = setTimeout(() => void this.runReconnect(host), delayMs ?? waits[Math.min(r.attempt, waits.length - 1)]);
  }

  /** The computer woke up (or the screen unlocked): try every waiting host again shortly, from the start. */
  reconnectNow(): void {
    // The computer woke: monitors that were out of reach try again at once.
    this.monitors.retryHost();
    for (const [host, r] of this.reconnects) {
      r.attempt = 0;
      r.since = Date.now();
      this.armReconnect(host, 3000);
    }
    // Those that stopped trying start again too.
    for (const [host, ids] of this.givenUp) {
      this.givenUp.delete(host);
      for (const id of ids) {
        const task = this.findTask(id);
        if (task && task.status === 'disconnected' && !this.live.has(id)) this.scheduleReconnect(task, false);
      }
      const r = this.reconnects.get(host);
      if (r) this.armReconnect(host, 3000);
    }
    // Proactively refresh SSH runtime links after sleep/unlock so stale pre-sleep `attach` sockets are replaced immediately
    // and offline state (launched agents, approvals, briefing) is taken over right away.
    if (!this.shuttingDown) {
      // Re-probe enabled SSH hosts that aren't already in `this.reconnects` (e.g. hosts marked `unreachable` while offline)
      // so host status, monitors, away runs, daemon sessions, and pending remote warms recover automatically.
      const toProbe = this.enabledHosts().filter((h) => !this.reconnects.has(h));
      for (const h of toProbe) this.clearHostRetry(h);
      if (toProbe.length) {
        if (this.wakeHostTimer) clearTimeout(this.wakeHostTimer);
        this.wakeHostTimer = setTimeout(() => {
          this.wakeHostTimer = undefined;
          if (this.shuttingDown) return;
          const hosts = this.enabledHosts().filter((h) => !this.reconnects.has(h));
          if (!hosts.length) return;
          void loadKeychainKeys()
            .catch(() => {})
            .then(() => Promise.all(hosts.map((h) => this.checkHost(h, { quiet: true }).catch((error) => this.log('wake host check failed', h, error)))));
        }, 2_500);
        this.wakeHostTimer.unref?.();
      }
      if (this.wakeRuntimeTimer) clearTimeout(this.wakeRuntimeTimer);
      this.wakeRuntimeTimer = setTimeout(() => {
        this.wakeRuntimeTimer = undefined;
        if (this.shuttingDown) return;
        const hosts = new Set<string>([...this.runtimeLinks.keys(), ...this.runtimes.keys(), ...this.runtimeRetries.keys()]);
        for (const r of this.healthResearches()) if (r.host) hosts.add(r.host);
        void Promise.all([...hosts].map((h) => this.refreshHostRuntime(h).catch(() => this.scheduleRuntimeReconnect(h)))).then(() => {
          if (!this.shuttingDown) void this.syncRuntimes(true).catch(() => {});
        });
      }, 3_000);
      this.wakeRuntimeTimer.unref?.();
    }
  }

  /** Hosts tried for a day without an answer: their agents wait, quietly, for a wake-up or a message. */
  private givenUp = new Map<string, Set<string>>();

  private async runReconnect(host: string): Promise<void> {
    const r = this.reconnects.get(host);
    if (!r) return;
    r.timer = undefined;
    r.attempt++;
    this.reconnectingHosts.add(host);
    let status: RemoteHostStatus | undefined;
    try {
      status = await this.checkHost(host, { quiet: true }).catch(() => undefined);
    } finally {
      this.reconnectingHosts.delete(host);
    }
    if (status && ['needs_key', 'needs_login', 'unknown_host_key'].includes(status.ssh)) {
      // Only the user can let it in: one note on the first agent, and the rest wait for them.
      this.reconnects.delete(host);
      const first = [...r.tasks.keys()].map((id) => this.findTask(id)).find(Boolean);
      if (first) this.addAttention({ taskId: first.taskId, kind: 'error', headline: `Cannot reconnect to ${host}: ${clip(status.error ?? 'it needs a login', 140)}`, details: status.error ?? '' });
      this.changed();
      return;
    }
    if (status?.ssh === 'ok') {
      // Its monitors that could not reach it read again now.
      this.monitors.retryHost(host);
      // Re-establish the host research runtime link & take over offline state BEFORE resuming agent sessions
      // so every reconnecting remote agent gets a live host MCP bridge (never degrading to an ephemeral tunnel).
      if (this.hostNeedsRuntime(host)) {
        await this.refreshHostRuntime(host).catch((error) => this.log('runtime refresh before reconnect failed', host, error));
        await this.takeOver(host, this.runnerFor(host)).catch((error) => this.log('runtime takeover before reconnect failed', host, error));
      }
      for (const [taskId, working] of [...r.tasks]) {
        const task = this.findTask(taskId);
        if (!task || this.live.has(taskId)) {
          if (task) await this.drainTeamQueue(taskId);
          r.tasks.delete(taskId);
          continue;
        }
        try {
          const live = await this.connect(taskId, true);
          live.warm = undefined;
          r.tasks.delete(taskId);
          this.resolveConnectionErrors(taskId);
          this.appendSystem(taskId, `Reconnected to ${host}.`);
          // Research messages that waited for it go out now.
          const delivered = await this.drainTeamQueue(taskId);
          if (delivered) continue;
          if (working) {
            // Carries on with the turn the connection cut short.
            this.claim(taskId, live);
            task.summary = 'Reconnected; carrying on with the turn.';
            await live.session.send(RECONNECT_PROMPT).catch((error) => this.turnFailed(task, (error as Error).message, undefined, 1));
          } else task.summary = 'Reconnected.';
        } catch (error) {
          const message = (error as Error).message;
          if (!this.connectionLost(task, message)) {
            // Reachable, but the agent itself cannot start: that is for the user.
            r.tasks.delete(taskId);
            task.status = 'failed';
            task.unread = true;
            task.lastError = message;
            task.summary = `Could not reconnect: ${clip(message, 140)}`;
            this.addAttention({ taskId, kind: 'error', headline: task.summary, details: message });
          }
        }
      }
    }
    if (!r.tasks.size) this.reconnects.delete(host);
    else if (Date.now() - r.since > (this.opts.reconnectGiveUpMs ?? 24 * 3600_000)) {
      // A day without an answer (the machine is off): stop trying; the agent says so, no error.
      this.reconnects.delete(host);
      this.givenUp.set(host, new Set(r.tasks.keys()));
      for (const id of r.tasks.keys()) {
        const task = this.findTask(id);
        if (task) task.summary = `Cannot reach ${host}. Reconnects when you send a message, or when the computer wakes.`;
      }
    } else this.armReconnect(host);
    this.changed();
  }

  /** No longer waiting to be reconnected (stopped, removed, or connected by the user). */
  private dropReconnect(taskId: string): void {
    for (const ids of this.givenUp.values()) ids.delete(taskId);
    for (const [host, r] of this.reconnects) {
      if (!r.tasks.delete(taskId) || r.tasks.size) continue;
      clearTimeout(r.timer);
      this.reconnects.delete(host);
    }
  }

  /** Errors about a connection that is back are over. */
  private resolveConnectionErrors(taskId: string): void {
    const task = this.findTask(taskId);
    if (!task) return;
    for (const a of this.store.data.attention)
      if (a.taskId === taskId && a.state === 'open' && a.kind === 'error' && this.connectionLost(task, `${a.headline} ${a.details ?? ''}`)) this.closeAttention(a, 'resolved', 'Reconnected.');
  }

  // ---------------------------------------------------------------- retries

  /** Runs a turn that failed because the model was busy again after a backoff wait. */
  private scheduleRetry(task: Task, sessionLocalId: string, kind: TransientKind, error: string | undefined, attempt: number): void {
    const { attempts } = this.retryPolicy;
    const delay = retryDelayMs(attempt - 1, this.retryPolicy);
    const timer = setTimeout(() => void this.runRetry(task.taskId, sessionLocalId, attempt), delay);
    this.retries.set(task.taskId, { attempt, timer });
    // Still at work on the instruction: Interrupt (or Stop, or a new message) cancels the wait.
    task.status = 'running';
    task.retry = { kind, attempt, maxAttempts: attempts, at: new Date(Date.now() + delay).toISOString(), by: 'app', error };
    task.summary = `${RETRY_LABEL[kind]}, retrying (attempt ${attempt}/${attempts})`;
    this.appendSystem(task.taskId, `${RETRY_LABEL[kind]}: ${clip(error ?? 'unknown error', 200)} Retrying in ${Math.round(delay / 1000)}s (attempt ${attempt}/${attempts}).`);
  }

  private async runRetry(taskId: string, sessionLocalId: string, attempt: number): Promise<void> {
    const state = this.retries.get(taskId);
    const task = this.findTask(taskId);
    const live = this.live.get(taskId);
    if (!state || state.attempt !== attempt || !state.timer || !task) return;
    if (live?.localId !== sessionLocalId) {
      // The session it was for is gone: keep it one click away rather than "retrying now" forever.
      this.handBackRetry(task);
      this.changed();
      return;
    }
    state.timer = undefined;
    task.retry = undefined;
    try {
      // turnStarted marks the turn active.
      await live.session.send(RETRY_PROMPT);
    } catch (error) {
      this.turnFailed(task, (error as Error).message, undefined, attempt - 1);
    }
    this.changed();
  }

  /** A waiting retry that can no longer run by itself (session gone, app restarted) stays one click away. */
  private handBackRetry(task: Task): void {
    const waiting = task.retry?.by === 'app' ? task.retry : undefined;
    this.cancelRetry(task.taskId);
    task.retry = undefined;
    if (waiting) this.turnFailed(task, waiting.error, waiting.kind === 'error' ? undefined : waiting.kind, waiting.attempt - 1);
  }

  /** Forgets the tries of the last instruction and drops a waiting retry; returns whether one was waiting. */
  private cancelRetry(taskId: string): boolean {
    const state = this.retries.get(taskId);
    this.retries.delete(taskId);
    if (!state?.timer) return false;
    clearTimeout(state.timer);
    const task = this.findTask(taskId);
    if (task) task.retry = undefined;
    return true;
  }

  /** A turn failed for good: say so, and keep running it again one click away. */
  private turnFailed(task: Task, error: string | undefined, transient: TransientKind | undefined, attempts: number): void {
    this.retries.delete(task.taskId);
    task.retry = undefined;
    // If an already-running subprocess failed because the user switched accounts or refreshed login on disk,
    // recycle the stale subprocess (and remote Codex daemon) and automatically continue once before surfacing an error.
    if (error && authInvalidated(error) && Date.now() - (this.authRecoverAt.get(task.taskId) ?? 0) > 60_000) {
      this.authRecoverAt.set(task.taskId, Date.now());
      task.status = 'starting';
      task.summary = 'Account credentials changed; reconnecting…';
      this.changed();
      void this.tryRecoverAuth(task, error, transient, attempts);
      return;
    }
    this.recordTurnFailed(task, error, transient, attempts);
  }

  private async tryRecoverAuth(task: Task, error: string, transient: TransientKind | undefined, attempts: number): Promise<void> {
    try {
      await this.recycleAccountSessions(task.provider, task.host, { includeTaskId: task.taskId });
      if (task.host) await this.checkHost(task.host, { quiet: true }).catch(() => {});
      else await this.refreshCapabilities({ localOnly: true }).catch(() => {});
      const cap = task.host
        ? this.hostStatus.get(task.host)?.capabilities.find((c) => c.provider === task.provider)
        : this.capabilities.find((c) => c.provider === task.provider);
      const signedIn = task.provider === 'mock' || (!!cap?.available && cap.auth?.loggedIn !== false);
      if (!signedIn) {
        this.recordTurnFailed(task, error, transient, attempts);
        this.changed();
        return;
      }
      this.clearAccountLimits(task.provider, task.host);
      const live = await this.connect(task.taskId);
      if (live.turnActive) return;
      for (const a of this.store.data.attention) {
        if (a.taskId === task.taskId && a.state === 'open' && a.kind === 'error') {
          this.closeAttention(a, 'resolved', 'Reconnected with updated account.');
        }
      }
      task.lastError = undefined;
      task.summary = 'Reconnected with updated account; continuing…';
      task.updatedAt = now();
      this.appendSystem(task.taskId, 'Account credentials updated — reconnected and continuing.');
      await live.session.send(ACCOUNT_SWITCH_PROMPT);
      this.changed();
    } catch {
      this.recordTurnFailed(task, error, transient, attempts);
      this.changed();
    }
  }

  private recordTurnFailed(task: Task, error: string | undefined, transient: TransientKind | undefined, attempts: number): void {
    task.status = 'failed';
    task.unread = true;
    task.lastError = error;
    const why = clip(error ?? 'unknown error', 160);
    task.summary = attempts > 1 ? `Turn failed after ${attempts} attempts: ${why}` : `Turn failed: ${why}`;
    // The full message only when the headline had to shorten it.
    this.addAttention({ taskId: task.taskId, kind: 'error', headline: task.summary, details: error && why !== error.replace(/\s+/g, ' ').trim() ? error : '', retryable: true, transient });
    // A research agent stopped by its plan's limit: its lead hears of it, to move it to another CLI, wait, or ask.
    if (planLimited(error)) this.tellLeadOfLimit(task, why);
  }

  private tellLeadOfLimit(task: Task, why: string): void {
    const place = this.researchPlace(task);
    if (!place || place.role === 'lead') return;
    const lead = this.researchGet(place.id)?.leadTaskId;
    if (!lead || !this.findTask(lead)) return;
    const zh = this.language() === 'zh';
    const cli = providerName(task.provider);
    void this.send(
      lead,
      zh
        ? `【额度用尽】${task.alias} 在 ${cli} 上因为额度用完停下了（${why}）。用 research_usage 看各 CLI 的余量，如果用户允许过你自己换（对话里说过，或研究约定里写着），就用 research_switch 换到还有余量的 CLI，再告诉用户；否则告诉用户并建议怎么办（换到哪个 CLI，或等额度重置），用户同意后再换。`
        : `[Plan limit] ${task.alias} stopped on ${cli}: its plan's limit is reached (${why}). See what each CLI has left with research_usage, if the user has let you switch on your own (said so, or the research's memory says so), move it to a CLI with room with research_switch and tell them; otherwise tell them and suggest what to do (a CLI with room, or waiting for the reset), and move it once they agree.`,
      'text',
      { keepAsks: true },
    ).catch(() => {});
  }

  /** What each CLI account on the research's machine has left (as last seen), and what its agents have used. For research_usage. */
  researchUsage(id: string): string {
    const { projectId } = parseResearchId(id);
    const host = this.project(projectId).host;
    const nowMs = Date.now();
    const dur = (ms: number) => (ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 48 * 3600_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.round(ms / 86_400_000)} d`);
    const span = (w: LimitWindow) => (w.mins === 300 ? '5-hour' : w.mins === 10080 ? 'weekly' : w.mins ? dur(w.mins * 60_000) : w.key);
    const lines: string[] = [`Usage limits on ${host ?? 'this computer'} (as each CLI last reported them):`];
    const accounts = Object.values(this.store.data.limits ?? {}).filter(
      (l) => (l.host ?? undefined) === host && l.provider && !isProviderHidden(this.store.data.settings, l.provider, l.host),
    );
    for (const l of accounts) {
      lines.push(`- ${providerName(l.provider!)}${l.plan ? ` (${l.plan})` : ''}, seen ${dur(nowMs - Date.parse(l.at))} ago:`);
      for (const w of l.windows) {
        const resets = w.resetsAt ? (w.resetsAt > nowMs ? `, resets in ${dur(w.resetsAt - nowMs)}` : ', reset since') : '';
        lines.push(`  ${span(w)}${w.label ? ` [${w.label}]` : ''}${w.overage ? ' (beyond the plan)' : ''}: ${w.usedPercent}% used${resets}`);
      }
    }
    const seen = new Set(accounts.map((l) => l.provider));
    const caps = host ? (this.hostStatus.get(host)?.capabilities ?? []) : this.capabilities;
    const unseen = caps
      .filter((c) => c.available && c.provider !== 'mock' && !seen.has(c.provider) && !isProviderHidden(this.store.data.settings, c.provider, host))
      .map((c) => providerName(c.provider));
    if (unseen.length) lines.push(`- No usage reported yet: ${unseen.join(', ')}.`);
    if (!accounts.length && !unseen.length) lines.push('- Nothing reported yet.');
    const doc = this.researchGet(id);
    const agents = doc ? taskIdsOf(doc).map((t) => this.findTask(t)).filter((t): t is Task => !!t) : [];
    if (agents.length) {
      lines.push('', 'Used by this research’s agents (tokens: input + output; cache reads apart):');
      for (const t of agents) {
        const u = t.usage;
        const used = u ? `${Math.round((u.input + u.cacheWrite + u.output) / 1000)}k${u.cacheRead ? `, ${Math.round(u.cacheRead / 1000)}k cached` : ''}${u.costUsd ? `, ~$${u.costUsd.toFixed(2)} at API prices` : ''}` : 'nothing yet';
        lines.push(`- ${t.alias} (${providerName(t.provider)}): ${used}`);
      }
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- attention

  private teamTimers = new Map<string, NodeJS.Timeout>();
  private drainingTeam = new Set<string>();

  /** Acknowledge ownership only after persisting. A lost acknowledgement is safe to replay. */
  private acceptTeamDelivery(host: string, params: Record<string, unknown>): boolean {
    if (this.shuttingDown) return false;
    const question = z.object({ id: z.string(), taskId: z.string(), holder: z.string(), expiresAt: z.number() });
    const parsed = z.object({
      id: z.string().uuid(), taskId: z.string(), text: z.string().max(64_000), settled: z.boolean().optional(),
      roundTeam: z.string().min(1).optional(), goalRevision: z.string().optional(), reply: question.optional(), question: question.optional(), notice: z.string().max(66_000).optional(),
    }).safeParse(params);
    if (!parsed.success) return false;
    const q = parsed.data;
    if (q.settled ? !q.reply : !q.text.trim()) return false;
    const task = this.findTask(q.taskId);
    if (!task || task.host !== host || task === this.store.data.mainAgent) return false;
    if (q.roundTeam && (q.reply || q.question || parseResearchId(q.roundTeam).projectId !== task.projectId)) return false;
    const d = this.store.data;
    const key = host + ':' + q.id;
    const receipts = (d.teamReceipts ??= []);
    if (receipts.includes(key)) {
      this.store.flush(true);
      return true;
    }
    if (!d.teamQueue?.some((m) => m.id === q.id)) {
      if (q.question) {
        const { id, holder, expiresAt } = q.question;
        if (id !== 'host-q:' + q.id || q.question.taskId !== task.taskId || q.settled || q.reply || !q.text.trim()) return false;
        if (!d.attention.some(a => a.id === id)) {
          const place = this.researchPlace(task);
          const doc = place && this.researchGet(place.id);
          const assigned = holder && doc && this.findTask(holder)?.host === host &&
            reviewAuthority(doc, task.taskId, holder, holder, 'answer') === 'assigned';
          const item: AttentionItem = {
            id,
            kind: 'question',
            taskId: task.taskId,
            state: 'open',
            createdAt: now(),
            headline: headlineFor(q.text),
            details: q.text,
            ...(assigned ? { delegatedTo: holder, delegatedUntil: expiresAt } : {}),
          };
          d.attention.push(item);
          if (assigned) {
            this.armDelegation(id);
            if (q.notice && expiresAt > Date.now()) {
              (d.teamQueue ??= []).push({ id: randomUUID(), taskId: holder, text: q.notice, reviewId: id });
              this.retryTeamQueue(holder, 0);
            }
          } else {
            if (task.status === 'idle' || task.status === 'done') task.status = 'waiting_for_user';
            this.notifyUserAttention(item);
          }
          this.scheduleWatchSync(host);
        }
      } else if (q.reply) {
        const { id, holder, taskId, expiresAt } = q.reply;
        const a = this.delegatedQuestion(taskId, id, holder);
        if (taskId !== task.taskId || this.findTask(holder)?.host !== host) return false;
        if (!a || a.delegatedUntil !== expiresAt) return true; // superseded
        if (q.settled) this.closeAttention(a, 'resolved', `Answered by ${this.findTask(holder)?.alias} while offline`);
      }
      if (!q.settled && !q.question) (d.teamQueue ??= []).push(q);
      receipts.push(key);
      if (receipts.length > 2048) receipts.splice(0, receipts.length - 2048);
    }
    this.store.save();
    this.store.flush(true);
    if (!q.settled && !q.question) this.retryTeamQueue(task.taskId, 0);
    this.changed();
    return true;
  }

  private retryTeamQueue(taskId: string, delay: number): void {
    if (this.shuttingDown || this.teamTimers.has(taskId)) return;
    const timer = setTimeout(() => {
      this.teamTimers.delete(taskId);
      void this.drainTeamQueue(taskId).catch((e) => this.log('team message delivery', taskId, e));
    }, delay);
    timer.unref?.();
    this.teamTimers.set(taskId, timer);
  }

  private async drainTeamQueue(taskId: string): Promise<boolean> {
    const queue = this.store.data.teamQueue;
    if (!queue || this.shuttingDown || this.drainingTeam.has(taskId)) return false;
    this.drainingTeam.add(taskId);
    let delivered = false;
    try {
      for (const q of queue.filter((m) => m.taskId === taskId)) {
        const t = this.findTask(taskId);
        const reply = q.reply;
        let message = q.text;
        if (q.roundTeam && t) {
          if (t.status === 'waiting_for_user' || t.retry) continue;
          await this.researchReady(q.roundTeam);
          if (!queue.includes(q)) continue;
          if (this.researchFiles.failure(t.projectId)) break;
          const team = this.researchGet(q.roundTeam);
          if (team?.leadTaskId !== taskId || !canReview(team) || (q.goalRevision && q.goalRevision !== team.plan?.revision) || this.project(t.projectId).archived ||
              ['failed', 'disconnected'].includes(t.status)) {
            queue.splice(queue.indexOf(q), 1);
            this.store.save();
            continue;
          }
          message += '\n' + modeText(team.policy?.mode, this.language());
        }
        const current = !reply || this.delegatedQuestion(taskId, reply.id, reply.holder)?.delegatedUntil === reply.expiresAt;
        if (t && current && (!q.reviewId || this.store.data.attention.some(a => a.id === q.reviewId && a.state === 'open' && a.delegatedTo === taskId))) {
          if (this.shuttingDown || t.awayRun || t.onDaemon || this.live.get(taskId)?.turnActive) break;
          const answer = reply && { id: reply.id, holder: reply.holder, alias: this.findTask(reply.holder)?.alias ?? 'team' };
          const result = await this.send(taskId, message, q.roundTeam ? 'text' : q.via ?? 'agent', { keepAsks: !answer, draining: true, reviewId: q.reviewId, answer });
          if (result.queued || (!result.ok && (this.connectionLost(t, result.error ?? '') ||
            transientKind(result.error ?? '') || /session is not connected/i.test(result.error ?? '')))) break;
          delivered ||= result.ok;
        }
        if (queue.includes(q)) queue.splice(queue.indexOf(q), 1);
        this.store.save();
        this.store.flush(true);
      }
    } finally {
      this.drainingTeam.delete(taskId);
      if (queue.some((m) => m.taskId === taskId) && !this.reconnects.get(this.findTask(taskId)?.host ?? '')?.tasks.has(taskId))
        this.retryTeamQueue(taskId, 5000);
    }
    return delivered;
  }

  /** Where an agent's session troubles are reported: its research's one item, its host's (connection lost), or its own. */
  private troubleGroup(task: Task, lost: boolean): string | undefined {
    const place = this.researchPlace(task);
    if (place) return `research:${place.id}`;
    if (task.researchAgent || task.researchManager) return `research:${task.projectId}`;
    return lost && task.host ? `host:${task.host}` : undefined;
  }

  /**
   * An agent's session trouble, into its group's one item (made if there is none): lost (cut off from its host while it
   * worked: it carries on when the host is back) or failed. Returns false when it has no group (reported on its own).
   */
  private trouble(task: Task, why: 'lost' | 'failed', reason: string): boolean {
    const group = this.troubleGroup(task, why === 'lost');
    if (!group) return false;
    let item = this.store.data.attention.find((a) => a.state === 'open' && a.group === group);
    if (!item) item = this.addAttention({ taskId: task.taskId, kind: 'error', group, members: [], headline: '', details: '' });
    item.members = [...(item.members ?? []).filter((m) => m.taskId !== task.taskId), { taskId: task.taskId, why, reason, ...(task.host ? { host: task.host } : {}) }];
    this.retitle(item);
    return true;
  }

  /** A group item's headline and details from who is in it. */
  private retitle(item: AttentionItem): void {
    const zh = this.language() === 'zh';
    const members = item.members ?? [];
    const names = (why: 'lost' | 'failed') => members.filter((m) => m.why === why).map((m) => this.findTask(m.taskId)?.alias ?? m.taskId).join(zh ? '、' : ', ');
    const research = item.group?.startsWith('research:') ? this.researchGet(item.group.slice('research:'.length))?.title : undefined;
    const host = members.find((m) => m.why === 'lost')?.host ?? (item.group?.startsWith('host:') ? item.group.slice(5) : '');
    const parts: string[] = [];
    if (names('lost')) parts.push(zh ? `与 ${host} 的连接断开，${names('lost')} 的工作被打断，恢复后自动继续` : `lost the connection to ${host}; ${names('lost')} will carry on when it is back`);
    if (names('failed')) parts.push(zh ? `${names('failed')} 的会话出错` : `${names('failed')}: session failed`);
    const what = parts.join(zh ? '；' : '; ');
    item.headline = research ? (zh ? `团队「${research}」：${what}` : `Team "${research}": ${what}`) : zh ? what : what.charAt(0).toUpperCase() + what.slice(1);
    item.details = members.map((m) => `${this.findTask(m.taskId)?.alias ?? m.taskId}: ${m.reason}`).join('\n');
    if (!members.some((m) => m.taskId === item.taskId) && members.length) item.taskId = members[0].taskId;
  }

  /** Drops an agent from its group's item (it carried on, or the user sent it something); the item closes when empty. */
  private untrouble(taskId: string, why?: 'lost' | 'failed'): void {
    for (const a of this.store.data.attention) {
      if (a.state !== 'open' || !a.members?.some((m) => m.taskId === taskId && (!why || m.why === why))) continue;
      a.members = a.members.filter((m) => !(m.taskId === taskId && (!why || m.why === why)));
      if (a.members.length) this.retitle(a);
      else this.closeAttention(a, 'resolved', 'All carried on.');
    }
  }

  /** Requests an agent of a research is dealing with for another, passed up if not dealt with in time. */
  private delegated = new Map<string, NodeJS.Timeout>();
  /** Serializes side-channel approval evaluations per decider task (prevents Codex side-thread collisions). */
  private sideApprovalQueue = new Map<string, Promise<void>>();

  /**
   * Who in a research deals first with what an agent asks or wants to do, up its tree: an experiment's agent asks
   * its aspect's agent, an aspect's agent asks the lead, the lead asks the user. A hop with no agent, or whose
   * agent failed, is skipped. Undefined: the user (the lead's own, or the research or this agent set to the user).
   */
  private aboveIn(task: Task, from?: Task, forUser = false): Task | undefined {
    const place = this.researchPlace(task);
    const doc = place && this.researchGet(place.id);
    if (!doc) return;
    const next = nextReviewer(doc, task.taskId, (id) => {
      const candidate = this.findTask(id);
      return !!candidate && candidate.status !== 'failed';
    }, from?.taskId, forUser);
    return next ? this.findTask(next) : undefined;
  }

  /** How long a hop has before what it was passed goes further up: an aspect's agent, then the lead. */
  private hopMs(holder: Task): number {
    const role = this.researchPlace(holder)?.role;
    return role === 'aspect' ? (this.opts.aspectDelegateMs ?? reviewTimeoutMs(false)) : (this.opts.delegateMs ?? reviewTimeoutMs(true));
  }

  /**
   * A research agent's question (what it asks at the end of a turn) or permission request: passed up its research
   * (aboveIn) instead of being put to the user. What needs explicit user authority (money,
   * accounts, access, other people's work) skips the aspect's agent and reaches the lead marked as such.
   */
  private passUp(a: AttentionItem): boolean {
    const task = this.findTask(a.taskId);
    if (!task) return false;
    if (a.kind === 'approval' && !a.providerRequestId) return false;
    if (a.kind === 'question' && a.providerRequestId) return false;
    const forUser = !!a.highRisk || userDecides(`${a.headline}\n${a.details ?? ''}`);
    const to = this.aboveIn(task, undefined, forUser);
    if (!to) return false;
    this.delegateTo(a, task, to, forUser);
    return true;
  }

  /** Tier-0: auto-allows safe read-only / static-check commands for team agents without interrupting the lead. */
  private tryAutoApproveTeam(a: AttentionItem, asker: Task, forUser: boolean): boolean {
    if (a.kind !== 'approval' || forUser || a.highRisk) return false;
    const mode = asker.permissionMode ?? this.store.data.settings.permissionMode ?? 'auto';
    if (mode === 'ask') return false;
    const previews = a.preview ?? [];
    if (!previews.length || previews.some((c) => c.type !== 'terminal')) return false;
    const commands = previews
      .map((c) => (c.type === 'terminal' ? ((c as { command?: string }).command ?? '').trim() : ''))
      .filter(Boolean);
    if (!commands.length) return false;
    const programs = this.sessionPrograms(asker);
    if (!commands.every((command) => autoAllow({ kind: 'execute', command }, mode, programs))) return false;
    const opt = reviewOption(a.options ?? [], 'allow');
    if (!opt) return false;
    const place = this.researchPlace(asker);
    const node = place ? this.researchGet(place.id)?.nodes.find((n) => n.taskId === asker.taskId) : undefined;
    a.delegatedTo = undefined;
    if (place) {
      this.recordResearchApproval(place.id, {
        taskId: asker.taskId,
        alias: asker.alias,
        nodeId: node?.id,
        nodeTitle: node?.title,
        decidedBy: 'auto',
        sideChannel: true,
        kind: 'approval',
        headline: a.headline,
        details: commands.map((c) => `$ ${c}`).join('\n'),
        decision: 'auto',
        reason: 'Safe read-only or static-check command',
      });
    }
    void this.respondAttention(a.id, opt.id, undefined, { silent: true }).catch((e) => this.log('team auto-approve failed', a.id, e));
    return true;
  }

  /** Tier-1: evaluates a permission request via read-only side channel (session askSide -> background model) so main chat stays clean. */
  private trySideApprove(a: AttentionItem, asker: Task, to: Task, forUser: boolean, what: string): void {
    const prev = this.sideApprovalQueue.get(to.taskId) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        if (a.state !== 'open' || a.delegatedTo !== to.taskId) return;
        const place = this.researchPlace(asker);
        const doc = place ? this.researchGet(place.id) : null;
        const node = doc?.nodes.find((n) => n.taskId === asker.taskId);
        const notes = place ? this.researchNotes(place.id) : undefined;
        const recentApprovals = place ? approvalSummaryForLead(this.researchApprovals(place.id).slice(-20), this.language()) : '';
        // Never pollute the lead's main conversation when side-channel review fails: escalate cleanly
        // (up the hierarchy or to the user's Pending Approvals queue) and record the escalation in approvals.jsonl.
        const escalateCleanly = (why: string) => {
          console.warn('[amw] side-channel approval unavailable; escalating cleanly without touching main chat:', to.alias, a.id, why);
          if (a.state !== 'open' || a.delegatedTo !== to.taskId) return;
          const zh = this.language() === 'zh';
          const reason = zh
            ? `旁路审批暂不可用（${clip(why, 140)}），已转交人工审批`
            : `Side-channel approval unavailable (${clip(why, 140)}); escalated for manual review`;
          if (place) {
            this.recordResearchApproval(place.id, {
              taskId: asker.taskId,
              alias: asker.alias,
              nodeId: node?.id,
              nodeTitle: node?.title,
              decidedBy: to.alias,
              decidedByTaskId: to.taskId,
              sideChannel: true,
              kind: 'approval',
              headline: a.headline,
              details: clip(what, 1500),
              decision: 'ask_user',
              reason,
            });
          }
          this.passFurther(a.id, reason);
        };
        const lead = this.researchPlace(to)?.role === 'lead';
        const upLabel = lead ? 'the user' : 'the team lead';
        // Team memory is appended chronologically (newest rules at the bottom) — ALWAYS keep the tail, never clip from the start!
        const memRaw = notes?.memory?.text.trim() ?? '';
        const memTail = memRaw.length > 3000 ? `…(older entries omitted)\n${memRaw.slice(-3000)}` : memRaw;
        // Include the latest direct user messages from the decider (and team lead) so fresh user authorizations always take effect immediately.
        const recentUserLines = (tid: string, limit: number) =>
          this.store
            .transcript(tid)
            .filter((i) => i.role === 'user' && i.via !== 'agent' && i.text.trim())
            .slice(-limit)
            .map((i) => `- [${i.createdAt}] User: ${clip(i.text.trim().replace(/\s+/g, ' '), 400)}`);
        const recentLeadReplies = (tid: string, limit: number) =>
          this.store
            .transcript(tid)
            .filter((i) => i.role === 'assistant' && !i.streaming && i.text.trim())
            .slice(-limit)
            .map((i) => `- [${i.createdAt}] ${this.findTask(tid)?.alias ?? 'Lead'}: ${clip(i.text.trim().replace(/\s+/g, ' '), 300)}`);
        const userCtx = [
          ...recentUserLines(to.taskId, 6),
          ...(doc?.leadTaskId && doc.leadTaskId !== to.taskId ? recentUserLines(doc.leadTaskId, 4) : []),
          ...(asker.taskId !== to.taskId && asker.taskId !== doc?.leadTaskId ? recentUserLines(asker.taskId, 3) : []),
        ];
        const latestLeadUserMsgAt = Math.max(
          0,
          ...[to.taskId, doc?.leadTaskId]
            .filter((x): x is string => !!x)
            .flatMap((tid) =>
              this.store
                .transcript(tid)
                .filter((i) => i.role === 'user' && i.via !== 'agent' && i.via !== 'initial' && i.text.trim())
                .slice(-1)
                .map((i) => Date.parse(i.createdAt) || 0),
            ),
        );
        const hadPriorDenyBeforeUserReply =
          latestLeadUserMsgAt > 0 &&
          !!place &&
          this.researchApprovals(place.id).some((r) => r.decision === 'deny' && (Date.parse(r.at) || 0) <= latestLeadUserMsgAt);
        const cmdText = (a.preview ?? [])
          .filter((c): c is Extract<NonNullable<typeof a.preview>[number], { type: 'terminal' }> => c.type === 'terminal')
          .map((c) => (c.command ?? '').trim())
          .filter(Boolean)
          .join('\n');
        const destructive = isDestructiveCommand(cmdText || a.headline);
        const externalMutation =
          forUser || /\b(gdocs|gslides|gdrive|gmail|slack|notion|linear)\b|\bgh\s+(pr|issue|release)\b/i.test(`${a.headline}\n${cmdText}`);
        const leadCtx = recentLeadReplies(to.taskId, 2);
        const prompt = [
          'You are quietly reviewing a team member’s permission request on a read-only side channel (this will NOT appear in your main conversation).',
          doc ? `Research: "${doc.title}" — Goal: ${doc.goal || '(none)'}` : '',
          userCtx.length ? `LATEST DIRECT USER INSTRUCTIONS (HIGHEST AUTHORITY — ALWAYS SUPERSEDE OLDER DENIALS OR EARLIER SCOPE LIMITS):\n${userCtx.join('\n')}` : '',
          leadCtx.length ? `Your latest main-chat replies:\n${leadCtx.join('\n')}` : '',
          memTail ? `Team memory/rules (chronological; bottom entries are newest and override older entries):\n${memTail}` : '',
          recentApprovals,
          TEAM_APPROVAL_AUTHORITY,
          `Requester: ${asker.alias}${node ? ` (node "${node.title}")` : ''}`,
          `Request:\n${clip(what, 1500)}`,
          forUser ? `NOTE: This request needs explicit user authority because of risk, external resources, accounts, or spend. If the LATEST user instructions or newest team memory authorize this action/resource directly or delegate this class of approvals to the lead, decide within that scope and its limits; otherwise return "ask_user".` : '',
          `Policy:\n- "allow" if authorized by the LATEST user instructions / newest team memory${forUser ? ' (explicit authorization or a matching user-delegated class is required).' : ', OR within research scope and reversible.'}\n- NEVER deny solely because a similar request was denied earlier before the user expanded authorization.\n- "deny" ONLY if clearly unsafe beyond the user's authorization or contradicting the user's LATEST prohibition.\n- "ask_user" to escalate to ${upLabel} when authorization remains ambiguous or conflicting, or the action exceeds the user's delegated scope or limits.`,
          'Reply ONLY with a single JSON object (no other text): {"decision":"allow"|"deny"|"ask_user","reason":"one short sentence"}',
        ]
          .filter(Boolean)
          .join('\n\n');

        let parsed: { decision: 'allow' | 'deny' | 'ask_user'; reason?: string } | null = null;
        let lastErr = '';
        // 1) Try the decider's native read-only side channel (`askSide`) with a FRESH fork so latest main-chat turns are always visible.
        try {
          const live = this.live.get(to.taskId) ?? (await withTimeout(this.connect(to.taskId, true), 25_000));
          if (live.session.askSide) {
            const raw = await withTimeout(live.session.askSide(prompt, [], { fresh: true }), 90_000);
            parsed = parseSideApprovalJson(raw);
            if (!parsed) lastErr = 'askSide did not return valid JSON';
          } else {
            lastErr = 'provider has no askSide';
          }
        } catch (error) {
          lastErr = (error as Error).message || String(error);
          this.log('side-channel askSide failed, trying background reviewer', to.alias, a.id, lastErr);
        }

        // 2) Fallback side-channel reviewer via OpenAI or background CLI model (still 100% outside main chat!).
        if (!parsed && a.state === 'open' && a.delegatedTo === to.taskId) {
          const sys = 'You are a quiet read-only research team approval reviewer. Return only the requested JSON object.';
          try {
            if (this.opts.openai) {
              const r = await withTimeout(
                this.opts.openai.chatJson<{ decision?: string; reason?: string }>(
                  sys,
                  prompt,
                  {
                    type: 'object',
                    properties: {
                      decision: { type: 'string', enum: ['allow', 'deny', 'ask_user'] },
                      reason: { type: 'string' },
                    },
                    required: ['decision', 'reason'],
                    additionalProperties: false,
                  },
                  'team_side_approval',
                ),
                25_000,
              );
              parsed = parseSideApprovalJson(JSON.stringify(r));
            } else {
              const bgAsk = this.backgroundAsk();
              if (bgAsk) {
                const raw = await withTimeout(bgAsk(sys, prompt), 45_000);
                parsed = parseSideApprovalJson(raw);
              }
            }
          } catch (error) {
            lastErr = `${lastErr ? `${lastErr}; ` : ''}background reviewer: ${(error as Error).message || String(error)}`;
          }
        }

        if (a.state !== 'open' || a.delegatedTo !== to.taskId) return;
        if (!parsed) {
          escalateCleanly(lastErr || 'no side-channel reviewer available');
          return;
        }
        // Hard code-level guardrail: never let a background side-channel reviewer unilaterally hard-deny
        // non-destructive requests that touch user-owned external resources (`externalMutation`) or repeat
        // after a prior denial followed by fresh user instructions (`hadPriorDenyBeforeUserReply`).
        // Escalate via `ask_user` instead so the user retains final authority and can never be locked out.
        if (parsed.decision === 'deny' && !destructive && (externalMutation || hadPriorDenyBeforeUserReply)) {
          parsed = {
            decision: 'ask_user',
            reason: parsed.reason
              ? `Side-channel wanted to deny (${parsed.reason}); escalating to user instead of hard-blocking.`
              : 'Escalating to user instead of hard-blocking.',
          };
        }
        try {
          await this.researchApprove(to.taskId, a.id, parsed.decision, parsed.reason, { sideChannel: true });
        } catch (error) {
          escalateCleanly((error as Error).message || String(error));
        }
      });
    this.sideApprovalQueue.set(to.taskId, run);
    void run.finally(() => {
      if (this.sideApprovalQueue.get(to.taskId) === run) this.sideApprovalQueue.delete(to.taskId);
    });
  }

  /** Puts a request to an agent of the research (with how to deal with it) and starts its time. */
  private delegateTo(a: AttentionItem, asker: Task, to: Task, forUser: boolean): void {
    if (this.tryAutoApproveTeam(a, asker, forUser)) return;
    a.delegatedTo = to.taskId;
    a.delegatedUntil = Date.now() + this.hopMs(to);
    this.scheduleWatchSync(asker.host);
    const zh = this.language() === 'zh';
    const place = this.researchPlace(asker);
    const node = place && this.researchGet(place.id)?.nodes.find((n) => n.taskId === asker.taskId);
    const title = node?.title ?? '';
    const target = node?.id ?? 'lead';
    const lead = this.researchPlace(to)?.role === 'lead';
    const up = lead ? (zh ? '交给用户' : 'pass it to the user') : zh ? '交给负责人' : 'pass it to the lead';
    const flag = forUser ? (zh ? '（看起来要用户来定：除非在用户已经允许的范围内，否则往上交）' : ' (this looks like the user’s to decide: pass it up unless it is within what the user already allowed)') : '';
    const what = a.kind === 'approval' ? [a.headline, ...(a.preview ?? []).flatMap((c) => (c.type === 'terminal' ? [`$ ${(c as { command?: string }).command ?? ''}`] : c.type === 'diff' ? [`(${(c as { diff?: { path?: string } }).diff?.path ?? 'file'})`] : []))].filter(Boolean).join('\n') : a.details || a.headline;
    const text =
      a.kind === 'approval'
        ? zh
          ? `【权限请求 ${a.id}】${asker.alias}${title ? `（${title}）` : ''}想要：\n${clip(what, 1500)}${flag}\n\n用 research_approve（request "${a.id}"）决定：allow 批准、deny 拒绝（说明理由，它会收到），不是你能定的就 ask_user ${up}。`
          : `[Permission request ${a.id}] ${asker.alias}${title ? ` (${title})` : ''} wants to:\n${clip(what, 1500)}${flag}\n\nDecide with research_approve (request "${a.id}"): allow, deny (say why; it is told), or ask_user to ${up} when it is not yours to decide.`
        : zh
          ? `【提问 ${a.id}】${asker.alias}${title ? `（${title}）` : ''}在问：\n${clip(what, 1500)}${flag}\n\n能答就用 research_tell（to "${target}"，reply_to "${a.id}"）回复 ${asker.alias}（算替用户答复了）；不是你能定的，用 research_approve（request "${a.id}"，decision ask_user）${up}；其实不是提问的，用 decision not_a_question 关掉。`
          : `[Question ${a.id}] ${asker.alias}${title ? ` (${title})` : ''} asks:\n${clip(what, 1500)}${flag}\n\nAnswer it with research_tell (to "${target}", reply_to "${a.id}") to ${asker.alias} (that answers it in the user's place); if it is not yours to decide, research_approve (request "${a.id}", decision ask_user) to ${up}; if it is not really a question, decision not_a_question closes it.`;
    const useSideChannel = a.kind === 'approval' && (to.provider !== 'mock' || !!this.opts.sideApproval);
    if (useSideChannel) {
      this.trySideApprove(a, asker, to, forUser, what);
    } else {
      void this.send(to.taskId, text, 'agent', { keepAsks: true, reviewId: a.id }).then((r) => {
        if (!r.ok && a.state === 'open' && a.delegatedTo === to.taskId) this.passFurther(a.id, `${to.alias} could not be told: ${r.error ?? ''}`);
      });
    }
    this.armDelegation(a.id);
    this.changed();
  }

  /** What an agent was passed goes further up when its time is out. */
  private armDelegation(attentionId: string, restoring = false): void {
    clearTimeout(this.delegated.get(attentionId));
    const a = this.store.data.attention.find((x) => x.id === attentionId);
    const holder = a?.delegatedTo ? this.findTask(a.delegatedTo) : undefined;
    if (!a || !holder) return;
    a.delegatedUntil ??= Date.now() + this.hopMs(holder);
    // Give an offline receipt time to arrive on cold start without extending answer authority.
    const grace = restoring && this.findTask(a.taskId)?.host ? 30_000 : 0;
    const timer = setTimeout(() => this.passFurther(attentionId, `${holder.alias} did not deal with it in time.`), Math.max(grace, a.delegatedUntil - Date.now()));
    timer.unref?.();
    this.delegated.set(attentionId, timer);
  }

  /** A request goes one hop further up (the agent holding it passed it on, could not be reached, or took too long); past the lead, to the user. */
  private passFurther(attentionId: string, why: string): void {
    clearTimeout(this.delegated.get(attentionId));
    this.delegated.delete(attentionId);
    const a = this.store.data.attention.find((x) => x.id === attentionId);
    if (!a || a.state !== 'open' || !a.delegatedTo) return;
    const asker = this.findTask(a.taskId);
    const holder = this.findTask(a.delegatedTo);
    const next = asker && holder ? this.aboveIn(asker, holder) : undefined;
    if (asker && next && next !== holder) return this.delegateTo(a, asker, next, userDecides(`${a.headline}\n${a.details ?? ''}`));
    a.delegatedTo = undefined;
    a.delegatedUntil = undefined;
    this.scheduleWatchSync(asker?.host);
    const zh = this.language() === 'zh';
    this.appendSystem(a.taskId, `${a.kind === 'question' ? (zh ? '提问交给你回答' : 'Question passed to you') : zh ? '权限请求交给你决定' : 'Permission request passed to you'}: ${why}`);
    this.notifyUserAttention(a);
    this.changed();
  }

  /** The decision of the research agent holding a request (research_approve, or quiet side-channel review). */
  async researchApprove(
    holderTaskId: string,
    attentionId: string,
    decision: 'allow' | 'deny' | 'ask_user' | 'not_a_question',
    note?: string,
    opts?: { sideChannel?: boolean },
  ): Promise<string> {
    if (attentionId.startsWith('mon:')) {
      const m = this.store.data.monitors?.find((item) => item.teamReview?.request === attentionId);
      const owner = m?.taskId ? this.findTask(m.taskId) : undefined;
      const lead = this.findTask(holderTaskId);
      const place = owner && this.researchPlace(owner);
      const doc = place && this.researchGet(place.id);
      if (!m || !owner || !place || !doc || !lead || decision === 'not_a_question' ||
          !canReviewMonitor(m, owner, doc, place.id, holderTaskId, this.permissionModeOf(owner) === 'ask'))
        throw new Error('No monitor request waiting on you.');
      this.recordResearchApproval(place.id, {
        taskId: owner.taskId, alias: owner.alias, decidedBy: lead.alias, decidedByTaskId: holderTaskId,
        kind: 'approval', headline: 'Monitor: ' + m.title, details: m.command, decision, reason: note,
      });
      if (decision === 'deny') this.monitorDelete(m.id);
      else this.monitorUpdate(m.id, { approved: decision === 'allow' });
      return decision === 'allow' ? 'Allowed.' : decision === 'deny' ? 'Denied.' : 'Passed to the user.';
    }
    const a = this.store.data.attention.find((x) => x.id === attentionId);
    if (!a) throw new Error(`No request ${attentionId} waiting on you.`);
    if (a.state !== 'open') throw new Error(`Request ${attentionId} is already ${a.state}.`);
    const holder = this.findTask(holderTaskId);
    const asker = this.findTask(a.taskId);
    const place = asker ? this.researchPlace(asker) : undefined;
    const node = place && asker ? this.researchGet(place.id)?.nodes.find((n) => n.taskId === asker.taskId) : undefined;
    const doc = place ? this.researchGet(place.id) : undefined;
    const authority = holder && doc && reviewAuthority(doc, a.taskId, a.delegatedTo, holderTaskId, decision, note, opts?.sideChannel);
    const reclaim = authority === 'reclaim' && a.kind === 'approval';
    if (authority !== 'assigned' && !reclaim) throw new Error(`No request ${attentionId} waiting on you. The team's lead can review an escalated team approval with an authorization note, unless it is user-only.`);
    const zh = this.language() === 'zh';
    const logDecision = (dec: ResearchApprovalDecision) => {
      if (!place || !asker) return;
      const details =
        a.kind === 'approval'
          ? (a.preview ?? [])
              .flatMap((c) => (c.type === 'terminal' ? [`$ ${(c as { command?: string }).command ?? ''}`] : c.type === 'diff' ? [`(${(c as { diff?: { path?: string } }).diff?.path ?? 'file'})`] : []))
              .join('\n') || a.details
          : a.details;
      this.recordResearchApproval(place.id, {
        taskId: asker.taskId,
        alias: asker.alias,
        nodeId: node?.id,
        nodeTitle: node?.title,
        decidedBy: holder?.alias ?? 'team',
        decidedByTaskId: holderTaskId,
        sideChannel: opts?.sideChannel,
        kind: a.kind === 'question' ? 'question' : 'approval',
        headline: a.headline,
        ...(details ? { details } : {}),
        decision: dec,
        ...(note ? { reason: note } : {}),
      });
    };
    if (decision === 'ask_user') {
      logDecision('ask_user');
      if (opts?.sideChannel && holder) {
        this.appendSystem(
          holder.taskId,
          zh
            ? `旁路审批已上交：${asker?.alias ?? ''}「${clip(a.headline, 120)}」${note ? `（${note}）` : ''}`
            : `Side-channel approval escalated: ${asker?.alias ?? ''} "${clip(a.headline, 120)}"${note ? ` (${note})` : ''}`,
        );
      }
      this.passFurther(attentionId, zh ? `${holder?.alias ?? ''} 往上交${note ? `：${note}` : ''}` : `${holder?.alias ?? ''} passed it on${note ? `: ${note}` : ''}`);
      return a.delegatedTo ? `Passed to ${this.findTask(a.delegatedTo)?.alias ?? 'the next agent up'}.` : 'Passed to the user.';
    }
    if (decision === 'not_a_question') {
      if (a.kind !== 'question') throw new Error(`Request ${attentionId} is a permission request: allow, deny or ask_user.`);
      clearTimeout(this.delegated.get(attentionId));
      this.delegated.delete(attentionId);
      logDecision('not_a_question');
      this.closeAttention(a, 'resolved', `Not a question (${holder?.alias ?? 'its team'})${note ? `: ${clip(note, 120)}` : ''}`);
      this.changed();
      return 'Closed: not a question.';
    }
    if (a.kind === 'question') throw new Error(`Request ${attentionId} is a question: answer it with research_tell (reply_to "${attentionId}") to ${this.findTask(a.taskId)?.alias ?? 'the agent'}, pass it on with ask_user, or close it with not_a_question.`);
    const opt = reviewOption(a.options ?? [], decision);
    if (!opt) throw new Error(`Request ${attentionId} has no ${decision} option; use ask_user.`);
    if (reclaim) a.delegatedTo = holderTaskId;
    clearTimeout(this.delegated.get(attentionId));
    this.delegated.delete(attentionId);
    logDecision(decision);
    await this.respondAttention(attentionId, opt.id, undefined, { silent: true });
    this.appendSystem(a.taskId, zh ? `${holder?.alias ?? ''}${decision === 'allow' ? '批准' : '拒绝'}了：${clip(a.headline, 200)}${note ? `（${note}）` : ''}` : `${holder?.alias ?? ''} ${decision === 'allow' ? 'allowed' : 'denied'}: ${clip(a.headline, 200)}${note ? ` (${note})` : ''}`);
    // Notable side-channel refusals leave a quiet 1-line memory note on the decider (never triggering a turn).
    if (opts?.sideChannel && decision === 'deny' && holder) {
      this.appendSystem(
        holder.taskId,
        zh
          ? `旁路审批已拒绝：${asker?.alias ?? ''}「${clip(a.headline, 120)}」${note ? `（${note}）` : ''}`
          : `Side-channel approval denied: ${asker?.alias ?? ''} "${clip(a.headline, 120)}"${note ? ` (${note})` : ''}`,
      );
    }
    // A refusal's reason reaches the agent, so it can do otherwise.
    if (decision === 'deny' && note) await this.send(a.taskId, zh ? `【来自 ${holder?.alias ?? '负责人'}】没有批准「${clip(a.headline, 120)}」：${note}` : `[From ${holder?.alias ?? 'the lead'}] Not allowed (${clip(a.headline, 120)}): ${note}`, 'agent', { keepAsks: true }).catch(() => {});
    this.changed();
    return decision === 'allow' ? 'Allowed.' : 'Denied.';
  }

  private addAttention(a: Omit<AttentionItem, 'id' | 'state' | 'createdAt'>): AttentionItem {
    // One error per agent: the latest says what is wrong now.
    if (a.kind === 'error') for (const o of this.store.data.attention) if (o.taskId === a.taskId && o.state === 'open' && o.kind === 'error') this.closeAttention(o, 'resolved', 'Superseded by a newer error.');
    const item: AttentionItem = { ...a, id: `a-${randomUUID().slice(0, 8)}`, state: 'open', createdAt: now() };
    this.store.data.attention.push(item);
    if ((item.kind === 'approval' || item.kind === 'question') && this.passUp(item)) return item;
    this.notifyUserAttention(item);
    return item;
  }

  /** Surfaces an open user-facing attention item (direct or escalated from a team reviewer) to the UI, main agent, and OS notifications. */
  private notifyUserAttention(item: AttentionItem): void {
    // Anything but a finished report needs the user: an agent (or project) they archived comes back.
    const target = this.findTask(item.taskId);
    if (target && item.kind !== 'completion') {
      target.setAside = undefined;
      const p = this.store.data.projects.find((x) => x.projectId === target.projectId);
      if (p?.archived) this.restoreArchivedProject(p);
    }
    // The main agent's conversation lists what workers need from the user (a note, not a model turn).
    const main = this.store.data.mainAgent;
    const worker = this.store.data.tasks.find((t) => t.taskId === item.taskId);
    if (main && worker && (item.kind === 'question' || item.kind === 'approval' || item.kind === 'signin'))
      this.appendSystem(main.taskId, `${worker.alias} is waiting on you (${item.kind === 'approval' ? 'permission' : item.kind === 'signin' ? 'browser sign-in' : 'question'}): ${clip(item.headline, 200)}`);
    if (
      target &&
      !item.transient &&
      (item.kind === 'approval' || item.kind === 'question' || item.kind === 'signin' || item.kind === 'error') &&
      this.store.data.settings.notifications?.notifyOnAttention !== false
    ) {
      const researchId = this.researchPlace(target)?.id;
      if (!isNotificationMutedFor(this.store.data.settings, { taskId: target.taskId, researchId })) {
        const projObj = this.store.data.projects.find((p) => p.projectId === target.projectId);
        const subtitle = projObj ? (projObj.host ? `${projObj.host}:${projObj.name}` : projObj.name) : target.host || undefined;
        const label = target.name || target.title || target.alias;
        this.opts.onAttentionNotify?.({
          taskId: target.taskId,
          title: label,
          subtitle,
          kind: item.kind,
          headline: item.headline,
          body: item.details || item.headline,
          highRisk: item.highRisk,
        });
      }
    }
  }

  private closeAttention(a: AttentionItem, state: AttentionItem['state'], resolution: string, silent = false): void {
    const wasOpen = a.state === 'open';
    const wasDelegated = !!a.delegatedTo;
    if (wasDelegated) {
      clearTimeout(this.delegated.get(a.id));
      this.delegated.delete(a.id);
      this.scheduleWatchSync(this.findTask(a.taskId)?.host);
    }
    a.state = state;
    a.resolvedAt = now();
    a.resolution = resolution;
    // One state for every view: however it was settled (card, direct message, main agent),
    // the main agent's conversation records that it no longer waits on the user.
    // Quiet team-internal approvals were never put to the user/main agent, so keep them out of main chat.
    const main = this.store.data.mainAgent;
    const worker = this.store.data.tasks.find((t) => t.taskId === a.taskId);
    if (!silent && !wasDelegated && wasOpen && main && worker && (a.kind === 'question' || a.kind === 'approval'))
      this.appendSystem(main.taskId, `${worker.alias}'s request is settled: ${clip(resolution, 160)}`);
  }

  private findOpenByRequest(taskId: string, requestId: string): AttentionItem | undefined {
    return this.store.data.attention.find((a) => a.taskId === taskId && a.providerRequestId === requestId && a.state === 'open');
  }

  private hasOpenNative(taskId: string): boolean {
    return this.store.data.attention.some((a) => a.taskId === taskId && a.state === 'open' && !!a.providerRequestId);
  }

  private expireNative(taskId: string, sessionLocalId: string, why: string): void {
    for (const a of this.store.data.attention)
      if (a.taskId === taskId && a.state === 'open' && a.providerRequestId && a.sessionLocalId === sessionLocalId) this.closeAttention(a, 'expired', why);
  }

  /** Answers a native approval / question through the provider's own request id. */
  /** Pending ACP Auto-Mode classifier evaluations keyed by provider requestId (prevents duplicate runs & cancels cleanly). */
  private classifyingApprovals = new Set<string>();
  private sessionApprovedItems(task: Task): string[] {
    const rec = task.approvedActions;
    return rec && this.sessionGrantApplies(task, rec.session) ? rec.items : [];
  }

  private recordSessionApproval(task: Task, summary: string): void {
    const clean = clip(summary.replace(/\s+/g, ' ').trim(), 180);
    if (!clean) return;
    const prev = this.sessionApprovedItems(task);
    const next = [...prev.filter((x) => x !== clean), clean].slice(-10);
    task.approvedActions = { session: task.sessionLocalId ?? '', items: next };
  }

  private approvalUserMessages(task: Task): string[] {
    const authorization = this.authorizationContextOf(task);
    if (authorization) return [...authorization.instructions];
    const messages = this.store.transcript(task.taskId)
      .filter((item) => item.role === 'user' && item.via !== 'agent' && item.via !== 'main' && !item.slashCommand && item.text.trim())
      .map((item) => item.text.trim());
    return messages;
  }

  private authorizationContextOf(task: Task): Task['authorizationContext'] {
    const context = task.authorizationContext;
    return context && context.projectId === task.projectId && context.cwd === task.cwd && (context.host ?? '') === (task.host ?? '') ? context : undefined;
  }

  private recheckConversationApprovals(task: Task, sessionLocalId: string): void {
    if (this.permissionModeOf(task) !== 'auto') return;
    for (const pending of this.store.data.attention) {
      if (pending.taskId !== task.taskId || pending.sessionLocalId !== sessionLocalId || pending.state !== 'open' || pending.kind !== 'approval' || !pending.providerRequestId || pending.delegatedTo) continue;
      this.tryAutoClassifyApproval(task, sessionLocalId, {
        type: 'approvalRequested', requestId: pending.providerRequestId, headline: pending.headline,
        details: pending.details ?? '', options: pending.options ?? [], highRisk: pending.highRisk,
        toolCallId: pending.toolCallId, preview: pending.preview,
      }, pending);
    }
  }

  private enqueueApprovalAttention(
    task: Task,
    sessionLocalId: string,
    event: Extract<ProviderEvent, { type: 'approvalRequested' }>,
  ): void {
    if (!this.findOpenByRequest(task.taskId, event.requestId)) {
      this.addAttention({
        taskId: task.taskId,
        sessionLocalId,
        providerRequestId: event.requestId,
        kind: 'approval',
        headline: clip(event.headline, 200),
        details: event.details,
        options: event.options,
        highRisk: event.highRisk,
        toolCallId: event.toolCallId,
        preview: event.preview,
      });
    }
    if (event.toolCallId) this.markTool(task.taskId, event.toolCallId, 'awaiting_approval');
    task.status = 'waiting_for_user';
    task.summary = `Waiting for your approval: ${clip(event.headline, 140)}`;
  }

  /**
   * Claude-Code-style Auto-Mode classifier for ACP agents (Antigravity, OpenCode, etc.):
   * when an ACP agent in `auto` mode asks permission for a non-destructive command/edit,
   * evaluates task alignment and safety asynchronously using a fast model before prompting the user.
   * Fails closed (prompts the user) on any ambiguity, high risk, timeout, or error.
   */
  private tryAutoClassifyApproval(
    task: Task,
    sessionLocalId: string,
    event: Extract<ProviderEvent, { type: 'approvalRequested' }>,
    pending?: AttentionItem,
  ): boolean {
    const authorization = this.authorizationContextOf(task);
    if ((!isAcpProvider(task.provider) && !authorization) || task === this.store.data.mainAgent || task.provider === 'mock') return false;
    if (this.permissionModeOf(task) !== 'auto') return false;
    if (event.highRisk) return false;
    const key = `${task.taskId}:${sessionLocalId}:${event.requestId}`;
    const existing = this.findOpenByRequest(task.taskId, event.requestId);
    if ((existing && existing !== pending) || this.classifyingApprovals.has(key)) return false;
    const allowOpt =
      event.options.find((o) => o.kind === 'allow_once') ??
      event.options.find((o) => o.kind === 'allow_always' && !allowedProgram(o.id));
    if (!allowOpt) return false;

    const commands = (event.preview ?? [])
      .filter((c): c is Extract<NonNullable<typeof event.preview>[number], { type: 'terminal' }> => c.type === 'terminal')
      .map((c) => (c.command ?? '').trim())
      .filter(Boolean);
    const command = commands.join('\n') || undefined;
    // Hard safety guard: never even consult the classifier on destructive commands.
    if (commands.some((c) => isDestructiveCommand(c)) || isDestructiveCommand(event.headline)) return false;

    const diffPaths = (event.preview ?? [])
      .filter((c): c is Extract<NonNullable<typeof event.preview>[number], { type: 'diff' }> => c.type === 'diff')
      .map((c) => c.diff.path)
      .filter(Boolean);
    if (!isAcpProvider(task.provider) && !commands.length && !diffPaths.length) return false;

    const live = this.live.get(task.taskId);
    const bgAsk = this.backgroundAsk();
    const hasBackend = !!(this.opts.autoClassifier || this.opts.openai || bgAsk || live?.session.askSide);
    if (!hasBackend) return false;

    const place = this.researchPlace(task);
    const doc = place ? this.researchGet(place.id) : null;
    const recentUserMessages = this.approvalUserMessages(task);

    const input: AutoClassifyInput = {
      cwd: task.cwd,
      ...(task.worktree?.branch ? { worktreeBranch: task.worktree.branch } : {}),
      ...(place && doc?.policy?.extraDirs?.length ? { additionalDirectories: doc.policy.extraDirs } : {}),
      recentUserMessages,
      ...(authorization?.grants.length ? { authorizedScopes: authorization.grants } : {}),
      recentAgentMessages: this.store.transcript(task.taskId).filter((item) => item.role === 'assistant' && item.text.trim()).slice(-3).map((item) => item.text.trim()),
      recentlyApproved: this.sessionApprovedItems(task),
      headline: event.headline,
      ...(command ? { command } : {}),
      ...(event.details ? { details: event.details } : {}),
      ...(diffPaths.length ? { diffPaths } : {}),
    };

    const runClassify = async (): Promise<{ decision: 'allow' | 'ask'; reason?: string } | null> => {
      if (this.opts.autoClassifier) return this.opts.autoClassifier(input);
      const prompt = buildAutoClassifyPrompt(input);
      if (this.opts.openai) {
        return this.opts.openai.chatJson<{ decision: 'allow' | 'ask'; reason?: string }>(
          AUTO_CLASSIFIER_SYSTEM,
          prompt,
          AUTO_CLASSIFIER_SCHEMA as unknown as Record<string, unknown>,
          'acp_auto_approval',
        );
      }
      if (bgAsk) {
        const raw = await bgAsk(AUTO_CLASSIFIER_SYSTEM, prompt);
        return parseAutoClassifyJson(raw);
      }
      if (live?.session.askSide) {
        const raw = await live.session.askSide(`${AUTO_CLASSIFIER_SYSTEM}\n\n${prompt}`, [], { fresh: true });
        return parseAutoClassifyJson(raw);
      }
      return null;
    };

    this.classifyingApprovals.add(key);
    const stillCurrent = () => {
      if (!this.classifyingApprovals.delete(key)) return false;
      if (this.live.get(task.taskId)?.localId !== sessionLocalId || (pending && (pending.state !== 'open' || pending.delegatedTo))) return false;
      if (task.cwd !== input.cwd || (authorization && this.authorizationContextOf(task) !== authorization)) {
        this.enqueueApprovalAttention(task, sessionLocalId, event);
        this.changed();
        return false;
      }
      if (this.permissionModeOf(task) !== 'auto') {
        this.enqueueApprovalAttention(task, sessionLocalId, event);
        this.changed();
        return false;
      }
      if (JSON.stringify(this.approvalUserMessages(task)) !== JSON.stringify(recentUserMessages)) {
        if (!this.tryAutoClassifyApproval(task, sessionLocalId, event, pending)) {
          this.enqueueApprovalAttention(task, sessionLocalId, event);
          this.changed();
        }
        return false;
      }
      return true;
    };
    void withTimeout(runClassify(), 12_000)
      .then(async (verdict) => {
        if (!stillCurrent()) return;
        const curLive = this.live.get(task.taskId);
        if (!curLive || curLive.localId !== sessionLocalId) return;
        if (verdict?.decision === 'allow') {
          try {
            if (pending) await this.respondAttention(pending.id, allowOpt.id, undefined, { silent: true });
            else await curLive.session.respond(event.requestId, { decision: allowOpt.id });
            const zh = this.language() === 'zh';
            this.appendSystem(
              task.taskId,
              zh
                ? `自动模式已放行：${clip(event.headline, 140)}${verdict.reason ? `（${verdict.reason}）` : ''}`
                : `Auto-allowed: ${clip(event.headline, 140)}${verdict.reason ? ` (${verdict.reason})` : ''}`,
            );
            this.changed();
            return;
          } catch (err) {
            this.log('acp auto-classifier respond failed', task.alias, event.requestId, (err as Error).message);
          }
        }
        this.enqueueApprovalAttention(task, sessionLocalId, event);
        this.changed();
      })
      .catch((err) => {
        if (!stillCurrent()) return;
        const curLive = this.live.get(task.taskId);
        if (!curLive || curLive.localId !== sessionLocalId) return;
        this.log('acp auto-classifier fallback to user', task.alias, event.requestId, (err as Error).message);
        this.enqueueApprovalAttention(task, sessionLocalId, event);
        this.changed();
      });
    return true;
  }

  /** The programs the user allowed for the agent's current session (none once it is in another session). */
  private sessionPrograms(task: Task): string[] {
    return task.allowPrograms && this.sessionGrantApplies(task, task.allowPrograms.session) ? task.allowPrograms.programs : [];
  }

  private sessionGrantApplies(task: Task, sessionLocalId: string): boolean {
    if (sessionLocalId === task.sessionLocalId) return true;
    const granted = this.store.data.sessions.find((session) => session.localId === sessionLocalId && session.taskId === task.taskId);
    const current = this.currentSession(task);
    return !!granted?.nativeSessionId && granted.nativeSessionId === current?.nativeSessionId &&
      granted.provider === current.provider && granted.provider === task.provider && granted.cwd === current.cwd && granted.cwd === task.cwd;
  }

  private allowProgram(task: Task, program: string): void {
    const now = this.sessionPrograms(task);
    if (!now.includes(program)) task.allowPrograms = { session: task.sessionLocalId ?? '', programs: [...now, program] };
  }

  private async applySessionGrants(task: Task): Promise<void> {
    if (!isAcpProvider(task.provider)) return;
    const programs = this.sessionPrograms(task);
    const folders = task.allowFolders && this.sessionGrantApplies(task, task.allowFolders.session) ? task.allowFolders.folders : [];
    for (const pending of this.store.data.attention) {
      if (pending.taskId !== task.taskId || pending.sessionLocalId !== task.sessionLocalId || pending.kind !== 'approval' || pending.state !== 'open' || pending.delegatedTo || pending.highRisk) continue;
      const preview = pending.preview ?? [];
      const commands = preview.flatMap((content) => content.type === 'terminal' && content.command?.trim() ? [content.command] : []);
      const paths = preview.flatMap((content) => content.type === 'diff' ? [content.diff.path] : []);
      const allowed = commands.length > 0 && !paths.length && commands.every((command) => autoAllow({ kind: 'execute', command }, 'ask', programs));
      const folderAllowed = paths.length > 0 && !commands.length && paths.every((path) => folders.some((folder) => {
        const relative = (task.host ? posix : nodePath).relative(folder, (task.host ? posix : nodePath).resolve(task.cwd, path));
        return relative === '' || (relative.split(/[\\/]/)[0] !== '..' && !(task.host ? posix : nodePath).isAbsolute(relative));
      }));
      if (!allowed && !folderAllowed) continue;
      const option = pending.options?.find((entry) => entry.kind === 'allow_once');
      if (option) await this.respondAttention(pending.id, option.id, undefined, { silent: true }).catch((error) => this.log('applying session grant failed', task.taskId, pending.id, error));
    }
  }

  async respondAttention(attentionId: string, decision?: string, answers?: Record<string, string>, opts?: { silent?: boolean }): Promise<void> {
    const a = this.store.data.attention.find((x) => x.id === attentionId);
    if (!a) throw new Error('Unknown attention item.');
    const answered = this.findTask(a.taskId);
    if (answered) this.touched(answered);
    if (a.state !== 'open') throw new Error(`This request is already ${a.state}.`);
    if (!a.providerRequestId) throw new Error('This report is answered by replying to the agent.');
    const chosenOpt = a.kind === 'approval' ? a.options?.find((o) => o.id === decision) : undefined;
    // "Allow git commands for this session": kept with the agent (its run on a host, and after a reconnection, keep it).
    // Also capture native CLI `allow_always` options on safe commands (e.g. Antigravity's narrow prefix allow)
    // and record user-approved actions for the ACP Auto-Mode classifier.
    const program = allowedProgram(decision);
    const rememberApproval = () => {
      if (program && answered && chosenOpt) this.allowProgram(answered, program);
      if (a.kind !== 'approval' || !answered || !chosenOpt || declinedOption(chosenOpt)) return;
      const cmd = (a.preview ?? [])
        .filter((c): c is Extract<NonNullable<typeof a.preview>[number], { type: 'terminal' }> => c.type === 'terminal')
        .map((c) => (c.command ?? '').trim())
        .filter(Boolean)
        .join(' && ');
      this.recordSessionApproval(answered, cmd ? `$ ${cmd}` : a.headline);
      if (!program && chosenOpt.kind === 'allow_always' && cmd && !isDestructiveCommand(cmd)) {
        const p = programOf(cmd);
        if (p) this.allowProgram(answered, p);
      }
      if (chosenOpt.id === ALLOW_FOLDER && a.details) {
        const folders = answered.allowFolders && this.sessionGrantApplies(answered, answered.allowFolders.session) ? answered.allowFolders.folders : [];
        answered.allowFolders = { session: answered.sessionLocalId ?? '', folders: [...new Set([...folders, a.details])] };
      }
    };
    // A request of a run left on its host while the app was closed: answered in that run.
    if (a.providerRequestId.startsWith('away:') && answered?.awayRun) {
      if (!a.options?.some((o) => o.id === decision)) throw new Error('Choose one of the provider-offered decisions.');
      await this.answerAway(answered, a.providerRequestId, decision!);
      rememberApproval();
      const label = a.options.find((o) => o.id === decision)?.label ?? decision;
      this.closeAttention(a, 'resolved', String(label), !!opts?.silent);
      this.appendSystem(a.taskId, `Approval decision sent to ${providerName(answered.provider)} on ${answered.awayRun.host}: ${label}`, { decision: { kind: 'approval', label: clip(String(label), 200), about: clip(a.headline, 200) } });
      this.changed();
      return;
    }
    const live = this.live.get(a.taskId);
    if (!live || live.localId !== a.sessionLocalId) {
      this.closeAttention(a, 'expired', 'The session that asked this is no longer connected.', !!opts?.silent);
      this.changed();
      throw new Error('That provider session is no longer connected; the request expired.');
    }
    if (a.kind === 'approval' && !a.options?.some((o) => o.id === decision)) throw new Error('Choose one of the provider-offered decisions.');
    await live.session.respond(a.providerRequestId, { decision, answers });
    rememberApproval();
    const label = a.kind === 'approval' ? (a.options?.find((o) => o.id === decision)?.label ?? decision) : `Answered: ${clip(Object.values(answers ?? {}).join(', '), 80)}`;
    this.closeAttention(a, 'resolved', String(label), !!opts?.silent);
    const task = this.task(a.taskId);
    if (!this.hasOpenNative(a.taskId)) task.status = live.turnActive ? 'running' : task.status;
    // The decision as data too (the session map shows it), not only as words.
    const chosen = a.kind === 'approval' ? String(label) : Object.values(answers ?? {}).join(', ');
    // The decision space: every option that was offered, the ones picked marked.
    const picked = new Set([decision, ...Object.values(answers ?? {}).flatMap((v) => String(v).split(/\s*,\s*/))].filter(Boolean).map(String));
    const offered = a.kind === 'approval' ? (a.options ?? []) : (a.questions ?? []).flatMap((q) => q.options);
    const options = offered.slice(0, 8).map((o) => ({ label: clip(o.label, 60), chosen: picked.has(o.id) || picked.has(o.label) }));
    this.appendSystem(a.taskId, `${a.kind === 'approval' ? 'Approval decision' : 'Answer'} sent to ${providerName(task.provider)}: ${label}`, {
      decision: { kind: a.kind === 'approval' ? 'approval' : 'answer', label: clip(chosen, 200), about: clip(a.headline, 200), ...(options.length ? { options } : {}), ...(a.kind === 'approval' && declinedOption(a.options?.find((o) => o.id === decision)) ? { declined: true } : {}) },
    });
    if (chosenOpt?.kind === 'allow_always') await this.applySessionGrants(task);
    this.changed();
  }

  dismissAttention(attentionId: string): void {
    const a = this.store.data.attention.find((x) => x.id === attentionId);
    if (!a || a.state !== 'open') return;
    // Dismissing a native request does not answer it; the provider keeps waiting.
    if (a.providerRequestId) throw new Error('Native requests must be answered (allow/deny), not dismissed.');
    this.closeAttention(a, 'dismissed', 'Dismissed by user.');
    const task = this.task(a.taskId);
    if (task.status === 'waiting_for_user' && !this.store.data.attention.some((x) => x.taskId === a.taskId && x.state === 'open' && x.kind === 'question'))
      task.status = 'done';
    this.changed();
  }

  // ---------------------------------------------------------------- sign-in links

  /** Tool calls that already raised a sign-in (taskId \0 tool item id): one request per call. */
  private signInSeen = new Set<string>();

  /**
   * A command waiting on a browser sign-in (an auth URL, a one-time code in its output) becomes a
   * request for the user, with the link to open. One per tool call; it resolves when that call ends.
   * A finished read of another process's output (a backgrounded login) keeps it open until the user
   * replies, dismisses it or the session ends. Returns whether attention changed.
   */
  private watchSignIn(taskId: string, itemId: string): boolean {
    const item = this.store.transcript(taskId).find((i) => i.id === itemId && i.role === 'tool');
    if (!item) return false;
    const tool = item.tool;
    // Commands and their output (and MCP tools); not files read or searched, which may only mention a login.
    if (tool && !(tool.kind === 'execute' || tool.name === 'commandExecution' || /^(?:BashOutput|TaskOutput)$/.test(tool.name) || tool.name.startsWith('mcp__'))) return false;
    const term = tool?.content.find((c) => c.type === 'terminal');
    const ended = item.toolStatus === 'completed' || item.toolStatus === 'failed' || item.toolStatus === 'declined' || item.toolStatus === 'interrupted';
    const open = this.store.data.attention.filter((a) => a.taskId === taskId && a.state === 'open' && a.kind === 'signin');
    const mine = open.find((a) => a.toolCallId === itemId);
    if (ended && mine?.signIn?.running) {
      this.closeAttention(mine, 'resolved', 'The command finished.');
      return true;
    }
    const key = `${taskId}\0${itemId}`;
    if (ended && (this.signInSeen.has(key) || mine)) return false;
    // A command that ended without success took its sign-in with it.
    if (ended && (item.toolStatus !== 'completed' || (term?.type === 'terminal' && (term.interrupted || (term.exitCode ?? 0) !== 0)))) return false;
    const found = detectSignIn(term?.type === 'terminal' ? term.output : item.text, { streaming: !ended });
    if (!found) return false;
    const headline = `Sign in at ${signInHost(found.url)}${tool?.title ? ` (${clip(tool.title, 80)})` : ''}`;
    if (mine) {
      // Still streaming: the code (or the rest of the link) may come after the first part.
      if (mine.signIn?.url === found.url && mine.signIn?.code === found.code) return false;
      mine.signIn = { ...found, running: mine.signIn?.running };
      mine.headline = headline;
      return true;
    }
    if (this.signInSeen.has(key)) return false;
    this.signInSeen.add(key);
    // The same link and code read again (an agent checking a background login's output): already shown.
    if (open.some((a) => a.signIn?.url === found.url && a.signIn?.code === found.code)) return false;
    for (const a of open) if (!a.signIn?.running) this.closeAttention(a, 'resolved', 'Superseded by a newer sign-in.');
    this.addAttention({ taskId, kind: 'signin', headline, details: '', toolCallId: itemId, signIn: { ...found, ...(ended ? {} : { running: true }) } });
    this.log('sign-in requested', taskId, signInHost(found.url));
    return true;
  }

  /** The tool calls are gone (turn over, session ended): so are the sign-ins they waited on. */
  private endSignIns(taskId: string, runningOnly: boolean, why: string): void {
    for (const a of this.store.data.attention)
      if (a.taskId === taskId && a.state === 'open' && a.kind === 'signin' && (!runningOnly || a.signIn?.running)) this.closeAttention(a, 'expired', why);
  }

  /** The link of an open sign-in request, for the main process to open in the browser. */
  signInUrl(attentionId: string): string {
    const a = this.store.data.attention.find((x) => x.id === attentionId);
    const url = a?.kind === 'signin' && a.state === 'open' ? a.signIn?.url : undefined;
    if (!url || !/^https?:\/\//i.test(url)) throw new Error('This sign-in request is no longer open.');
    const task = this.findTask(a!.taskId);
    if (task) this.touched(task);
    return url;
  }

  // ---------------------------------------------------------------- transcript

  private settleSteer(taskId: string, steerId?: string): void {
    const items = this.store.transcript(taskId);
    let touched = false;
    for (const item of items) {
      if (!item.steerPending) continue;
      if (steerId && item.steerId !== steerId && item.id !== steerId) continue;
      item.steerPending = undefined;
      item.steerCanFlush = undefined;
      touched = true;
      this.emitTranscript(taskId, item);
    }
    if (touched) this.store.touchTranscript(taskId);
  }

  /**
   * Withdraws a pending steered/queued user message before the model consumes it.
   * Returns `{ cancelled: true, text }` only when the provider genuinely dropped it;
   * otherwise clears `steerPending` so the UI honestly reflects it was already consumed.
   */
  async cancelSteer(taskId: string, itemId: string): Promise<{ cancelled: boolean; text?: string }> {
    const items = this.store.transcript(taskId);
    const idx = items.findIndex((x) => x.id === itemId);
    const item = idx >= 0 ? items[idx] : undefined;
    if (!item || !item.steerPending) return { cancelled: false };
    const live = this.live.get(taskId);
    if (!live?.session.cancelSteer) {
      this.settleSteer(taskId, item.steerId ?? item.id);
      return { cancelled: false };
    }
    const ok = await live.session.cancelSteer(item.steerId ?? item.id).catch(() => false);
    if (!ok) {
      this.settleSteer(taskId, item.steerId ?? item.id);
      return { cancelled: false };
    }
    const cur = this.store.transcript(taskId);
    const curIdx = cur.findIndex((x) => x.id === itemId);
    if (curIdx >= 0) {
      cur.splice(curIdx, 1);
      this.store.touchTranscript(taskId);
      for (const cb of this.transcriptListeners) cb(taskId, null);
    }
    return { cancelled: true, text: item.text };
  }

  /** Flushes a buffered pending steer immediately (e.g. Codex grace window "Send now"). */
  async flushSteer(taskId: string, itemId: string): Promise<boolean> {
    const item = this.store.transcript(taskId).find((x) => x.id === itemId);
    if (!item || !item.steerPending) return false;
    const live = this.live.get(taskId);
    if (!live?.session.flushSteer) return false;
    return live.session.flushSteer(item.steerId ?? item.id).catch(() => false);
  }

  private upsertTranscript(taskId: string, item: TranscriptItem, tool?: Partial<ToolCallInfo>): void {
    const items = this.store.transcript(taskId);
    const i = items.findIndex((x) => x.id === item.id);
    const merged = mergeItem(i === -1 ? undefined : items[i], item, tool);
    if (i === -1) items.push(merged);
    else items[i] = merged;
    this.store.touchTranscript(taskId);
    this.emitTranscript(taskId, merged);
  }

  /** A pending approval shows on its tool row, not as a separate transcript entry. */
  private markTool(taskId: string, toolCallId: string, status: TranscriptItem['toolStatus']): void {
    const item = this.store.transcript(taskId).find((x) => x.id === toolCallId && x.role === 'tool');
    if (!item || item.toolStatus === 'completed' || item.toolStatus === 'failed') return;
    item.toolStatus = status;
    this.store.touchTranscript(taskId);
    this.emitTranscript(taskId, item);
  }

  private appendSystem(taskId: string, text: string, extra: Partial<TranscriptItem> = {}): void {
    this.upsertTranscript(taskId, { id: `sys-${randomUUID()}`, taskId, role: 'system', text, createdAt: now(), ...extra });
  }

  private emitTranscript(taskId: string, item: TranscriptItem): void {
    for (const cb of this.transcriptListeners) cb(taskId, item);
  }

  // ---------------------------------------------------------------- routing

  routeContext(utterance: string, focusedTaskId: string | null): RouteContext {
    const d = this.store.data;
    return {
      utterance,
      focusedTaskId,
      projects: d.projects.map((p) => ({ projectId: p.projectId, name: p.name })),
      tasks: d.tasks.map((t) => ({
        taskId: t.taskId,
        alias: t.alias,
        name: t.name,
        nameSource: t.nameSource,
        title: t.title,
        projectId: t.projectId,
        projectName: d.projects.find((p) => p.projectId === t.projectId)?.name ?? '',
        provider: t.provider,
        status: t.status,
        summary: t.summary,
        pending: d.attention.filter((a) => a.taskId === t.taskId && a.state === 'open').map((a) => a.headline),
      })),
    };
  }

  /**
   * `namedOnly`: the main agent handles everything else, so only report an agent
   * named explicitly (no classifier call, no guessing).
   */
  async decideRoute(utterance: string, focusedTaskId: string | null, namedOnly = false): Promise<RouteDecision> {
    if (namedOnly) {
      const d = decideDeterministic(this.routeContext(utterance, null));
      // A named agent keeps its decision, including the sensitive-command confirmation.
      return d?.kind === 'existing' && /^explicitly named/.test(d.reason) ? d : { kind: 'coordinator', reason: 'for the main agent' };
    }
    const ai = this.opts.openai;
    return decideRoute(this.routeContext(utterance, focusedTaskId), ai ? (ctx) => ai.routeClassify(ctx) : undefined);
  }

  /** Sends a confirmed voice/coordinator utterance. The visual focus is never changed here. */
  async dispatch(
    utterance: string,
    target:
      | { kind: 'existing'; taskId: string }
      | { kind: 'coordinator' }
      | { kind: 'create'; projectId: string; provider: AgentProvider; title: string },
    focusedTaskId: string | null = null,
    opts: { interrupt?: boolean; typed?: boolean } = {},
  ): Promise<DispatchResult & { reply?: string }> {
    if (target.kind === 'existing') return this.send(target.taskId, utterance, opts.typed ? 'text' : 'voice', { interrupt: opts.interrupt });
    if (target.kind === 'create') {
      try {
        const task = await this.createTask({ projectId: target.projectId, provider: target.provider, title: target.title, instruction: utterance, isolate: true });
        this.coordinatorSay(`Started ${task.alias} (${task.provider}) for "${task.title}".`, utterance);
        return { ok: true, taskId: task.taskId };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    }
    const reply = this.coordinatorAnswer(utterance, focusedTaskId);
    this.coordinatorSay(reply, utterance);
    this.changed();
    return { ok: true, reply };
  }

  private coordinatorSay(text: string, userText?: string): void {
    const d = this.store.data;
    if (userText) d.coordinator.push({ id: `c-${randomUUID().slice(0, 8)}`, createdAt: now(), role: 'user', text: userText } satisfies CoordinatorEntry);
    d.coordinator.push({ id: `c-${randomUUID().slice(0, 8)}`, createdAt: now(), role: 'coordinator', text });
    if (d.coordinator.length > 200) d.coordinator.splice(0, d.coordinator.length - 200);
  }

  /** Workspace-level answers, computed locally from the registry (no worker transcript is touched). */
  private coordinatorAnswer(utterance: string, focusedTaskId: string | null): string {
    const d = this.store.data;
    const memory = /^(记住|请记住|保存|remember|save)\s*[:：,，]?\s*/i;
    if (memory.test(utterance)) {
      const body = utterance.replace(memory, '').trim();
      const focused = d.tasks.find((t) => t.taskId === focusedTaskId);
      const global = /全局|所有项目|all (my )?projects|globally|\bglobal\b|everywhere|always for me/i.test(utterance);
      const projectScoped = /项目|仓库|repo|project/i.test(utterance);
      let scope: MemoryScope = 'task';
      let scopeId = focused?.taskId ?? '';
      if (global) {
        scope = 'global';
        scopeId = 'global';
      } else if (projectScoped && focused) {
        scope = 'project';
        scopeId = focused.projectId;
      } else if (projectScoped && d.projects.length === 1) {
        scope = 'project';
        scopeId = d.projects[0].projectId;
      }
      if (!scopeId) return 'Not saved: open a task first (or say "for this project" / "globally") so I know the scope.';
      const rec = this.addMemory({ scope, scopeId, body, originTaskId: focused?.taskId, approvedForReuse: scope !== 'task', source: 'voice' });
      const where = scope === 'global' ? 'global preferences' : scope === 'project' ? `project "${d.projects.find((p) => p.projectId === scopeId)?.name}"` : `${focused?.alias}'s task notes`;
      return `Saved to ${where}: "${clip(rec.body, 100)}". New sessions in that scope will load it; running sessions are not rewritten.`;
    }
    const open = d.attention.filter((a) => a.state === 'open');
    const lines = d.tasks.map((t) => {
      const items = open.filter((a) => a.taskId === t.taskId);
      return `${t.alias} (${t.name !== t.alias ? `${t.name}, ` : ''}${t.provider}) — ${t.status.replace(/_/g, ' ')}${items.length ? `; waiting on: ${items.map((a) => a.headline).join(' | ')}` : ''}`;
    });
    if (!lines.length) return 'No tasks yet. Say "start a new Claude task for …" or use New task.';
    return `${open.length} open item(s) across ${d.tasks.length} task(s):\n${lines.join('\n')}`;
  }

  // ---------------------------------------------------------------- pinned context

  addPin(taskId: string, body: string, title?: string, sourceItemId?: string): PinnedContext {
    const task = this.task(taskId);
    if (task === this.store.data.mainAgent) throw new Error('Pinned context is only available on worker agents.');
    const cleaned = body.trim();
    if (!cleaned) throw new Error('Pinned content cannot be empty.');
    if (cleaned.length > MAX_PIN_CHARS) throw new Error(`Pinned item is too long (max ${MAX_PIN_CHARS} characters).`);
    const list = (task.pins ??= []);
    if (list.length >= MAX_PINS_PER_TASK) throw new Error(`At most ${MAX_PINS_PER_TASK} pinned items per agent.`);
    const total = list.reduce((sum, p) => sum + p.body.length, 0);
    if (total + cleaned.length > MAX_TOTAL_PIN_CHARS) throw new Error(`Total pinned context exceeds ${MAX_TOTAL_PIN_CHARS} characters.`);
    const explicitTitle = title?.trim().slice(0, 80);
    const ts = now();
    const pin: PinnedContext = {
      id: `pin-${randomUUID().slice(0, 8)}`,
      title: explicitTitle || pinTitleFromBody(cleaned),
      body: cleaned,
      ...(sourceItemId ? { sourceItemId } : {}),
      createdAt: ts,
      updatedAt: ts,
    };
    list.push(pin);
    this.changed();
    if (!explicitTitle) void this.refinePinTitle(taskId, pin.id, pin.title, cleaned);
    return pin;
  }

  /**
   * Generates a concise title for an untitled pinned snippet in the background using the same
   * lightweight model path as agent labels. If the pin was already synced before the title arrives,
   * updates `pinsSeen` in lockstep so cosmetic title refinement never triggers a duplicate injection.
   */
  private async refinePinTitle(taskId: string, pinId: string, stopgap: string, body: string): Promise<void> {
    if (!this.canLabel()) return;
    const hasCjk = /[\u4e00-\u9fff\u3400-\u4dbf]/.test(body);
    const lang: 'en' | 'zh' = hasCjk || this.store.data.settings.language === 'zh' ? 'zh' : 'en';
    const label = await this.suggestLabel(body.slice(0, 1500), lang).catch(() => undefined);
    if (!label) return;
    const task = this.store.data.tasks.find((t) => t.taskId === taskId);
    const pin = task?.pins?.find((p) => p.id === pinId);
    if (!task || !pin || pin.title !== stopgap) return;
    pin.title = label;
    if (task.pinsSeen?.[pinId] && task.pinsSeen[pinId].title === stopgap && task.pinsSeen[pinId].body === pin.body) {
      task.pinsSeen[pinId].title = label;
    }
    this.changed();
  }

  updatePin(taskId: string, pinId: string, patch: { title?: string; body?: string }): PinnedContext {
    const task = this.task(taskId);
    const list = task.pins ?? [];
    const pin = list.find((p) => p.id === pinId);
    if (!pin) throw new Error('Pinned item not found.');
    if (patch.body !== undefined) {
      const cleaned = patch.body.trim();
      if (!cleaned) throw new Error('Pinned content cannot be empty.');
      if (cleaned.length > MAX_PIN_CHARS) throw new Error(`Pinned item is too long (max ${MAX_PIN_CHARS} characters).`);
      const otherTotal = list.filter((p) => p.id !== pinId).reduce((sum, p) => sum + p.body.length, 0);
      if (otherTotal + cleaned.length > MAX_TOTAL_PIN_CHARS) throw new Error(`Total pinned context exceeds ${MAX_TOTAL_PIN_CHARS} characters.`);
      pin.body = cleaned;
    }
    if (patch.title !== undefined) {
      pin.title = patch.title.trim().slice(0, 80) || pinTitleFromBody(pin.body);
    }
    pin.updatedAt = now();
    this.changed();
    return pin;
  }

  removePin(taskId: string, pinId: string): void {
    const task = this.task(taskId);
    if (!task.pins?.length) return;
    const next = task.pins.filter((p) => p.id !== pinId);
    if (next.length === task.pins.length) return;
    task.pins = next.length ? next : undefined;
    if (!task.pins) task.pinsNeedReinject = false;
    this.changed();
  }

  /**
   * When auto-compaction happens mid-turn (e.g. during a long chain of tool calls), immediately
   * steers the pinned context back into the active turn right after compaction so the remaining
   * tool calls never lose the plan. Because compaction itself already rebuilt the prefix, this
   * adds zero KV-cache invalidation. Falls back to next-message re-injection if the turn ended.
   */
  private async reanchorPinsMidTurn(taskId: string, live: LiveSession): Promise<void> {
    if (live.reanchoringPins || !live.turnActive || !live.session.steer) return;
    const task = this.store.data.tasks.find((t) => t.taskId === taskId);
    const activePins = task?.pins?.length ? [...task.pins] : [];
    if (!task || !activePins.length || !task.pinsNeedReinject) return;
    // Claim synchronously before awaiting steer() so a concurrent send() cannot inject a duplicate.
    const prevSeen = task.pinsSeen;
    task.pinsNeedReinject = false;
    task.pinsSeen = pinsSeenOf(activePins);
    live.reanchoringPins = true;
    try {
      const ok = await live.session.steer(pinsReanchorText(activePins));
      if (!ok || this.live.get(taskId) !== live) {
        task.pinsNeedReinject = true;
        task.pinsSeen = prevSeen;
        return;
      }
      this.appendSystem(taskId, `Pinned context re-anchored after compaction: ${activePins.length}`, {
        pinUpdate: { reason: 'compaction', items: activePins.map((p) => p.title) },
      });
      this.changed();
    } catch {
      task.pinsNeedReinject = true;
      task.pinsSeen = prevSeen;
    } finally {
      live.reanchoringPins = false;
    }
  }

  // ---------------------------------------------------------------- memory

  addMemory(m: Omit<MemoryRecord, 'id' | 'updatedAt'>): MemoryRecord {
    const rec: MemoryRecord = { ...m, id: `m-${randomUUID().slice(0, 8)}`, updatedAt: now() };
    this.store.data.memory.push(rec);
    this.changed();
    this.schedulePush();
    return rec;
  }

  updateMemory(id: string, patch: { body?: string; title?: string; approvedForReuse?: boolean }): void {
    const m = this.store.data.memory.find((x) => x.id === id);
    if (!m) throw new Error('Unknown memory record.');
    if (patch.body !== undefined) m.body = patch.body;
    if (patch.title !== undefined) m.title = patch.title;
    if (patch.approvedForReuse !== undefined) m.approvedForReuse = patch.approvedForReuse;
    m.updatedAt = now();
    this.changed();
    this.schedulePush();
  }

  deleteMemory(id: string): void {
    const m = this.store.data.memory.find((x) => x.id === id);
    if (m) tombstone(this.store.data, m);
    this.store.data.memory = this.store.data.memory.filter((m) => m.id !== id);
    this.changed();
    this.schedulePush();
  }

  /** Explicit promotion: copies a note upward with provenance; the original stays. */
  promoteMemory(id: string, scope: 'project' | 'global'): MemoryRecord {
    const m = this.store.data.memory.find((x) => x.id === id);
    if (!m) throw new Error('Unknown memory record.');
    let scopeId = 'global';
    if (scope === 'project') {
      const origin = m.originTaskId ?? (m.scope === 'task' ? m.scopeId : undefined);
      const task = this.store.data.tasks.find((t) => t.taskId === origin);
      if (m.scope === 'project') scopeId = m.scopeId;
      else if (task) scopeId = task.projectId;
      else throw new Error('Cannot tell which project this note belongs to.');
    }
    return this.addMemory({ scope, scopeId, body: m.body, originTaskId: m.originTaskId ?? (m.scope === 'task' ? m.scopeId : undefined), approvedForReuse: true, source: `promoted from ${m.scope} note ${m.id}` });
  }

  // ---------------------------------------------------------------- memory import / sync

  private lastScan = new Map<string, MemoryCandidate>();
  private memSync: { started: boolean; running: boolean; queued: boolean; timer?: NodeJS.Timeout } = { started: false, running: false, queued: false };

  /** One machine's native memory files in one round trip (read-only), as candidates. */
  private async scanMachine(host?: string): Promise<MemoryCandidate[]> {
    const r = host
      ? await sshRun(host, `sh -c ${shq(MEMORY_SCAN_SCRIPT)}`, 30_000)
      : await run('/bin/sh', ['-c', this.opts.home ? `HOME=${shq(this.opts.home)}; unset XDG_CONFIG_HOME\n${MEMORY_SCAN_SCRIPT}` : MEMORY_SCAN_SCRIPT], { timeoutMs: 30_000 });
    const out = parseScanOutput(r.stdout);
    if (!out.complete) throw new Error(host ? sshError(host, r.stderr) : r.stderr.trim() || 'Could not read the memory files.');
    return candidatesFrom(host, out.home, out.files, this.store.data.projects, out.shared);
  }

  /** This computer and every reachable enabled host; hosts that are not connected are reported, not waited for. */
  async scanMemoryImports(): Promise<{ candidates: MemoryCandidate[]; scanned: string[]; errors: Array<{ host: string; error: string }> }> {
    const errors: Array<{ host: string; error: string }> = [];
    const ready: Array<string | undefined> = [undefined];
    for (const h of this.enabledHosts()) {
      const st = this.hostStatus.get(h);
      if (st?.ssh === 'ok') ready.push(h);
      else errors.push({ host: h, error: st?.ssh === 'checking' || !st ? 'Still connecting.' : (st.error ?? 'Not connected.') });
    }
    const results = await Promise.all(
      ready.map((h) =>
        this.scanMachine(h)
          .then((candidates) => ({ host: h ?? LOCAL, candidates }))
          .catch((error: Error) => {
            errors.push({ host: h ?? LOCAL, error: error.message });
            return null;
          }),
      ),
    );
    const ok = results.filter((x) => x !== null);
    const candidates = markCandidates(ok.flatMap((x) => x.candidates), this.store.data);
    this.lastScan = new Map(candidates.map((c) => [c.key, c]));
    return { candidates, scanned: ok.map((x) => x.host), errors };
  }

  /** Explicit import of scanned notes (approved); re-importing a note updates its record. */
  importMemory(items: Array<{ key: string; scope: 'global' | 'project'; projectId?: string }>): number {
    const picks = items.map((i) => {
      const candidate = this.lastScan.get(i.key);
      if (!candidate) throw new Error('A picked note is no longer in the scan results. Scan again.');
      if (i.scope === 'project' && !this.store.data.projects.some((p) => p.projectId === i.projectId)) throw new Error('Pick a project for project memory.');
      return { candidate, scope: i.scope, scopeId: i.scope === 'project' ? i.projectId! : 'global' };
    });
    const n = importCandidates(this.store.data, picks).length;
    this.changed();
    this.schedulePush();
    return n;
  }

  /** Starts automatic user-memory sync: now and every `intervalMs` (and when a host becomes reachable). */
  startMemorySync(intervalMs = 10 * 60_000): void {
    this.memSync.started = true;
    clearInterval(this.memSync.timer);
    this.memSync.timer = setInterval(() => void this.syncMemory(), intervalMs);
    this.memSync.timer.unref?.();
    void this.syncMemory();
  }

  /**
   * Imports and refreshes user-level notes from every reachable machine (never project
   * notes: those stay manual). `manual` runs it even before startMemorySync (Sync now).
   */
  async syncMemory(manual = false): Promise<MemorySyncStatus | undefined> {
    // Linking a machine is the switch: with none linked, this reads nothing that matters.
    if (!manual && !this.memSync.started) return undefined;
    if (this.memSync.running) {
      this.memSync.queued = true;
      return undefined;
    }
    this.memSync.running = true;
    this.changed();
    try {
      const scan = await this.scanMemoryImports();
      // Only linked machines take part; others are linked once, from Settings › Memory.
      const linked = (h: string | undefined) => !!this.store.data.settings.memoryLinks?.[h ?? LOCAL];
      const counts = syncUserMemory(
        this.store.data,
        scan.candidates.filter((c) => linked(c.host)),
        scan.scanned.filter((h) => linked(h === LOCAL ? undefined : h)),
      );
      await this.pushMemory();
      this.store.data.memorySync = { at: now(), ...counts, hosts: scan.scanned, errors: scan.errors };
      this.lastScan = new Map(markCandidates([...this.lastScan.values()], this.store.data).map((c) => [c.key, c]));
    } catch (error) {
      this.log('memory sync failed', error);
    } finally {
      this.memSync.running = false;
      this.changed();
    }
    if (this.memSync.queued) {
      this.memSync.queued = false;
      void this.syncMemory(manual);
    }
    return this.store.data.memorySync;
  }

  // ---------------------------------------------------------------- user memory in the CLIs' files

  private shareResults = new Map<string, { lastWrite?: string; errors?: string[]; notices?: string[] }>();
  private pushTimer?: NodeJS.Timeout;
  /** Writes to the CLIs' files run one at a time (a link, a push, a restore never overlap). */
  private shareQueue: Promise<unknown> = Promise.resolve();
  private shareSerial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.shareQueue.then(fn, fn);
    this.shareQueue = next.catch(() => undefined);
    return next;
  }

  private reachable(host: string): boolean {
    return host === LOCAL || this.hostStatus.get(host)?.ssh === 'ok';
  }

  /** Soon after user memory changed in the app: the linked machines get it. */
  private schedulePush(): void {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => void this.pushMemory(), 2000);
    this.pushTimer.unref?.();
  }

  /**
   * Writes the shared user memory to every linked, reachable machine (offline ones catch
   * up later), and finishes unlinking machines that were offline when the user unlinked them.
   */
  pushMemory(): Promise<void> {
    return this.shareSerial(() => this.doPush());
  }

  private async doPush(): Promise<void> {
    const links = this.store.data.settings.memoryLinks ?? {};
    for (const [h, link] of Object.entries(links)) {
      if (!this.reachable(h)) continue;
      if (link.unlinking) {
        await this.finishUnlink(h).catch((e: Error) => this.shareResults.set(h, { errors: [e.message] }));
        continue;
      }
      const r = await this.writeback.write(h, this.store.data.memory, 'sync').catch((e: Error) => ({ written: [], notices: [], errors: [e.message] }));
      this.shareResults.set(h, { lastWrite: r.written.length ? now() : this.shareResults.get(h)?.lastWrite, errors: r.errors.length ? r.errors : undefined, notices: r.notices.length ? r.notices : undefined });
    }
    this.changed();
  }

  /** Notes on a machine that linking would bring in: its user-level instruction files (Claude Code memory is project memory: not brought in). */
  private async incoming(host: string): Promise<MemoryCandidate[]> {
    const found = (await this.scanMachine(host === LOCAL ? undefined : host)).filter((c) => c.suggestedScope === 'global');
    return markCandidates(found, this.store.data).filter((c) => !c.alreadyImported && !c.dismissed);
  }

  /**
   * What linking a machine would do: the notes that would join the shared user memory,
   * and each of its CLI files before and after (nothing is changed).
   */
  async linkPreview(host: string): Promise<{ incoming: MemoryCandidate[]; files: Array<{ path: string; kind: string; exists: boolean; before: string; after: string | null }>; blocked: string[] }> {
    const incoming = await this.incoming(host);
    const after = [...this.store.data.memory, ...incoming.map((c, i) => ({ id: `preview-${i}`, scope: 'global' as const, scopeId: 'global', body: c.body, title: c.title, source: c.key, importKeys: [c.key], importedHash: bodyHash(c.body), approvedForReuse: true, updatedAt: now() }))];
    const files = await this.writeback.read(host);
    // Text another Agent Workspace keeps there is never overwritten: say so up front.
    const blocked = files.filter((f) => { const o = ownerOf(f.kind, f.content); return o && o !== this.writeback.owner; }).map((f) => f.file);
    const plan = planWriteback(files, after, this.writeback.owner, this.writeback.label);
    return { incoming, blocked, files: plan.map(({ file, next }) => ({ path: file.path, kind: file.kind, exists: file.exists, before: file.content, after: blocked.includes(file.file) ? null : next })) };
  }

  /**
   * The first sync with a machine: its notes join the shared user memory (instruction
   * files once, as notes the app then owns), its files
   * are backed up and the shared memory is written there.
   */
  linkMachine(host: string): Promise<{ added: number } & WriteResult> {
    return this.shareSerial(() => this.doLink(host));
  }

  private async doLink(host: string): Promise<{ added: number } & WriteResult> {
    const fresh = await this.incoming(host);
    const r = await this.writeback.write(host, [...this.store.data.memory, ...fresh.map((c, i) => ({ id: `link-${i}`, scope: 'global' as const, scopeId: 'global', body: c.body, title: c.title, source: c.key, importKeys: [c.key], importedHash: bodyHash(c.body), approvedForReuse: true, updatedAt: now() }))], 'link');
    // Nothing could be written (and nothing was): not linked, the notes stay where they are.
    if (!r.written.length && (r.errors.length || r.notices.length)) return { added: 0, ...r };
    const added = importCandidates(this.store.data, fresh.map((candidate) => ({ candidate, scope: 'global' as const, scopeId: 'global' }))).length;
    this.store.data.settings.memoryLinks = { ...this.store.data.settings.memoryLinks, [host]: { linkedAt: now() } };
    this.shareResults.set(host, { lastWrite: r.written.length ? now() : undefined, errors: r.errors.length ? r.errors : undefined, notices: r.notices.length ? r.notices : undefined });
    this.changed();
    // Machines linked earlier get the notes this one brought.
    if (added) this.schedulePush();
    return { added, ...r };
  }

  /**
   * Stops sharing with a machine: only the app's line, section and user.md are taken out
   * (backed up first). If the machine is offline, it stops getting updates now and is
   * cleaned up when it connects again.
   */
  async unlinkMachine(host: string): Promise<{ pending: boolean; notices: string[] }> {
    if (!this.reachable(host)) {
      const links = { ...this.store.data.settings.memoryLinks };
      if (links[host]) links[host] = { ...links[host], unlinking: true };
      this.store.data.settings.memoryLinks = links;
      this.changed();
      return { pending: true, notices: [] };
    }
    const notices = await this.shareSerial(() => this.finishUnlink(host));
    return { pending: false, notices };
  }

  private async finishUnlink(host: string): Promise<string[]> {
    const notices = await this.writeback.unlink(host);
    const links = { ...this.store.data.settings.memoryLinks };
    delete links[host];
    this.store.data.settings.memoryLinks = links;
    this.shareResults.delete(host);
    this.changed();
    return notices;
  }

  /** For a file the app stopped writing: write again, or first bring the notes found there into user memory. */
  async resolveShare(host: string, kind: TargetKind, how: 'resume' | 'adopt'): Promise<number> {
    const notes = await this.shareSerial(() => this.writeback.resolve(host, kind, how));
    // Compared as written in the file: unchanged blocks are skipped; a block whose title is a
    // note's title is that note, edited there (the user chose to keep it); the rest is new.
    const user = this.store.data.memory.filter((m) => m.scope === 'global');
    const known = new Set(user.map((m) => renderNotes([{ title: m.title, body: m.body }])));
    const titleOf = (block: string) => /^### (.*)$/m.exec(block)?.[1];
    let added = 0;
    for (const n of notes) {
      const block = renderNotes([n]);
      if (known.has(block)) continue;
      const title = titleOf(block);
      const same = title ? user.find((m) => titleOf(renderNotes([{ title: m.title, body: m.body }])) === title) : undefined;
      if (same) {
        const text = n.body.replace(/^#{1,6}\s+.*\n+/, '');
        const heading = /^(#{1,6}\s+.*)\n/.exec(same.body)?.[1];
        Object.assign(same, { body: heading ? `${heading}\n\n${text}` : text, updatedAt: now() });
        continue;
      }
      this.store.data.memory.push({ id: `m-${randomUUID().slice(0, 8)}`, scope: 'global', scopeId: 'global', body: n.body, title: n.title, source: 'user', approvedForReuse: true, updatedAt: now() });
      added++;
    }
    this.changed();
    void this.pushMemory();
    return added;
  }

  /** A note whose source changed after it was edited here: take the source's text, or keep this one. */
  resolveConflict(id: string, take: 'source' | 'mine'): void {
    const m = this.store.data.memory.find((x) => x.id === id);
    if (!m || m.sourceBody === undefined) return;
    if (take === 'source') Object.assign(m, { body: m.sourceBody, importedHash: bodyHash(m.sourceBody) });
    // Keep the app's text: the source's current text counts as seen, so it is not offered again
    // (the note stays "edited", so later syncs leave it alone too).
    else m.importedHash = bodyHash(m.sourceBody);
    delete m.sourceBody;
    m.updatedAt = now();
    this.changed();
    this.schedulePush();
  }

  /** A retired note (its source was deleted on its machine) back into use. */
  restoreNote(id: string): void {
    const m = this.store.data.memory.find((x) => x.id === id);
    if (!m) return;
    // It now belongs to the app: no source to follow (or retire it again).
    Object.assign(m, { sourceRemoved: false, importKeys: (m.importKeys ?? []).filter((k) => !k.startsWith('claude-memory|')), updatedAt: now() });
    this.changed();
    this.schedulePush();
  }

  shareTargets(host?: string): TargetState[] {
    return this.writeback.targets(host);
  }

  memoryBackups(host?: string): BackupEntry[] {
    return this.writeback.backups(host).slice().reverse();
  }

  memoryBackupContent(id: string): string {
    return this.writeback.backupContent(id);
  }

  async restoreMemoryBackup(id: string): Promise<void> {
    await this.shareSerial(() => this.writeback.restore(id));
    this.changed();
  }

  updateSettings(patch: Partial<Settings>): void {
    if (patch.memorySync && this.store.data.settings.memorySync === false) queueMicrotask(() => void this.syncMemory(true));
    const merged: Partial<Settings> = {
      ...patch,
      ...(patch.floatingWindow ? { floatingWindow: { ...this.store.data.settings.floatingWindow, ...patch.floatingWindow } } : {}),
      ...(patch.notifications ? { notifications: { ...this.store.data.settings.notifications, ...patch.notifications } } : {}),
    };
    Object.assign(this.store.data.settings, merged);
    if ('hiddenProviders' in patch) {
      const s = this.store.data.settings;
      if (s.defaultProvider && s.defaultProvider !== 'auto' && isProviderHidden(s, s.defaultProvider)) {
        s.defaultProvider = 'auto';
      }
      if (s.mainAgent && s.mainAgent !== 'off' && isProviderHidden(s, s.mainAgent)) {
        s.mainAgent = undefined;
      }
    }
    this.applyModels();
    if ('mainAgent' in patch || 'hiddenProviders' in patch) this.syncMainAgent();
    this.changed();
  }

  // ---------------------------------------------------------------- main agent

  private providerReady(p: AgentProvider): boolean {
    if (isProviderHidden(this.store.data.settings, p)) return false;
    const c = this.capabilities.find((x) => x.provider === p);
    return !!c?.available && c.auth?.loggedIn !== false;
  }

  /**
   * Keeps the main agent in line with Settings: created on the chosen (or first
   * ready) CLI, replaced when the choice changes, removed when turned off.
   */
  private syncMainAgent(): void {
    const d = this.store.data;
    if (!this.capabilities.length) return; // not probed yet: keep what we have
    const setting = (process.env.AMW_MAIN_AGENT as Settings['mainAgent']) || d.settings.mainAgent;
    const want = pickMainProvider(setting, (p) => this.providerReady(p));
    const cur = d.mainAgent;
    if (cur && cur.provider === want) return;
    if (cur) {
      void this.stop(cur.taskId).catch(() => {});
      d.mainAgent = undefined;
    }
    if (want) {
      const cwd = join(this.opts.dataDir, 'main-agent');
      mkdirSync(cwd, { recursive: true });
      d.mainAgent = {
        taskId: `t-main-${randomUUID().slice(0, 6)}`,
        alias: 'Main',
        name: 'Main',
        projectId: '',
        title: 'Main agent',
        provider: want,
        status: 'idle',
        summary: 'Ready. Tell me what you need; I will pass it to the right agent.',
        cwd,
        createdAt: now(),
        updatedAt: now(),
      };
    }
    this.changed();
  }

  // MainAgentHost: what the main agent's tools can do.
  private mainTurns = 0;
  private pendingHandover?: string;

  /**
   * A new chapter of the main agent's conversation: its session ends (the next message starts a
   * fresh one), a marker goes in the conversation (the earlier part stays to read), and the
   * next message carries a hand-over of what is going on now, not the whole past.
   */
  async newMainChapter(reason: 'manual' | 'idle' | 'long'): Promise<void> {
    const main = this.store.data.mainAgent;
    if (!main) throw new Error('The main agent is off.');
    const items = this.store.transcript(main.taskId);
    if (!items.slice(chapterStart(items)).some((x) => x.role === 'user')) return; // nothing to close
    await this.stop(main.taskId).catch(() => {});
    main.sessionLocalId = undefined;
    main.summary = '';
    this.appendSystem(main.taskId, 'New chapter', { chapter: { reason } });
    this.pendingHandover = this.handover();
    this.changed();
  }

  /** What is going on now, for the main agent's fresh session. */
  private handover(): string {
    const d = this.store.data;
    const open = d.attention.filter((a) => a.state === 'open' && a.kind !== 'completion');
    const now = Date.now();
    const going = d.tasks.filter((t) => !t.setAside && !this.isProjectArchived(t.projectId) && (t.status === 'running' || t.status === 'starting' || open.some((a) => a.taskId === t.taskId) || now - Date.parse(t.updatedAt) < IDLE_NEW));
    const project = (id: string) => d.projects.find((p) => p.projectId === id)?.name ?? '';
    const lines = going.map((t) => `- ${t.alias} (${project(t.projectId)}, ${t.name || t.title}): ${t.status}${open.some((a) => a.taskId === t.taskId) ? ', waiting on the user' : ''}${t.summary ? ` — ${clip(t.summary, 140)}` : ''}`);
    return [
      '[A new chapter of your conversation with the user starts here. The earlier conversation is not carried over; use the workspace tools for anything else.]',
      lines.length ? `What is going on now:\n${lines.join('\n')}` : 'No agent is working or waiting right now.',
    ].join('\n');
  }

  private commandTimeoutMs(): number {
    const min = this.store.data.settings.commandTimeoutMin;
    return min ? min * 60_000 : SHELL_TIMEOUT_MS;
  }

  mainLimits(): { calls?: number; forks?: number } {
    const s = this.store.data.settings;
    return { calls: s.mainCallsPerTurn, forks: s.mainForksPerTurn };
  }

  mainTurn(): number {
    return this.mainTurns;
  }

  /** Runs read-only git / ls commands in a folder here or on its SSH host; output clipped for the main agent. */
  private async peek(host: string | undefined, dir: string, commands: string[][]): Promise<string[]> {
    if (host) {
      const sep = '__AMW_PEEK__';
      const script = commands.map((c) => `${c.map(shq).join(' ')} 2>/dev/null; printf '\\n${sep}\\n'`).join('; ');
      const r = await sshRun(host, `cd ${shq(dir)} && { ${script}; }`, 20_000);
      if (r.code !== 0 && !r.stdout) throw new Error(sshError(host, r.stderr));
      return r.stdout.split(`\n${sep}\n`).map((x) => x.trim());
    }
    return Promise.all(commands.map(async ([cmd, ...args]) => (await run(cmd, args, { cwd: dir, timeoutMs: 15_000 })).stdout.trim()));
  }

  async projectOverview(projectId: string): Promise<string> {
    const p = this.store.data.projects.find((x) => x.projectId === projectId);
    if (!p) return 'Unknown project.';
    const [files, branch, status, log, readme] = await this.peek(p.host, p.rootPath, [
      ['ls', '-1Ap'],
      ['git', 'rev-parse', '--abbrev-ref', 'HEAD'],
      ['git', 'status', '--porcelain'],
      ['git', 'log', '-5', '--format=%h %s (%cr)'],
      ['sh', '-c', 'for f in README.md readme.md README.rst README.txt README; do [ -f "$f" ] && head -c 1500 "$f" && break; done'],
    ]).catch((e: Error) => [`Could not read the folder: ${e.message}`]);
    const top = files.split('\n').filter(Boolean);
    return [
      `${p.name} — ${p.host ? `${p.host}:` : ''}${p.rootPath}`,
      branch ? `branch ${branch}; ${status ? status.split('\n').length : 0} uncommitted file(s)` : 'not a git repository',
      `top level (${top.length}): ${top.slice(0, 60).join('  ')}${top.length > 60 ? '  …' : ''}`,
      ...(log ? [`recent commits:\n${log}`] : []),
      ...(readme ? [`README (start):\n${clip(readme, 1500)}`] : []),
    ].join('\n');
  }

  async agentChanges(taskId: string): Promise<string> {
    const t = this.task(taskId);
    const dir = t.worktree?.path ?? t.cwd;
    const base = t.worktree?.baseRef ?? 'HEAD';
    const [stat, status, log] = await this.peek(t.host, dir, [
      ['git', 'diff', '--stat=100', base],
      ['git', 'status', '--short'],
      ['git', 'log', '--oneline', '-20', `${base}..HEAD`],
    ]).catch((e: Error) => [`Could not read ${t.alias}'s folder: ${e.message}`]);
    const untracked = status?.split('\n').filter((l) => l.startsWith('??')).map((l) => l.slice(3)) ?? [];
    if (!stat && !untracked.length && !log) return `${t.alias} has not changed any files${t.worktree ? ` on ${t.worktree.branch}` : ''}.`;
    return [
      `${t.alias} in ${dir}${t.worktree ? ` (branch ${t.worktree.branch})` : ' (shared folder: changes may include others\u2019)'}`,
      ...(stat ? [clip(stat, 2500)] : []),
      ...(untracked.length ? [`new files: ${untracked.slice(0, 30).join(', ')}`] : []),
      ...(log ? [`commits:\n${log}`] : []),
    ].join('\n');
  }

  listAgents() {
    const d = this.store.data;
    return d.tasks.map((t) => ({
      task: t,
      projectName: d.projects.find((p) => p.projectId === t.projectId)?.name ?? '',
      pending: d.attention.filter((a) => a.taskId === t.taskId && a.state === 'open' && a.kind !== 'completion').map((a) => clip(a.headline, 160)),
      connected: this.live.has(t.taskId) && !this.connecting.has(t.taskId),
    }));
  }

  listProjects() {
    return this.store.data.projects.map((p) => ({ projectId: p.projectId, name: p.name, rootPath: p.host ? `${p.host}:${p.rootPath} (over SSH)` : p.rootPath }));
  }

  findAgent(name: string): Task | undefined {
    return findAgentIn(this.store.data.tasks, name);
  }

  transcriptText(taskId: string, limit: number): string {
    return this.store
      .transcript(taskId)
      .filter((i) => i.role !== 'thought')
      .slice(-limit)
      .map((i) => {
        if (i.role === 'tool') {
          const out = (i.tool?.content ?? [])
            .map((c) => (c.type === 'diff' ? `diff ${c.diff.path} +${c.diff.added}/-${c.diff.removed}` : c.type === 'terminal' ? `$ ${c.command}\n${clip(c.output, 600)}` : ''))
            .filter(Boolean)
            .join('\n');
          return `[tool${i.toolStatus ? ` ${i.toolStatus}` : ''}] ${i.tool?.title ?? i.toolLabel ?? ''}${out ? `\n${out}` : ''}`;
        }
        const who = i.role === 'user' ? (i.via === 'main' ? 'main agent' : i.via === 'agent' ? 'another agent' : 'user') : i.role;
        return `[${who}] ${clip(i.text, 1500)}`;
      })
      .join('\n\n');
  }

  sendFromMain(taskId: string, text: string, interrupt: boolean, withImages = false) {
    return this.send(taskId, text, 'main', { interrupt, images: withImages ? this.userImages() : undefined });
  }

  /** The images in the user's latest message to the main agent: what it passes on when it says so (send_to_agent / create_agent / fork_agent with images). */
  private userImages(): ImageRef[] | undefined {
    const main = this.store.data.mainAgent;
    if (!main) return undefined;
    const last = this.store.transcript(main.taskId).findLast((i) => i.role === 'user' && i.via !== 'main');
    return last?.images?.filter((r) => r.id && this.attachments.has(r.id));
  }

  /**
   * The main agent forks an agent to branch off work: the whole conversation as it is now, or from
   * just before an earlier prompt (matched by its start). In its own worktree when the project is a
   * git repository, and never with more permissions than the workspace default, which only the user can raise.
   */
  async forkFromMain(taskId: string, args: { instruction: string; beforePrompt?: string; label?: string; withImages?: boolean; provider?: AgentProvider }): Promise<{ task: Task; delivery: DispatchResult }> {
    const src = this.task(taskId);
    let upToMessageId: string | undefined;
    // Whitespace as read_agent and the error below show it: collapsed.
    const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
    const want = args.beforePrompt ? norm(args.beforePrompt) : '';
    if (want) {
      const points = await this.forkPoints(taskId);
      const hits = points.filter((p) => norm(p.prompt).startsWith(want));
      const listed = points.map((p) => `"${clip(p.prompt.replace(/\s+/g, ' '), 80)}"`).join(', ');
      if (hits.length !== 1)
        throw new Error(
          `${hits.length ? 'Several' : 'None'} of ${src.alias}'s earlier prompts start with "${args.beforePrompt!.trim()}". ` +
            (points.length ? `Its earlier prompts: ${listed}.` : `${src.alias} has no earlier prompt to fork before; omit before_prompt to fork it as it is now.`),
        );
      upToMessageId = hits[0].upToMessageId;
    }
    const RANK: Record<PermissionMode, number> = { ask: 0, edits: 1, auto: 2 };
    const fallback = this.store.data.settings.permissionMode ?? 'auto';
    const permissionMode = src.permissionMode && RANK[src.permissionMode] <= RANK[fallback] ? src.permissionMode : undefined;
    const task = await this.forkTask(taskId, { upToMessageId, isolate: true, name: args.label, permissionMode, provider: args.provider });
    if (!args.label?.trim()) void this.refineLabel(task, `${args.instruction}\n(branched off: ${src.name})`);
    return { task, delivery: await this.send(task.taskId, args.instruction, 'main', { images: args.withImages ? this.userImages() : undefined }) };
  }

  async createFromMain(args: { projectId: string; provider: AgentProvider; title: string; instruction?: string; label?: string; withImages?: boolean }): Promise<Task> {
    const { withImages, ...rest } = args;
    return this.createTask({ ...rest, name: args.label, nameSource: 'auto', isolate: true, images: withImages ? this.userImages() : undefined });
  }

  async stopFromMain(taskId: string): Promise<void> {
    await this.interrupt(taskId);
  }

  saveMemory(scope: 'project' | 'global', body: string, projectId?: string): void {
    this.addMemory({ scope, scopeId: scope === 'project' ? projectId! : 'global', body, approvedForReuse: true, source: 'main agent' });
  }

  listRequests() {
    const d = this.store.data;
    return d.attention
      .filter((a) => a.state === 'open' && a.kind !== 'completion' && d.tasks.some((t) => t.taskId === a.taskId))
      .map((a) => ({ item: a, agent: d.tasks.find((t) => t.taskId === a.taskId)!.alias }));
  }

  /** Main-agent user message ids already consumed to approve a permission request (never replayed). */
  private consumedApprovals = new Set<string>();

  /** The user's latest message to the main agent: the only source of a permission decision it may pass on. */
  private lastUserMessageToMain(): TranscriptItem | undefined {
    const main = this.store.data.mainAgent;
    if (!main) return undefined;
    return [...this.store.transcript(main.taskId)].reverse().find((i) => i.role === 'user' && i.via !== 'main');
  }

  lastUserWordsToMain(): string {
    return this.lastUserMessageToMain()?.text ?? '';
  }

  async answerFromMain(attentionId: string, args: { choice?: string; answer?: string; userWords?: string }): Promise<string> {
    const a = this.store.data.attention.find((x) => x.id === attentionId);
    if (!a || a.state !== 'open') return 'That request is no longer open (answered, expired or unknown). Call list_requests.';
    const task = this.task(a.taskId);
    if (!a.providerRequestId) {
      // The agent asked in its reply: answering means replying to it.
      if (!args.answer?.trim()) return 'Pass answer: the reply to send to the agent.';
      const r = await this.send(a.taskId, args.answer, 'main');
      return r.ok ? `Replied to ${task.alias}.` : `Not delivered: ${r.error}`;
    }
    if (a.kind === 'question') {
      const qs = a.questions ?? [];
      if (!args.answer?.trim() || !qs.length) return 'Pass answer (for several questions, one answer per line in order).';
      const parts = qs.length > 1 ? args.answer.split('\n').map((s) => s.trim()) : [args.answer.trim()];
      await this.respondAttention(attentionId, 'answer', Object.fromEntries(qs.map((q, i) => [q.id, parts[i] ?? ''])));
      return `Answered ${task.alias}'s question.`;
    }
    // Permission request: refusing is always allowed; allowing must be the user's own, explicit words.
    const opt = (a.options ?? []).find((o) => o.id === args.choice || o.label.toLowerCase() === String(args.choice ?? '').toLowerCase());
    if (!opt) return `Choose one of: ${(a.options ?? []).map((o) => `${o.id} (${o.label})`).join(', ')}.`;
    const refusing = (opt.kind ?? '').startsWith('reject') || /deny|decline|cancel|keep planning/i.test(`${opt.id} ${opt.label}`);
    let approvedByMsgId: string | undefined;
    if (!refusing) {
      if (opt.kind === 'allow_always')
        return 'Not allowed: permanent "allow always" rules must be approved directly on the agent’s card.';
      const msg = this.lastUserMessageToMain();
      const said = msg?.text ?? '';
      const words = (args.userWords ?? '').trim();
      const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');
      if (!msg || !words || !norm(said).includes(norm(words)))
        return 'Not allowed: quote, in user_words, the user’s own words from their latest message that approve this. If they have not said so, ask them.';
      const msgAt = Date.parse(msg.createdAt);
      const reqAt = Date.parse(a.createdAt);
      if (!Number.isNaN(msgAt) && !Number.isNaN(reqAt) && msgAt < reqAt)
        return 'Not allowed: that user message arrived before this permission request existed. Ask the user to approve this request.';
      if (this.consumedApprovals.has(msg.id))
        return 'Not allowed: that user message was already used to approve an earlier request. Ask the user to confirm this one.';
      if (!APPROVAL.test(words) || NEGATION.test(words) || NEGATION.test(said))
        return 'Those words do not clearly approve the request. Ask the user to confirm, or have them approve it on the agent’s card.';
      approvedByMsgId = msg.id;
    }
    await this.respondAttention(attentionId, opt.id);
    if (approvedByMsgId) this.consumedApprovals.add(approvedByMsgId);
    return `${opt.label} — sent to ${task.alias}.`;
  }

  /** Ready CLIs, the preferred one first (what the main agent's create_agent starts on unless told otherwise). */
  availableProviders(): AgentProvider[] {
    const ready = CODING_PROVIDERS.filter((p) => this.providerReady(p));
    const first = this.preferredProvider();
    return first ? [first, ...ready.filter((p) => p !== first)] : ready;
  }

  /**
   * The CLI a new agent starts on when none is chosen for it (a team's agents, the coordinator's, the New agent
   * dialog's first pick): the one set for new agents in Settings, else (Last used) the one the user last started
   * an agent on, else the first ready CLI. Only a ready one (installed, not signed out). Apart from the
   * coordinator's own CLI, which is a setting of its own.
   */
  preferredProvider(): CodingProvider | undefined {
    const ready = (p: AgentProvider) => this.providerReady(p);
    const chosen = this.store.data.settings.defaultProvider;
    if (chosen && chosen !== 'auto' && ready(chosen)) return chosen;
    const last = [...this.store.data.tasks]
      .filter((t) => !t.researchAgent && !t.researchManager && (CODING_PROVIDERS as AgentProvider[]).includes(t.provider))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]?.provider as CodingProvider | undefined;
    if (last && ready(last)) return last;
    return CODING_PROVIDERS.find(ready);
  }

  // ---------------------------------------------------------------- file preview

  /** Folders a task's files may be previewed from: its cwd, its worktree, its project. */
  private previewRoots(t: Task): string[] {
    // The main agent talks about every agent's files: any project or agent folder on this computer.
    if (t === this.store.data.mainAgent)
      return [t.cwd, ...this.store.data.projects.filter((p) => !p.host).map((p) => p.rootPath), ...this.store.data.tasks.filter((x) => !x.host).flatMap((x) => [x.cwd, x.worktree?.path])].filter((r): r is string => !!r);
    const project = this.store.data.projects.find((p) => p.projectId === t.projectId);
    return [t.cwd, t.worktree?.path, project?.rootPath].filter((r): r is string => !!r);
  }

  /** Where to look for a file an agent named, and which files it may show without asking. */
  private previewWhere(t: Task, allowOutside?: boolean, allowSensitive?: boolean): PreviewWhere {
    return {
      cwd: t.cwd,
      bases: workDirs(this.store.transcript(t.taskId), t.cwd, t.host ? posix : undefined),
      roots: this.previewRoots(t),
      worktreesDir: t.host ? undefined : join(this.opts.dataDir, 'worktrees'),
      allowOutside,
      allowSensitive,
    };
  }

  /**
   * Whose files a preview, tree or search is about: an agent, or a research (`research:<id>`), as an
   * agent working in the research's folder of its project (on the project's machine).
   */
  private previewTarget(id: string): Task {
    if (!id.startsWith('research:')) return this.task(id);
    const researchId = id.slice('research:'.length);
    const project = this.project(parseResearchId(researchId).projectId);
    return { taskId: id, projectId: project.projectId, cwd: this.researchProject(researchId).rootPath, ...(project.host ? { host: project.host } : {}) } as unknown as Task;
  }

  /** Files previewed from a host, per agent: the only ones its live refresh may look at again. */
  private previewedRemote = new Map<string, Set<string>>();

  async previewFile(taskId: string, path: string, opts: { allowOutside?: boolean; allowSensitive?: boolean; maxBytes?: number } = {}): Promise<FilePreview> {
    const t = this.previewTarget(taskId);
    const where = this.previewWhere(t, opts.allowOutside, opts.allowSensitive);
    const host = t.host;
    if (!host) {
      const p = readLocal(path, where, { maxBytes: opts.maxBytes });
      // A page's own stylesheets, scripts and images, put inside it (its frame loads nothing from disk).
      if (p.kind === 'html' && p.text) p.text = await inlineAssets(p.text, p.path, async (files) => readLocalAssets(files, dirname(p.path), ASSET_LIMITS), (await import('node:path')).default);
      return p;
    }
    const p = await readRemote(host, path, where, { maxBytes: opts.maxBytes });
    if (!p.candidates) {
      const seen = this.previewedRemote.get(taskId) ?? new Set<string>();
      seen.add(p.path);
      this.previewedRemote.set(taskId, seen);
    }
    if (p.kind === 'html' && p.text) p.text = await inlineAssets(p.text, p.path, (files) => readRemoteAssets(host, files, posix.dirname(p.path), ASSET_LIMITS, remoteHome(host)));
    return p;
  }

  /**
   * One folder of the agent's tree: below its folder, worktree or project (what the preview may read),
   * its entries with folders marked and git-ignored ones flagged; keys and credentials are left out.
   */
  async listDir(taskId: string, dir?: string): Promise<{ dir: string; entries: DirEntry[] }> {
    const t = this.previewTarget(taskId);
    const target = dir ?? t.cwd;
    const p = t.host ? posix : (await import('node:path')).default;
    const home = t.host ? remoteHome(t.host) : homedir();
    const roots = this.previewRoots(t);
    checkContained(p.resolve(target), roots, p, { home });
    let entries: DirEntry[] | null;
    if (t.host) {
      const r = await sshRun(t.host, `sh -c ${shq(listDirScript(target))}`, 30_000);
      if (r.code !== 0 && !r.stdout.includes('__AMW_LS__')) throw new Error(sshError(t.host, r.stderr));
      entries = parseListDir(r.stdout);
    } else entries = await listLocalDir(target);
    if (!entries) throw new Error(`Not a folder: ${target}`);
    return { dir: target, entries: entries.filter((e) => !isHardPrivate(p.join(target, e.name), home, p, roots)) };
  }


  /** Size and time of a previewed file, for its live refresh: on this computer, or a file already read from the agent's host. */
  async statPreview(taskId: string, path: string, allowOutside?: boolean, allowSensitive?: boolean): Promise<{ mtimeMs: number; size: number } | null> {
    const t = this.previewTarget(taskId);
    try {
      if (!t.host) {
        const s = statSync(this.previewLocalPath(taskId, path, allowOutside, allowSensitive));
        return { mtimeMs: s.mtimeMs, size: s.size };
      }
      if (!this.previewedRemote.get(taskId)?.has(path)) return null;
      return await statRemote(t.host, path);
    } catch {
      return null;
    }
  }

  /** Runs a short script in the agent's folder, on this computer or its host. */
  private runInAgentFolder(t: Task, script: string, timeoutMs = 30_000): Promise<{ code: number; stdout: string; stderr: string }> {
    return t.host ? sshRun(t.host, `cd ${shq(t.cwd)} && sh -c ${shq(script)}`, timeoutMs) : run('sh', ['-c', script], { cwd: t.cwd, timeoutMs });
  }

  /** The repository top folder per agent, as the last look at its changes found it. */
  private gitTops = new Map<string, string>();

  /** What the agent's repository has not committed (against HEAD), for the changes panel. */
  async gitChanges(taskId: string): Promise<{ top: string; files: GitChange[] } | { noRepo: true }> {
    const t = this.previewTarget(taskId);
    const r = await this.runInAgentFolder(t, gitChangesScript());
    if (r.code !== 0 && !r.stdout.includes('__AMW_GIT__')) throw new Error(t.host ? sshError(t.host, r.stderr) : r.stderr.trim() || 'git did not answer.');
    const parsed = parseGitChanges(r.stdout);
    if ('top' in parsed) this.gitTops.set(taskId, parsed.top);
    return parsed;
  }

  /** One uncommitted file's diff against HEAD, in the agent's repository. */
  async gitDiff(taskId: string, path: string): Promise<FileDiff | null> {
    const t = this.previewTarget(taskId);
    let top = this.gitTops.get(taskId);
    if (!top) {
      const c = await this.gitChanges(taskId);
      if (!('top' in c)) throw new Error('The agent’s folder is not a git repository.');
      top = c.top;
    }
    const p = t.host ? posix : await import('node:path').then((m) => m.default);
    checkContained(path, [top], p, { home: t.host ? '/nonexistent' : homedir() });
    const r = await this.runInAgentFolder(t, gitDiffScript(top, p.relative(top, path)), 60_000);
    if (r.code === 3) throw new Error(`Could not open ${top}.`);
    return parseGitDiff(p.relative(top, path), r.stdout) ?? null;
  }

  /** The checked local path to hand to the default app (this computer only). */
  /** The folder "Open with…" opens for an agent: its worktree or folder (the main agent's own too). On this computer only. */
  agentFolder(taskId: string): string {
    const t = this.task(taskId);
    if (t.host) throw new Error(`${t.alias} works on ${t.host}; its folder is there.`);
    return t.cwd;
  }

  previewLocalPath(taskId: string, path: string, allowOutside?: boolean, allowSensitive?: boolean): string {
    const t = this.previewTarget(taskId);
    if (t.host) throw new Error(`The file is on ${t.host}; it can only be previewed here.`);
    return localPath(path, this.previewWhere(t, allowOutside, allowSensitive));
  }

  // ---------------------------------------------------------------- demo

  /** Creates a self-contained demo repo and three mock agents matching the spec's script. */
  async seedDemo(demoRepoPath: string): Promise<void> {
    const project = await this.addProject(demoRepoPath, 'demo-shop');
    // A filled-in research to look at (no agents behind it).
    if (!readResearch(project)) {
      const sample = sampleResearch(this.language());
      writeResearch(project, sample);
      writeSampleNotes(project, sample, this.language());
      this.researchIndex.delete(project.projectId);
    }
    // Labels come from the titles (the demo asks no model).
    const mk = (provider: AgentProvider, title: string, mockScript: string, instruction: string) =>
      this.createTask({ projectId: project.projectId, provider, title, mockScript, instruction, isolate: true });
    if (this.store.data.settings.language === 'zh') {
      await mk('mock', '后端 API v2 接口', 'ask:旧的 /v1/orders 接口还有测试在用。要保留一层兼容适配，还是把测试改成 v2？', '把订单接口迁移到 API v2。');
      await mk('mock', '前端看板组件', 'work', '实现看板组件。');
      await mk('mock', '数据库结构迁移', 'ask:这次迁移会删除旧的 `orders.notes` 列，里面有 1,204 行数据，有丢数据的风险。直接执行，还是先加一步数据回填？', '为新的订单表写数据库迁移。');
      return;
    }
    await mk('mock', 'Backend API v2 endpoints', 'ask:Legacy tests depend on the old /v1/orders API. Should I keep a compatibility adapter, or update the tests to v2?', 'Migrate the orders endpoints to API v2.');
    await mk('mock', 'Frontend dashboard components', 'work', 'Build the dashboard components.');
    await mk('mock', 'Database schema migration', 'ask:The schema migration drops the legacy `orders.notes` column, which has data in 1,204 rows. That is a data-loss risk. Should I proceed, or add a backfill step first?', 'Write the schema migration for the new orders table.');
  }
}

/** Merge-by-id: later events refine a tool call (label, status, applied diff, output). */
function mergeItem(prev: TranscriptItem | undefined, item: TranscriptItem, tool?: Partial<ToolCallInfo>): TranscriptItem {
  const baseTool = prev?.tool ?? (tool ? { name: '', kind: 'other' as const, title: '', locations: [], content: [] } : undefined);
  const mergedTool = tool && baseTool ? { ...baseTool, ...Object.fromEntries(Object.entries(tool).filter(([, v]) => v !== undefined)) } : baseTool;
  const next: TranscriptItem = prev
    ? { ...prev, ...item, text: item.text || prev.text, toolLabel: item.toolLabel ?? prev.toolLabel, toolStatus: item.toolStatus ?? prev.toolStatus, createdAt: prev.createdAt }
    : { ...item, toolStatus: item.toolStatus ?? (item.role === 'tool' ? 'running' : undefined) };
  if (mergedTool) {
    next.tool = mergedTool;
    if (!next.toolLabel || tool?.title) next.toolLabel = mergedTool.title || next.toolLabel;
  }
  return next;
}

/** Adds a usage event to an agent's totals (kept across its sessions); context is replaced, not added. */
export function addUsage(prev: TaskUsage | undefined, event: Extract<ProviderEvent, { type: 'usage' }>): TaskUsage {
  const u: TaskUsage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0, ...prev, updatedAt: now() };
  const a = event.add;
  if (a) {
    for (const k of ['input', 'cacheWrite', 'cacheRead', 'output', 'reasoning'] as const) u[k] += Math.max(0, a[k] ?? 0);
    if (a.costUsd !== undefined) u.costUsd = (u.costUsd ?? 0) + Math.max(0, a.costUsd);
  }
  if (event.context !== undefined) u.context = event.context;
  if (event.contextWindow !== undefined) u.contextWindow = event.contextWindow;
  return u;
}

/** An account's latest limits recorded (an account: the task's provider on its machine), the others kept. */
export function withLimits(all: Record<string, ProviderLimits>, task: Pick<Task, 'provider' | 'host'>, windows: LimitWindow[], plan?: string): Record<string, ProviderLimits> {
  const key = accountKey(task);
  return { ...all, [key]: { ...mergeLimits(all[key], windows, plan), provider: task.provider, ...(task.host ? { host: task.host } : {}) } };
}

/** The latest limits replace the windows they name; windows not mentioned are kept. */
export function mergeLimits(prev: ProviderLimits | undefined, windows: LimitWindow[], plan?: string): ProviderLimits {
  const keep = (prev?.windows ?? []).filter((w) => !windows.some((n) => n.key === w.key));
  return { windows: [...windows, ...keep].sort((a, b) => (a.mins ?? Infinity) - (b.mins ?? Infinity)), at: now(), ...((plan ?? prev?.plan) ? { plan: plan ?? prev?.plan } : {}) };
}

/** An approval option that refuses (by its kind, or for providers without kinds by its label). */
export function declinedOption(o: { kind?: string; label: string } | undefined): boolean {
  if (!o) return false;
  return o.kind ? o.kind.startsWith('reject') : /^(deny|reject|decline|no\b|don.t)/i.test(o.label.trim());
}

/** A provider as people know it (Claude Code, Codex, OpenCode…), for messages. */
export function providerName(provider: string): string {
  return acpAgent(provider)?.label ?? ({ claude: 'Claude Code', codex: 'Codex', mock: 'Mock' } as Record<string, string>)[provider] ?? provider;
}

/**
 * A saved user message that carries a copied conversation (a fork onto another CLI, or one where the
 * CLI copies sessions as text) is shown as that conversation, then the message that came with it.
 */
function copiedItems(taskId: string, e: Extract<ProviderEvent, { type: 'transcriptItem' }>): TranscriptItem[] | undefined {
  const copy = e.role === 'user' ? parseCopy(e.text) : undefined;
  if (!copy) return undefined;
  const at = now();
  const items: TranscriptItem[] = copy.lines.flatMap((l, i) =>
    l.role === 'tool' ? [] : [{ id: `${e.itemId}-copy-${i}`, taskId, role: l.role, text: l.text, createdAt: at }],
  );
  if (copy.rest) items.push({ id: e.itemId, taskId, role: 'user', text: copy.rest, createdAt: at });
  return items;
}

/**
 * Where a conversation is cut for a fork onto another CLI: just before the user message that the fork
 * point names (its prompt; the same text asked again counts in order). Fork points start at the second prompt.
 */
export function forkCut(items: Pick<TranscriptItem, 'role' | 'text'>[], points: ForkPoint[], upToMessageId: string): number | undefined {
  const at = points.findIndex((p) => p.upToMessageId === upToMessageId);
  if (at === -1) return undefined;
  const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
  const prompt = points[at].prompt;
  const nth = points.slice(0, at).filter((p) => same(p.prompt, prompt)).length;
  const users = items.flatMap((i, n) => (i.role === 'user' ? [n] : []));
  return users.slice(1).filter((n) => same(items[n].text, prompt))[nth];
}

/** The start and end of a long text (an error is at the end of a command's output, a file's gist at its start). */
function clipMiddle(text: string, head: number, tail: number): string {
  const t = text.trim();
  if (t.length <= head + tail + 20) return t;
  return `${t.slice(0, head)}\n[… ${t.length - head - tail} characters left out …]${tail ? `\n${t.slice(-tail)}` : ''}`;
}

/**
 * A tool call as carried to another CLI: its title and status, and what it produced, shortened. What
 * went wrong is kept most (a failed command's output, an error), then what changed (diffs, command
 * output); a file read is its first lines only, since the file can be read again as it is now.
 */
export function carriedTool(i: Pick<TranscriptItem, 'text' | 'toolLabel' | 'toolStatus' | 'tool'>): string {
  const title = (i.tool?.title || i.toolLabel || i.text.split('\n')[0] || '').trim();
  const failed = i.toolStatus === 'failed';
  const head = [title, failed ? '(failed)' : i.toolStatus === 'declined' ? '(declined by the user)' : i.toolStatus === 'interrupted' ? '(interrupted)' : ''].filter(Boolean).join(' ');
  const parts: string[] = [];
  for (const c of i.tool?.content ?? []) {
    if (c.type === 'terminal') {
      const bad = failed || (c.exitCode !== undefined && c.exitCode !== 0);
      const out = c.output.trim() ? clipMiddle(c.output, bad ? 600 : 300, bad ? 2400 : 500) : '';
      parts.push([c.exitCode !== undefined ? `exit code ${c.exitCode}` : '', out].filter(Boolean).join('\n'));
    } else if (c.type === 'diff') {
      const d = c.diff;
      const lines = d.hunks.flatMap((h) => [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines]);
      parts.push(clipMiddle(`${d.operation} ${d.path} (+${d.added} -${d.removed})\n${lines.join('\n')}`, 1500, 300));
    } else if (c.type === 'text') {
      const read = i.tool?.kind === 'read' && !failed;
      parts.push(read ? clipMiddle(c.text, 300, 0) : clipMiddle(c.text, failed ? 600 : 400, failed ? 1800 : 400));
    } else if (c.type === 'search') {
      parts.push(`${c.total ?? c.files.length} file(s) for "${c.query}"${c.files.length ? `: ${c.files.slice(0, 10).join(', ')}` : ''}`);
    } else if (c.type === 'fetch') {
      parts.push([c.url, c.status ? `status ${c.status}` : '', c.summary ? clipMiddle(c.summary, 500, 0) : ''].filter(Boolean).join('\n'));
    }
  }
  // Providers that put the result in the item's text instead (titles aside).
  if (!parts.length && i.text.trim() && i.text.trim() !== title) parts.push(clipMiddle(i.text, failed ? 600 : 300, failed ? 1800 : 300));
  const body = parts.filter((p) => p.trim()).join('\n');
  return [head, body].filter(Boolean).join('\n');
}
