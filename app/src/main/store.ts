import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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

/** Write-then-rename so a crash mid-write never leaves a truncated file. */
export function atomicWrite(file: string, content: string, backup = false): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  if (backup && existsSync(file)) {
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
  renameSync(tmp, file);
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
  private timer?: NodeJS.Timeout;

  constructor(
    readonly dir: string,
    private debounceMs = 150,
  ) {
    mkdirSync(join(dir, 'transcripts'), { recursive: true });
    const file = join(dir, 'workspace.json');
    const parsed = readJsonSafe<Partial<WorkspaceData>>(file, () => ({}));
    this.data = { ...empty(), ...parsed, settings: { ...empty().settings, ...parsed.settings } };
  }

  transcript(taskId: string): TranscriptItem[] {
    let items = this.transcripts.get(taskId);
    if (!items) {
      const file = this.transcriptFile(taskId);
      const loaded = readJsonSafe<TranscriptItem[]>(file, () => []);
      items = Array.isArray(loaded) ? loaded : [];
      this.transcripts.set(taskId, items);
    }
    return items;
  }

  setTranscript(taskId: string, items: TranscriptItem[]): void {
    this.transcripts.set(taskId, items);
    this.touchTranscript(taskId);
  }

  /** Forgets a task's transcript cache, on disk too. */
  dropTranscript(taskId: string): void {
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
    this.schedule();
  }

  save(): void {
    this.dirty = true;
    this.schedule();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.dirty) {
      try {
        atomicWrite(join(this.dir, 'workspace.json'), JSON.stringify(this.data, null, 2), true);
        this.dirty = false;
      } catch (error) {
        console.error('[store] failed to save workspace.json:', (error as Error).message);
      }
    }
    for (const id of [...this.dirtyTranscripts]) {
      const items = this.transcripts.get(id);
      if (!items) {
        this.dirtyTranscripts.delete(id);
        continue;
      }
      try {
        atomicWrite(this.transcriptFile(id), JSON.stringify(items));
        this.dirtyTranscripts.delete(id);
      } catch (error) {
        console.error('[store] failed to save transcript:', id, (error as Error).message);
      }
    }
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), this.debounceMs);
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
