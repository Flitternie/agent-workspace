import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { researchTools, leadBrief } from '../../src/main/research-tools';
import { Workspace } from '../../src/main/workspace';
import { approvalDeltaForAgent, approvalSummaryForLead, isApprovalTurn, isDelegatedApprovalPrompt, parseApprovalsJsonl, parseSideApprovalJson, partitionApprovalTurns } from '../../src/shared/research';
import type { ProviderSession } from '../../src/main/providers/types';
import type { AttentionItem } from '../../src/shared/types';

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
  const repo = mkdtempSync(join(tmpdir(), 'amw-ap-repo-'));
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo });
  return repo;
}

describe('approval log & side-channel JSON parsing helpers', () => {
  it('parses strict JSON, fenced JSON, and trailing-prose JSON while rejecting non-JSON', () => {
    expect(parseSideApprovalJson('{"decision":"allow","reason":"Safe test run"}')).toEqual({
      decision: 'allow',
      reason: 'Safe test run',
    });
    expect(parseSideApprovalJson('```json\n{"decision":"deny","reason":"Modifies prod"}\n```')).toEqual({
      decision: 'deny',
      reason: 'Modifies prod',
    });
    expect(parseSideApprovalJson('Sure, here is my review:\n{"decision":"ask_user","reason":"Spends GPU budget"}')).toEqual({
      decision: 'ask_user',
      reason: 'Spends GPU budget',
    });
    expect(parseSideApprovalJson('Side answer to "question"')).toBeNull();
    expect(parseSideApprovalJson('{"decision":"maybe"}')).toBeNull();
  });

  it('parses approvals JSONL safely and builds compact lead summary', () => {
    const raw = [
      JSON.stringify({
        id: 'ap-1',
        at: '2026-01-01T00:00:00.000Z',
        taskId: 't1',
        alias: 'Maple',
        nodeId: 'e1',
        nodeTitle: 'SwiGLU',
        decidedBy: 'Cedar',
        sideChannel: true,
        kind: 'approval',
        headline: 'Run python train.py',
        decision: 'allow',
        reason: 'Within experiment scope',
      }),
      'corrupt line {{{',
      JSON.stringify({
        id: 'ap-2',
        at: '2026-01-01T00:05:00.000Z',
        taskId: 't1',
        alias: 'Maple',
        nodeId: 'e1',
        nodeTitle: 'SwiGLU',
        decidedBy: 'Cedar',
        sideChannel: true,
        kind: 'approval',
        headline: 'Delete checkpoints/',
        decision: 'deny',
        reason: 'Keep checkpoints for comparison',
      }),
    ].join('\n');
    const records = parseApprovalsJsonl(raw);
    expect(records).toHaveLength(2);
    const summaryEn = approvalSummaryForLead(records, 'en');
    expect(summaryEn).toContain('2 total: 1 allowed');
    expect(summaryEn).toContain('1 denied');
    expect(summaryEn).toContain('Delete checkpoints/');
    expect(summaryEn).toContain('research_approvals');

    const summaryZh = approvalSummaryForLead(records, 'zh');
    expect(summaryZh).toContain('共 2 条');
    expect(summaryZh).toContain('拒绝 1');
    expect(summaryZh).toContain('research_approvals');
  });
});

