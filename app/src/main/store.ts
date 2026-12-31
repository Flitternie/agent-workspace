import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AttentionItem,
  CoordinatorEntry,
  MemoryRecord,
  MemorySyncStatus,
  Project,
  SessionRecord,
  Settings,
  Task,
  TranscriptItem,
  BtwEntry,
} from '../shared/types';

export interface WorkspaceData {
  version: 1;
  projects: Project[];
  researchCache?: Array<{ summary: import('../shared/research').ResearchSummary; host: string; rootPath: string }>;
  tasks: Task[];
  sessions: SessionRecord[];
  attention: AttentionItem[];
  memory: MemoryRecord[];
  /** Imported notes the user deleted (keys and `hash:`): sync never brings them back. */
  memoryTombstones?: string[];
  memorySync?: MemorySyncStatus;
  coordinator: CoordinatorEntry[];
  settings: Settings;
  /** Monotonic counter behind agent names (never reused). */
  aliasCounter: number;
  /** 1: agents are named by work labels (older role names were migrated once). */
  labelsVersion?: number;
  /** Short labels for long messages to the main agent (its lanes), by the message's text. */
  shortLabels?: Record<string, string>;
  /** The main agent's task record (kept apart from `tasks`: not a worker). */
  mainAgent?: Task;
  /** Side questions per agent (newest last, the latest few kept). */
  btw?: Record<string, BtwEntry[]>;
  /** The session map's grouping of each agent's turns into tasks (by a model), with the turns it covers. */
  sessionMaps?: Record<string, import('../shared/session-map').MapGrouping>;
  /** Each provider account's usage limits as last seen, keyed by `accountKey` (provider, or provider@host). */
  limits?: Record<string, import('../shared/types').ProviderLimits>;
  /** Monitors (shared/monitors.ts): what is kept an eye on, by command. */
  monitors?: import('../shared/monitors').Monitor[];
  /** Each monitor's latest reading (with recent history), kept across restarts. */
  monitorReadings?: Record<string, import('../shared/monitors').MonitorReading>;
  /** The latest "/" commands each provider account reported, keyed by `commandsKey` (its project) and by
   *  `accountKey` (anywhere), so a task whose session has not started yet can still list them. */
  commandsByAccount?: Record<string, import('../shared/types').SlashCommand[]>;
  /** Conversations carried over from another CLI, by agent: they go with the agent's first message. */
  carried?: Record<string, import('../shared/conversation-copy').SaidLine[]>;
  /** Messages waiting for a connection, and receipts for remote-to-desktop handoff retries. */
  teamQueue?: Array<import('../shared/team-routing').TeamDelivery & { via?: import('../shared/types').TranscriptItem['via']; reviewId?: string }>;
  teamReceipts?: string[];
  /** Research health: how far each health log was read (`host\0folder`), and the problems reported per agent. */
  healthOffsets?: Record<string, number>;
  healthReported?: Record<string, string[]>;
  /** When the desktop app was last shut down (used to frame the "while you were away" briefing on reconnect). */
  lastClosedAt?: string;
}

const empty = (): WorkspaceData => ({
  version: 1,
  projects: [],
  tasks: [],
  sessions: [],
  attention: [],
  memory: [],
  coordinator: [],
  settings: { alwaysConfirmVoice: false, autoListen: true, permissionMode: 'auto' },
  aliasCounter: 0,
});

let asyncTmpSeq = 0;

function backupBeforeSwap(file: string): void {
  if (!existsSync(file)) return;
  // Keep the previous save as .bak by hard-linking it: the rename below swaps in the new inode and
  // leaves the old one under .bak, so the backup costs no copy (workspace.json can be many MB).
  const bak = `${file}.bak`;
  try {
    rmSync(bak, { force: true });
    linkSync(file, bak);
  } catch {
    try {
      copyFileSync(file, bak);
    } catch {
      /* best-effort backup */
    }
  }
}

