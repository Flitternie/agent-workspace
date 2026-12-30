// Normalized application types shared by the main process and the renderer.
// These are NOT provider wire formats; provider ids are carried alongside.
import type { PermissionKind, PlanInfo, ToolCallInfo, ToolContent } from './content';
import type { ResearchSummary } from './research';
import { ACP_IDS, isAcpProvider, type AcpProvider } from './acp-agents';

export type { DiffHunk, FileDiff, PermissionKind, PlanEntry, PlanInfo, ToolCallInfo, ToolContent, ToolKind } from './content';

/** The real coding agents: Claude Code and Codex natively, and the CLIs reached through ACP (shared/acp-agents.ts). */
export type CodingProvider = 'claude' | 'codex' | AcpProvider;
export type AgentProvider = CodingProvider | 'mock';
/** Every real coding agent, in the order they are offered. */
export const CODING_PROVIDERS: CodingProvider[] = ['claude', 'codex', ...ACP_IDS];
export type AgentStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'waiting_for_user'
  | 'done'
  | 'failed'
  | 'disconnected';
export type AttentionKind = 'question' | 'approval' | 'review' | 'completion' | 'error' | 'signin';
export type AttentionState = 'open' | 'resolved' | 'dismissed' | 'expired';
export type IntegrationMode = 'managed' | 'resumed' | 'external_readonly' | 'live_attached';

export interface Project {
  projectId: string;
  name: string;
  rootPath: string;
  /** SSH alias (from ~/.ssh/config) when the folder is on another machine; unset = this computer. */
  host?: string;
  isGitRepo: boolean;
  /** Archived by the user: folds the entire project (agents and teams) into the sidebar's Archived section. */
  archived?: boolean;
  /** ISO timestamp when the project was archived; used on unarchive to preserve pre-archive active/idle state. */
  archivedAt?: string;
  createdAt: string;
}

export interface WorktreeInfo {
  path: string;
  branch: string;
  baseRef: string;
  parentRepo: string;
  /** On this SSH host (made and removed there). */
  host?: string;
}

