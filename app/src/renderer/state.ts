import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { TranscriptItem, WorkspaceSnapshot } from '../shared/types';
import { call } from './api';
import { t } from './i18n';

const EMPTY_TRANSCRIPT: TranscriptItem[] = [];
const noopSubscribe = () => () => {};
const getNullSlot = (): HTMLElement | null => null;

/** Snapshot-on-start, then push updates from the main process (spec 03: recover from missed events). */
export function useWorkspace(): WorkspaceSnapshot | null {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  useEffect(() => {
    let live = true;
    let pushed = false;
    let raf = 0;
    let latest: WorkspaceSnapshot | null = null;
    const off = window.amw.onWorkspace((s) => {
      const first = !pushed;
      pushed = true;
      latest = s;
      // Coalesce bursts of snapshots (e.g. wakeup after Chromium background throttling) into one render per frame.
      if (first || typeof requestAnimationFrame !== 'function' || document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        latest = null;
        setSnapshot(s);
        return;
      }
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!live || !latest) return;
        const next = latest;
        latest = null;
        setSnapshot(next);
      });
    });
    void call('workspace:snapshot', {}).then((s) => {
      if (live && !pushed) setSnapshot(s);
    });
    return () => {
      live = false;
      if (raf) cancelAnimationFrame(raf);
      off();
    };
  }, []);
  return snapshot;
}

export interface TranscriptPushEvent {
  items: TranscriptItem[];
  resets: string[];
}

interface ActivityCacheEntry {
  source: TranscriptItem[];
  limit: number;
  result: TranscriptItem[];
}

function recentActivity(items: TranscriptItem[], limit: number): TranscriptItem[] {
  if (items.length === 0 || limit <= 0) return EMPTY_TRANSCRIPT;
  const collected: TranscriptItem[] = [];
  for (let i = items.length - 1; i >= 0 && collected.length < limit; i--) {
    const item = items[i];
    if (item.role !== 'system' && item.tool?.name !== 'ToolSearch') collected.push(item);
  }
  if (collected.length === 0) return EMPTY_TRANSCRIPT;
  collected.reverse();
  return collected;
}

