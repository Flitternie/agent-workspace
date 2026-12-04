// The file each agent's preview shows, kept per agent on this machine: switching to another agent
// and back finds it where it was (as DeepSeek Harness keeps a right Sidebar per session).

export interface PreviewState {
  /** Showing the file's changes from the agent's latest turn rather than the file. */
  diff?: boolean;
  path: string;
  line?: number;
}

const KEY = (taskId: string) => `amw.preview.${taskId}`;

export function savedPreview(taskId: string): PreviewState | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(taskId)) ?? 'null') as PreviewState | null;
    return v && typeof v.path === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** A tool the agent's side column can show as a tab. */
export type ToolTab = 'changes' | 'files' | 'map' | 'btw' | 'memory' | 'pins' | 'monitors';
export const TOOL_TABS: ToolTab[] = ['changes', 'files', 'map', 'btw', 'memory', 'pins', 'monitors'];
/** A tab in an agent's side column: a tool, or a file opened in it. */
export type TabKey = `tool:${ToolTab}` | `file:${string}`;
export const toolKey = (id: ToolTab): TabKey => `tool:${id}`;
export const fileKey = (path: string): TabKey => `file:${path}`;
export const tabFile = (k: TabKey | null | undefined): string | undefined => (k?.startsWith('file:') ? k.slice(5) : undefined);
export const tabTool = (k: TabKey | null | undefined): ToolTab | undefined => (k?.startsWith('tool:') ? (k.slice(5) as ToolTab) : undefined);

/** Tabs kept per agent; files past this many: the oldest one goes. */
export const MAX_FILE_TABS = 8;

const isKey = (k: unknown): k is TabKey => typeof k === 'string' && ((k.startsWith('tool:') && TOOL_TABS.includes(k.slice(5) as ToolTab)) || (k.startsWith('file:') && k.length > 5));

/** The tabs the user opened in this agent's side column, in the order they were opened. */
export function readTabs(taskId: string): TabKey[] {
  try {
    const v = JSON.parse(localStorage.getItem(`amw.tabs.${taskId}`) ?? 'null') as unknown;
    // The Changes tool became a filter of Files.
    if (Array.isArray(v)) return [...new Set(v.filter(isKey).map((k) => (k === 'tool:changes' ? 'tool:files' : k)))] as TabKey[];
  } catch {
    /* below */
  }
  // Kept by an earlier version: its file (and recent files).
  const saved = savedPreview(taskId);
  return saved ? [fileKey(saved.path)] : [];
}

export function saveTabs(taskId: string, tabs: TabKey[]): void {
  localStorage.setItem(`amw.tabs.${taskId}`, JSON.stringify(tabs));
}

/** The tab shown, or null: the column is closed (its tabs kept). */
export function readActive(taskId: string): TabKey | null {
  const v = localStorage.getItem(`amw.tab.${taskId}`);
  if (v === 'none') return null;
  if (v === 'tool:changes') return 'tool:files';
  if (isKey(v)) return v;
  const saved = savedPreview(taskId);
  return saved ? fileKey(saved.path) : null;
}

export function saveActive(taskId: string, k: TabKey | null): void {
  localStorage.setItem(`amw.tab.${taskId}`, k ?? 'none');
}

/** A tab added at the end (one already open stays where it is); past the limit the oldest file tab goes. */
export function withTab(tabs: TabKey[], k: TabKey): TabKey[] {
  if (tabs.includes(k)) return tabs;
  const next = [...tabs, k];
  const files = next.filter((x) => x.startsWith('file:'));
  return files.length > MAX_FILE_TABS ? next.filter((x) => x !== files[0]) : next;
}

/** A file to show (from anywhere: a card, a link): its tab in the agent's side column, shown. */
export function savePreview(taskId: string, state: PreviewState | null): void {
  if (state) {
    localStorage.setItem(KEY(taskId), JSON.stringify(state));
    saveTabs(taskId, withTab(readTabs(taskId), fileKey(state.path)));
    saveActive(taskId, fileKey(state.path));
  } else localStorage.removeItem(KEY(taskId));
}