/** Write-then-rename so a crash mid-write never leaves a truncated file. */
export function atomicWrite(file: string, content: string, backup = false): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  if (backup) backupBeforeSwap(file);
  renameSync(tmp, file);
}

/**
 * Async write-then-atomic-swap for background persistence so large JSON payloads never block the
 * Electron main thread during streaming. The payload is written asynchronously to a unique temp
 * file; the final staleness check + inode swap runs synchronously in one event-loop turn so a
 * concurrent synchronous flush() or dropTranscript() can never be overwritten by an older write.
 */
async function atomicWriteAsync(file: string, content: string, backup: boolean, isStale: () => boolean): Promise<boolean> {
  const tmp = `${file}.${process.pid}.${++asyncTmpSeq}.tmp`;
  try {
    await writeFile(tmp, content, { mode: 0o600 });
    if (isStale()) {
      await rm(tmp, { force: true }).catch(() => {});
      return false;
    }
    if (backup) backupBeforeSwap(file);
    renameSync(tmp, file);
    return true;
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function readJsonSafe<T>(file: string, fallback: () => T): T {
  const tryRead = (p: string): T | undefined => {
    if (!existsSync(p)) return undefined;
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as T;
    } catch {
      return undefined;
    }
  };
  const primary = tryRead(file);
  if (primary !== undefined) return primary;
  if (existsSync(file)) {
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      /* ignore */
    }
    const bak = tryRead(`${file}.bak`);
    if (bak !== undefined) return bak;
  }
  return fallback();
}

/**
 * Durable local store: one JSON document for workspace state plus one file per
 * task transcript display cache. Writes are debounced; flush() forces them.
 * The transcript cache is for display only; native sessions stay authoritative
 * and replace it on resume.
 */
export class JsonStore {
  data: WorkspaceData;
  private transcripts = new Map<string, TranscriptItem[]>();
  private dirtyTranscripts = new Set<string>();
  private dirty = false;
  private workspaceTimer?: NodeJS.Timeout;
  private transcriptTimer?: NodeJS.Timeout;
  private workspaceGen = 0;
  private transcriptGens = new Map<string, number>();
  private workspaceWriting = false;
  private writingTranscripts = new Set<string>();
  private pendingWrites = new Set<Promise<unknown>>();
  private readonly transcriptDebounceMs: number;
  private readonly maxMemTranscripts: number;

  constructor(
    readonly dir: string,
    private debounceMs = 150,
    transcriptDebounceMs?: number,
    maxMemTranscripts = 24,
  ) {
    // Transcripts are display caches written on every streaming delta: coalesce them longer than
    // workspace state in production, while keeping small test debounce values snappy.
    this.transcriptDebounceMs = transcriptDebounceMs ?? (debounceMs >= 100 ? Math.max(debounceMs, 800) : debounceMs);
    this.maxMemTranscripts = Math.max(1, maxMemTranscripts);
    mkdirSync(join(dir, 'transcripts'), { recursive: true });
    const file = join(dir, 'workspace.json');
    const parsed = readJsonSafe<Partial<WorkspaceData>>(file, () => ({}));
    this.data = { ...empty(), ...parsed, settings: { ...empty().settings, ...parsed.settings } };
  }

  private evictTranscripts(): void {
    if (this.transcripts.size <= this.maxMemTranscripts) return;
    for (const id of this.transcripts.keys()) {
      if (this.transcripts.size <= this.maxMemTranscripts) break;
      if (this.dirtyTranscripts.has(id) || this.writingTranscripts.has(id)) continue;
      this.transcripts.delete(id);
    }
  }

  transcript(taskId: string): TranscriptItem[] {
    let items = this.transcripts.get(taskId);
    if (items) {
      this.transcripts.delete(taskId);
      this.transcripts.set(taskId, items);
      return items;
    }
    const file = this.transcriptFile(taskId);
    const loaded = readJsonSafe<TranscriptItem[]>(file, () => []);
    items = Array.isArray(loaded) ? loaded : [];
    this.transcripts.set(taskId, items);
    this.evictTranscripts();
    return items;
  }