export interface Task {
  taskId: string;
  /** Short spoken/visual handle, e.g. "A". Stable for the life of the task. */
  alias: string;
  name: string;
  /** Who set the name: 'user' names are never changed automatically. Unset on older tasks. */
  nameSource?: 'auto' | 'user';
  /** An old automatic role replaced by a stopgap; a model labels the work when the agent is next used. */
  labelStale?: boolean;
  /** When a model last wrote the label, and how many messages the user sent since (to keep it current). */
  labelAt?: string;
  saidSinceLabel?: number;
  /** When the user last messaged, opened, answered or renamed this agent (orders the sidebar). */
  lastUserActivityAt?: string;
  /** Set aside by the user: out of the Overview and folded into its team's idle row, dot hollow, until it works, asks, fails or is messaged again. Its session keeps running. */
  setAside?: boolean;
  /** Finished a turn the user has not looked at since (a green dot); opening the agent clears it. */
  unread?: boolean;
  /** When the agent entered its current status group (waiting on you / working / anything else); orders the sidebar. */
  statusSince?: string;
  /** Sub-agents of the latest turn, kept after it ends; replaced when the next turn starts. */
  subtasks?: SubtaskInfo[];
  projectId: string;
  title: string;
  provider: AgentProvider;
  status: AgentStatus;
  /** Debounced, human-readable progress line for the Overview card. */
  summary: string;
  cwd: string;
  /** SSH alias the agent runs on (its project's host); unset = this computer. */
  host?: string;
  worktree?: WorktreeInfo;
  /** A research's lead the user asked to do the work itself: it may edit files (otherwise a lead plans and hands work out). */
  handsOn?: boolean;
  /** Set when another task shares this writable directory, or when the task has no worktree (cwdNote). */
  sharedCwdWarning?: string;
  /**
   * Left working on its SSH host when the app quit (its CLI kept going there): the run to read when the app is
   * back, until its turn ends and it is connected again as usual.
   */
  awayRun?: AwayRun;
  /** Left at work in its host's Codex daemon (it goes on there by itself); connected again when the app starts. */
  onDaemon?: DaemonLeft;
  /** Why the task edits its folder directly (no worktree on an SSH host, or creating one failed). */
  cwdNote?: string;
  /** An imported session that kept the folder it was started in. */
  keptOriginalFolder?: boolean;
  sessionLocalId?: string;
  lastError?: string;
  /** Latest checklist the agent published (TodoWrite / tasks / Codex turn plan). */
  plan?: PlanInfo;
  /** Memory records injected into the current native session at start/resume (provenance). */
  injectedMemoryIds?: string[];
  /** The memory this session has been given and at which version (its updatedAt), and what it said: what
   *  the next message brings it is the difference (new, changed, no longer applying). */
  memorySeen?: Record<string, { at: string; body: string }>;
  /** Timestamp of the latest side-channel team approval already synced into this agent's main context. */
  approvalSeenAt?: string;
  /** Mock-provider script name; ignored by native providers. */
  mockScript?: string;
  /** Started as a research's lead or an aspect's agent: it hands work out through the research (no hidden sub-agents). */
  researchManager?: boolean;
  /** Started by a research (its lead, an aspect's or an experiment's agent): it does not write the CLI's own memory. */
  researchAgent?: boolean;
  researchId?: string;
  /** Programs whose commands the user allowed in its current session ("Allow git commands for this session"). */
  allowPrograms?: { session: string; programs: string[] };
  allowFolders?: { session: string; folders: string[] };
  approvedActions?: { session: string; items: string[] };
  authorizationContext?: {
    projectId: string;
    cwd: string;
    host?: string;
    sourceTaskId: string;
    instructions: string[];
    grants: string[];
  };
  /** Overrides settings.permissionMode for this agent. */
  permissionMode?: PermissionMode;
  /** The agent whose conversation this one was forked from (alias at the time). */
  forkedFrom?: { taskId: string; alias: string };
  /** A failed model request that will be tried again by itself (model at capacity, rate limited…). */
  retry?: RetryState;
  /** The model the user picked for this agent (unset: the CLI's own default). Applies from its next turn and on resume. */
  model?: string;
  /** The model the agent reports it is running on. */
  activeModel?: string;
  /** Thinking/reasoning effort picked for this agent (unset: the CLI/model default). */
  effort?: string;
  /** The agent's guess at what the user will say next; cleared when the user sends. */
  suggestion?: string;
  /** Tokens this agent has used, summed over its sessions (survives restarts and resumes), and its context now. */
  usage?: TaskUsage;
  /** Per-task pinned context snippets kept across context compactions (plans, constraints, decisions). */
  pins?: PinnedContext[];
  /** Snapshot of pinned context last synced into the running session (for incremental updates). */
  pinsSeen?: Record<string, { at: string; title: string; body: string }>;
  /** Set when context compaction happens while pins exist; triggers a full re-anchor on the next message. */
  pinsNeedReinject?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A per-task context snippet pinned by the user to survive context compaction. */
export interface PinnedContext {
  id: string;
  title: string;
  body: string;
  /** Optional transcript item id this pin originated from. */
  sourceItemId?: string;
  createdAt: string;
  updatedAt: string;
}

/** Token counts of one or more model requests, as the CLIs report them (normalized). */
export interface UsageTokens {
  /** Input not read from the prompt cache. */
  input: number;
  /** Input written to the prompt cache (Claude). */
  cacheWrite: number;
  /** Input read from the prompt cache. */
  cacheRead: number;
  /** Output, reasoning included. */
  output: number;
  /** Of `output`, reasoning (Codex). */
  reasoning: number;
}

export interface TaskUsage extends UsageTokens {
  /** What these tokens would cost at API prices (Claude Code reports it; on a subscription it is not charged). */
  costUsd?: number;
  /** Tokens in the context window after the latest request, and the window's size. */
  context?: number;
  contextWindow?: number;
  updatedAt: string;
}

/** One rate-limit window of an account (e.g. 5 hours, a week). */
export interface LimitWindow {
  /** The provider's name for it ("five_hour", "seven_day", "primary"…). */
  key: string;
  /** Length in minutes, when known (300 = 5 hours, 10080 = a week). */
  mins?: number;
  /** Usage beyond the plan (Claude's "…_overage" windows), not the plan's own limit. */
  overage?: boolean;
  usedPercent: number;
  /** When it resets, ms since the epoch. */
  resetsAt?: number;
  /** Which models it covers, when an account has windows per group of models (Antigravity: "Gemini", "Claude and GPT"). */
  label?: string;
}

/** A provider account's usage limits as last seen, and when. */
export interface ProviderLimits {
  /** Whose limits: the provider, and the machine its CLI runs on (unset: this computer). One account each. */
  provider?: AgentProvider;
  host?: string;
  windows: LimitWindow[];
  /** When they were seen (ISO). */
  at: string;
  /** Codex: the account's plan ("plus", "pro"…). */
  plan?: string;
}

/** Why a model request is retried: the model is at capacity / overloaded, the account is rate limited, or another error the provider retries. */
export type RetryKind = 'capacity' | 'rate_limit' | 'error';
/** A failure that passes on its own, so trying again soon can work. */
export type TransientKind = Exclude<RetryKind, 'error'>;

export interface RetryState {
  kind: RetryKind;
  /** The coming try out of `maxAttempts`. */
  attempt: number;
  maxAttempts: number;
  /** When it starts (ISO). */
  at: string;
  /** app: the workspace runs the failed turn again; provider: the CLI retries within its turn. */
  by: 'app' | 'provider';
  error?: string;
}

export type PreviewKind = 'markdown' | 'html' | 'image' | 'text' | 'code' | 'pdf' | 'document';

/** A file an agent wrote, read for the preview column. `path` is the resolved absolute path. */
export interface FilePreview {
  path: string;
  kind: PreviewKind;
  size: number;
  /** markdown / html / text */
  text?: string;
  /** image */
  dataUrl?: string;
  /** html: where the sandboxed frame loads it (its own CSP, see main/index.ts). */
  frameUrl?: string;
  /** pdf / document: the bytes, main process only (served to the frame, never sent to the window). */
  data?: Uint8Array;
  /** Last modified (ms), to notice later changes. */
  mtimeMs?: number;
  /** A long text file: only its first `shown` bytes are here (ask again with a larger `maxBytes` for more). */
  truncated?: { shown: number; total: number };
  /** Not text (zero bytes inside): no `text`, only its size. */
  binary?: boolean;
  /** Several files match the name: their paths, to choose one (nothing else is set). */
  candidates?: string[];
}

/** A file with changes not committed yet (git status against HEAD), in the agent's repository. */
export interface GitChange {
  /** Absolute path. */
  path: string;
  /** Relative to the repository's top folder. */
  rel: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';
  added?: number;
  removed?: number;
}

/** A place an agent's conversation can be forked: just before one of the user's earlier prompts. */
export interface ForkPoint {
  /** Last message kept in the fork (the one before `prompt`). */
  upToMessageId: string;
  /** The user prompt the fork leaves out, and everything after it. */
  prompt: string;
}

export interface SessionRecord {
  localId: string;
  taskId: string;
  provider: AgentProvider;
  /** Provider-native id (Claude session id / Codex thread id). Empty until known. */
  nativeSessionId: string;
  cwd: string;
  integrationMode: IntegrationMode;
  createdAt: string;
}

export interface AttentionOption {
  id: string;
  label: string;
  description?: string;
  /** ACP-style meaning of a permission option, for consistent styling. */
  kind?: PermissionKind;
}

export interface AttentionQuestion {
  id: string;
  question: string;
  header?: string;
  options: AttentionOption[];
  multiSelect?: boolean;
  isSecret?: boolean;
  /** Free-text answer allowed besides the options. */
  allowOther?: boolean;
  /** True when the user may submit without answering this question. */
  optional?: boolean;
}

export interface AttentionItem {
  id: string;
  taskId: string;
  /** Native request id. If set, only a provider-specific response resolves this item. */
  providerRequestId?: string;
  /** Local session that produced the native request; stale sessions cannot answer it. */
  sessionLocalId?: string;
  kind: AttentionKind;
  state: AttentionState;
  headline: string;
  details: string;
  /** Approval decisions offered by the provider (e.g. allow once / deny). */
  options?: AttentionOption[];
  questions?: AttentionQuestion[];
  /** Transcript tool item this request is about (Claude toolUseID / Codex itemId). */
  toolCallId?: string;
  /** What will happen if approved: diff, command, plan… rendered like the tool call. */
  preview?: ToolContent[];
  /** Provider asked that this not be approvable by a stray keystroke. */
  highRisk?: boolean;
  /** A failed turn the user can run again with one click. */
  retryable?: boolean;
  /** It failed because the model was busy (at capacity, overloaded, rate limited). */
  transient?: TransientKind;
  /** kind 'signin': a command waits on a browser sign-in (link, one-time code). */
  signIn?: SignInLink;
  /**
   * One item for several agents' session troubles (Workspace.trouble): a research's agents (one item per research,
   * as they are not each in the sidebar), or the agents on a host whose connection was lost.
   */
  group?: string;
  /** A research agent's permission request its lead decides (the lead's taskId): not shown to the user meanwhile. */
  delegatedTo?: string;
  delegatedUntil?: number;
  /** Who is in it, and what happened to each (lost: its host's connection, it carries on when it is back). */
  members?: Array<{ taskId: string; why: 'lost' | 'failed'; reason: string; host?: string }>;
  createdAt: string;
  resolvedAt?: string;
  resolution?: string;
}

export interface SignInLink {
  /** http(s) only; opened in the user's browser by the main process. */
  url: string;
  code?: string;
  /** Seen while its tool call was running: resolved when that call ends. Else from a finished read of another process's output. */
  running?: boolean;
}

export type TranscriptRole = 'user' | 'assistant' | 'tool' | 'system' | 'thought' | 'plan';

/** An image a message carries, stored once in the app's data folder (main/attachments.ts). */
export interface ImageRef {
  /** Content-addressed file name: 24 hex characters and the format's extension. */
  id: string;
  mediaType: string;
  /** The file's name, when it came from one. */
  name?: string;
}

/** A CLI left running on an SSH host when the app quit (main/away-run.ts). */
export interface AwayRun {
  host: string;
  runId: string;
  /** Bytes of its output read so far, and an unfinished last line. */
  offset: number;
  carry?: string;
  protocol: 'claude' | 'codex' | 'acp';
  /** When the app left it. */
  since: string;
  /** Requests it waits on (their protocol lines), put to the user on its card. */
  pending?: Array<{ key: string; line: string }>;
  /** Messages the user sent meanwhile: sent once it is connected again. */
  queued?: Array<{ text: string; via: TranscriptItem['via']; keepAsks?: boolean; reviewId?: string }>;
  /** Left between turns (a research's lead, so the research runtime there can tell it what goes wrong). */
  idle?: boolean;
}

/** A Codex agent left at work in its host's app-server daemon as the app quit: connected again when the app starts. */
export interface DaemonLeft {
  host: string;
  since: string;
}

/** One item in the "while you were away" catch-up briefing shown when the app reconnects to remote hosts. */
export interface AwayBriefingItem {
  at?: string;
  taskId?: string;
  alias?: string;
  host?: string;
  researchId?: string;
  text: string;
  detail?: string;
  kind?: string;
}

/** Structured summary of remote work that ran while the desktop app was closed. */
export interface AwayBriefing {
  since: string;
  hosts: string[];
  active: AwayBriefingItem[];
  started: AwayBriefingItem[];
  completed: AwayBriefingItem[];
  approvals: AwayBriefingItem[];
  waiting: AwayBriefingItem[];
  alerts: AwayBriefingItem[];
}

export interface TranscriptItem {
  /** Stable id (provider item id where available) used for upsert / dedup. */
  id: string;
  taskId: string;
  role: TranscriptRole;
  text: string;
  /** Images the user message carried (shown with it; an image that could not be kept shows as missing). */
  images?: ImageRef[];
  /** How the user message arrived. */
  /** How the user message arrived; 'agent': another agent's message (a research's research_tell, its lead's note). */
  via?: 'text' | 'voice' | 'card' | 'initial' | 'main' | 'agent';
  /** User messages sent while the agent was working. */
  delivery?: 'steer' | 'interrupt';
  /** Provider-side correlation ID for a steered/queued user message so it can be withdrawn while pending. */
  steerId?: string;
  /** True while a steered/queued user message has not yet been consumed by the model and can be withdrawn. */
  steerPending?: boolean;
  /** True when the pending steer sits in a short grace buffer and can be flushed immediately ("Send now"). */
  steerCanFlush?: boolean;
  toolLabel?: string;
  toolStatus?: ToolStatus;
  /** Structured tool call (role 'tool'). */
  tool?: ToolCallInfo;
  /** A decision the user made here (role 'system'): an approval given or a question answered. */
  decision?: { kind: 'approval' | 'answer'; label: string; about?: string; /** An approval refused (the option chosen is a reject / deny / decline). */ declined?: boolean; /** Every option offered, the chosen ones marked: the decision space. */ options?: Array<{ label: string; chosen: boolean }> };
  streaming?: boolean;
  /** A system item that starts a new chapter of the main agent's conversation (and why). */
  chapter?: { reason: 'manual' | 'idle' | 'long' };
  createdAt: string;
  /** A system note that memory went with the next message: what was sent (a removed note marked ✕). */
  memoryUpdate?: string[];
  /** A system note that pinned context was synced or re-anchored after compaction. */
  pinUpdate?: { reason: 'sync' | 'compaction'; items: string[] };
  /** Output or status emitted by a CLI slash command (e.g. /usage, /compact, /review). */
  commandOutput?: CommandOutput;
  /** Leading slash command / skill invoked by a user message (rendered as a chip in the bubble). */
  slashCommand?: { name: string; kind?: SlashCommandKind };
}

/** Structured feedback for a slash command run (local stdout, compaction divider, or error). */
export interface CommandOutput {
  /** Leading "/" command name when known (e.g. "/usage", "/compact"). */
  command?: string;
  /** 'output': terminal/card output block; 'status': compact divider/inline status; 'error': failed command. */
  kind: 'output' | 'status' | 'error';
  /** Context tokens before/after compaction when reported by the CLI. */
  preTokens?: number;
  postTokens?: number;
}

export type ToolStatus = 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'declined' | 'interrupted';

export type MemoryScope = 'global' | 'project' | 'task' | 'session';

export interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  /** 'global' for global scope, otherwise projectId / taskId / sessionLocalId. */
  scopeId: string;
  body: string;
  originTaskId?: string;
  source: string;
  approvedForReuse: boolean;
  updatedAt: string;
  /** Short heading for imported notes (memory name, file section). */
  title?: string;
  /** Imported: every native source with this text (`source|host|file|section`, see memory-import). */
  importKeys?: string[];
  /** Hash of the body as last imported; a different body hash means the user edited it, so sync leaves it alone. */
  importedHash?: string;
  /** Retired: its source file is gone from the machine it came from. Not shared or given to agents; kept so it can be restored. */
  sourceRemoved?: boolean;
  /** The source changed after the note was edited in the app: the source's text, for the user to choose. */
  sourceBody?: string;
}

