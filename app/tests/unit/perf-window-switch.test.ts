import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { clipTerminalOutput, ForceMountDetailsContext, LazyDetails } from '../../src/renderer/components/Content';
import { isHighlightSafe } from '../../src/renderer/highlight';
import { TranscriptStore } from '../../src/renderer/state';
import { JsonStore } from '../../src/main/store';
import { Workspace } from '../../src/main/workspace';
import { MockAdapter } from '../../src/main/providers/mock';
import type { TranscriptItem } from '../../src/shared/types';

function makeRepo(name: string): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'amw-perf-')), name);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`);
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=test', 'commit', '-qm', 'init'], { cwd: dir });
  return dir;
}

describe('window-switch & transcript DOM performance guards', () => {
  it('LazyDetails does not construct or mount body while closed unless open, eager, or forced (⌘F)', () => {
    let calls = 0;
    const renderBody = () => {
      calls++;
      return createElement('div', { className: 'heavy-body' }, 'diff-content');
    };

    const closed = renderToStaticMarkup(
      createElement(LazyDetails, {
        summary: createElement('summary', null, 'header'),
        children: renderBody,
      }),
    );
    expect(calls).toBe(0);
    expect(closed).toContain('header');
    expect(closed).not.toContain('diff-content');

    const opened = renderToStaticMarkup(
      createElement(LazyDetails, {
        defaultOpen: true,
        summary: createElement('summary', null, 'header'),
        children: renderBody,
      }),
    );
    expect(calls).toBe(1);
    expect(opened).toContain('diff-content');

    const eager = renderToStaticMarkup(
      createElement(LazyDetails, {
        eager: true,
        summary: createElement('summary', null, 'header'),
        children: renderBody,
      }),
    );
    expect(calls).toBe(2);
    expect(eager).toContain('diff-content');

    const forced = renderToStaticMarkup(
      createElement(
        ForceMountDetailsContext.Provider,
        { value: true },
        createElement(LazyDetails, {
          summary: createElement('summary', null, 'header'),
          children: renderBody,
        }),
      ),
    );
    expect(calls).toBe(3);
    expect(forced).toContain('diff-content');
  });

  it('workspace.settings() and workspace.snapshot() avoid synchronous researchGet disk reads', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-perf-data-'));
    const ws = new Workspace({
      dataDir,
      adapters: { mock: new MockAdapter(dataDir, 10) },
      demo: false,
    });
    try {
      const root = makeRepo('perf-proj');
      const p = await ws.addProject(root, 'perf-proj');
      await ws.researchCreate(p.projectId, 'Fast Team', 'Keep UI smooth', false);
      ws.updateSettings({ floatingWindow: { autoShow: true, hideWhenMainFocused: true } });

      // Prime index once, then spy on researchGet to prove subsequent settings() & snapshot() do zero disk reads.
      ws.snapshot();
      const readSpy = vi.spyOn(ws, 'researchGet');

      expect(ws.settings().floatingWindow?.autoShow).toBe(true);
      expect(ws.settings().floatingWindow?.hideWhenMainFocused).toBe(true);
      expect(readSpy).not.toHaveBeenCalled();

      const snap = ws.snapshot();
      expect(snap.research).toHaveLength(1);
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      await ws.shutdown();
    }
  });

  it('TranscriptStore LRU-evicts inactive transcripts while retaining actively subscribed ones', async () => {
    const fetches: string[] = [];
    const makeItem = (taskId: string): TranscriptItem => ({
      id: `m-${taskId}`,
      taskId,
      role: 'assistant',
      text: `reply for ${taskId}`,
      createdAt: new Date().toISOString(),
    });
    const store = new TranscriptStore({
      maxCachedTasks: 2,
      fetch: async (taskId) => {
        fetches.push(taskId);
        return [makeItem(taskId)];
      },
      subscribe: () => () => {},
    });
    const unsubA = store.subscribeTask('a', () => {});
    store.load('a');
    store.load('b');
    store.load('c');
    await new Promise((r) => setTimeout(r, 15));
    // 'a' is actively subscribed so 'b' (oldest unsubscribed) is evicted instead of 'a'.
    expect(store.getSnapshot('a')).toHaveLength(1);
    expect(store.getSnapshot('c')).toHaveLength(1);
    expect(store.getSnapshot('b')).toHaveLength(0);

    // Re-opening 'b' fetches it cleanly again.
    store.load('b');
    await new Promise((r) => setTimeout(r, 15));
    expect(fetches.filter((id) => id === 'b')).toHaveLength(2);
    unsubA();
    store.dispose();
  });

  it('main JsonStore LRU-evicts flushed transcripts from RAM and reloads them seamlessly from disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amw-store-lru-'));
    const store = new JsonStore(dir, 10, 10, 2);
    const mk = (taskId: string): TranscriptItem[] => [
      { id: `i-${taskId}`, taskId, role: 'user', text: `hello ${taskId}`, createdAt: new Date().toISOString() },
    ];
    store.setTranscript('t1', mk('t1'));
    store.setTranscript('t2', mk('t2'));
    await new Promise((r) => setTimeout(r, 30));
    await store.whenIdle();
    store.setTranscript('t3', mk('t3'));
    await new Promise((r) => setTimeout(r, 30));
    await store.whenIdle();
    expect(store.cachedTranscriptCount()).toBe(2);
    // Reading evicted t1 reloads intact data from disk while keeping RAM capped at 2.
    expect(store.transcript('t1')[0]?.text).toBe('hello t1');
    expect(store.cachedTranscriptCount()).toBe(2);
  });

  it('clipTerminalOutput and isHighlightSafe guard against massive logs and minified single-line files', () => {
    expect(clipTerminalOutput('short ok\nline 2').truncated).toBe(false);
    const bigLog = Array.from({ length: 500 }, (_, i) => `epoch ${i}: loss=0.${i}`).join('\n');
    const clipped = clipTerminalOutput(bigLog);
    expect(clipped.truncated).toBe(true);
    expect(clipped.totalLines).toBe(500);
    expect(clipped.text).toContain('epoch 499');
    expect(clipped.text).not.toContain('epoch 0:');

    expect(isHighlightSafe('const x = 1;\nconst y = 2;\n')).toBe(true);
    expect(isHighlightSafe('a'.repeat(2500))).toBe(false);
    expect(isHighlightSafe('x\n'.repeat(110_000))).toBe(false);
  });
});