  setTranscript(taskId: string, items: TranscriptItem[]): void {
    this.transcripts.delete(taskId);
    this.transcripts.set(taskId, items);
    this.touchTranscript(taskId);
    this.evictTranscripts();
  }

  /** Forgets a task's transcript cache, on disk too. */
  dropTranscript(taskId: string): void {
    this.bumpTranscriptGen(taskId);
    this.transcripts.delete(taskId);
    this.dirtyTranscripts.delete(taskId);
    try {
      rmSync(this.transcriptFile(taskId), { force: true });
    } catch {
      /* best-effort cleanup */
    }
  }

  touchTranscript(taskId: string): void {
    this.dirtyTranscripts.add(taskId);
    this.scheduleTranscripts();
  }

  save(): void {
    this.dirty = true;
    this.scheduleWorkspace();
  }

  /** Synchronous flush for shutdown and tests: supersedes any in-flight async writes. */
  flush(strict = false): void {
    if (this.workspaceTimer) clearTimeout(this.workspaceTimer);
    this.workspaceTimer = undefined;
    if (this.transcriptTimer) clearTimeout(this.transcriptTimer);
    this.transcriptTimer = undefined;
    if (this.dirty || this.workspaceWriting) {
      const gen = ++this.workspaceGen;
      try {
        atomicWrite(join(this.dir, 'workspace.json'), JSON.stringify(this.data, null, 2), true);
        if (this.workspaceGen === gen) this.dirty = false;
      } catch (error) {
        if (strict) throw error;
        console.error('[store] failed to save workspace.json:', (error as Error).message);
      }
    }
    const idsToFlush = new Set<string>([...this.dirtyTranscripts, ...this.writingTranscripts]);
    for (const id of idsToFlush) {
      const items = this.transcripts.get(id);
      if (!items) {
        this.dirtyTranscripts.delete(id);
        continue;
      }
      const gen = this.bumpTranscriptGen(id);
      try {
        atomicWrite(this.transcriptFile(id), JSON.stringify(items));
        if (this.transcriptGens.get(id) === gen) this.dirtyTranscripts.delete(id);
      } catch (error) {
        console.error('[store] failed to save transcript:', id, (error as Error).message);
      }
    }
    this.evictTranscripts();
  }

  /** Number of transcripts currently resident in RAM (for diagnostics and tests). */
  cachedTranscriptCount(): number {
    return this.transcripts.size;
  }