/** A note found in a CLI's native memory or instruction files, offered for import. */
export interface MemoryCandidate {
  key: string;
  source: 'claude-memory' | 'instructions';
  /** SSH alias; unset = this computer. */
  host?: string;
  /** Path as found, `~/`-relative when under the home folder. */
  file: string;
  title: string;
  body: string;
  /** The body was cut to fit one note. */
  truncated: boolean;
  suggestedScope: 'global' | 'project';
  /** The app project whose folder this Claude memory belongs to (project-type notes only). */
  projectId?: string;
  /** Claude memory type (user | feedback | project | reference). */
  memoryType?: string;
  /** For project notes without a matching app project: the folder Claude recorded (decoded best-effort). */
  folderHint?: string;
  alreadyImported: boolean;
  /** The user deleted the imported note in the app; sync will not bring it back. */
  dismissed: boolean;
}

/** A backup of a CLI file taken before the app changed it (main/memory-writeback.ts). */
export interface MemoryBackup {
  id: string;
  host: string;
  path: string;
  at: string;
  reason: 'link' | 'sync' | 'restore' | 'unlink';
  existed: boolean;
  size: number;
  /** The file as it was before the machine was linked: never pruned. */
  original?: boolean;
}

export interface MemorySyncStatus {
  at: string;
  added: number;
  updated: number;
  removed: number;
  /** Machines scanned ('local' = this computer). */
  hosts: string[];
  errors: Array<{ host: string; error: string }>;
}

