import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyResearch } from '../../src/shared/research';
import { projectAgents } from '../../src/shared/agent-order';
import type { Task } from '../../src/shared/types';

const remote = vi.hoisted(() => ({ failed: false, listing: 'team\n', invalid: false, calls: [] as string[] }));
vi.mock('../../src/main/util/ssh', async (original) => ({
  ...(await original<typeof import('../../src/main/util/ssh')>()),
  sshHosts: () => [],
  sshRun: async (host: string, command: string) => {
    remote.calls.push(command);
    if (remote.failed) return { code: 255, stdout: '', stderr: 'Connection unavailable' };
    if (!command.includes('@@AMW-RESEARCH')) return { code: 0, stdout: remote.listing, stderr: '' };
    const doc = { ...emptyResearch(host === 'gpu-02' ? 'Second remote study' : 'Remote study', 'Run the study'), leadTaskId: host === 'gpu-02' ? 'second-lead' : 'lead', nodes: [] };
    return { code: 0, stdout: `\n@@AMW-RESEARCH research.json 1\n${Buffer.from(remote.invalid ? '{bad' : JSON.stringify(doc)).toString('base64')}\n`, stderr: '' };
  },
}));
const { Workspace } = await import('../../src/main/workspace');
const opened: InstanceType<typeof Workspace>[] = [];
afterEach(async () => {
  for (const workspace of opened.splice(0)) await workspace.shutdown();
  remote.failed = false;
  remote.invalid = false;
  remote.listing = 'team\n';
  remote.calls = [];
});

function open(dataDir = mkdtempSync(join(tmpdir(), 'amw-team-visibility-'))) {
  const workspace = new Workspace({ dataDir, adapters: {}, noMonitors: true, health: { everyMs: 0 } });
  opened.push(workspace);
  return { workspace, dataDir };
}

function seed(workspace: InstanceType<typeof Workspace>) {
  workspace.store.data.projects.push({ projectId: 'remote-project', name: 'Remote project', rootPath: '/srv/projects', host: 'gpu-01', isGitRepo: false, createdAt: new Date().toISOString() });
  workspace.store.data.tasks.push({ taskId: 'lead', alias: 'Lead', name: 'Lead', title: 'Study', projectId: 'remote-project', provider: 'codex', host: 'gpu-01', cwd: '/srv/projects/team', researchAgent: true, status: 'done', summary: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as Task);
}

describe('remote team visibility', () => {
  it('keeps separate cached team entries for multiple servers when both servers are unavailable', async () => {
    const { workspace, dataDir } = open();
    seed(workspace);
    workspace.store.data.projects.push({ projectId: 'second-project', name: 'Second project', rootPath: '/srv/projects', host: 'gpu-02', isGitRepo: false, createdAt: new Date().toISOString() });
    workspace.store.data.tasks.push({ ...workspace.store.data.tasks[0], taskId: 'second-lead', projectId: 'second-project', host: 'gpu-02' });
    await workspace.researchRefresh('remote-project');
    await workspace.researchRefresh('second-project');
    expect(workspace.snapshot().research.map((team) => team.title).sort()).toEqual(['Remote study', 'Second remote study']);
    await workspace.shutdown();
    opened.splice(opened.indexOf(workspace), 1);
    remote.failed = true;
    const { workspace: restarted } = open(dataDir);
    const snapshot = restarted.snapshot();
    expect(snapshot.research).toHaveLength(2);
    expect(snapshot.research.every((team) => team.cached)).toBe(true);
    expect(snapshot.researchPending).toHaveLength(2);
    expect(projectAgents(snapshot.tasks, snapshot.research)).toEqual([]);
    expect(snapshot.tasks).toHaveLength(2);
  });

  it('keeps a saved team entry on restart while offline and recovers it on retry without creating agents', async () => {
    const { workspace, dataDir } = open();
    seed(workspace);
    await workspace.researchRefresh('remote-project');
    const snapshot = workspace.snapshot();
    expect(snapshot.research).toMatchObject([{ id: 'remote-project::team', title: 'Remote study' }]);
    expect(snapshot.tasks[0].researchId).toBe('remote-project::team');
    await workspace.shutdown();
    opened.splice(opened.indexOf(workspace), 1);
    expect(JSON.parse(readFileSync(join(dataDir, 'workspace.json'), 'utf8')).researchCache).toHaveLength(1);
    remote.failed = true;
    const { workspace: restarted } = open(dataDir);
    const offline = restarted.snapshot();
    expect(offline.research).toMatchObject([{ id: 'remote-project::team', cached: true, title: 'Remote study' }]);
    expect(projectAgents(offline.tasks, offline.research)).toEqual([]);
    await expect(restarted.researchRefresh('remote-project')).rejects.toThrow();
    expect(restarted.snapshot().research).toMatchObject([{ cached: true, title: 'Remote study' }]);
    expect(restarted.snapshot().researchPending?.[0].error).toBeTruthy();
    await expect(restarted.researchLoad('remote-project::team')).rejects.toThrow();
    remote.failed = false;
    await restarted.researchRefresh('remote-project');
    const recovered = restarted.snapshot();
    expect(recovered.research[0].cached).toBeUndefined();
    expect(recovered.researchPending).toEqual([]);
    expect(recovered.tasks).toHaveLength(1);
  });

  it('shows a retriable error rather than turning legacy workers into standalone agents when there is no cache', async () => {
    remote.failed = true;
    const { workspace } = open();
    seed(workspace);
    await expect(workspace.researchRefresh('remote-project')).rejects.toThrow();
    const snapshot = workspace.snapshot();
    expect(snapshot.research).toEqual([]);
    expect(snapshot.researchPending).toMatchObject([{ projectId: 'remote-project', error: expect.any(String) }]);
    expect(projectAgents(snapshot.tasks, snapshot.research)).toEqual([]);
    expect(remote.calls.every((command) => !/mkdir|rm |mv |research_create/.test(command))).toBe(true);
  });

  it('retries a failed listing on a later snapshot without flooding SSH during backoff', async () => {
    const { workspace } = open();
    seed(workspace);
    remote.failed = true;
    await expect(workspace.researchRefresh('remote-project')).rejects.toThrow();
    workspace.snapshot();
    workspace.snapshot();
    expect(remote.calls).toHaveLength(1);
    remote.failed = false;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11_000);
    try {
      await vi.waitFor(() => expect(workspace.snapshot().research[0]?.title).toBe('Remote study'));
      expect(workspace.snapshot().researchPending).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  it('does not treat invalid remote metadata as an empty or deleted team', async () => {
    const { workspace } = open();
    seed(workspace);
    await workspace.researchRefresh('remote-project');
    remote.invalid = true;
    await expect(workspace.researchRefresh('remote-project')).rejects.toThrow(/metadata/);
    expect(workspace.snapshot().research[0].title).toBe('Remote study');
    expect(workspace.snapshot().researchPending?.[0].error).toContain('metadata');
    expect(remote.calls.some((command) => command.includes('|| exit 1'))).toBe(true);
  });
});