  /** Resolves once all currently queued async background writes have settled (useful in tests). */
  async whenIdle(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.all([...this.pendingWrites]);
    }
  }

  private bumpTranscriptGen(taskId: string): number {
    const next = (this.transcriptGens.get(taskId) ?? 0) + 1;
    this.transcriptGens.set(taskId, next);
    return next;
  }

  private trackWrite(p: Promise<unknown>): void {
    this.pendingWrites.add(p);
    void p.finally(() => this.pendingWrites.delete(p));
  }

  private scheduleWorkspace(): void {
    if (this.workspaceTimer) return;
    this.workspaceTimer = setTimeout(() => {
      this.workspaceTimer = undefined;
      this.flushWorkspaceAsync();
    }, this.debounceMs);
    this.workspaceTimer.unref?.();
  }

  private scheduleTranscripts(): void {
    if (this.transcriptTimer) return;
    this.transcriptTimer = setTimeout(() => {
      this.transcriptTimer = undefined;
      this.flushTranscriptsAsync();
    }, this.transcriptDebounceMs);
    this.transcriptTimer.unref?.();
  }

  private flushWorkspaceAsync(): void {
    if (!this.dirty || this.workspaceWriting) return;
    if (!existsSync(this.dir)) {
      this.dirty = false;
      return;
    }
    this.workspaceWriting = true;
    this.dirty = false;
    const gen = ++this.workspaceGen;
    let payload: string;
    try {
      payload = JSON.stringify(this.data, null, 2);
    } catch (error) {
      this.workspaceWriting = false;
      this.dirty = true;
      console.error('[store] failed to serialize workspace.json:', (error as Error).message);
      return;
    }
    const file = join(this.dir, 'workspace.json');
    const job = atomicWriteAsync(file, payload, true, () => this.workspaceGen !== gen)
      .catch((error) => {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT' && !existsSync(this.dir)) return;
        if (this.workspaceGen === gen) this.dirty = true;
        console.error('[store] failed to save workspace.json:', (error as Error).message);
      })
      .finally(() => {
        this.workspaceWriting = false;
        if (this.dirty) this.scheduleWorkspace();
      });
    this.trackWrite(job);
  }

  private flushTranscriptsAsync(): void {
    if (!existsSync(this.dir)) {
      this.dirtyTranscripts.clear();
      return;
    }
    for (const id of [...this.dirtyTranscripts]) {
      if (this.writingTranscripts.has(id)) continue;
      const items = this.transcripts.get(id);
      if (!items) {
        this.dirtyTranscripts.delete(id);
        continue;
      }
      this.dirtyTranscripts.delete(id);
      this.writingTranscripts.add(id);
      const gen = this.bumpTranscriptGen(id);
      let payload: string;
      try {
        payload = JSON.stringify(items);
      } catch (error) {
        this.writingTranscripts.delete(id);
        if (this.transcripts.has(id)) this.dirtyTranscripts.add(id);
        console.error('[store] failed to serialize transcript:', id, (error as Error).message);
        continue;
      }
      const file = this.transcriptFile(id);
      const job = atomicWriteAsync(file, payload, false, () => this.transcriptGens.get(id) !== gen)
        .catch((error) => {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT' && !existsSync(this.dir)) return;
          if (this.transcriptGens.get(id) === gen && this.transcripts.has(id)) this.dirtyTranscripts.add(id);
          console.error('[store] failed to save transcript:', id, (error as Error).message);
        })
        .finally(() => {
          this.writingTranscripts.delete(id);
          if (this.dirtyTranscripts.has(id)) this.scheduleTranscripts();
          else this.evictTranscripts();
        });
      this.trackWrite(job);
    }
  }

  private transcriptFile(taskId: string): string {
    return join(this.dir, 'transcripts', `${taskId.replace(/[^a-zA-Z0-9-]/g, '')}.json`);
  }
}

// Agents are addressed by name, as in a meeting: "Alice, add a test" / "小王，跑一下测试".
// English names have distinct first letters and are not everyday words; the
// Chinese ones are common "小+surname" handles chosen to sound distinct to STT
// (no 王/黄, 张/郑, 孙/宋 pairs).
export const AGENT_NAMES = {
  en: ['Alice', 'Bob', 'Charlie', 'Diana', 'Ethan', 'Fiona', 'George', 'Hannah', 'Isaac', 'Julia', 'Kevin', 'Laura', 'Mason', 'Nora', 'Oscar', 'Penny', 'Quentin', 'Rachel', 'Simon', 'Tara', 'Ulysses', 'Victor', 'Wendy', 'Xavier', 'Yvonne', 'Zack'],
  zh: ['小王', '小李', '小张', '小刘', '小陈', '小杨', '小赵', '小周', '小徐', '小马', '小朱', '小郭', '小林', '小高', '小罗', '小梁', '小谢', '小宋', '小唐', '小韩', '小冯', '小邓', '小曹', '小魏', '小蒋', '小沈'],
} as const;

/** n-th agent name; after the list runs out, names repeat with a number (Alice2). */
export function aliasFor(n: number, lang: 'en' | 'zh' = 'en'): string {
  const names = AGENT_NAMES[lang];
  const round = Math.floor(n / names.length);
  return `${names[n % names.length]}${round ? round + 1 : ''}`;
}
