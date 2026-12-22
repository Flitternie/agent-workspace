import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { researchTools } from '../../src/main/research-tools';
import { Workspace } from '../../src/main/workspace';
import { activeResearchTaskIds, layoutGraph, mergeResearch, normalizeResearch } from '../../src/shared/research';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
});

async function until(cond: () => boolean, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

function gitRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'amw-clean-repo-'));
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo });
  return repo;
}

describe('long-running team member cleanup, retire, archiving & resurrection fix', () => {
  it('Workspace.remove() unlinks taskId & session on the research node so researchSessions() never resurrects it', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-clean-data-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, noMonitors: true });
    opened.push(ws);
    const p = await ws.addProject(gitRepo(), 'lab');
    await ws.researchCreate(p.projectId, 'Long Study', 'Improve score', false);
    const main = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));
    await main.research_add.run({ type: 'aspect', title: 'Data', metric: 'score', higher_is_better: true, baseline: 70 });
    const aspectId = ws.researchGet(p.projectId)!.nodes[0].id;
    const agent = await ws.researchStartAgent(p.projectId, aspectId, { isolate: false, message: 'Start data work.' });
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === agent.taskId)!.status));
    await ws.researchSessions(p.projectId);
    expect(ws.researchGet(p.projectId)!.nodes[0].session).toBeTruthy();

    // Remove the task via Workspace.remove()
    await ws.remove(agent.taskId);
    const afterRemove = ws.researchGet(p.projectId)!.nodes[0];
    expect(afterRemove.taskId).toBeUndefined();
    expect(afterRemove.session).toBeUndefined();
    expect(afterRemove.retiredAt).toBeTruthy();

    // Calling researchSessions() again MUST NOT resurrect a disconnected task!
    await ws.researchSessions(p.projectId);
    expect(ws.snapshot().tasks.find((t) => t.taskId === agent.taskId)).toBeUndefined();
    expect(ws.snapshot().tasks).toHaveLength(0);
    expect(ws.researchGet(p.projectId)!.nodes[0].taskId).toBeUndefined();
  });

  it('scans cleanup candidates (clean vs dirty worktree vs idle aspect), retires while keeping results, and guards dirty worktrees', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-clean-retire-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, noMonitors: true });
    opened.push(ws);
    const p = await ws.addProject(gitRepo(), 'lab');
    await ws.researchCreate(p.projectId, 'Long Study', 'Improve score', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead.');
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === lead.taskId)!.status));
    const main = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));
    await main.research_add.run({ type: 'aspect', title: 'Arch', metric: 'loss', higher_is_better: false, baseline: 3.5 });
    const aspectId = ws.researchGet(p.projectId)!.nodes[0].id;
    const aspectAgent = await ws.researchStartAgent(p.projectId, aspectId, { isolate: false, message: 'Own Arch.' });
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === aspectAgent.taskId)!.status));
    await main.research_add.run({ type: 'method', parent_id: aspectId, title: 'Activation' });
    const methodId = ws.researchGet(p.projectId)!.nodes.find((n) => n.type === 'method')!.id;

    // Start two experiment variants in isolated worktrees
    await main.research_try.run({
      method_id: methodId,
      variants: [{ title: 'SwiGLU' }, { title: 'GeGLU' }],
    });
    const exps = ws.researchGet(p.projectId)!.nodes.filter((n) => n.type === 'experiment');
    expect(exps).toHaveLength(2);
    const [eClean, eDirty] = exps;
    await until(() => exps.every((e) => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === e.taskId)!.status)));

    // Record results & findings on both
    await main.research_record.run({ experiment_id: eClean.id, value: 3.31, takeaway: 'SwiGLU clearly wins', finding: 'Converges 15% faster' });
    await main.research_record.run({ experiment_id: eDirty.id, value: 3.45, takeaway: 'GeGLU slightly better', finding: 'Small gain' });
    // Wait for reportUp notification to finish settling on the aspect agent.
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === aspectAgent.taskId)!.status));

    const cleanTask = ws.snapshot().tasks.find((t) => t.taskId === eClean.taskId)!;
    const dirtyTask = ws.snapshot().tasks.find((t) => t.taskId === eDirty.taskId)!;
    expect(cleanTask.worktree?.path).toBeTruthy();
    expect(dirtyTask.worktree?.path).toBeTruthy();

    // Make eDirty's worktree dirty with an uncommitted file
    writeFileSync(join(dirtyTask.worktree!.path, 'unsaved-experiment.py'), 'print("unsaved")\n');

    const candidates = await ws.researchCleanupCandidates(p.projectId);
    // Lead is never listed as a cleanup candidate
    expect(candidates.some((c) => c.taskId === lead.taskId)).toBe(false);
    expect(candidates.find((c) => c.nodeId === eClean.id)).toMatchObject({ category: 'clean_experiment', uncommitted: 0, unmerged: 0, hasWorktree: true });
    expect(candidates.find((c) => c.nodeId === eDirty.id)).toMatchObject({ category: 'dirty_experiment', uncommitted: 1, hasWorktree: true });
    expect(candidates.find((c) => c.nodeId === aspectId)).toMatchObject({ category: 'idle_aspect' });

    // 0) Lead inspects members via research_members MCP tool (sees clean vs dirty vs idle_aspect)
    const asLead = Object.fromEntries(researchTools(ws, { kind: 'agent', taskId: lead.taskId }).map((t) => [t.name, t]));
    const memberReport = await asLead.research_members.run({});
    expect(memberReport).toContain('1 clean_experiment');
    expect(memberReport).toContain('1 dirty_experiment');
    expect(memberReport).toContain('1 idle_aspect');
    expect(memberReport).toContain('1 uncommitted');
    const cleanOnly = await asLead.research_members.run({ category: 'clean_experiment' });
    expect(cleanOnly).toContain(eClean.id);
    expect(cleanOnly).not.toContain(eDirty.id);

    // 1) Retire clean experiment via lead's research_retire tool (with archive: true)
    const toolRes = await asLead.research_retire.run({ node_ids: [eClean.id], archive: true });
    expect(toolRes).toContain('Retired 1');
    expect(toolRes).toContain('worktree removed');
    expect(toolRes).toContain('Archived 1 node');

    // Clean worktree is deleted on disk, task is gone, BUT node results, findings & takeaway stay intact!
    expect(existsSync(cleanTask.worktree!.path)).toBe(false);
    expect(ws.snapshot().tasks.find((t) => t.taskId === cleanTask.taskId)).toBeUndefined();
    const keptClean = ws.researchGet(p.projectId)!.nodes.find((n) => n.id === eClean.id)!;
    expect(keptClean.taskId).toBeUndefined();
    expect(keptClean.session).toBeUndefined();
    expect(keptClean.retiredAt).toBeTruthy();
    expect(keptClean.archived).toBe(true);
    expect(keptClean.value).toBe(3.31);
    expect(keptClean.takeaway).toBe('SwiGLU clearly wins');
    expect(keptClean.findings?.[0].text).toBe('Converges 15% faster');

    // 2) Retire dirty experiment WITHOUT forceWorktree: worktree is KEPT on disk!
    const dirtyRes = await ws.researchRetire(p.projectId, { nodeIds: [eDirty.id], forceWorktree: false });
    expect(dirtyRes.retired).toHaveLength(1);
    expect(dirtyRes.retired[0].worktreeRemoved).toBe(false);
    expect(dirtyRes.retired[0].worktreeKept).toContain('1 uncommitted');
    expect(existsSync(dirtyTask.worktree!.path)).toBe(true);
    expect(ws.snapshot().tasks.find((t) => t.taskId === dirtyTask.taskId)).toBeUndefined();

    // 3) Lead can also retire an idle aspect via research_retire (and method without include_subtree errors cleanly)
    await expect(asLead.research_retire.run({ node_ids: [methodId] })).rejects.toThrow(/include_subtree/);
    const aspectRetireRes = await asLead.research_retire.run({ node_ids: [aspectId], archive: true });
    expect(aspectRetireRes).toContain('Retired 1');
    expect(aspectRetireRes).toContain('Archived 1 node');
    expect(ws.snapshot().tasks.find((t) => t.taskId === aspectAgent.taskId)).toBeUndefined();
    expect(ws.researchGet(p.projectId)!.nodes.find((n) => n.id === aspectId)?.retiredAt).toBeTruthy();
  });

  it('lets the lead reorganize the tree (move methods/experiments) and retire an entire finished subtree', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-clean-reorg-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, noMonitors: true });
    opened.push(ws);
    const p = await ws.addProject(gitRepo(), 'lab');
    await ws.researchCreate(p.projectId, 'Reorg Study', 'Goal', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead.');
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === lead.taskId)!.status));
    const asLead = Object.fromEntries(researchTools(ws, { kind: 'agent', taskId: lead.taskId }).map((t) => [t.name, t]));

    await asLead.research_add.run({ type: 'aspect', title: 'Old Aspect' });
    await asLead.research_add.run({ type: 'aspect', title: 'Unified Aspect' });
    const [oldAsp, newAsp] = ws.researchGet(p.projectId)!.nodes;
    await asLead.research_add.run({ type: 'method', parent_id: oldAsp.id, title: 'Keeper Method' });
    await asLead.research_add.run({ type: 'method', parent_id: oldAsp.id, title: 'Obsolete Method' });
    const methods = ws.researchGet(p.projectId)!.nodes.filter((n) => n.type === 'method');
    const keeperMethod = methods.find((m) => m.title === 'Keeper Method')!;
    const obsoleteMethod = methods.find((m) => m.title === 'Obsolete Method')!;

    await asLead.research_try.run({ method_id: obsoleteMethod.id, variants: [{ title: 'Old Run 1' }, { title: 'Old Run 2' }] });
    const exps = ws.researchGet(p.projectId)!.nodes.filter((n) => n.type === 'experiment');
    await until(() => exps.every((e) => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === e.taskId)!.status)));
    await asLead.research_record.run({ experiment_id: exps[0].id, works: true, takeaway: 'Worth keeping under Keeper' });
    await asLead.research_record.run({ experiment_id: exps[1].id, works: false, takeaway: 'Dead end' });

    // Move Keeper Method under Unified Aspect, and move the winning experiment under Keeper Method
    await asLead.research_update.run({ node_id: keeperMethod.id, parent: newAsp.id });
    await asLead.research_update.run({ node_id: exps[0].id, parent: keeperMethod.id });
    const afterMove = ws.researchGet(p.projectId)!;
    expect(afterMove.nodes.find((n) => n.id === keeperMethod.id)!.parent).toBe(newAsp.id);
    expect(afterMove.nodes.find((n) => n.id === exps[0].id)!.parent).toBe(keeperMethod.id);

    // Invalid hierarchy moves are rejected cleanly
    await expect(asLead.research_update.run({ node_id: oldAsp.id, parent: newAsp.id })).rejects.toThrow(/root/);
    await expect(asLead.research_update.run({ node_id: keeperMethod.id, parent: obsoleteMethod.id })).rejects.toThrow(/an aspect/);
    await expect(asLead.research_update.run({ node_id: exps[0].id, parent: newAsp.id })).rejects.toThrow(/a method/);

    // Retire & archive the obsolete aspect subtree in one call
    const subRes = await asLead.research_retire.run({ node_ids: [oldAsp.id], include_subtree: true, archive: true });
    expect(subRes).toContain('Retired 1');
    expect(ws.snapshot().tasks.find((t) => t.taskId === exps[1].taskId)).toBeUndefined();
    const afterRetire = ws.researchGet(p.projectId)!;
    expect(afterRetire.nodes.find((n) => n.id === oldAsp.id)!.archived).toBe(true);
    expect(afterRetire.nodes.find((n) => n.id === exps[1].id)!.retiredAt).toBeTruthy();
    expect(afterRetire.nodes.find((n) => n.id === exps[1].id)!.takeaway).toBe('Dead end');
    // Moved winning experiment is still active under Unified Aspect
    expect(afterRetire.nodes.find((n) => n.id === exps[0].id)!.archived).toBeUndefined();
    expect(ws.snapshot().tasks.find((t) => t.taskId === exps[0].taskId)).toBeTruthy();
  });

  it('archives/unarchives nodes, hides archived subtrees from layoutGraph & health checks, and preserves archived/retiredAt across normalize & merge', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-clean-arch-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, noMonitors: true });
    opened.push(ws);
    const p = await ws.addProject(gitRepo(), 'lab');
    await ws.researchCreate(p.projectId, 'Archive Test', 'Goal', false);
    const main = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));
    await main.research_add.run({ type: 'aspect', title: 'Old Direction' });
    await main.research_add.run({ type: 'aspect', title: 'Active Direction' });
    const oldAsp = ws.researchGet(p.projectId)!.nodes.find((n) => n.title === 'Old Direction')!;
    const activeAsp = ws.researchGet(p.projectId)!.nodes.find((n) => n.title === 'Active Direction')!;
    await main.research_add.run({ type: 'method', parent_id: oldAsp.id, title: 'Old Method' });
    const oldAgent = await ws.researchStartAgent(p.projectId, oldAsp.id, { isolate: false, message: 'hi' });
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === oldAgent.taskId)!.status));

    // Archive Old Direction via research_update
    await main.research_update.run({ node_id: oldAsp.id, archived: true });
    const doc = ws.researchGet(p.projectId)!;
    expect(doc.nodes.find((n) => n.id === oldAsp.id)!.archived).toBe(true);

    // layoutGraph with hideArchived: true hides Old Direction and its child Old Method
    const hidden = layoutGraph(doc, 'experiment', new Set(), { active: new Set(), hideArchived: true });
    expect(hidden.items.some((i) => i.id === oldAsp.id)).toBe(false);
    expect(hidden.items.some((i) => i.id === activeAsp.id)).toBe(true);

    // layoutGraph with hideArchived: false shows both
    const shown = layoutGraph(doc, 'experiment', new Set(), { active: new Set(), hideArchived: false });
    expect(shown.items.some((i) => i.id === oldAsp.id)).toBe(true);

    // activeResearchTaskIds excludes tasks under archived nodes from health checks
    expect(activeResearchTaskIds(doc)).not.toContain(oldAgent.taskId);

    // normalizeResearch & mergeResearch preserve archived & retiredAt
    const norm = normalizeResearch(JSON.parse(JSON.stringify(doc)))!;
    expect(norm.nodes.find((n) => n.id === oldAsp.id)!.archived).toBe(true);
    const merged = mergeResearch(norm, norm, norm);
    expect(merged.nodes.find((n) => n.id === oldAsp.id)!.archived).toBe(true);

    // Unarchive brings it back
    await main.research_update.run({ node_id: oldAsp.id, archived: false });
    expect(ws.researchGet(p.projectId)!.nodes.find((n) => n.id === oldAsp.id)!.archived).toBeUndefined();
    expect(activeResearchTaskIds(ws.researchGet(p.projectId)!)).toContain(oldAgent.taskId);
  });

  it('retires zombie running nodes (failed/stopped without recording) and stops stuck abandoned branches when stop_running is set', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-clean-zombie-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, noMonitors: true });
    opened.push(ws);
    const p = await ws.addProject(gitRepo(), 'lab');
    await ws.researchCreate(p.projectId, 'Abandoned Study', 'Goal', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead.');
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === lead.taskId)!.status));
    const asLead = Object.fromEntries(researchTools(ws, { kind: 'agent', taskId: lead.taskId }).map((t) => [t.name, t]));

    await asLead.research_add.run({ type: 'aspect', title: 'Abandoned Branch' });
    const asp = ws.researchGet(p.projectId)!.nodes[0];
    await asLead.research_add.run({ type: 'method', parent_id: asp.id, title: 'Dead End' });
    const meth = ws.researchGet(p.projectId)!.nodes.find((n) => n.type === 'method')!;
    await asLead.research_try.run({ method_id: meth.id, variants: [{ title: 'Zombie Run' }, { title: 'Stuck Run' }] });
    const [eZombie, eStuck] = ws.researchGet(p.projectId)!.nodes.filter((n) => n.type === 'experiment');
    await until(() =>
      [eZombie, eStuck].every((e) => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === e.taskId)!.status)),
    );

    // Simulate a crashed zombie experiment (node still says `running`, task already `failed`)
    // and a stuck abandoned experiment (`waiting_for_user` with dirty worktree).
    const store = (ws as unknown as { store: { data: { tasks: Array<{ taskId: string; status: string }>; attention: Array<Record<string, unknown>> } } }).store;
    store.data.tasks.find((t) => t.taskId === eZombie.taskId)!.status = 'failed';
    store.data.tasks.find((t) => t.taskId === eStuck.taskId)!.status = 'waiting_for_user';
    store.data.attention.push({
      id: 'att-stuck',
      taskId: eStuck.taskId,
      kind: 'approval',
      state: 'open',
      headline: 'Stuck permission',
      createdAt: new Date().toISOString(),
    });
    const stuckTask = ws.snapshot().tasks.find((t) => t.taskId === eStuck.taskId)!;
    writeFileSync(join(stuckTask.worktree!.path, 'draft.py'), '# draft\n');

    // research_members exposes parent aspect + node result status + task status
    const report = await asLead.research_members.run({});
    expect(report).toContain('aspect "Abandoned Branch"');
    expect(report).toContain('result:running');
    expect(report).toContain('task:failed');

    // 1) Zombie node retires cleanly even though node.status was still 'running', and clears ghost running status to 'error'
    const zRes = await asLead.research_retire.run({ node_ids: [eZombie.id], archive: true });
    expect(zRes).toContain('Retired 1');
    const afterZ = ws.researchGet(p.projectId)!.nodes.find((n) => n.id === eZombie.id)!;
    expect(afterZ.status).toBe('error');
    expect(afterZ.retiredAt).toBeTruthy();
    expect(afterZ.archived).toBe(true);

    // 2) Default retire skips the stuck waiting_for_user branch and does not archive the parent
    const skipRes = await asLead.research_retire.run({ node_ids: [asp.id], include_subtree: true, archive: true });
    expect(skipRes).toContain('Skipped 1');
    expect(ws.researchGet(p.projectId)!.nodes.find((n) => n.id === asp.id)!.archived).toBeUndefined();

    // 3) Explicit stop_running: true stops & retires the stuck abandoned branch, clears its open attention, archives the branch,
    //    AND still preserves the dirty worktree on disk!
    const stopRes = await asLead.research_retire.run({ node_ids: [asp.id], include_subtree: true, archive: true, stop_running: true });
    expect(stopRes).toContain('Retired 1');
    expect(stopRes).toContain('worktree kept: 1 uncommitted');
    expect(ws.snapshot().tasks.find((t) => t.taskId === eStuck.taskId)).toBeUndefined();
    expect(ws.snapshot().attention.some((a) => a.id === 'att-stuck')).toBe(false);
    expect(existsSync(stuckTask.worktree!.path)).toBe(true);
    const afterStop = ws.researchGet(p.projectId)!;
    expect(afterStop.nodes.find((n) => n.id === asp.id)!.archived).toBe(true);
    expect(afterStop.nodes.find((n) => n.id === eStuck.id)!.status).toBe('unclear');
  });
});
