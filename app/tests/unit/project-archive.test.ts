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

  it('preserves each agent’s pre-archive active/idle/setAside state even after staying archived for days', async () => {
    const dataDir = tmp('amw-parch-freeze-');
    const ws = new Workspace({ dataDir, demo: true, adapters: { mock: new MockAdapter(dataDir, 10) } });
    workspaces.push(ws);

    const p = await ws.addProject(repo('legacy'), 'legacy');
    const activeBefore = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'Active before', isolate: false });
    const idleBefore = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'Idle before', isolate: false });
    const asideBefore = await ws.createTask({ projectId: p.projectId, provider: 'mock', title: 'Aside before', isolate: false });
    ws.setAside(asideBefore.taskId, true);

    // Archive the project, then backdate timestamps to simulate 5 days spent archived:
    // - archivedAt = 5 days ago
    // - activeBefore was active 10 min before archivedAt (should stay active on unarchive!)
    // - idleBefore was already 5 days idle before archivedAt (10 days ago total; should stay idle on unarchive!)
    ws.archiveProject(p.projectId, true);
    const DAY = 24 * 3600_000;
    const nowMs = Date.now();
    const archivedAtMs = nowMs - 5 * DAY;
    const storeData = (ws as unknown as { store: { data: { projects: Array<{ projectId: string; archivedAt?: string }>; tasks: Array<{ taskId: string; updatedAt: string; lastUserActivityAt?: string; createdAt: string }> } } }).store.data;
    storeData.projects.find((x) => x.projectId === p.projectId)!.archivedAt = new Date(archivedAtMs).toISOString();
    const tActive = storeData.tasks.find((x) => x.taskId === activeBefore.taskId)!;
    tActive.createdAt = tActive.updatedAt = tActive.lastUserActivityAt = new Date(archivedAtMs - 10 * 60_000).toISOString();
    const tIdle = storeData.tasks.find((x) => x.taskId === idleBefore.taskId)!;
    tIdle.createdAt = tIdle.updatedAt = tIdle.lastUserActivityAt = new Date(archivedAtMs - 5 * DAY).toISOString();

    ws.archiveProject(p.projectId, false);
    const snap = ws.snapshot();
    const team = teams(snap.tasks, snap.projects, [], Date.now()).find((x) => x.project.projectId === p.projectId)!;
    expect(team.active).toBe(true);
    expect(team.members.map((t) => t.taskId)).toEqual([activeBefore.taskId]);
    expect(team.idle.map((t) => t.taskId)).toEqual([idleBefore.taskId]);
    expect(team.archived.map((t) => t.taskId)).toEqual([asideBefore.taskId]);
  });
});