export interface ProviderCapabilities {
  provider: AgentProvider;
  available: boolean;
  version?: string;
  detail?: string;
  createSession: boolean;
  resumeHistorical: boolean;
  importHistory: boolean;
  attachExternalRunning: boolean;
  readOnlyMonitor: boolean;
  structuredApprovals: boolean;
  structuredQuestions: boolean;
  /** Saved conversations on this computer can be forked (the adapter implements forkPoints / forkSession). */
  fork?: boolean;
  /** Its saved conversations can be forked onto another CLI (the adapter reads them back: readHistory). */
  forkElsewhere?: boolean;
  /** Answers side questions ("btw") without entering the conversation; unset = yes. */
  sideQuestions?: boolean;
  /** Login state read from the CLI's own status command (never its credentials). */
  auth?: { loggedIn: boolean; method?: string };
  /** Codex: Remote Control (pairing with the ChatGPT app) can be offered here (signed in with ChatGPT). */
  remoteControl?: boolean;
}

/**
 * Codex Remote Control for one live agent: its app-server paired (or pairing) with the ChatGPT app.
 * `code` is the short-lived manual pairing code, shown until a device claims it or it expires.
 */
export interface CodexRemoteControl {
  /** The app-server's link to the ChatGPT service (Codex's RemoteControlConnectionStatus). */
  status: 'connecting' | 'connected' | 'errored' | 'disabled';
  /** A device claimed the current code. */
  paired: boolean;
  code?: string;
  /** What the QR code carries (scanned in the ChatGPT app instead of typing `code`). */
  qr?: string;
  /** When `code` stops working (ISO). */
  expiresAt?: string;
  /** This computer, as the ChatGPT app lists it. */
  serverName?: string;
  /** Devices paired with this computer (Codex's remote-control clients). */
  devices?: Array<{ id: string; name: string; lastSeenAt?: string }>;
}