function sameItems(a: TranscriptItem[], b: TranscriptItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const DEFAULT_MAX_CACHED_TASKS = 12;

/**
 * Per-task external transcript store: streaming deltas notify ONLY the subscribers of the
 * affected taskId, using an O(1) tail fast-path so root <App /> and unrelated tiles stay idle.
 * Inactive (unsubscribed) transcripts are LRU-evicted past `maxCachedTasks` to keep renderer heap bounded.
 */
export class TranscriptStore {
  private byTask = new Map<string, TranscriptItem[]>();
  private activityCache = new Map<string, ActivityCacheEntry>();
  private loaded = new Set<string>();
  private listeners = new Map<string, Set<() => void>>();
  private offEvent: (() => void) | null = null;
  private readonly maxCachedTasks: number;

  constructor(
    private readonly deps: {
      fetch: (taskId: string) => Promise<TranscriptItem[]>;
      subscribe: (cb: (event: TranscriptPushEvent) => void) => () => void;
      maxCachedTasks?: number;
    },
  ) {
    this.maxCachedTasks = Math.max(1, deps.maxCachedTasks ?? DEFAULT_MAX_CACHED_TASKS);
  }

  private touch(taskId: string): void {
    const existing = this.byTask.get(taskId);
    if (existing !== undefined) {
      this.byTask.delete(taskId);
      this.byTask.set(taskId, existing);
    }
  }

  private evictUnused(): void {
    if (this.byTask.size <= this.maxCachedTasks) return;
    for (const key of this.byTask.keys()) {
      if (this.byTask.size <= this.maxCachedTasks) break;
      if (this.listeners.has(key)) continue;
      this.byTask.delete(key);
      this.loaded.delete(key);
      for (const ck of [...this.activityCache.keys()]) {
        if (ck.startsWith(`${key}:`)) this.activityCache.delete(ck);
      }
    }
  }

  private ensureSubscribed(): void {
    if (this.offEvent) return;
    this.offEvent = this.deps.subscribe((event) => this.applyEvent(event));
  }

  dispose(): void {
    this.offEvent?.();
    this.offEvent = null;
  }

  private emit(taskId: string): void {
    const set = this.listeners.get(taskId);
    if (!set) return;
    for (const listener of set) listener();
  }

  private setList(taskId: string, list: TranscriptItem[]): void {
    this.byTask.delete(taskId);
    this.byTask.set(taskId, list);
    this.evictUnused();
    this.emit(taskId);
  }

  /** Fetches a task's transcript once; pushed upserts and resets keep it current after that. */
  load(taskId: string | null | undefined): void {
    if (!taskId) return;
    this.ensureSubscribed();
    this.touch(taskId);
    if (this.loaded.has(taskId)) return;
    this.loaded.add(taskId);
    void this.deps
      .fetch(taskId)
      .then((items) => this.setList(taskId, items))
      .catch(() => this.loaded.delete(taskId)); // a failed fetch is tried again on the next open
  }

  applyEvent({ items, resets }: TranscriptPushEvent): void {
    // The native history replaced this task's transcript (resume): reload it wholesale.
    for (const taskId of resets) {
      if (!this.loaded.has(taskId)) continue;
      void this.deps
        .fetch(taskId)
        .then((list) => this.setList(taskId, list))
        .catch(() => {});
    }
    if (items.length === 0) return;
    // Group updates per taskId so each affected task copies its array and notifies once per batch.
    let touched: Map<string, TranscriptItem[]> | null = null;
    for (const item of items) {
      if (!this.loaded.has(item.taskId)) continue;
      if (!touched) touched = new Map();
      let list = touched.get(item.taskId);
      if (!list) {
        const existing = this.byTask.get(item.taskId);
        list = existing ? existing.slice() : [];
        touched.set(item.taskId, list);
      }
      const lastIdx = list.length - 1;
      if (lastIdx >= 0 && list[lastIdx].id === item.id) {
        // O(1) hot path: streaming deltas almost always update the tail item.
        list[lastIdx] = item;
      } else {
        let idx = -1;
        for (let i = lastIdx - 1; i >= 0; i--) {
          if (list[i].id === item.id) {
            idx = i;
            break;
          }
        }
        if (idx === -1) list.push(item);
        else list[idx] = item;
      }
    }
    if (!touched) return;
    for (const [taskId, list] of touched) this.setList(taskId, list);
  }

  subscribeTask(taskId: string | null | undefined, listener: () => void): () => void {
    if (!taskId) return () => {};
    this.ensureSubscribed();
    this.touch(taskId);
    let set = this.listeners.get(taskId);
    if (!set) {
      set = new Set();
      this.listeners.set(taskId, set);
    }
    set.add(listener);
    return () => {
      set!.delete(listener);
      if (set!.size === 0) {
        this.listeners.delete(taskId);
        this.evictUnused();
      }
    };
  }

  getSnapshot(taskId: string | null | undefined): TranscriptItem[] {
    if (!taskId) return EMPTY_TRANSCRIPT;
    return this.byTask.get(taskId) ?? EMPTY_TRANSCRIPT;
  }

  getActivitySnapshot(taskId: string | null | undefined, limit = 5): TranscriptItem[] {
    if (!taskId) return EMPTY_TRANSCRIPT;
    const source = this.getSnapshot(taskId);
    const cacheKey = `${taskId}:${limit}`;
    const cached = this.activityCache.get(cacheKey);
    if (cached && cached.source === source) return cached.result;
    const next = recentActivity(source, limit);
    if (cached && sameItems(cached.result, next)) {
      cached.source = source;
      return cached.result;
    }
    this.activityCache.set(cacheKey, { source, limit, result: next });
    return next;
  }
}

const defaultTranscriptStore = new TranscriptStore({
  fetch: (taskId) => call('transcript:get', { taskId }),
  subscribe: (cb) => window.amw.onTranscript(cb),
});

/** Subscribes a component strictly to one task's transcript (no root re-renders on streaming). */
export function useTaskTranscript(taskId: string | null | undefined): TranscriptItem[] {
  useEffect(() => {
    if (taskId) defaultTranscriptStore.load(taskId);
  }, [taskId]);
  const subscribe = useCallback(
    (onStoreChange: () => void) => defaultTranscriptStore.subscribeTask(taskId, onStoreChange),
    [taskId],
  );
  const getSnapshot = useCallback(() => defaultTranscriptStore.getSnapshot(taskId), [taskId]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes an Overview card strictly to its own task's last N non-system activity items. */
export function useTaskActivity(taskId: string | null | undefined, limit = 5): TranscriptItem[] {
  useEffect(() => {
    if (taskId) defaultTranscriptStore.load(taskId);
  }, [taskId]);
  const subscribe = useCallback(
    (onStoreChange: () => void) => defaultTranscriptStore.subscribeTask(taskId, onStoreChange),
    [taskId],
  );
  const getSnapshot = useCallback(() => defaultTranscriptStore.getActivitySnapshot(taskId, limit), [taskId, limit]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

// Event-driven portal target registry for #composer-voice (eliminates permanent 150ms DOM polling).
const voiceSlots: HTMLElement[] = [];
const voiceSlotListeners = new Set<() => void>();

function notifyVoiceSlots(): void {
  for (const listener of voiceSlotListeners) listener();
}

function getActiveVoiceSlot(): HTMLElement | null {
  for (let i = voiceSlots.length - 1; i >= 0; i--) {
    if (voiceSlots[i].isConnected) return voiceSlots[i];
  }
  return null;
}

function subscribeVoiceSlot(listener: () => void): () => void {
  voiceSlotListeners.add(listener);
  return () => voiceSlotListeners.delete(listener);
}

/** Ref callback for the Composer's #composer-voice mount point. */
export function useRegisterComposerVoiceSlot(): (el: HTMLElement | null) => void {
  const prevRef = useRef<HTMLElement | null>(null);
  return useCallback((el: HTMLElement | null) => {
    const prev = prevRef.current;
    if (prev === el) return;
    if (prev) {
      const idx = voiceSlots.indexOf(prev);
      if (idx !== -1) voiceSlots.splice(idx, 1);
    }
    if (el) voiceSlots.push(el);
    prevRef.current = el;
    notifyVoiceSlots();
  }, []);
}

/** Returns the live #composer-voice DOM node while `enabled`, without timers or layout effects. */
export function useComposerVoiceSlot(enabled: boolean): HTMLElement | null {
  const subscribe = enabled ? subscribeVoiceSlot : noopSubscribe;
  const getSnapshot = enabled ? getActiveVoiceSlot : getNullSlot;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return t('just now');
  const m = Math.round(s / 60);
  if (m < 60) return t('{n}m ago', { n: m });
  const h = Math.round(m / 60);
  if (h < 24) return t('{n}h ago', { n: h });
  return t('{n}d ago', { n: Math.round(h / 24) });
}

/** Re-render periodically so relative times stay fresh; stops the timer completely when `enabled` is false. */
export function useTick(ms = 30_000, enabled = true): number {
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    if (!enabled) return;
    setT(Date.now());
    const id = setInterval(() => setT(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms, enabled]);
  return t;
}
