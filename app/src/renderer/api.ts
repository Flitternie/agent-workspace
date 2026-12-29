import type { FileDiff } from '../shared/content';
import type { GitChange } from '../shared/types';
import type { MapGrouping } from '../shared/session-map';
import type { ResearchApprovalRecord, ResearchCleanupCandidate, ResearchDoc, ResearchNotes, ResearchRetireResult } from '../shared/research';
import type { FileMatch } from '../shared/file-match';
import type { AppActionEvent, IpcChannel, IpcInput } from '../shared/ipc';
import type { FoundSkill, LibrarySkill } from '../shared/skills';
import type { ThemePayload } from '../shared/themes';
import type {
  ModelOption,
  AttentionItem,
  DispatchResult,
  FilePreview,
  ForkPoint,
  ImageRef,
  MemoryBackup,
  MemoryCandidate,
  MemoryRecord,
  MemorySyncStatus,
  NativeSessionInfo,
  PinnedContext,
  Project,
  RemoteHostStatus,
  RouteDecision,
  Task,
  TranscriptItem,
  WorkspaceSnapshot, BtwEntry } from '../shared/types';

interface Bridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
  pathForFile(file: File): string;
  onWorkspace(cb: (s: WorkspaceSnapshot) => void): () => void;
  onTranscript(cb: (update: { items: TranscriptItem[]; resets: string[] }) => void): () => void;
  onTheme?(cb: (payload: ThemePayload) => void): () => void;
  onAppAction?(cb: (action: AppActionEvent) => void): () => void;
}

declare global {
  interface Window {
    amw: Bridge;
  }
}