export interface NativeSessionInfo {
  provider: AgentProvider;
  nativeSessionId: string;
  cwd: string;
  /** SSH alias the session lives on; unset = this computer. */
  host?: string;
  title: string;
  updatedAt?: string;
  /**
   * Started by an agent inside another task (`claude -p`, `codex exec`, a Codex sub-agent
   * thread), not by a person or an app; hidden from pickers by default.
   */
  automated?: boolean;
}

export type RouteDecision =
  | { kind: 'existing'; taskId: string; confidence: 'high' | 'medium'; reason: string; /** Chosen because it is the agent in view or selected, not because it was named. */ context?: boolean }
  | {
      kind: 'create';
      proposedTitle: string;
      projectId?: string;
      provider?: CodingProvider;
      reason: string;
    }
  | { kind: 'coordinator'; reason: string }
  | { kind: 'clarify'; candidateTaskIds: string[]; question: string };

export interface CoordinatorEntry {
  id: string;
  createdAt: string;
  role: 'user' | 'coordinator';
  text: string;
}

/** A sub-agent the agent started in this turn (Claude Code's Task tool, a Codex sub-agent). */
export interface SubtaskInfo {
  id: string;
  description: string;
  status: 'running' | 'done' | 'failed';
  /** What it is doing right now ("Reading src/api/legacy.ts"). */
  step?: string;
  /** Every step so far, oldest first (the last 50). */
  steps?: Array<{ at: string; text: string }>;
  /** What it reported back to its agent, once done. */
  result?: string;
  startedAt: string;
  endedAt?: string;
}

