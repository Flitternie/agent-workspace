import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';
import { needsYou, overviewCandidates, teams } from '../../src/shared/agent-order';

const opened: Workspace[] = [];
const open = (dataDir: string) => {
  const ws = new Workspace({ dataDir, adapters: {} }); opened.push(ws); return ws;
};
afterEach(async () => { for (const ws of opened.splice(0)) await ws.shutdown(); });
async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'amw-conversation-lifecycle-'));
  const folder = join(home, 'project'); mkdirSync(folder);
  writeFileSync(join(folder, 'paper.tex'), 'Original paper\n');
  const ws = open(join(home, 'state'));
  const project = await ws.addProject(folder, 'Research', undefined);
  const task = await ws.importSession({ projectId: project.projectId, provider: 'codex', nativeSessionId: 'original-native-session', cwd: folder, title: 'Research conversation' });
  ws.store.setTranscript(task.taskId, [{ id: 'original', taskId: task.taskId, role: 'user', text: 'Unmodified native history', createdAt: task.createdAt }]);
  ws.store.flush();
  return { home, folder, ws, project, task };
}
it('archives durably without changing project alignment, sessions, raw history or files; viewing and renaming do not restore it', async () => {
  const { home, folder, ws, project, task } = await setup();
  const file = join(home, 'state', 'transcripts', task.taskId + '.json');
  const bytes = readFileSync(file), sessions = structuredClone(ws.store.data.sessions);
  ws.archiveConversation(task.taskId, true);
  const archivedAt = task.archivedAt; expect(archivedAt).toBeTruthy();
  ws.markViewed(task.taskId); ws.rename(task.taskId, 'Still archived'); ws.setAside(task.taskId, false);
  expect(task.archivedAt).toBe(archivedAt);
  await ws.shutdown();
  const restored = open(join(home, 'state'));
  expect(restored.snapshot().tasks[0]).toMatchObject({ taskId: task.taskId, projectId: project.projectId, archivedAt, name: 'Still archived' });
  expect(restored.store.data.sessions).toEqual(sessions);
  expect(readFileSync(file)).toEqual(bytes); expect(readFileSync(join(folder, 'paper.tex'), 'utf8')).toBe('Original paper\n');
  restored.store.data.tasks[0].setAside = true;
  restored.store.data.tasks[0].createdAt = restored.store.data.tasks[0].updatedAt = '2020-01-01T00:00:00.000Z';
  restored.archiveConversation(task.taskId, false);
  expect(restored.snapshot().tasks[0].archivedAt).toBeUndefined();
  expect(restored.snapshot().tasks[0].setAside).toBeUndefined();
  expect(teams(restored.snapshot().tasks, [project], [], Date.now())[0]).toMatchObject({ active: true, project: { projectId: project.projectId } });
});
it('keeps manually archived conversations out of project rows, Overview and untargeted routing, but in Needs you while they ask', async () => {
  const { ws, project, task } = await setup(); task.status = 'waiting_for_user';
  const attention = { id: 'question', taskId: task.taskId, kind: 'question' as const, state: 'open' as const, headline: 'Question', details: '', createdAt: task.createdAt };
  ws.store.data.attention.push(attention);
  ws.archiveConversation(task.taskId, true);
  // A question or permission request it is waiting on still reaches the user.
  expect(needsYou([task], [attention])).toEqual([task]);
  expect(needsYou([task], [{ ...attention, kind: 'completion' }])).toEqual([]);
  expect(teams([task], [project], [attention], Date.now())).toEqual([]);
  expect(overviewCandidates([task], [attention], Date.now())).toEqual([]);
  expect(ws.routeContext('A new topic', null).tasks).toEqual([]);
  expect(ws.routeContext('Continue this topic', task.taskId).tasks).toHaveLength(1);
  expect(ws.store.data.attention[0]).toEqual(attention);
});
it('deletes only the selected conversation while retaining even a clean worktree and native session history', async () => {
  const { home, folder, ws, project, task } = await setup();
  execFileSync('git', ['init', '-q', folder]);
  execFileSync('git', ['-C', folder, 'add', 'paper.tex']);
  execFileSync('git', ['-C', folder, '-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'Initial paper']);
  const worktree = join(home, 'clean-worktree');
  execFileSync('git', ['-C', folder, 'worktree', 'add', '-q', '-b', 'analysis', worktree]);
  task.worktree = { path: worktree, branch: 'analysis', parentRepo: folder, baseRef: execFileSync('git', ['-C', folder, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() };
  const other = await ws.importSession({ projectId: project.projectId, provider: 'claude', nativeSessionId: 'other-native', cwd: folder, title: 'Other conversation' });
  const sessions = structuredClone(ws.store.data.sessions);
  const raw = JSON.stringify(ws.store.transcript(task.taskId));
  await ws.deleteConversation(task.taskId);
  expect(ws.snapshot().tasks.map(t => t.taskId)).toEqual([other.taskId]);
  expect(readFileSync(join(worktree, 'paper.tex'), 'utf8')).toBe('Original paper\n');
  expect(readFileSync(join(folder, 'paper.tex'), 'utf8')).toBe('Original paper\n');
  expect(ws.store.data.sessions).toEqual(sessions); expect(JSON.stringify(ws.store.transcript(task.taskId))).toBe(raw);
  await ws.shutdown();
  const next = open(join(home, 'state'));
  expect(next.snapshot().tasks.map(t => t.taskId)).toEqual([other.taskId]);
  const reimport = await next.importSession({ projectId: project.projectId, provider: 'codex', nativeSessionId: 'original-native-session', cwd: worktree, title: 'Explicit reimport' });
  expect(reimport.taskId).not.toBe(task.taskId);
});
it('protects the main agent from conversation archive and delete operations', async () => {
  const { ws, task } = await setup(); ws.store.data.mainAgent = { ...task, taskId: 't-main-test' };
  expect(() => ws.archiveConversation('t-main-test', true)).toThrow('main agent');
  await expect(ws.deleteConversation('t-main-test')).rejects.toThrow('main agent');
});

async function until(pred: () => boolean, ms = 5000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 20));
  }
}
async function mockSetup() {
  const home = mkdtempSync(join(tmpdir(), 'amw-conversation-lifecycle-'));
  const folder = join(home, 'project');
  mkdirSync(folder);
  execFileSync('git', ['init', '-q', folder]);
  const ws = new Workspace({ dataDir: join(home, 'state'), adapters: { mock: new MockAdapter(join(home, 'mock-sessions'), 5) } });
  opened.push(ws);
  const project = await ws.addProject(folder, 'shop', undefined);
  return { ws, project };
}
it('refuses to archive or delete a research agent; taken out of the research, it can be', async () => {
  const { ws, project } = await mockSetup();
  const a = await ws.createTask({ projectId: project.projectId, provider: 'mock', title: 'Tune the cache', isolate: false, mockScript: 'work', instruction: 'go' });
  const { researchId } = await ws.researchFromTasks(project.projectId, [a.taskId]);
  const lead = ws.researchGet(researchId)!.leadTaskId!;
  // Attached as an aspect's agent (as research_attach does).
  const attached = ws.researchGet(researchId)!;
  ws.researchSave(researchId, { ...attached, nodes: [...attached.nodes, { id: 'cache', type: 'aspect', parent: null, title: 'Cache', status: 'idea', taskId: a.taskId, createdAt: attached.createdAt }], updatedAt: new Date().toISOString() });
  for (const id of [a.taskId, lead]) {
    expect(() => ws.archiveConversation(id, true)).toThrow(/research/);
    await expect(ws.deleteConversation(id)).rejects.toThrow(/research/);
  }
  expect(ws.snapshot().tasks.find((t) => t.taskId === a.taskId)?.archivedAt).toBeUndefined();
  const doc = ws.researchGet(researchId)!;
  ws.researchSave(researchId, { ...doc, nodes: doc.nodes.map((n) => (n.taskId === a.taskId ? { ...n, taskId: undefined } : n)), updatedAt: new Date().toISOString() });
  ws.archiveConversation(a.taskId, true);
  expect(ws.snapshot().tasks.find((t) => t.taskId === a.taskId)?.archivedAt).toBeTruthy();
});
it('a research message between agents leaves an archived conversation archived; the user messaging it restores it', async () => {
  const { ws, project } = await mockSetup();
  const a = await ws.createTask({ projectId: project.projectId, provider: 'mock', title: 'Orders', isolate: false });
  const task = () => ws.snapshot().tasks.find((t) => t.taskId === a.taskId)!;
  ws.archiveConversation(a.taskId, true);
  await ws.send(a.taskId, '[From Lead] a note', 'text', { keepAsks: true });
  await until(() => task().status !== 'running' && task().status !== 'starting');
  expect(task().archivedAt).toBeTruthy();
  await ws.send(a.taskId, 'carry on', 'text');
  expect(task().archivedAt).toBeUndefined();
});