export interface Outputs {
  'workspace:snapshot': WorkspaceSnapshot;
  'briefing:dismiss': void;
  'update:check': void;
  'update:install': void;
  'transcript:get': TranscriptItem[];
  'project:pickDirectory': string | null;
  'project:add': Project;
  'project:rename': Project;
  'project:archive': Project;
  'ssh:hosts': Array<{ host: string; hostName?: string; user?: string }>;
  'ssh:setEnabled': void;
  'ssh:check': RemoteHostStatus;
  'net:online': void;
  'ssh:install': { ok: boolean; error?: string };
  'ssh:login': { url?: string; code?: string };
  'ssh:loginCode': void;
  'ssh:loginCancel': void;
  'ssh:connect': RemoteHostStatus;
  'ssh:terminal': void;
  'acp:login': { terminal?: boolean; browser?: boolean; url?: string };
  'acp:loginCode': void;
  'acp:loginWait': { ok: boolean; error?: string };
  'acp:loginCancel': void;
  'task:create': Task;
  'task:send': DispatchResult;
  'research:get': ResearchDoc | null;
  'research:refresh': void;
  'research:save': ResearchDoc;
  'research:create': ResearchDoc;
  'research:message': { taskId: string; alias: string };
  'research:notes': ResearchNotes;
  'research:approvals': ResearchApprovalRecord[];
  'research:cleanupCandidates': ResearchCleanupCandidate[];
  'research:retire': ResearchRetireResult;
  'research:view': void;
  'research:html': string;
  'research:dissolve': { kept: string };
  'research:moveAgents': { moved: string[]; busy: string[] };
  'research:folders': Array<{ name: string; git: boolean; research: boolean }>;
  'research:import': { researchId: string };
  'research:setProvider': void;
  'research:switchAgent': { taskId: string; alias: string };
  'research:fromTasks': { researchId: string };
  'research:addTasks': void;
  'attachment:save': ImageRef;
  'task:interrupt': void;
  'task:cancelSteer': { cancelled: boolean; text?: string };
  'task:flushSteer': boolean;
  'task:models': ModelOption[];
  'task:setModel': void;
  'task:setEffort': void;
  'task:shell': { ok: boolean; error?: string };
  'memory:linkPreview': { incoming: MemoryCandidate[]; files: Array<{ path: string; kind: string; exists: boolean; before: string; after: string | null }>; blocked: string[] };
  'memory:link': { added: number; written: string[]; notices: string[]; errors: string[] };
  'memory:unlink': { pending: boolean; notices: string[] };
  'memory:resolveShare': number;
  'memory:resolveConflict': void;
  'memory:restoreNote': void;
  'memory:backups': MemoryBackup[];
  'memory:backupContent': string;
  'memory:restoreBackup': void;
  'skills:list': LibrarySkill[];
  'skills:scan': { found: FoundSkill[]; errors: Array<{ host: string; error: string }> };
  'skills:import': void;
  'skills:setEnabled': void;
  'skills:remove': void;
  'task:forkPoints': ForkPoint[];
  'task:fork': Task;
  'task:retry': void;
  'task:resume': void;
  'task:warm': void;
  'task:sync': void;
  'task:stop': void;
  'task:rename': void;
  'task:renameAgent': void;
  'task:viewed': void;
  'task:setPermissionMode': void;
  'task:remove': string;
  'diag:stall': void;
  'task:removeInfo': { canDelete: boolean; changes: number; commits: number };
  'sessions:discover': NativeSessionInfo[];
  'sessions:discoverAll': NativeSessionInfo[];
  'session:map': MapGrouping | null;
  'btw:list': BtwEntry[];
  'btw:ask': BtwEntry;
  'btw:clear': void;
  'pin:add': PinnedContext;
  'pin:update': PinnedContext;
  'pin:remove': void;
  'files:search': FileMatch[];
  'files:dropped': FileMatch[];
  'files:upload': string;
  'files:removeUpload': void;
  'remote:status': import('../main/remote-access').RemoteStatus | null;
  'remote:register': void;
  'remote:setEnabled': void;
  'remote:pair': { url: string; expiresAt: number };
  'remote:revoke': void;
  'remote:forget': void;
  'files:existing': string[];
  'files:uploadTo': string;
  'files:download': boolean;
  'files:reveal': void;
  'files:move': string;
  'files:mkdir': string;
  'files:delete': { trashed?: string };
  'files:restore': void;
  'files:agent': FileMatch & { name: string };
  'fs:listDirs': { dir: string; names: string[]; exists: boolean };
  'sessions:discoverHost': NativeSessionInfo[];
  'task:importSession': Task;
  'attention:respond': void;
  'attention:dismiss': void;
  'attention:openLink': void;
  'voice:ensureMic': boolean;
  'voice:transcribe': { text: string };
  'route:decide': RouteDecision;
  'route:dispatch': DispatchResult & { reply?: string };
  'file:preview': FilePreview;
  'file:open': void;
  'memory:add': MemoryRecord;
  'memory:distill': { title: string; body: string; scope: 'global' | 'project'; worth: boolean; reason: string; similar?: { id: string; title: string; body: string }; fallback?: string };
  'label:short': string | undefined;
  'main:newChapter': void;
  'memory:update': void;
  'memory:reach': Array<{ taskId: string; alias: string; idle: boolean }>;
  'memory:tellNow': number;
  'memory:delete': void;
  'memory:promote': MemoryRecord;
  'memory:scanImports': { candidates: MemoryCandidate[]; scanned: string[]; errors: Array<{ host: string; error: string }> };
  'memory:import': number;
  'memory:syncNow': MemorySyncStatus | undefined;
  'settings:update': void;
  'floating:toggle': { open: boolean };
  'floating:state': { open: boolean };
  'floating:resize': void;
  'floating:widthDrag': { width: number } | null;
  'floating:moveDrag': void;
  'floating:hover': void;
  'floating:focusMain': void;
  'notifications:test': { ok: boolean; blocked?: boolean; error?: string };
  'notifications:openSystemSettings': { ok: boolean };
  'notifications:status': { supported: boolean; blocked: boolean; error?: string };
  'theme:get': ThemePayload;
  'theme:set': ThemePayload;
  'theme:setShell': ThemePayload;
  'theme:import': ThemePayload;
  'theme:selectCustom': ThemePayload;
  'theme:trustPack': ThemePayload;
  'theme:createStarter': ThemePayload;
  'theme:createStarterPack': ThemePayload;
  'theme:vibeStart': { task: Task; theme: ThemePayload };
  'theme:setCustomEnabled': ThemePayload;
  'theme:removeCustom': ThemePayload;
  'theme:openFile': void;
  'theme:openDir': void;
  'theme:reset': ThemePayload;
  'capabilities:refresh': void;
  'provider:login': { url?: string; code?: string };
  'provider:loginWait': { ok: boolean; error?: string };
  'provider:loginCancel': void;
  'provider:loginApiKey': { ok: boolean; error?: string };
  'provider:logout': { ok: boolean; error?: string };
  'provider:refreshAccount': { recycled: number; resumed: number };
  'apps:detect': { claude: boolean; chatgpt: boolean };
  'apps:installed': Array<{ id: string; name: string; kind: 'editor' | 'git' | 'terminal' | 'files'; lines: boolean; icon?: string }>;
  'apps:open': void;
  'task:setAside': void;
  'task:remoteControl': string | undefined;
  'task:remoteControlRevoke': void;
  'file:stat': { mtimeMs: number; size: number } | null;
  'git:changes': { top: string; files: GitChange[] } | { noRepo: true };
  'monitor:create': import('../shared/monitors').Monitor;
  'monitor:update': import('../shared/monitors').Monitor;
  'monitor:delete': void;
  'monitor:ask': { to: string; queued: boolean };
  'monitor:reorder': void;
  'monitor:run': import('../shared/monitors').MonitorReading;
  'monitor:try': { ok: boolean; view?: import('../shared/monitors').MonitorView; error?: string };
  'git:diff': FileDiff | null;
  'files:list': { dir: string; entries: Array<{ name: string; dir: boolean; ignored?: boolean }> };
  'models:list': string[];
  'openai:setKey': { ok: boolean; error?: string; overriddenByEnv?: boolean };
  'openai:clearKey': void;
  'openai:retryKey': void;
  'stt:download': void;
  'stt:cancel': void;
  'stt:delete': void;
  'demo:seed': void;
}

export function call<C extends IpcChannel>(channel: C, payload: IpcInput<C>): Promise<Outputs[C]> {
  return window.amw.invoke(channel, payload) as Promise<Outputs[C]>;
}

/** Electron prefixes handler errors; keep only the useful message. */
export function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export type { AttentionItem };