export interface Settings {
  /** Built-in theme skin and lightweight metadata for an optional custom CSS file (CSS itself lives on disk). */
  appearance?: import('./themes').AppearanceSettings;
  /** First-run guide: shown on a fresh workspace until finished or skipped; reopened from Settings. */
  onboarding?: { started?: boolean; dismissed?: boolean; voiceSkipped?: boolean; remoteSkipped?: boolean; languageChosen?: boolean; notificationsReady?: boolean; notificationsSkipped?: boolean };
  /** Overview tiles: 1, 2, 4, 6 or 9; unset or 0 = automatic (every agent that is busy or recently was). */
  overviewSlots?: number;
  /** Task IDs explicitly pinned to the Overview by the user (always shown, including team members). */
  overviewPinned?: string[];
  /** Task IDs explicitly hidden from the Overview by the user (stays normal in sidebar/research, not archived or deleted). */
  overviewHidden?: string[];
  /** Custom tile order in the Overview (task IDs), updated when the user drags tiles to rearrange them. */
  overviewOrder?: string[];
  /** Always-on-top compact mini-overview floating window preferences & saved bounds. */
  floatingWindow?: {
    /** Enable the always-on-top mini-overview floating window. */
    autoShow?: boolean;
    /** Automatically hide the floating window while the main window is focused (default: true). */
    hideWhenMainFocused?: boolean;
    /** Collapsed status pill vs expanded mini overview list. */
    compact?: boolean;
    /** Show only running, failed, waiting, or unread-done agents. */
    activeOnly?: boolean;
    /** Maximum number of agent rows shown in the floating card (2–6, default 6). */
    maxItems?: number;
    /** Window opacity from 0.4 (40%) to 1.0 (100%). */
    opacity?: number;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  };
  /** Native OS notification banner preferences (macOS Notification Center / Windows Toast). */
  notifications?: {
    /** Master switch for system notification banners (default: true). */
    enabled?: boolean;
    /** Suppress system notification banners while the main window is focused (default: true). */
    muteWhenMainFocused?: boolean;
    /** Automatically show a system notification banner when an agent needs approval, asks a question, or fails (default: true). */
    notifyOnAttention?: boolean;
    /** Automatically show a system notification banner when a standalone agent, team lead, or pinned member finishes a turn (default: true). */
    notifyOnFinish?: boolean;
    /** Per-conversation Do Not Disturb: task IDs muted from desktop system notification banners. */
    mutedTasks?: string[];
    /** Per-team Do Not Disturb: research team IDs muted from desktop system notification banners (mutes lead & members). */
    mutedResearch?: string[];
    /** Whether the app has already triggered the initial OS notification permission request. */
    permissionPrompted?: boolean;
  };
  /**
   * CLIs manually hidden by the user per machine (`'local'` for this computer, or an SSH host alias).
   * Hidden CLIs are omitted from pickers, default selection, and status banners until added back.
   */
  hiddenProviders?: Record<string, CodingProvider[]>;
  /** When true every voice route needs a click, even if high confidence. */
  alwaysConfirmVoice: boolean;
  /** Open the mic on launch, like joining a call. */
  autoListen: boolean;
  /** Default permission mode for new agents. */
  permissionMode?: PermissionMode;
  /** Which CLI runs the main agent; unset = the first one installed and signed in. */
  /** The main agent's CLI (any coding provider), or off. */
  mainAgent?: CodingProvider | 'off';
  /** The CLI new agents start on unless one is chosen for them ('auto' or unset: Workspace.preferredProvider). */
  defaultProvider?: CodingProvider | 'auto';
  /** Start a new chapter of the main agent's conversation by itself after a long pause or a long chapter (default on). */
  mainChapters?: 'auto' | 'off';
  /** Speech-to-text model (OpenAI id). */
  sttModel?: string;
  /** Model that decides which agent a spoken message is for (and names roles). */
  routerModel?: string;
  /** Silence after speech before a spoken message is sent (pauses shorter than this continue it). */
  voicePauseMs?: number;
  /** How the microphone opens; unset = open (always on until muted). */
  micMode?: MicMode;
  /** Keys for the microphone, e.g. "Alt+Space"; unset = the platform default. */
  micShortcut?: string;
  /** UI language; set from the system locale on first launch. */
  language?: Language;
  /** SSH aliases (from ~/.ssh/config) whose agents and sessions the app uses. */
  remoteHosts?: string[];
  /** Keep user memory in sync with the CLIs' native user-level memory; unset = on. */
  memorySync?: boolean;
  /**
   * Machines whose CLIs share user memory ('local' = this computer), linked once (files backed
   * up, notes merged); from then on the shared user memory is kept in sync there.
   */
  memoryLinks?: Record<string, { linkedAt: string; /** Unlinked while offline: cleaned up when it connects. */ unlinking?: boolean }>;
  // Advanced; unset = the defaults below.
  /** Latest turns shown in full (1–5); 0 = every turn. Default 1. */
  openTurns?: number;
  /** Tool calls on opening a conversation: folded, only the failed ones open, or all open. Default folded. */
  toolsOpen?: ToolsOpen;
  /** Days without activity before an agent folds into its team's idle row; 0 = never. Default 3. */
  idleAfterDays?: number;
  /** The main agent's tool calls per message from the user. Default 30. */
  mainCallsPerTurn?: number;
  /** Agents the main agent may fork per message from the user. Default 3. */
  mainForksPerTurn?: number;
  /** Minutes before a command run with `!` is stopped. Default 10. */
  commandTimeoutMin?: number;
  /** Keep the computer from sleeping on its own while an agent works. Default on. */
  keepAwake?: boolean;
}

export type ToolsOpen = 'folded' | 'failed' | 'all';

/**
 * An enabled SSH host. `ssh`: whether a background (no-prompt) connection works —
 * needs_key: a passphrase-protected key is not in the SSH agent; needs_login: the
 * server wants a password / 2FA; unknown_host_key: its host key is not trusted yet.
 */
export interface RemoteHostStatus {
  host: string;
  ssh: 'checking' | 'ok' | 'needs_key' | 'needs_login' | 'unknown_host_key' | 'unreachable';
  error?: string;
  /** Claude Code and Codex as installed and signed in on that host. */
  capabilities: ProviderCapabilities[];
  checkedAt?: string;
}

export type Language = 'en' | 'zh';

/** open: always on until muted · toggle: press to start, press to send · hold: talk while held · both: tap or hold. */
export type MicMode = 'open' | 'toggle' | 'hold' | 'both';

/** A downloadable on-device speech model (Settings › Voice). */
export interface LocalModelState {
  id: string;
  label: string;
  sizeMb: number;
  languages: string;
  note: string;
  /** 1–5 ratings shown as dots. */
  accuracy: number;
  speed: number;
  installed: boolean;
  /** 0–1 while downloading. */
  progress?: number;
  error?: string;
}

/**
 * How much an agent may do without asking. Never a bypass:
 * - auto: the provider's own reviewer decides (Claude Code auto mode, Codex auto_review);
 *   only what it will not approve comes to the user.
 * - edits: file edits in the workspace are fine; commands and anything else ask.
 * - ask: every action that changes something asks.
 */
export type PermissionMode = 'auto' | 'edits' | 'ask';

/** Updating the app from inside it (main/updater.ts). */
export interface UpdateState {
  current: string;
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  /** The latest release's version, once looked up. */
  latest?: string;
  /** Its release notes (Markdown) and page. */
  notes?: string;
  url?: string;
  /** 0–1 while downloading. */
  progress?: number;
  /** It cannot be installed from inside the app here: the release page instead. */
  manual?: boolean;
  error?: string;
  checkedAt?: string;
}

