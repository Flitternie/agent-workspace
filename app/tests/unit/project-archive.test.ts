import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { archivedProjectIds, needsYou, overviewCandidates, teams } from '../../src/shared/agent-order';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const repo = (name: string) => {
  const d = join(tmp('amw-parch-'), name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'README.md'), `# ${name}\n`);
  execFileSync('git', ['init', '-q'], { cwd: d });
  return d;
};

const workspaces: Workspace[] = [];
afterEach(async () => {
  while (workspaces.length) await workspaces.pop()!.shutdown().catch(() => {});
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('project-level archiving', () => {
  it('folds an archived project out of active teams, overview candidates, and needs-you while preserving per-agent setAside', async () => {
    const dataDir = tmp('amw-parch-data-');
    const ws = new Workspace({ dataDir, demo: true, adapters: { mock: new MockAdapter(dataDir, 10) } });
    workspaces.push(ws);

    const p1 = await ws.addProject(repo('shop'), 'shop');
    const p2 = await ws.addProject(repo('billing'), 'billing');
    const a1 = await ws.createTask({ projectId: p1.projectId, provider: 'mock', title: 'Checkout', isolate: false });
    const a2 = await ws.createTask({ projectId: p1.projectId, provider: 'mock', title: 'Old task', isolate: false });
    const b1 = await ws.createTask({ projectId: p2.projectId, provider: 'mock', title: 'Invoices', isolate: false });
    ws.setAside(a2.taskId, true);

    // Archive the entire `shop` project.
    ws.archiveProject(p1.projectId, true);
    const snap1 = ws.snapshot();
    const archIds = archivedProjectIds(snap1.projects);
    expect(archIds.has(p1.projectId)).toBe(true);
    expect(archIds.has(p2.projectId)).toBe(false);

    const list1 = teams(snap1.tasks, snap1.projects, [], Date.now());
    const shopTeam1 = list1.find((t) => t.project.projectId === p1.projectId)!;
    const billingTeam1 = list1.find((t) => t.project.projectId === p2.projectId)!;
    expect(shopTeam1.active).toBe(false);
    expect(shopTeam1.members).toEqual([]);
    expect(shopTeam1.archived.map((t) => t.taskId).sort()).toEqual([a1.taskId, a2.taskId].sort());
    expect(billingTeam1.active).toBe(true);

    // Overview candidates and Needs-you exclude agents in archived projects.
    expect(overviewCandidates(snap1.tasks, [], Date.now(), archIds).map((t) => t.taskId)).toEqual([b1.taskId]);
    const fakeAsk = [{ id: 'att-1', taskId: a1.taskId, kind: 'question' as const, state: 'open' as const, headline: 'Need input', details: '', createdAt: new Date().toISOString() }];
    expect(needsYou(snap1.tasks, fakeAsk, archIds)).toEqual([]);

    // Unarchiving the project brings back active agents while keeping individually setAside agents archived.
    ws.archiveProject(p1.projectId, false);
    const snap2 = ws.snapshot();
    const shopTeam2 = teams(snap2.tasks, snap2.projects, [], Date.now()).find((t) => t.project.projectId === p1.projectId)!;
    expect(shopTeam2.active).toBe(true);
    expect(shopTeam2.members.map((t) => t.taskId)).toEqual([a1.taskId]);
    expect(shopTeam2.archived.map((t) => t.taskId)).toEqual([a2.taskId]);

    // Messaging an agent inside an archived project automatically unarchives the project.
    ws.archiveProject(p1.projectId, true);
    expect(ws.snapshot().projects.find((p) => p.projectId === p1.projectId)?.archived).toBe(true);
    await ws.send(a1.taskId, 'Back to work', 'text');
    expect(ws.snapshot().projects.find((p) => p.projectId === p1.projectId)?.archived).toBeUndefined();

    // Creating a new agent in an archived project also unarchives the project.
    ws.archiveProject(p1.projectId, true);
    await ws.createTask({ projectId: p1.projectId, provider: 'mock', title: 'Fresh work', isolate: false });
    expect(ws.snapshot().projects.find((p) => p.projectId === p1.projectId)?.archived).toBeUndefined();
  });
});
