import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { userDecides } from '../../src/main/attention';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
});

type Att = { id: string; taskId: string; kind: string; state: string; delegatedTo?: string; resolution?: string };

/** A research with a lead, an aspect with its agent, and an experiment under it with its agent, whose replies ask `ask`. */
async function setup(ask: string, opts: { aspectAgent?: boolean; delegateMs?: number; aspectDelegateMs?: number } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-tree-'));
  const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '', delegateMs: opts.delegateMs ?? 60_000, aspectDelegateMs: opts.aspectDelegateMs ?? 60_000 });
  opened.push(ws);
  const repo = mkdtempSync(join(tmpdir(), 'amw-tree-repo-'));
  writeFileSync(join(repo, 'README.md'), 'x');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const p = await ws.addProject(repo, 'shop');
  await ws.researchCreate(p.projectId, 'Tuning', 'Raise accuracy', false);
  const now = new Date().toISOString();
  const doc = ws.researchGet(p.projectId)!;
  ws.researchSave(p.projectId, {
    ...doc,
    nodes: [
      { id: 'a1', type: 'aspect', parent: null, title: 'Data', status: 'idea', createdAt: now },
      { id: 'm1', type: 'method', parent: 'a1', title: 'Dedup', status: 'idea', createdAt: now },
      { id: 'e1', type: 'experiment', parent: 'm1', title: 'v1', status: 'running', createdAt: now },
    ],
  });
  const settled = async (id: string) => {
    const end = Date.now() + 5000;
    while (!['done', 'idle', 'waiting_for_user'].includes(ws.snapshot().tasks.find((t) => t.taskId === id)?.status ?? '')) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const lead = await ws.researchStartLead(p.projectId, 'Lead this research.');
  await settled(lead.taskId);
  const aspect = opts.aspectAgent === false ? undefined : await ws.researchStartAgent(p.projectId, 'a1', { isolate: false, message: 'Run the Data aspect.' });
  if (aspect) await settled(aspect.taskId);
  const exp = await ws.researchStartAgent(p.projectId, 'e1', { isolate: false, message: 'Run v1.' });
  await settled(exp.taskId);
  const tasks = (ws as unknown as { store: { data: { tasks: Array<{ taskId: string; mockScript?: string }>; attention: Att[] } } }).store.data;
  tasks.tasks.find((t) => t.taskId === exp.taskId)!.mockScript = `ask:${ask}`;
  const question = () => tasks.attention.filter((a) => a.taskId === exp.taskId && a.kind === 'question').at(-1);
  const shown = () => ws.snapshot().attention.filter((a) => a.taskId === exp.taskId && a.state === 'open' && a.kind === 'question');
  const heard = (taskId: string) => ws.transcript(taskId).filter((i) => i.role === 'user' && /\[Question /.test(i.text));
  const { researchTools } = await import('../../src/main/research-tools');
  const as = (taskId: string) => Object.fromEntries(researchTools(ws, { kind: 'agent', taskId }).map((t) => [t.name, t]));
  const askNow = async () => {
    await ws.send(exp.taskId, 'How is it going?', 'text');
    await settled(exp.taskId);
  };
  return { dataDir, ws, p, lead, aspect, exp, question, shown, heard, as, askNow };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('questions go up a research’s tree', () => {
  it('separates the internal working language from user-facing replies for all roles', async () => {
    const { ws, p, lead, aspect, exp } = await setup('unused');
    const { roleInstructions } = await import('../../src/main/research-tools');
    const notes = { aspects: {}, memory: { text: 'Internal messages in English.', updatedAt: new Date().toISOString() } };
    for (const [role, task] of [['lead', lead], ['aspect', aspect!], ['experiment', exp]] as const) {
      const brief = roleInstructions(ws.researchGet(p.projectId)!, role, task.taskId, 'zh', notes);
      expect(brief).toContain(notes.memory.text);
      expect(brief).toContain('面向用户的回复、提问、审批说明和总结默认用中文');
      expect(brief).toContain('团队内部沟通遵循团队记忆');
    }
  });

  it('resumes a v0.26 delegated question without a deadline or a delivery queue', async () => {
    const { dataDir, ws, p, lead, aspect, exp, question, askNow } = await setup('Should I lower the threshold to 0.8?');
    await askNow();
    const id = question()!.id;
    const before = ws.transcript(exp.taskId).map(x => x.text);
    await ws.shutdown();
    opened.splice(opened.indexOf(ws), 1);
    const file = join(dataDir, 'workspace.json');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    delete saved.teamQueue;
    delete saved.teamReceipts;
    for (const item of saved.attention) delete item.delegatedUntil;
    writeFileSync(file, JSON.stringify(saved));
    const next = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '' });
    opened.push(next);
    expect((await next.researchLoad(p.projectId))?.leadTaskId).toBe(lead.taskId);
    expect(next.transcript(exp.taskId).map(x => x.text)).toEqual(before);
    const state = next as unknown as { store: { data: { attention: Att[] } } };
    const pending = state.store.data.attention.find(a => a.id === id)!;
    expect(pending).toMatchObject({ state: 'open', delegatedTo: aspect!.taskId, delegatedUntil: expect.any(Number) });
    await next.researchTell(aspect!.taskId, exp.taskId, 'Use 0.8', id);
    expect(pending.state).toBe('resolved');
  });

  it('takes over a pending offline question and its unsent reviewer prompt together', async () => {
    const { ws, aspect, exp, question } = await setup('Proceed?');
    const asker = ws.findTaskById(exp.taskId)!;
    const holder = ws.findTaskById(aspect!.taskId)!;
    const bridge = ws as unknown as {
      answerRuntime(method: string, args: object, host: string): Promise<boolean>;
      store: { data: { teamQueue: unknown[] } };
    };
    const id = crypto.randomUUID();
    const q = { id: 'host-q:' + id, taskId: asker.taskId, holder: holder.taskId, expiresAt: Date.now() + 60_000 };
    const message = { id, taskId: asker.taskId, text: 'Proceed?', question: q, notice: 'Please review ' + q.id };
    asker.host = holder.host = 'testhost';
    try {
      expect(await bridge.answerRuntime('team.delivery', message, 'testhost')).toBe(true);
      expect(await bridge.answerRuntime('team.delivery', message, 'testhost')).toBe(true);
      expect(question()).toMatchObject({ id: q.id, delegatedTo: holder.taskId });
      expect(bridge.store.data.teamQueue).toEqual([expect.objectContaining({ taskId: holder.taskId, reviewId: q.id, text: message.notice })]);
    } finally {
      asker.host = holder.host = undefined;
    }
  });

  it('applies an offline receipt once, scoped to the host and the current delegation', async () => {
    const { ws, aspect, exp, question, askNow } = await setup('Should I lower the threshold to 0.8?');
    await askNow();
    const asker = ws.findTaskById(exp.taskId)!;
    const holder = ws.findTaskById(aspect!.taskId)!;
    const a = question()! as Att & { delegatedUntil: number };
    const bridge = ws as unknown as { answerRuntime(method: string, args: object, host: string): Promise<boolean> };
    const reply = { taskId: asker.taskId, id: a.id, holder: holder.taskId, expiresAt: a.delegatedUntil };
    const receipt = { id: crypto.randomUUID(), taskId: asker.taskId, text: '', reply, settled: true };
    asker.host = holder.host = 'testhost';
    try {
      expect(await bridge.answerRuntime('team.delivery', receipt, 'another-host')).toBe(false);
      expect(a.state).toBe('open');
      expect(await bridge.answerRuntime('team.delivery', receipt, 'testhost')).toBe(true);
      expect(a.state).toBe('resolved');
      expect(await bridge.answerRuntime('team.delivery', receipt, 'testhost')).toBe(true);
    } finally {
      asker.host = holder.host = undefined;
    }
  });

  it('only the holder can answer a specific question, leaving the other one open', async () => {
    const { ws, lead, aspect, exp, question, as, askNow } = await setup('Should I lower the threshold to 0.8?');
    await askNow();
    const first = question()!;
    const second = { ...first, id: first.id + '-other', headline: 'Can we publish?' };
    (ws as unknown as { store: { data: { attention: Att[] } } }).store.data.attention.push(second);
    const reply = { to: 'e1', message: 'Use 0.8.', reply_to: first.id };
    const stale = await ws.send(lead.taskId, 'Outdated notification', 'agent', { keepAsks: true, reviewId: first.id });
    expect(stale.ok).toBe(false);
    expect(ws.transcript(lead.taskId).some(i => i.text.includes('Outdated notification'))).toBe(false);
    await expect(as(lead.taskId).research_tell.run(reply)).rejects.toThrow(/No open question/);
    await expect(as(aspect!.taskId).research_tell.run({ ...reply, to: 'lead' })).rejects.toThrow(/No open question/);
    expect(first.state).toBe('open');
    await as(aspect!.taskId).research_tell.run(reply);
    expect(first.state).toBe('resolved');
    expect(second.state).toBe('open');
    expect(ws.transcript(exp.taskId).filter(i => i.text.includes('Use 0.8.'))).toHaveLength(1);
  });

  it('an experiment’s agent asks its aspect’s agent, which answers it', async () => {
    const { ws, lead, aspect, exp, question, shown, heard, askNow } = await setup('Should I lower the threshold to 0.8?');
    await askNow();
    expect(question()).toMatchObject({ state: 'open', delegatedTo: aspect!.taskId });
    expect(heard(aspect!.taskId)).toHaveLength(1);
    expect(heard(lead.taskId)).toEqual([]);
    expect(shown()).toEqual([]);
    await ws.researchTell(aspect!.taskId, exp.taskId, 'Yes, try 0.8.', question()!.id);
    expect(question()).toMatchObject({ state: 'resolved', resolution: expect.stringMatching(new RegExp(`^Answered by ${aspect!.alias}`)) });
  });

  it('what the aspect’s agent passes on goes to the lead, and from the lead to the user', async () => {
    const { lead, aspect, question, shown, heard, as, askNow } = await setup('Should I lower the threshold to 0.8?');
    await askNow();
    expect(await as(aspect!.taskId).research_approve.run({ request: question()!.id, decision: 'ask_user' })).toMatch(new RegExp(`Passed to ${lead.alias}`));
    expect(question()!.delegatedTo).toBe(lead.taskId);
    expect(heard(lead.taskId)).toHaveLength(1);
    expect(shown()).toEqual([]);
    expect(await as(lead.taskId).research_approve.run({ request: question()!.id, decision: 'ask_user' })).toMatch(/Passed to the user/);
    expect(shown()).toHaveLength(1);
  });

  it('each hop has its time: aspect’s agent, then the lead, then the user', async () => {
    const { lead, aspect, question, shown, askNow } = await setup('Should I lower the threshold to 0.8?', { aspectDelegateMs: 200, delegateMs: 200 });
    await askNow();
    expect(question()!.delegatedTo).toBe(aspect!.taskId);
    await wait(350);
    expect(question()!.delegatedTo).toBe(lead.taskId);
    expect(shown()).toEqual([]);
    await wait(350);
    expect(question()!.delegatedTo).toBeUndefined();
    expect(shown()).toHaveLength(1);
  });

  it('what only the user can decide skips the aspect’s agent', async () => {
    const { ws, lead, aspect, exp, question, heard } = await setup('unused');
    // A question as a reply ending this way raises it (the mock's script only asks in a session's first turn).
    (ws as unknown as { addAttention(a: Record<string, unknown>): unknown }).addAttention({ taskId: exp.taskId, kind: 'question', headline: 'Can I spend $50 on new labels?', details: 'The labels cost $50. Can I spend $50 on new labels?' });
    expect(question()!.delegatedTo).toBe(lead.taskId);
    expect(heard(aspect!.taskId)).toEqual([]);
    for (let i = 0; i < 100 && !heard(lead.taskId).length; i++) await wait(20);
    expect(heard(lead.taskId)[0].text).toMatch(/the user’s to decide/);
  });

  it('set to the research lead, an experiment’s agent asks the lead, not its aspect’s agent', async () => {
    const { ws, p, lead, aspect, exp, question, shown, heard, askNow } = await setup('Should I lower the threshold to 0.8?');
    const doc = ws.researchGet(p.projectId)!;
    ws.researchSave(p.projectId, { ...doc, policy: { ...doc.policy, approvals: 'lead' } });
    await askNow();
    expect(question()).toMatchObject({ state: 'open', delegatedTo: lead.taskId });
    expect(heard(aspect!.taskId)).toEqual([]);
    expect(shown()).toEqual([]);
    await ws.researchTell(lead.taskId, exp.taskId, 'Yes, try 0.8.', question()!.id);
    expect(question()!.state).toBe('resolved');
    // One agent set back to going up the research asks its aspect's agent again.
    const d = ws.researchGet(p.projectId)!;
    ws.researchSave(p.projectId, { ...d, nodes: d.nodes.map((n) => (n.id === 'e1' ? { ...n, asks: 'tree' as const } : n)) });
    (ws as unknown as { addAttention(a: Record<string, unknown>): unknown }).addAttention({ taskId: exp.taskId, kind: 'question', headline: 'Should I try 0.75 too?', details: 'Should I try 0.75 too?' });
    expect(question()!.delegatedTo).toBe(aspect!.taskId);
  });

  it('with no agent on the aspect, the lead; a report that only looked like a question can be closed', async () => {
    const { lead, question, shown, as, askNow } = await setup('Should I lower the threshold to 0.8?', { aspectAgent: false });
    await askNow();
    expect(question()!.delegatedTo).toBe(lead.taskId);
    expect(await as(lead.taskId).research_approve.run({ request: question()!.id, decision: 'not_a_question' })).toMatch(/not a question/);
    expect(question()).toMatchObject({ state: 'resolved', resolution: expect.stringMatching(/^Not a question/) });
    expect(shown()).toEqual([]);
  });
});

describe('what only the user can decide', () => {
  it('spending, accounts and access, other people’s work', () => {
    for (const t of ['Can I spend $50 on labels?', '要不要再买 200 美元的数据？', 'Add my ssh key to authorized_keys?', '可以合并到同事的分支吗？', 'Borrow the shared GPU for a day?']) expect(userDecides(t)).toBe(true);
    for (const t of ['Should I lower the threshold to 0.8?', '先跑 E1 还是 E2？', 'Which seed should I use?']) expect(userDecides(t)).toBe(false);
  });
});