export type SlashCommandKind = 'command' | 'skill' | 'builtin';

/** A slash command a native CLI accepts (either as message text or via provider RPC). */
export interface SlashCommand {
  /** Without the leading "/". */
  name: string;
  description?: string;
  /** What to type after the command, when the CLI says. */
  hint?: string;
  /** 'command' (CLI command, default), 'skill' (reusable skill), or 'builtin' (app action like /btw). */
  kind?: SlashCommandKind;
}

/** The command a message starts with ("/name", then optional arguments); paths ("/home/…") have none. */
export function slashCommandName(text: string): string | undefined {
  return /^\/([A-Za-z0-9][\w:.-]*)(?:\s|$)/.exec(text.trim())?.[1];
}

/**
 * Resolves the known slash command a message invokes, or undefined when the message is ordinary text
 * (including paths like "/tmp is full" or "/Users/me/app.ts").
 */
export function findSlashCommand(text: string, known: SlashCommand[] | undefined): SlashCommand | undefined {
  const name = slashCommandName(text);
  return name ? known?.find((c) => c.name === name) : undefined;
}

/** Whether a message starts with a command the CLI reported it accepts. */
export function isSlashCommand(text: string, known: SlashCommand[] | undefined): boolean {
  return !!findSlashCommand(text, known);
}

/** Where the "/" commands a CLI reported are kept: its account in one project (project commands and skills differ). */
export const commandsKey = (t: { provider: AgentProvider; host?: string; projectId: string }) => `${accountKey(t)}#${t.projectId}`;

/** The "/" commands an agent's CLI accepts, as last reported in its project, else anywhere on its account. */
export function commandsFor(known: Record<string, SlashCommand[]> | undefined, t: { provider: AgentProvider; host?: string; projectId: string }): SlashCommand[] | undefined {
  return known?.[commandsKey(t)] ?? known?.[accountKey(t)];
}

/** Normalizes a CLI's command list: names without "/", no blanks or duplicates, bounded. */
export function slashCommands(items: Array<{ name?: unknown; description?: unknown; hint?: unknown; kind?: unknown }>): SlashCommand[] {
  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const item of items) {
    const name = typeof item.name === 'string' ? item.name.trim().replace(/^\//, '') : '';
    if (!name || /\s/.test(name) || name.includes('/') || seen.has(name) || name.length > 80) continue;
    seen.add(name);
    const description = typeof item.description === 'string' && item.description.trim() ? item.description.trim().slice(0, 300) : undefined;
    const hint = typeof item.hint === 'string' && item.hint.trim() ? item.hint.trim().slice(0, 120) : undefined;
    const kind: SlashCommandKind | undefined = item.kind === 'skill' || item.kind === 'builtin' || item.kind === 'command' ? item.kind : undefined;
    out.push({ name, ...(description ? { description } : {}), ...(hint ? { hint } : {}), ...(kind ? { kind } : {}) });
    if (out.length >= 200) break;
  }
  return out;
}

export interface WorkspaceSnapshot {
  /** Demo entry: mock agents are offered and seeded. */
  demo: boolean;
  /** Projects with a research (.research/ in their repo), and the agents working in it. */
  research: ResearchSummary[];
  researchPending?: Array<{ projectId: string; error?: string }>;
  /** The main agent the user talks to by default (not one of `tasks`). */
  main?: Task;
  projects: Project[];
  tasks: Task[];
  sessions: SessionRecord[];
  attention: AttentionItem[];
  memory: MemoryRecord[];
  /** Last automatic user-memory sync (Settings › Memory). */
  memorySync: { running: boolean; last?: MemorySyncStatus };
  /** Per linked machine: the last write of user memory into its CLI files. */
  memoryShare: Record<string, { linkedAt: string; unlinking?: boolean; lastWrite?: string; errors?: string[]; notices?: string[]; paused?: Array<{ kind: string; why: string }> }>;
  coordinator: CoordinatorEntry[];
  capabilities: ProviderCapabilities[];
  /** Enabled SSH hosts and what works on them. */
  remoteHosts: RemoteHostStatus[];
  settings: Settings;
  voice: {
    sttAvailable: boolean;
    routerLlmAvailable: boolean;
    /** OpenAI id, or `local:<id>` for an on-device model. */
    sttModel?: string;
    routerModel?: string;
    autoListen: boolean;
    cloudAvailable: boolean;
    localModels: LocalModelState[];
    /** Where the OpenAI key comes from; the key itself never reaches the renderer. */
    openaiKey: { source: 'env' | 'saved' | 'file' | null; last4?: string; loading?: boolean; error?: string };
  };
  dataDir: string;
  /** Tasks with a live provider session right now (others resume on demand). */
  connectedTaskIds: string[];
  connectingTaskIds?: string[];
  /** Live Claude sessions with Remote Control on: taskId → the session's link (claude.ai/code, the Claude app). */
  remoteControl: Record<string, string>;
  /** Live Codex agents with Remote Control on: taskId → pairing and connection state (the ChatGPT app). */
  codexRemote: Record<string, CodexRemoteControl>;
  /**
   * Per agent: the title of the last task on its session map (the model's grouping, as cached). What an
   * agent is on, for the sidebar row and the agent's header; absent until a map has been made.
   */
  workTitles: Record<string, string>;
  /** A research agent's problem found by the health checks (research-health.ts), until it works again. */
  researchHealth?: Record<string, { kind: import('./research-health').HealthKind; detail: string; at: string }>;
  /** Per provider: its account's usage limits as last seen (Claude Code: after a turn; Codex: also at start). */
  /** Usage limits per account, keyed by `accountKey` (a provider on a machine: accounts differ between machines). */
  limits: Record<string, ProviderLimits>;
  /** The "/" commands each CLI last reported, keyed by `commandsKey` and by `accountKey` (see `commandsFor`). */
  commands?: Record<string, SlashCommand[]>;
  /** Updating the app (packaged builds only). */
  update?: UpdateState;
  /** The CLI a new agent starts on unless one is chosen (Workspace.preferredProvider). */
  preferredProvider?: CodingProvider;
  /** What is kept an eye on (shared/monitors.ts), and each one's latest reading by id. */
  monitors?: import('./monitors').Monitor[];
  monitorReadings?: Record<string, import('./monitors').MonitorReading>;
  /** Catch-up briefing of what happened on remote SSH hosts while the desktop app was away. */
  awayBriefing?: AwayBriefing;
}

