import { useCallback, useSyncExternalStore } from 'react';
import type { ImageRef } from '../shared/types';
import type { FileCard } from '../shared/chat-uploads';

// What is typed to an agent but not sent yet, kept per agent: leaving its page (for the Overview
// or another agent) and coming back finds the message where it was, and the agent's page and its
// Overview tile show the same unsent text. The text is kept on this machine across restarts; the
// images waiting with it only while the app is open (they are stored files, prepared again easily).

const KEY = 'amw.drafts';
/** Unsent messages kept at most; the oldest go first (agents removed long ago, mostly). */
const MAX = 50;
/** Debounce localStorage writes so rapid typing & IME composition never block the renderer thread. */
const PERSIST_MS = 300;

type Listener = () => void;
const listenersByTask = new Map<string, Set<Listener>>();
let texts: Record<string, string> = load();
const images = new Map<string, ImageRef[]>();
const files = new Map<string, FileCard[]>();
let persistTimer: ReturnType<typeof setTimeout> | undefined;
let dirty = false;

function load(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    if (!v || typeof v !== 'object') return {};
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1]));
  } catch {
    return {};
  }
}

export function flushDrafts(): void {
  if (persistTimer !== undefined) {
    clearTimeout(persistTimer);
    persistTimer = undefined;
  }
  if (!dirty) return;
  dirty = false;
  try {
    if (Object.keys(texts).length) localStorage.setItem(KEY, JSON.stringify(texts));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage full or unavailable: the draft still lives for this session.
  }
}

function schedulePersist(immediate = false): void {
  dirty = true;
  if (immediate) {
    flushDrafts();
    return;
  }
  if (persistTimer !== undefined) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = undefined;
    flushDrafts();
  }, PERSIST_MS);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushDrafts);
  window.addEventListener('beforeunload', flushDrafts);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDrafts();
  });
}

function notifyTask(taskId: string): void {
  const set = listenersByTask.get(taskId);
  if (!set) return;
  for (const l of set) l();
}

export function draftText(taskId: string): string {
  return texts[taskId] ?? '';
}

export function setDraftText(taskId: string, text: string): void {
  if ((texts[taskId] ?? '') === text) return;
  // Re-inserted at the end, so the object's order is oldest-edited first and trimming drops those.
  const { [taskId]: _old, ...rest } = texts;
  texts = text ? { ...rest, [taskId]: text } : rest;
  const ids = Object.keys(texts);
  const dropped: string[] = [];
  if (ids.length > MAX) {
    for (const id of ids.slice(0, ids.length - MAX)) {
      delete texts[id];
      dropped.push(id);
    }
  }
  // Flush immediately when clearing (e.g. after sending), debounce while typing.
  schedulePersist(!text);
  notifyTask(taskId);
  for (const id of dropped) notifyTask(id);
}

/** Forget drafts of agents that are gone (removed, or from another data folder). */
export function pruneDrafts(liveTaskIds: Iterable<string>): void {
  const live = new Set(liveTaskIds);
  for (const id of images.keys()) if (!live.has(id)) images.delete(id);
  for (const id of files.keys()) if (!live.has(id)) files.delete(id);
  const gone = Object.keys(texts).filter((id) => !live.has(id));
  if (!gone.length) return;
  texts = Object.fromEntries(Object.entries(texts).filter(([id]) => live.has(id)));
  schedulePersist(true);
  for (const id of gone) notifyTask(id);
}

/** Images waiting to go with an agent's next message (kept while the app runs). */
export function draftImages(taskId: string): ImageRef[] {
  return images.get(taskId) ?? [];
}

export function setDraftImages(taskId: string, refs: ImageRef[]): void {
  if (refs.length) images.set(taskId, refs);
  else images.delete(taskId);
}

/** Files waiting to go with an agent's next message, as cards (kept while the app runs). */
export function draftFiles(taskId: string): FileCard[] {
  return files.get(taskId) ?? [];
}

export function setDraftFiles(taskId: string, cards: FileCard[]): void {
  if (cards.length) files.set(taskId, cards);
  else files.delete(taskId);
}

function subscribeTask(taskId: string, l: Listener): () => void {
  let set = listenersByTask.get(taskId);
  if (!set) {
    set = new Set();
    listenersByTask.set(taskId, set);
  }
  set.add(l);
  return () => {
    set.delete(l);
    if (set.size === 0) listenersByTask.delete(taskId);
  };
}

/**
 * The unsent message to an agent, as state: every box showing that agent's draft follows it.
 * The setter takes a value or an update, like useState's.
 */
export function useDraft(taskId: string): [string, (next: string | ((cur: string) => string)) => void] {
  const subscribe = useCallback((l: Listener) => subscribeTask(taskId, l), [taskId]);
  const getSnapshot = useCallback(() => draftText(taskId), [taskId]);
  const text = useSyncExternalStore(subscribe, getSnapshot);
  const set = useCallback(
    (next: string | ((cur: string) => string)) => setDraftText(taskId, typeof next === 'function' ? next(draftText(taskId)) : next),
    [taskId],
  );
  return [text, set];
}
