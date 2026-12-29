import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
});

async function setup(delegateMs = 60_000) {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-qtl-'));
  const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '', delegateMs });
  opened.push(ws);
  const repo = mkdtempSync(join(tmpdir(), 'amw-qtl-repo-'));
  writeFileSync(join(repo, 'README.md'), 'x');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const p = await ws.addProject(repo, 'shop');
  await ws.researchCreate(p.projectId, 'Tuning', 'Raise accuracy', false);
  const { researchTools } = await import('../../src/main/research-tools');
  const main = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));
  await main.research_add.run({ type: 'aspect', title: 'Data', metric: 'quality', higher_is_better: true, baseline: 70 });
  const node = () => ws.researchGet(p.projectId)!.nodes.find((n) => n.title === 'Data')!;
  const settled = async (id: string) => {
    const end = Date.now() + 5000;
    while (!['done', 'idle', 'waiting_for_user'].includes(ws.snapshot().tasks.find((t) => t.taskId === id)?.status ?? '')) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const lead = await ws.researchStartLead(p.projectId, 'Lead this research.');
  await settled(lead.taskId);
  const agent = await ws.researchStartAgent(p.projectId, node().id, { isolate: false, message: 'Look at the data.' });
  await settled(agent.taskId);
  // Its replies end by asking.
  const tasks = (ws as unknown as { store: { data: { tasks: Array<{ taskId: string; mockScript?: string }> } } }).store.data.tasks;
  tasks.find((t) => t.taskId === agent.taskId)!.mockScript = 'ask:Should I use the bigger dataset?';
  const all = () => (ws as unknown as { store: { data: { attention: Array<{ id: string; taskId: string; kind: string; state: string; delegatedTo?: string; resolution?: string }> } } }).store.data.attention;
  const question = () => all().filter((a) => a.taskId === agent.taskId && a.kind === 'question').at(-1);
  const shown = () => ws.snapshot().attention.filter((a) => a.taskId === agent.taskId && a.state === 'open' && a.kind === 'question');
  const leadHeard = () => ws.transcript(lead.taskId).filter((i) => i.role === 'user' && /\[Question|【提问/.test(i.text));
  return { ws, p, lead, agent, node, settled, question, shown, leadHeard };
}

describe('team monitor approvals', () => {
  it('lets the lead monitor progress and sends member checks to the lead, bound to that revision', async () => {
    const { ws, p, lead, agent, settled } = await setup();
    const { monitorTools } = await import('../../src/main/monitor-tools');
    const watch = (taskId: string, command: string) => monitorTools(ws, { kind: 'agent', taskId })
      .find((tool) => tool.name === 'monitor_watch')!.run({ title: 'Progress', command });
    await watch(lead.taskId, 'echo 1/10');
    expect(ws.monitorsOf(lead.taskId)[0].approved).toBe(true);
    expect(await watch(agent.taskId, 'wc -l < results.jsonl')).toContain('team lead');
    const first = ws.monitorsOf(agent.taskId)[0].teamReview!.request;
    await settled(lead.taskId);
    expect(ws.transcript(lead.taskId).some((item) => item.text.includes(first))).toBe(true);
    expect(ws.researchPendingApprovals(p.projectId)).toContainEqual(expect.objectContaining({ id: first, delegatedTo: lead.taskId }));
    await expect(ws.researchApprove(agent.taskId, first, 'allow')).rejects.toThrow();
    await watch(agent.taskId, 'echo 2/10');
    const second = ws.monitorsOf(agent.taskId)[0].teamReview!.request;
    expect(second).not.toBe(first);
    await expect(ws.researchApprove(lead.taskId, first, 'allow')).rejects.toThrow();
    await ws.researchApprove(lead.taskId, second, 'allow');
    expect(ws.monitorsOf(agent.taskId)[0].approved).toBe(true);
    await expect(ws.researchApprove(lead.taskId, second, 'allow')).rejects.toThrow();
    await watch(agent.taskId, 'wc -l output.log');
    await ws.researchApprove(lead.taskId, ws.monitorsOf(agent.taskId)[0].teamReview!.request, 'ask_user');
    expect(ws.monitorsOf(agent.taskId)[0].teamReview).toBeUndefined();
    expect(ws.monitorsOf(agent.taskId)[0].approved).toBe(false);
    await settled(lead.taskId);
  });

  it('respects explicit user routing, limits on commands, and policy changes during review', async () => {
    const { ws, p, lead, agent, settled } = await setup();
    const create = (taskId: string, command: string) => ws.monitorCreate({ taskId, command, title: 'Job', by: 'agent', caller: taskId });
    for (const command of ['wc -l < ../outside', 'tail -1 .env', 'wc -l a; echo b', 'echo $(touch x)', 'python3 script.py', 'curl example.org']) {
      expect(create(lead.taskId, command).approved).toBe(false);
      expect(create(agent.taskId, command).teamReview).toBeUndefined();
    }
    await ws.monitorAsk({ taskId: lead.taskId, text: 'Watch progress' });
    expect(create(lead.taskId, 'python3 script.py').approved).toBe(false);
    await settled(lead.taskId);
    const expired = create(agent.taskId, 'wc -l output.log').teamReview!;
    expired.expiresAt = Date.now() - 1;
    expect(ws.researchPendingApprovals(p.projectId).some((r) => r.id === expired.request)).toBe(false);
    await expect(ws.researchApprove(lead.taskId, expired.request, 'allow')).rejects.toThrow();
    const req = create(agent.taskId, 'tail -n 1 progress.log').teamReview!.request;
    const doc = ws.researchGet(p.projectId)!;
    ws.researchSave(p.projectId, { ...doc, policy: { ...doc.policy, approvals: 'user' } });
    await expect(ws.researchApprove(lead.taskId, req, 'allow')).rejects.toThrow();
    expect(create(lead.taskId, 'echo 2/3').approved).toBe(false);
    expect(create(agent.taskId, 'echo 2/3').teamReview).toBeUndefined();
    await settled(lead.taskId);
  });
});

describe('questions a research’s agents ask', () => {
  it('go to the lead, not the user; the lead’s reply answers them in the user’s place', async () => {
    const { ws, lead, agent, settled, question, shown, leadHeard } = await setup();
    await ws.send(agent.taskId, 'How is it going?', 'text');
    await settled(agent.taskId);
    expect(question()).toMatchObject({ state: 'open', delegatedTo: lead.taskId });
    expect(shown()).toEqual([]);
    expect(leadHeard()).toHaveLength(1);
    expect(leadHeard()[0].via).toBe('agent');
    // Another agent's note does not answer it; the lead's reply does.
    await ws.researchTell(undefined, agent.taskId, 'Results came in.');
    expect(question()!.state).toBe('open');
    await settled(agent.taskId);
    const q = question()!.id;
    await ws.researchTell(lead.taskId, agent.taskId, 'The dataset is ready.');
    await settled(agent.taskId);
    expect(question()!.state).toBe('open');
    await ws.researchTell(lead.taskId, agent.taskId, 'Yes, use the bigger one.', q);
    await expect(ws.researchTell(lead.taskId, agent.taskId, 'Duplicate', q)).rejects.toThrow(/No open question/);
    const answered = (ws as unknown as { store: { data: { attention: Array<{ id: string; state: string; resolution?: string }> } } }).store.data.attention.find((a) => a.id === q)!;
    expect(answered).toMatchObject({ state: 'resolved', resolution: expect.stringMatching(new RegExp(`^Answered by ${lead.alias}`)) });
  });

  it('the lead can pass one to the user', async () => {
    const { ws, lead, agent, settled, question, shown } = await setup();
    await ws.send(agent.taskId, 'How is it going?', 'text');
    await settled(agent.taskId);
    const { researchTools } = await import('../../src/main/research-tools');
    const asLead = Object.fromEntries(researchTools(ws, { kind: 'agent', taskId: lead.taskId }).map((t) => [t.name, t]));
    await expect(asLead.research_approve.run({ request: question()!.id, decision: 'allow' })).rejects.toThrow(/research_tell/);
    expect(await asLead.research_approve.run({ request: question()!.id, decision: 'ask_user' })).toMatch(/Passed to the user/);
    expect(shown()).toHaveLength(1);
  });

  it('one the lead has not dealt with in a while reaches the user', async () => {
    const { ws, lead, agent, settled, question, shown } = await setup(300);
    await ws.send(agent.taskId, 'How is it going?', 'text');
    await settled(agent.taskId);
    expect(question()!.delegatedTo).toBe(lead.taskId);
    expect(shown()).toEqual([]);
    await new Promise((r) => setTimeout(r, 600));
    expect(question()!.delegatedTo).toBeUndefined();
    expect(shown()).toHaveLength(1);
    expect(ws.transcript(agent.taskId).some((i) => i.role === 'system' && /Question passed to you: .* did not deal with it in time/.test(i.text))).toBe(true);
  });

  it('an agent the user set to come to them asks the user directly', async () => {
    const { ws, p, agent, node, settled, shown, leadHeard } = await setup();
    const doc = ws.researchGet(p.projectId)!;
    ws.researchSave(p.projectId, { ...doc, nodes: doc.nodes.map((n) => (n.id === node().id ? { ...n, asks: 'user' as const } : n)) });
    await ws.send(agent.taskId, 'How is it going?', 'text');
    await settled(agent.taskId);
    expect(shown()).toHaveLength(1);
    expect(leadHeard()).toEqual([]);
  });

  it('with the research set to the user, every agent asks the user', async () => {
    const { ws, p, agent, settled, shown, leadHeard } = await setup();
    const doc = ws.researchGet(p.projectId)!;
    ws.researchSave(p.projectId, { ...doc, policy: { ...doc.policy, approvals: 'user' } });
    await ws.send(agent.taskId, 'How is it going?', 'text');
    await settled(agent.taskId);
    expect(shown()).toHaveLength(1);
    expect(leadHeard()).toEqual([]);
  });
});