export interface DispatchResult {
  ok: boolean;
  taskId?: string;
  error?: string;
  /** turn: started work; steer: added to the running turn; interrupt: stopped it and started over. */
  delivery?: 'turn' | 'steer' | 'interrupt';
  /** Its host could not be reached: a research message waits and goes out when it answers. */
  queued?: boolean;
}

/** A model an agent's CLI offers (Claude Code's supportedModels, Codex's model/list). */
export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  /** The CLI's default when none is picked. */
  isDefault?: boolean;
  /** The full model id an alias stands for (Claude Code's `opus` → `claude-opus-…`), to recognise the running model. */
  resolves?: string;
  /** Thinking/reasoning effort levels this model supports, ordered lowest → highest. */
  efforts?: string[];
  /** Optional provider-supplied display names for effort ids (e.g. ACP option labels). */
  effortLabels?: Record<string, string>;
  /** Default effort level for this model when none is explicitly chosen. */
  defaultEffort?: string;
}

/**
 * A side question ("btw") to an agent: answered from its conversation so far without entering it or
 * interrupting the turn under way (Claude Code's side questions; a read-only side thread in Codex).
 */
export interface BtwEntry {
  id: string;
  question: string;
  /** Set once answered. */
  answer?: string;
  error?: string;
  askedAt: string;
  answeredAt?: string;
}

/** One provider account: a provider's CLI on one machine ("claude" on this computer, "codex@neptune"). */
export const accountKey = (t: { provider: AgentProvider; host?: string }) => (t.host ? `${t.provider}@${t.host}` : t.provider);

/** Key used in `Settings.hiddenProviders` for this computer (remote hosts use their SSH alias). */
export const LOCAL_PROVIDER_SCOPE = 'local';

export function providerScopeKey(host?: string): string {
  return host?.trim() || LOCAL_PROVIDER_SCOPE;
}

/** CLIs manually hidden by the user on `host` (or on this computer when `host` is unset). */
export function hiddenProvidersFor(settings: Pick<Settings, 'hiddenProviders'> | undefined, host?: string): CodingProvider[] {
  const list = settings?.hiddenProviders?.[providerScopeKey(host)];
  return Array.isArray(list) ? list : [];
}

/** Whether `provider` is manually hidden on `host` (or locally when `host` is unset). */
export function isProviderHidden(settings: Pick<Settings, 'hiddenProviders'> | undefined, provider: AgentProvider, host?: string): boolean {
  if (provider === 'mock') return false;
  return hiddenProvidersFor(settings, host).includes(provider);
}

/** Returns an updated `hiddenProviders` map with `provider` hidden or restored on `host` (pruning empty entries). */
export function setProviderHidden(
  current: Settings['hiddenProviders'],
  provider: CodingProvider,
  hidden: boolean,
  host?: string,
): Record<string, CodingProvider[]> {
  const key = providerScopeKey(host);
  const next: Record<string, CodingProvider[]> = {};
  for (const [k, v] of Object.entries(current ?? {})) {
    if (Array.isArray(v) && v.length) next[k] = [...new Set(v)];
  }
  const list = next[key] ?? [];
  const updated = hidden ? (list.includes(provider) ? list : [...list, provider]) : list.filter((p) => p !== provider);
  if (updated.length) next[key] = updated;
  else delete next[key];
  return next;
}

/**
 * CLIs offered on `host` (or locally): Claude Code & Codex plus any installed ACP CLI,
 * minus any CLI the user manually hid on that machine.
 */
export function visibleCodingProviders(
  settings: Pick<Settings, 'hiddenProviders'> | undefined,
  capabilities: ReadonlyArray<Pick<ProviderCapabilities, 'provider' | 'available'>>,
  host?: string,
  opts?: { alwaysInclude?: ReadonlyArray<CodingProvider> },
): CodingProvider[] {
  const keep = new Set(opts?.alwaysInclude ?? []);
  const capOf = (p: CodingProvider) => capabilities.find((c) => c.provider === p);
  return CODING_PROVIDERS.filter((p) => {
    if (keep.has(p)) return true;
    if (isProviderHidden(settings, p, host)) return false;
    return !isAcpProvider(p) || !!capOf(p)?.available;
  });
}
