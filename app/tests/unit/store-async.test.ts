import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JsonStore } from '../../src/main/store';
import type { TranscriptItem } from '../../src/shared/types';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'amw-store-async-'));
  dirs.push(dir);
  return dir;
}

function makeItem(taskId: string, id: string, text: string): TranscriptItem {
  return {
    id,
    taskId,
    role: 'assistant',
    text,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('JsonStore async background persistence', () => {
  it('persists workspace.json and transcripts asynchronously without blocking flush()', async () => {
    const dir = tempDir();
    const store = new JsonStore(dir, 20, 40);
    store.data.aliasCounter = 7;
    store.save();
    store.setTranscript('t-1', [makeItem('t-1', 'm1', 'hello')]);

    // Nothing written synchronously yet.
    expect(existsSync(join(dir, 'workspace.json'))).toBe(false);

    // Wait past workspace debounce (20ms) and transcript debounce (40ms).
    await new Promise((r) => setTimeout(r, 80));
    await store.whenIdle();

    expect(JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8')).aliasCounter).toBe(7);
    const savedTranscript = JSON.parse(readFileSync(join(dir, 'transcripts', 't-1.json'), 'utf8')) as TranscriptItem[];
    expect(savedTranscript).toHaveLength(1);
    expect(savedTranscript[0].text).toBe('hello');

    // Second async save creates a .bak copy of the previous workspace.json.
    store.data.aliasCounter = 8;
    store.save();
    await new Promise((r) => setTimeout(r, 50));
    await store.whenIdle();
    expect(JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8')).aliasCounter).toBe(8);
    expect(JSON.parse(readFileSync(join(dir, 'workspace.json.bak'), 'utf8')).aliasCounter).toBe(7);
  });

  it('keeps synchronous flush() authoritative over any in-flight async write', async () => {
    const dir = tempDir();
    const store = new JsonStore(dir, 10, 10);
    store.data.aliasCounter = 1;
    store.save();
    await new Promise((r) => setTimeout(r, 12)); // async write is in-flight or just fired

    // Mutate and flush synchronously immediately.
    store.data.aliasCounter = 99;
    store.save();
    store.flush();

    // Even after any background write settles, disk must hold the newer sync-flushed state.
    await store.whenIdle();
    expect(JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8')).aliasCounter).toBe(99);
  });

  it('never resurrects a dropped transcript from an in-flight async write', async () => {
    const dir = tempDir();
    const store = new JsonStore(dir, 10, 10);
    store.setTranscript('t-drop', [makeItem('t-drop', 'm1', 'ephemeral')]);
    await new Promise((r) => setTimeout(r, 12));
    store.dropTranscript('t-drop');
    await store.whenIdle();
    expect(existsSync(join(dir, 'transcripts', 't-drop.json'))).toBe(false);
  });
});
