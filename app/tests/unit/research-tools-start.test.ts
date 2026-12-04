import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { emptyResearch } from '../../src/shared/research';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

/** Research files as an SSH host's behave: nothing in memory until fetched (ready()). */
function hostLike(projectId: string, fetch: () => Promise<void>) {
  let fetched = false;
  return {
    listed: async () => {},
    ids: () => [projectId],
    ready: async () => {
      await fetch();
      fetched = true;
    },
    doc: () => (fetched ? emptyResearch('Study', 'goal') : null),
    notes: () => ({ aspects: {} }),
    arrive: () => (fetched = true),
  };
}

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-rt-'));
  const adapter = new MockAdapter(join(dataDir, 'mock'), 5);
  const spy = vi.spyOn(adapter, 'createSession');
  const ws = new Workspace({ dataDir, adapters: { mock: adapter }, backgroundModel: async () => '' });
  const repo = mkdtempSync(join(tmpdir(), 'amw-rt-repo-'));
  writeFileSync(join(repo, 'README.md'), 'x');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const p = await ws.addProject(repo);
  const a = await ws.createTask({ projectId: p.projectId, provider: 'mock', isolate: false });
  const internals = ws as unknown as { researchFiles: unknown; researchIndex: Map<string, unknown>; researchIds: Map<string, unknown> };
  return { ws, spy, p, a, internals };
}

describe('research tools for an agent on an SSH host', () => {
  it('right after the app starts, the agent waits for the research tree and starts with its tools', async () => {
    const { ws, spy, p, a, internals } = await setup();
    try {
      internals.researchFiles = hostLike(p.projectId, () => new Promise((r) => setTimeout(r, 50)));
      internals.researchIndex.clear();
      internals.researchIds.clear();
      await ws.send(a.taskId, 'hi', 'text');
      expect(spy.mock.calls.at(-1)![0].extraTools?.map((t) => t.name)).toContain('research_overview');
    } finally {
      await ws.shutdown();
    }
  });

  it('one that started without them (the fetch failed) gets them with its next message', async () => {
    const { ws, spy, p, a, internals } = await setup();
    try {
      const files = hostLike(p.projectId, () => Promise.reject(new Error('ssh: connection refused')));
      internals.researchFiles = files;
      internals.researchIndex.clear();
      internals.researchIds.clear();
      await ws.send(a.taskId, 'first', 'text');
      expect(spy.mock.calls.at(-1)![0].extraTools?.map((t) => t.name)).not.toContain('research_overview');
      await new Promise((r) => setTimeout(r, 100));
      // The tree arrives later (the host is back).
      files.arrive();
      internals.researchIndex.clear();
      await ws.send(a.taskId, 'second', 'text');
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls.at(-1)![0].extraTools?.map((t) => t.name)).toContain('research_overview');
    } finally {
      await ws.shutdown();
    }
  });
});
