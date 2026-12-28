import { describe, expect, it, vi } from 'vitest';
import { TranscriptStore, type TranscriptPushEvent } from '../../src/renderer/state';
import type { TranscriptItem } from '../../src/shared/types';

function item(taskId: string, id: string, text: string, extra: Partial<TranscriptItem> = {}): TranscriptItem {
  return {
    id,
    taskId,
    role: 'assistant',
    text,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

describe('TranscriptStore', () => {
  it('notifies only subscribers of the affected taskId and updates tail deltas in place', async () => {
    let push!: (event: TranscriptPushEvent) => void;
    const initial: Record<string, TranscriptItem[]> = {
      a: [item('a', 'a1', 'hello')],
      b: [item('b', 'b1', 'world')],
    };
    const store = new TranscriptStore({
      fetch: async (taskId) => initial[taskId] ?? [],
      subscribe: (cb) => {
        push = cb;
        return () => {};
      },
    });

    const onA = vi.fn();
    const onB = vi.fn();
    store.subscribeTask('a', onA);
    store.subscribeTask('b', onB);
    store.load('a');
    store.load('b');
    await Promise.resolve();
    await Promise.resolve();

    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).toHaveBeenCalledTimes(1);

    // Streaming delta for task A: only A's listener fires once, B stays completely untouched.
    push({
      items: [
        item('a', 'a1', 'hello world', { streaming: true }),
        item('a', 'a1', 'hello world!', { streaming: false }),
      ],
      resets: [],
    });
    expect(onA).toHaveBeenCalledTimes(2);
    expect(onB).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot('a')).toHaveLength(1);
    expect(store.getSnapshot('a')[0].text).toBe('hello world!');

    // Out-of-order update to an earlier item + appending a new item.
    push({
      items: [
        item('a', 'a2', 'second'),
        item('a', 'a1', 'hello world (edited)'),
      ],
      resets: [],
    });
    expect(store.getSnapshot('a').map((x) => [x.id, x.text])).toEqual([
      ['a1', 'hello world (edited)'],
      ['a2', 'second'],
    ]);
  });

  it('keeps getActivitySnapshot referentially stable when ignored items arrive', async () => {
    let push!: (event: TranscriptPushEvent) => void;
    const store = new TranscriptStore({
      fetch: async () => [item('a', '1', 'step 1'), item('a', '2', 'step 2')],
      subscribe: (cb) => {
        push = cb;
        return () => {};
      },
    });

    store.load('a');
    await Promise.resolve();
    await Promise.resolve();

    const first = store.getActivitySnapshot('a', 5);
    expect(first.map((x) => x.id)).toEqual(['1', '2']);

    // System message and ToolSearch tool calls are excluded from card activity:
    // the cached activity array reference must stay identical so memoized cards skip work.
    push({
      items: [
        item('a', '3', 'internal note', { role: 'system' }),
        item('a', '4', '', {
          role: 'tool',
          tool: { name: 'ToolSearch', kind: 'search', title: 'search', locations: [], content: [] },
        }),
      ],
      resets: [],
    });
    const afterIgnored = store.getActivitySnapshot('a', 5);
    expect(afterIgnored).toBe(first);

    // A visible message updates the cached slice and respects the limit.
    push({
      items: [
        item('a', '5', 'step 3'),
        item('a', '6', 'step 4'),
        item('a', '7', 'step 5'),
        item('a', '8', 'step 6'),
      ],
      resets: [],
    });
    const capped = store.getActivitySnapshot('a', 5);
    expect(capped).not.toBe(first);
    expect(capped.map((x) => x.id)).toEqual(['2', '5', '6', '7', '8']);
  });

  it('reloads only loaded tasks on reset events', async () => {
    let push!: (event: TranscriptPushEvent) => void;
    let version = 1;
    const fetch = vi.fn(async (taskId: string) => [item(taskId, `v${version}`, `version ${version}`)]);
    const store = new TranscriptStore({
      fetch,
      subscribe: (cb) => {
        push = cb;
        return () => {};
      },
    });

    store.load('a');
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot('a')[0].id).toBe('v1');

    version = 2;
    push({ items: [], resets: ['a', 'unloaded'] });
    await Promise.resolve();
    await Promise.resolve();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith('a');
    expect(store.getSnapshot('a')[0].id).toBe('v2');
  });
});
