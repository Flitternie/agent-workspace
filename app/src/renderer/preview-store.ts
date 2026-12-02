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

/** A file to show (from anywhere: a card, a link): the agent's side column shows its tab next time it is opened. */
export function savePreview(taskId: string, state: PreviewState | null): void {
  if (state) {
    localStorage.setItem(KEY(taskId), JSON.stringify(state));
    saveSide(taskId, 'file');
    const recent = readRecent(taskId);
    if (!recent.includes(state.path)) saveRecent(taskId, withTab(recent, state.path));
  } else localStorage.removeItem(KEY(taskId));
}

/** Which tab an agent's side column shows: a tool, the current file, or none (closed). */
export type SideTabValue = 'file' | 'changes' | 'files' | 'map' | 'btw' | 'memory';
const SIDE_TABS: SideTabValue[] = ['file', 'changes', 'files', 'map', 'btw', 'memory'];

export function readSide(taskId: string): SideTabValue | null {
  const v = localStorage.getItem(`amw.side.${taskId}`) as SideTabValue | 'none' | null;
  if (v === 'none') return null;
  if (v && SIDE_TABS.includes(v)) return v;
  // Nothing chosen yet (or kept by an earlier version): a file kept for it is shown.
  return savedPreview(taskId) ? 'file' : null;
}

/** `null`: the column is closed (kept as such, so a kept file does not reopen it). */
export function saveSide(taskId: string, v: SideTabValue | null): void {
  localStorage.setItem(`amw.side.${taskId}`, v ?? 'none');
}

/** Files kept as tabs in an agent's side column, in the order they were opened. */
export const RECENT_MAX = 8;

/** A file's tab added at the end, as an editor's; past the limit the oldest one goes. */
export function withTab(list: string[], path: string): string[] {
  const next = [...list.filter((p) => p !== path), path];
  return next.slice(Math.max(0, next.length - RECENT_MAX));
}

export function readRecent(taskId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(`amw.recent.${taskId}`) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function saveRecent(taskId: string, list: string[]): void {
  localStorage.setItem(`amw.recent.${taskId}`, JSON.stringify(list.slice(Math.max(0, list.length - RECENT_MAX))));
}