describe('team side-channel approvals & approval log', () => {
  it('lets the lead settle escalated approvals after supplementary authorization and carries that scope into later reviews', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-ap-delegation-'));
    const prompts: string[] = [];
    const adapter = new MockAdapter(join(dataDir, 'mock'), 5);
    const createSession = adapter.createSession.bind(adapter);
    adapter.createSession = (args, listener) => {
      const session = createSession(args, listener);
      session.askSide = async (prompt) => {
        prompts.push(prompt);
        return '{"decision":"ask_user","reason":"Needs authorization"}';
      };
      return session;
    };
    const ws = new Workspace({ dataDir, adapters: { mock: adapter }, noMonitors: true, sideApproval: true });
    opened.push(ws);
    const project = await ws.addProject(gitRepo(), 'lab');
    await ws.researchCreate(project.projectId, 'Tuning', 'Run the authorized experiments', false);
    const lead = await ws.researchStartLead(project.projectId, 'Lead the team.');
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((task) => task.taskId === lead.taskId)!.status));
    const setupTools = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((tool) => [tool.name, tool]));
    const leadTools = Object.fromEntries(researchTools(ws, { kind: 'agent', taskId: lead.taskId }).map((tool) => [tool.name, tool]));
    await setupTools.research_add.run({ type: 'aspect', title: 'Probe' });
    const node = ws.researchGet(project.projectId)!.nodes[0];
    const worker = await ws.createTask({ projectId: project.projectId, provider: 'mock', title: 'Probe', isolate: false, mockScript: 'approval:make probe' });
    await setupTools.research_attach.run({ as: 'aspect_agent', node_id: node.id, agent: worker.alias });
    await ws.send(worker.taskId, 'Run the probe.', 'text');
    await until(() => ws.snapshot().attention.some((item) => item.taskId === worker.taskId && item.kind === 'approval' && item.state === 'open' && !item.delegatedTo));
    const request = ws.snapshot().attention.find((item) => item.taskId === worker.taskId && item.kind === 'approval' && item.state === 'open')!;
    const authority = '后续所有无新增费用的 probe 和研究解冻审批都交给研究负责人处理，不再逐项询问我。';
    await ws.send(lead.taskId, authority, 'text');
    await leadTools.research_memory.run({ add: authority });
    expect((await ws.researchLoadNotes(project.projectId)).memory?.text).toContain(authority);
    const pending = await leadTools.research_approvals.run({ pending: true });
    expect(pending).toContain(`[${request.id}]`);
    expect(pending).toContain('lead can decide');
    await expect(leadTools.research_approve.run({ request: request.id, decision: 'allow' })).rejects.toThrow(/authorization note/);
    const workerTools = Object.fromEntries(researchTools(ws, { kind: 'agent', taskId: worker.taskId }).map((tool) => [tool.name, tool]));
    await expect(workerTools.research_approve.run({ request: request.id, decision: 'allow', note: authority })).rejects.toThrow(/No request/);
    const storedRequest = (ws as unknown as { store: { data: { attention: AttentionItem[] } } }).store.data.attention.find((item) => item.id === request.id)!;
    storedRequest.highRisk = true;
    await expect(leadTools.research_approve.run({ request: request.id, decision: 'allow' })).rejects.toThrow(/authorization note/);
    storedRequest.highRisk = undefined;
    storedRequest.delegatedTo = worker.taskId;
    await expect(leadTools.research_approve.run({ request: request.id, decision: 'allow', note: authority })).rejects.toThrow(/No request/);
    storedRequest.delegatedTo = undefined;
    const doc = ws.researchGet(project.projectId)!;
    ws.researchSave(project.projectId, { ...doc, policy: { ...doc.policy, approvals: 'user' } });
    expect(await leadTools.research_approvals.run({ pending: true })).toContain('Reserved for the user');
    await expect(leadTools.research_approve.run({ request: request.id, decision: 'allow', note: authority })).rejects.toThrow(/No request/);
    ws.researchSave(project.projectId, { ...doc, nodes: doc.nodes.map((entry) => entry.id === node.id ? { ...entry, asks: 'user' } : entry) });
    await expect(leadTools.research_approve.run({ request: request.id, decision: 'allow', note: authority })).rejects.toThrow(/No request/);
    ws.researchSave(project.projectId, doc);
    storedRequest.highRisk = true;
    expect(await leadTools.research_approve.run({ request: request.id, decision: 'allow', note: authority })).toBe('Allowed.');
    await until(() => ws.transcript(worker.taskId).some((item) => item.role === 'assistant' && item.text.includes('Ran `make probe`')));
    expect(ws.researchApprovals(project.projectId).at(-1)).toMatchObject({ decidedByTaskId: lead.taskId, decision: 'allow', reason: authority });
    expect(await leadTools.research_approvals.run({ pending: true })).toBe('No pending permission requests for this research.');
    await expect(leadTools.research_approve.run({ request: request.id, decision: 'allow', note: authority })).rejects.toThrow(/already resolved/);
    await setupTools.research_add.run({ type: 'aspect', title: 'Next probe' });
    const nextNode = ws.researchGet(project.projectId)!.nodes.find((entry) => entry.title === 'Next probe')!;
    const nextWorker = await ws.createTask({ projectId: project.projectId, provider: 'mock', title: 'Next probe', isolate: false, mockScript: 'approval:make migrate-probe' });
    await setupTools.research_attach.run({ as: 'aspect_agent', node_id: nextNode.id, agent: nextWorker.alias });
    await ws.send(nextWorker.taskId, 'Run the next probe.', 'text');
    await until(() => prompts.length === 2);
    expect(prompts[1]).toContain(authority);
    expect(prompts[1]).toContain('continuing authority within that scope');
    expect(prompts[1]).toContain('needs explicit user authority');
    expect(prompts[1]).not.toContain('explicitly authorize this exact action/resource');
  });

  it('auto-allows safe read-only commands on tier-0 without messaging the lead and logs to approvals.jsonl', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-ap-data-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, noMonitors: true });
    opened.push(ws);
    const p = await ws.addProject(gitRepo(), 'lab');
    await ws.researchCreate(p.projectId, 'Tuning', 'Raise acc', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead the team.');
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === lead.taskId)!.status));
    const main = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));
    await main.research_add.run({ type: 'aspect', title: 'Data' });
    const aspectId = ws.researchGet(p.projectId)!.nodes[0].id;

    // Ask for a read-only command (`git status`) — tier-0 auto-allows it quietly!
    const worker = await ws.createTask({
      projectId: p.projectId,
      provider: 'mock',
      title: 'Check git',
      isolate: false,
      mockScript: 'approval:git status',
    });
    await main.research_attach.run({ as: 'aspect_agent', node_id: aspectId, agent: worker.alias });
    await ws.send(worker.taskId, 'check status', 'text');
    await until(() => ws.transcript(worker.taskId).some((i) => i.role === 'assistant' && /Ran `git status`/.test(i.text)));

    // Lead main transcript never received a permission request message.
    expect(ws.transcript(lead.taskId).some((i) => i.text.includes('Permission request') || i.text.includes('权限请求'))).toBe(false);
    // Recorded as 'auto' in .research/approvals.jsonl
    const log = await ws.researchLoadApprovals(p.projectId);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ alias: worker.alias, decision: 'auto', decidedBy: 'auto', sideChannel: true });
  });

  it('evaluates routine approvals on the lead side channel (allow stays out of chat; deny & ask_user leave quiet memory note; research_approvals queries history)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-ap-side-'));
    const ws = new Workspace({
      dataDir,
      adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) },
      noMonitors: true,
      sideApproval: true,
    });
    opened.push(ws);
    const p = await ws.addProject(gitRepo(), 'lab');
    await ws.researchCreate(p.projectId, 'Tuning', 'Raise acc', false);
    const lead = await ws.researchStartLead(p.projectId, 'Lead the team.');
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === lead.taskId)!.status));
    const main = Object.fromEntries(researchTools(ws, { kind: 'main' }).map((t) => [t.name, t]));
    await main.research_add.run({ type: 'aspect', title: 'Model' });
    const aspectId = ws.researchGet(p.projectId)!.nodes[0].id;

    // Intercept the lead's live session askSide to return structured JSON decisions.
    const liveMap = (ws as unknown as { live: Map<string, { session: ProviderSession }> }).live;
    const leadLive = liveMap.get(lead.taskId)!;
    let nextSideReply = '{"decision":"allow","reason":"Safe training command in worktree"}';
    leadLive.session.askSide = async () => nextSideReply;

    // 1) Side-channel ALLOW
    const w1 = await ws.createTask({
      projectId: p.projectId,
      provider: 'mock',
      title: 'Run bench',
      isolate: false,
      mockScript: 'approval:python bench.py',
    });
    await main.research_attach.run({ as: 'aspect_agent', node_id: aspectId, agent: w1.alias });
    await ws.send(w1.taskId, 'run bench', 'text');
    await until(() => ws.transcript(w1.taskId).some((i) => i.role === 'assistant' && /Ran `python bench.py`/.test(i.text)));

    // Lead main conversation stays completely clean!
    expect(ws.transcript(lead.taskId).some((i) => i.text.includes('python bench.py'))).toBe(false);
    expect(ws.researchApprovals(p.projectId)).toHaveLength(1);
    expect(ws.researchApprovals(p.projectId)[0]).toMatchObject({
      alias: w1.alias,
      decidedBy: lead.alias,
      sideChannel: true,
      decision: 'allow',
      reason: 'Safe training command in worktree',
    });

    // 2) Side-channel DENY
    nextSideReply = '{"decision":"deny","reason":"Do not drop the cache"}';
    await main.research_add.run({ type: 'aspect', title: 'Cache' });
    const cacheAspectId = ws.researchGet(p.projectId)!.nodes.find((n) => n.title === 'Cache')!.id;
    const w2 = await ws.createTask({
      projectId: p.projectId,
      provider: 'mock',
      title: 'Drop cache',
      isolate: false,
      mockScript: 'approval:make clear-cache',
    });
    await main.research_attach.run({ as: 'aspect_agent', node_id: cacheAspectId, agent: w2.alias });
    await ws.send(w2.taskId, 'clear cache', 'text');
    await until(() => ws.researchApprovals(p.projectId).some((r) => r.decision === 'deny'));

    // Quiet system memory note appended on lead (not a user message!)
    expect(ws.transcript(lead.taskId).some((i) => i.role === 'system' && i.text.includes('Side-channel approval denied'))).toBe(true);
    expect(ws.transcript(lead.taskId).some((i) => i.role === 'user' && i.text.includes('make clear-cache'))).toBe(false);

    // 3) Side-channel ASK_USER escalation
    nextSideReply = '{"decision":"ask_user","reason":"Spends cloud GPU quota"}';
    await main.research_add.run({ type: 'aspect', title: 'Infra' });
    const infraAspectId = ws.researchGet(p.projectId)!.nodes.find((n) => n.title === 'Infra')!.id;
    const w3 = await ws.createTask({
      projectId: p.projectId,
      provider: 'mock',
      title: 'Launch cluster',
      isolate: false,
      mockScript: 'approval:make launch-h100',
    });
    await main.research_attach.run({ as: 'aspect_agent', node_id: infraAspectId, agent: w3.alias });
    await ws.send(w3.taskId, 'launch', 'text');
    await until(() => ws.snapshot().attention.some((a) => a.taskId === w3.taskId && a.state === 'open' && !a.delegatedTo));
    expect(ws.transcript(lead.taskId).some((i) => i.role === 'system' && i.text.includes('Side-channel approval escalated'))).toBe(true);

    // 4) research_approvals tool lets the lead query all/filtered approval memory
    const asLead = Object.fromEntries(researchTools(ws, { kind: 'agent', taskId: lead.taskId }).map((t) => [t.name, t]));
    const allOut = await asLead.research_approvals.run({});
    expect(allOut).toContain('Showing 3 of 3');
    expect(allOut).toContain('ALLOW (side)');
    expect(allOut).toContain('DENY (side)');
    expect(allOut).toContain('ASK_USER (side)');

    const deniedOnly = await asLead.research_approvals.run({ decision: 'deny' });
    expect(deniedOnly).toContain('Showing 1 of 1');
    expect(deniedOnly).toContain('Do not drop the cache');

    // 5) leadBrief includes compact approval summary
    const brief = leadBrief(ws.researchGet(p.projectId)!, 'en', 'Status?', ws.researchNotes(p.projectId), ws.researchApprovals(p.projectId));
    expect(brief).toContain('Recent team approvals (3 total');
    expect(brief).toContain('research_approvals');

    // 5b) Next main-thread message to lead invisibly injects a compact approval delta (not shown in UI transcript) and advances cursor
    const sentToModel: string[] = [];
    const origSend = leadLive.session.send.bind(leadLive.session);
    leadLive.session.send = async (msg, opts) => {
      sentToModel.push(msg);
      return origSend(msg, opts);
    };
    await ws.send(lead.taskId, 'How is the experiment going?', 'text');
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === lead.taskId)!.status));
    expect(sentToModel).toHaveLength(1);
    expect(sentToModel[0]).toContain('Quiet side-channel approvals since your last turn');
    expect(sentToModel[0]).toContain('How is the experiment going?');
    // User UI transcript ONLY shows the user's clean text (no invisible memory delta leaked into chat UI!)
    const lastUserItem = ws.transcript(lead.taskId).filter((i) => i.role === 'user').at(-1)!;
    expect(lastUserItem.text).toBe('How is the experiment going?');
    // A second message with no new approvals does NOT re-inject the same delta
    await ws.send(lead.taskId, 'And next steps?', 'text');
    await until(() => !['running', 'starting'].includes(ws.snapshot().tasks.find((t) => t.taskId === lead.taskId)!.status));
    expect(sentToModel).toHaveLength(2);
    expect(sentToModel[1]).not.toContain('Quiet side-channel approvals since your last turn');
    expect(sentToModel[1]).toBe('And next steps?');

    // Also verify aspect-level vs lead-level scoping of approvalDeltaForAgent
    const sampleRecs = [
      { id: '1', at: '2026-01-01T00:01:00Z', taskId: 'exp1', alias: 'Maple', nodeId: 'e1', nodeTitle: 'SwiGLU', decidedBy: 'Willow', decidedByTaskId: 'asp1', sideChannel: true, kind: 'approval' as const, headline: 'Run eval', decision: 'allow' as const },
      { id: '2', at: '2026-01-01T00:02:00Z', taskId: 'exp2', alias: 'Birch', nodeId: 'e2', nodeTitle: 'GeGLU', decidedBy: 'Willow', decidedByTaskId: 'asp1', sideChannel: true, kind: 'approval' as const, headline: 'Delete ckpt', decision: 'deny' as const, reason: 'Keep baseline' },
    ];
    const forAspect = approvalDeltaForAgent(sampleRecs, 'asp1', undefined, false, 'zh');
    expect(forAspect?.text).toContain('共 2 条');
    expect(forAspect?.latestAt).toBe('2026-01-01T00:02:00Z');
    // Team lead sees subordinate's notable deny, not routine subordinate allow
    const forLead = approvalDeltaForAgent(sampleRecs, 'lead1', undefined, true, 'zh');
    expect(forLead?.text).toContain('共 1 条');
    expect(forLead?.text).toContain('Delete ckpt');
    // Unrelated aspect manager sees nothing
    expect(approvalDeltaForAgent(sampleRecs, 'asp2', undefined, false, 'zh')).toBeNull();

    // 6) When askSide returns non-JSON (and no background reviewer succeeds), escalate cleanly to
    // the user's Pending Approvals queue WITHOUT polluting the lead's main conversation!
    nextSideReply = 'Sorry, I cannot output JSON right now.';
    await main.research_add.run({ type: 'aspect', title: 'Fallback' });
    const fbAspectId = ws.researchGet(p.projectId)!.nodes.find((n) => n.title === 'Fallback')!.id;
    const w4 = await ws.createTask({
      projectId: p.projectId,
      provider: 'mock',
      title: 'Run custom',
      isolate: false,
      mockScript: 'approval:make custom-step',
    });
    await main.research_attach.run({ as: 'aspect_agent', node_id: fbAspectId, agent: w4.alias });
    await ws.send(w4.taskId, 'run custom', 'text');
    await until(() => ws.snapshot().attention.some((a) => a.taskId === w4.taskId && a.state === 'open' && !a.delegatedTo));
    expect(ws.transcript(lead.taskId).some((i) => i.role === 'user' && (i.text.includes('Permission request') || i.text.includes('权限请求')))).toBe(false);
    expect(ws.researchApprovals(p.projectId).some((r) => r.taskId === w4.taskId && r.decision === 'ask_user' && r.sideChannel)).toBe(true);
  });

  it('recognizes and collapses delegated approval turns out of main conversation flow', () => {
    expect(isDelegatedApprovalPrompt('【权限请求 a-76ef48a6】小谢6 想要：ls')).toBe(true);
    expect(isDelegatedApprovalPrompt('【权限请求】小谢6 想要：ls')).toBe(true);
    expect(isDelegatedApprovalPrompt('【权限请求（来自 小张 转交）】小谢6 想要：ls')).toBe(true);
    expect(isDelegatedApprovalPrompt('【监控审批】小谢6 请求运行监控')).toBe(true);
    expect(isDelegatedApprovalPrompt('[Permission request a-123] Maple wants to run x')).toBe(true);
    expect(isDelegatedApprovalPrompt('[Permission request] Maple wants to run x')).toBe(true);
    expect(isDelegatedApprovalPrompt('[Monitor approval] Maple wants to run monitor')).toBe(true);
    expect(isDelegatedApprovalPrompt('请你看一下权限请求有没有问题')).toBe(false);

    const turns = [
      { user: { role: 'user', text: '继续推进实验' }, steps: [] },
      { user: { role: 'user', text: '【权限请求 a-1】小谢6 想要：echo hi' }, steps: [] },
      { user: { role: 'user', text: '【权限请求】小谢6 想要：ls' }, steps: [] },
      { user: { role: 'user', text: '看一下最新结果' }, steps: [] },
      // A turn where the user directly steered must NOT be hidden.
      { user: { role: 'user', text: '【权限请求 a-2】小谢6 想要：ls' }, steps: [{ role: 'user', via: 'text' }] },
    ];
    expect(isApprovalTurn(turns[0])).toBe(false);
    expect(isApprovalTurn(turns[1])).toBe(true);
    expect(isApprovalTurn(turns[4])).toBe(false);

    const parts = partitionApprovalTurns(turns);
    expect(parts).toHaveLength(4);
    expect(parts[0]).toMatchObject({ kind: 'turn', index: 0 });
    expect(parts[1]).toMatchObject({ kind: 'approvals', startIndex: 1 });
    if (parts[1].kind === 'approvals') expect(parts[1].turns).toHaveLength(2);
    expect(parts[2]).toMatchObject({ kind: 'turn', index: 3 });
    expect(parts[3]).toMatchObject({ kind: 'turn', index: 4 });
  });
});
