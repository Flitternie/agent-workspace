// The research tools served by the research runtime on the research's machine while the app is away: calls made
// in Claude Code and Codex runs answered there, a permission request passed to the lead and decided by it, messages
// delivered or queued, an agent started there, and the tool server the MCP bridges fall back to. CLIs in miniature
// (shell scripts), runs laid out by util/detached.ts, everything in a temporary HOME.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createResearch, writeResearch } from '../../src/main/research';
import { detachedSpawn, leaveRun, stopRun } from '../../src/main/util/detached';
import { HostResearch } from '../../src/runtime/host';
import { localRunner } from '../../src/runtime/launch';
import { defaultPaths, type WatchFile } from '../../src/runtime/research-runtime';
import { serveTools } from '../../src/runtime/tools-http';
import type { Project, Task } from '../../src/shared/types';

const home = mkdtempSync(join(tmpdir(), 'amw-rtt-'));
const oldHome = process.env.HOME;
const runs: string[] = [];
beforeAll(() => {
  process.env.HOME = home;
});
afterAll(async () => {
  await Promise.all(runs.map((id) => stopRun(localRunner, id).catch(() => {})));
  process.env.HOME = oldHome;
}, 30_000);

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** A run of `script` left as the app left it; returns its id. */
async function leftRun(script: string): Promise<string> {
  const proc = detachedSpawn(localRunner, script);
  await new Promise((r) => setTimeout(r, 300));
  const run = leaveRun(proc)!;
  runs.push(run.runId);
  // The app has been gone a few minutes (not days: runs untouched that long are cleared).
  const ago = (Date.now() - 5 * 60_000) / 1000;
  utimesSync(join(home, '.cache', 'agent-workspace', 'run', run.runId, 'alive'), ago, ago);
  return run.runId;
}
const out = (runId: string) => readFileSync(join(home, '.cache', 'agent-workspace', 'run', runId, 'out'), 'utf8');
async function until(pred: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Echoes every line it is given back as assistant text (so the test sees what reached the CLI), after `first`. */
const echoCli = (first: string[]) => [...first.map((l) => `echo ${sq(l)}`), 'while read -r line; do printf \'{"type":"assistant","message":{"content":[{"type":"text","text":%s}]}}\\n\' "$(printf %s "$line" | python3 -c \'import json,sys; print(json.dumps(sys.stdin.read()))\')"; done'].join('\n');

const asked = (payload: object) => `{"type":"control_request","request_id":"m1","request":{"subtype":"mcp_message","server_name":"research","message":${JSON.stringify(payload)}}}`;
const done = '{"type":"result","subtype":"success","result":"ok"}';

describe.runIf(process.platform !== 'win32')('the research tools on the research’s machine', () => {
  let host: HostResearch;
  let watch: WatchFile;
  const paths = () => defaultPaths(home);
  const dir = join(home, 'shop');
  const task = (taskId: string, alias: string, provider: Task['provider'] = 'claude') => ({ taskId, alias, name: alias, title: alias, projectId: 'p1', provider, status: 'idle', summary: '', cwd: dir, host: 'neptune', createdAt: '', updatedAt: '' }) as Task;

  beforeAll(() => {
    mkdirSync(dir, { recursive: true });
    const project = { projectId: 'p1', name: 'shop', rootPath: dir } as Project;
    const doc = createResearch(project, 'Tuning', 'Raise accuracy', false, 'en');
    writeResearch(project, { ...doc, leadTaskId: 't-lead', nodes: [{ id: 'n-data', type: 'aspect', parent: undefined, title: 'Data', status: 'active', taskId: 't-ada', createdAt: '', updatedAt: '' } as never] });
    mkdirSync(paths().base, { recursive: true });
  });

  const setWatch = (agents: WatchFile['researches'][number]['agents']) => {
    watch = { version: 1, language: 'en', host: 'neptune', aliases: ['Alice', 'Bob', 'Lead', 'Ada', 'Bo'], researches: [{ id: 'p1', projectId: 'p1', project: 'shop', dir, agents }] };
    writeFileSync(join(paths().base, 'watch.json'), JSON.stringify(watch));
  };

  it('allows an ACP CLI to run a research tool (their MCP server), as the app does', async () => {
    const perm = JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'session/request_permission', params: { toolCall: { title: 'mcp_research_research_overview' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } });
    const ada = await leftRun(echoCli([perm]));
    setWatch([
      { taskId: 't-lead', alias: 'Lead', protocol: 'claude', sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') },
      { taskId: 't-ada', alias: 'Ada', protocol: 'acp', runId: ada, sessionId: 's-ada', task: task('t-ada', 'Ada', 'antigravity') },
    ]);
    host = new HostResearch(paths(), () => watch);
    host.tick();
    await until(() => out(ada).includes('outcome'), 'the answer reached the run');
    const answer = JSON.parse(JSON.parse(out(ada).trim().split('\n').at(-1)!).message.content[0].text);
    expect(answer).toMatchObject({ id: 12, result: { outcome: { outcome: 'selected', optionId: 'yes' } } });
    // Allowed once, noted for the app; not passed to the lead as a request.
    host.tick();
    await new Promise((r) => setTimeout(r, 300));
    expect(out(ada).split('outcome').length - 1).toBe(2);
    expect(readFileSync(join(home, '.cache', 'agent-workspace', 'run', ada, 'answered'), 'utf8').trim()).toBe('acp:12');
  });

  it('answers by itself, with the app away, what the app would allow (read-only commands in "auto", programs allowed for the session)', async () => {
    const ask = (id: number, cmd: string) => JSON.stringify({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { toolCall: { title: `Run command: ${cmd}`, kind: 'execute' }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }] } });
    const run = await leftRun(echoCli([ask(21, 'git status'), ask(22, 'npm test'), ask(23, 'make build')]));
    const t = { ...task('t-ada', 'Ada', 'antigravity'), sessionLocalId: 'L1', allowPrograms: { session: 'L1', programs: ['npm'] } } as Task;
    watch = { version: 1, language: 'en', host: 'neptune', aliases: ['Ada'], researches: [{ id: 'plain:p1', plain: true, projectId: 'p1', project: 'shop', dir, agents: [{ taskId: 't-ada', alias: 'Ada', protocol: 'acp', runId: run, sessionId: 's-ada', task: t }] }] };
    writeFileSync(join(paths().base, 'watch.json'), JSON.stringify(watch));
    const h = new HostResearch(paths(), () => watch);
    await until(() => (h.tick(), out(run).split('outcome').length - 1 >= 2), 'two answered');
    await new Promise((r) => setTimeout(r, 300));
    h.tick();
    const answered = readFileSync(join(home, '.cache', 'agent-workspace', 'run', run, 'answered'), 'utf8').trim().split('\n');
    expect(answered.sort()).toEqual(['acp:21', 'acp:22']);
    // The rest waits for the user, with the option to allow its program for the session.
    expect(h.lookAt('t-ada')?.requests.map((r) => [r.headline, r.options.map((o) => o.id)])).toEqual([['Run command: make build', ['yes', 'no', 'amw-allow-program:make']]]);
    // Chosen from a phone: answered, and noted for the app.
    h.answerRequest('t-ada', 'acp:23', 'amw-allow-program:make');
    await until(() => out(run).split('outcome').length - 1 >= 3, 'answered from the phone');
    expect(readFileSync(join(paths().base, 'inbox.jsonl'), 'utf8')).toContain('"kind":"allow_program"');
  });

  it('passes a permission request to the lead, whose decision is answered in the run', async () => {
    const lead = await leftRun(echoCli([done]));
    const ada = await leftRun(echoCli([JSON.stringify({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf old-runs' } } })]));
    setWatch([
      { taskId: 't-lead', alias: 'Lead', protocol: 'claude', runId: lead, sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') },
      { taskId: 't-ada', alias: 'Ada', protocol: 'claude', runId: ada, sessionId: 's-ada', task: task('t-ada', 'Ada') },
    ]);
    host.tick();
    await until(() => out(lead).includes('Permission request'), 'the lead was told');
    expect(out(lead)).toContain('Ada wants to: Bash: rm -rf old-runs');
    expect(out(lead)).toContain('run:t-ada:claude:p1');
    // Same request, new runtime: preserve the holder without repeating the prompt.
    host = new HostResearch(paths(), () => watch);
    expect(host.researchPendingApprovals('p1')[0]?.delegatedTo).toBe('t-lead');
    host.tick();
    await new Promise((r) => setTimeout(r, 300));
    expect(out(lead).split('Permission request').length - 1).toBe(1);
    expect(await host.researchApprove('t-lead', 'run:t-ada:claude:p1', 'ask_user', 'Awaiting authorization')).toContain('Left for the user');
    expect(host.researchPendingApprovals('p1')).toEqual([
      expect.objectContaining({ id: 'run:t-ada:claude:p1', alias: 'Ada', leadCanReview: true }),
    ]);
    host = new HostResearch(paths(), () => watch);
    await expect(host.researchApprove('t-lead', 'run:t-ada:claude:p1', 'allow')).rejects.toThrow(/authorization note/);
    await expect(host.researchApprove('t-lead', 'run:t-ada:claude:p1', 'allow', 'Late result', { sideChannel: true })).rejects.toThrow(/waiting on you/);
    expect(await host.researchApprove('t-lead', 'run:t-ada:claude:p1', 'allow', 'The user authorized the lead to decide cleanup approvals.')).toMatch(/^Allowed \(Lead's decision\)/);
    await until(() => out(ada).includes('"behavior'), 'the decision reached the run');
    expect(out(ada)).toContain('allow');
    await expect(host.researchApprove('t-lead', 'run:t-ada:claude:p1', 'deny')).rejects.toThrow(/no longer waiting/);
  });

  it('upgrades v0.26 queued reviews once, retaining message order and user escalations only for that run', async () => {
    const legacy = { ...paths(), base: mkdtempSync(join(home, 'upgrade-')) };
    const file = (name: string) => join(legacy.base, name);
    const lead = await leftRun(echoCli(['{"type":"assistant","message":{"content":[{"type":"text","text":"busy"}]}}']));
    const request = (id: string) => JSON.stringify({ type: 'control_request', request_id: id,
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'make build' } } });
    const ada = await leftRun(echoCli([request('first'), request('second')]));
    const agents = (runId: string) => setWatch([
      { taskId: 't-lead', alias: 'Lead', protocol: 'claude', runId: lead, sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') },
      { taskId: 't-ada', alias: 'Ada', protocol: 'claude', runId, sessionId: 's-ada', task: task('t-ada', 'Ada') },
    ]);
    agents(ada);
    const first = 'run:t-ada:claude:first';
    const second = 'run:t-ada:claude:second';
    const notice = (id: string) => ({ taskId: 't-lead', text: `【权限请求】Ada 想要：Bash: make build。用 research_approve（request: "${id}"，decision: allow / deny / ask_user）决定。` });
    writeFileSync(file('routed.json'), JSON.stringify([first, second]));
    writeFileSync(file('inbox.jsonl'), JSON.stringify({ kind: 'ask_user', request: second, taskId: 't-ada', researchId: 'p1' }) + '\n');
    writeFileSync(file('outbox.json'), JSON.stringify([notice(first), notice(first), notice(second), notice('run:t-ada:claude:gone'),
      { taskId: 't-lead', text: 'Progress update' }]));
    const queue = () => JSON.parse(readFileSync(file('outbox.json'), 'utf8'));
    let ready = false;
    const upgraded = new HostResearch(legacy, () => ready ? watch : null);
    upgraded.tick();
    expect(queue()).toHaveLength(5);
    ready = true;
    upgraded.tick();
    const saved = queue();
    expect(saved).toEqual([expect.objectContaining({ ...notice(first), reviewKey: expect.any(String), id: expect.any(String) }),
      expect.objectContaining({ text: 'Progress update', id: expect.any(String) })]);
    const restarted = new HostResearch(legacy, () => watch);
    restarted.tick();
    expect(queue()).toEqual(saved);
    expect(restarted.researchPendingApprovals('p1').map(x => x.delegatedTo)).toEqual(['t-lead', undefined]);
    await expect(restarted.researchApprove('t-lead', second, 'allow')).rejects.toThrow(/authorization note/);
    expect(out(ada)).not.toContain('behavior');
    // CLI request ids can start over in another run.
    agents(await leftRun(echoCli([request('second')])));
    const next = new HostResearch(legacy, () => watch);
    next.tick();
    expect(next.researchPendingApprovals('p1')).toMatchObject([{ id: second, delegatedTo: 't-lead' }]);
    expect(queue().map((m: {text: string}) => m.text)).toEqual(['Progress update', expect.stringContaining(second)]);
  });

  it('expires a queued lead review without delivering a stale prompt after restart', async () => {
    const lead = await leftRun(echoCli(['{"type":"assistant","message":{"content":[{"type":"text","text":"busy"}]}}']));
    const ada = await leftRun(echoCli([JSON.stringify({ type: 'control_request', request_id: 'late', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'make build' } } })]));
    setWatch([
      { taskId: 't-lead', alias: 'Lead', protocol: 'claude', runId: lead, sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') },
      { taskId: 't-ada', alias: 'Ada', protocol: 'claude', runId: ada, sessionId: 's-ada', task: task('t-ada', 'Ada') },
    ]);
    host = new HostResearch(paths(), () => watch);
    host.tick();
    const outbox = join(paths().base, 'outbox.json');
    expect(readFileSync(outbox, 'utf8')).toContain('run:t-ada:claude:late');
    const routes = join(paths().base, 'review-routes.json');
    const saved = JSON.parse(readFileSync(routes, 'utf8'));
    for (const [, route] of saved) route.expiresAt = Date.now() - 1;
    writeFileSync(routes, JSON.stringify(saved));
    host = new HostResearch(paths(), () => watch);
    await expect(host.researchApprove('t-lead', 'run:t-ada:claude:late', 'allow')).rejects.toThrow(/expired/);
    host.tick();
    expect(readFileSync(outbox, 'utf8')).not.toContain('run:t-ada:claude:late');
    expect(host.researchPendingApprovals('p1')[0]?.delegatedTo).toBeUndefined();
    expect(readFileSync(join(paths().base, 'inbox.jsonl'), 'utf8')).toContain('run:t-ada:claude:late');
  });

  it('delivers a message to an agent between turns, and queues one for an agent at work until its turn ends', async () => {
    const idle = await leftRun(echoCli([done]));
    // Busy: its turn ends when it is told "finish".
    const busy = await leftRun(['echo \'{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}\'', 'while read line; do case "$line" in *finish*) echo \'{"type":"result","subtype":"success","result":"ok"}\';; *) printf \'{"type":"assistant","message":{"content":[{"type":"text","text":"got: %s"}]}}\\n\' "$(printf %s "$line" | head -c 200 | tr -d \'"\\\\\')";; esac; done'].join('\n'));
    setWatch([
      { taskId: 't-lead', alias: 'Lead', protocol: 'claude', runId: idle, sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') },
      { taskId: 't-bo', alias: 'Bo', protocol: 'claude', runId: busy, sessionId: 's-bo', task: task('t-bo', 'Bo') },
    ]);
    await expect(host.researchTell('t-lead', 't-bo', 'Stale answer', 'desktop-id')).rejects.toThrow(/connected workspace/);
    expect(await host.researchTell('t-bo', 't-lead', 'The sweep is done.')).toBe('Lead');
    await until(() => out(idle).includes('[From Bo] The sweep is done.'), 'delivered at once');
    expect(await host.researchTell('t-lead', 't-bo', 'Then summarise.')).toMatch(/busy now/);
    host.tick();
    await new Promise((r) => setTimeout(r, 300));
    expect(out(busy)).not.toContain('Then summarise');
    // Its turn ends: the queued message goes.
    await localRunner.run(`printf '%s\\n' 'finish' > "$HOME/.cache/agent-workspace/run/${busy}/in"`);
    await until(() => (host.tick(), out(busy).includes('Then summarise')), 'delivered when its turn ended');
  });

  it('answers only the delegated question offline and hands back the receipt without replaying the answer', async () => {
    const runId = await leftRun(echoCli([done]));
    setWatch([
      { taskId: 't-lead', alias: 'Lead', protocol: 'claude', sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') },
      { taskId: 't-ada', alias: 'Ada', protocol: 'claude', runId, sessionId: 's-ada', task: task('t-ada', 'Ada') },
    ]);
    const q = { id: 'a-123', taskId: 't-ada', holder: 't-lead', expiresAt: Date.now() + 60_000 };
    watch.researches[0].questions = [q, { ...q, id: 'expired', expiresAt: 1 }];
    const h = new HostResearch(paths(), () => watch);
    await expect(h.researchTell('t-lead', 't-ada', 'Expired', 'expired')).rejects.toThrow();
    await expect(h.researchTell('t-ada', 't-ada', 'Self', q.id)).rejects.toThrow();
    await h.researchTell('t-lead', 't-ada', 'Choose batch 8', q.id);
    await until(() => out(runId).includes('Choose batch 8'), 'answer delivered');
    const resumed = new HostResearch(paths(), () => watch);
    await expect(resumed.researchTell('t-lead', 't-ada', 'Again', q.id)).rejects.toThrow();
    const receipts: unknown[] = [];
    resumed.link = { linked: true, request: async <T>(_method: string, value: unknown) => {
      receipts.push(value);
      return true as T;
    } };
    resumed.tick();
    await until(() => JSON.parse(readFileSync(join(paths().base, 'outbox.json'), 'utf8')).length === 0, 'receipt acknowledged');
    expect(receipts).toMatchObject([{ settled: true, text: '', reply: q }]);
    expect(out(runId).split('Choose batch 8')).toHaveLength(2);
  });

  it('retains the same queued id across a lost acknowledgement and never sends it locally after offering it', async () => {
    const runId = await leftRun(echoCli([done]));
    setWatch([{ taskId: 't-ada', alias: 'Ada', protocol: 'claude', runId, sessionId: 's-ada', task: task('t-ada', 'Ada') }]);
    const h = new HostResearch(paths(), () => watch);
    const offered: unknown[] = [];
    h.link = { linked: true, request: async (_method, value) => { offered.push(value); throw new Error('lost ack'); } };
    h.tell('t-ada', 'Only once');
    const file = join(paths().base, 'outbox.json');
    await until(() => !!JSON.parse(readFileSync(file, 'utf8'))[0]?.retryAt, 'backoff recorded');
    const pending = JSON.parse(readFileSync(file, 'utf8'));
    pending[0].retryAt = 0;
    writeFileSync(file, JSON.stringify(pending));
    const resumed = new HostResearch(paths(), () => watch);
    resumed.tick();
    expect(out(runId)).not.toContain('Only once');
    resumed.link = { linked: true, request: async <T>(_method: string, value: unknown) => { offered.push(value); return true as T; } };
    resumed.tick();
    await until(() => JSON.parse(readFileSync(file, 'utf8')).length === 0, 'replay acknowledged');
    expect(offered).toMatchObject([{ id: pending[0].id }, { id: pending[0].id }]);
  });

  it('checks a long goal only while away and persists the reminder allowance across restarts', async () => {
    const base = mkdtempSync(join(home, 'goal-'));
    setWatch([
      { taskId: 't-lead', alias: 'Lead', protocol: 'claude', lead: true, task: task('t-lead', 'Lead') },
      { taskId: 't-ada', alias: 'Ada', protocol: 'claude', task: task('t-ada', 'Ada') },
    ]);
    const make = () => new HostResearch({ ...paths(), base }, () => watch);
    const h = make();
    const before = h.researchGet('p1')!;
    try {
      const plan = { state: 'active', acceptance: '90%', stage: 'audit', milestones: [], next: 'run audit', limits: 'one hour' };
      expect((await h.call('t-lead', 'research_goal', plan)).isError).toBeFalsy();
      const now = Date.now() + 11 * 60_000;
      const idle = { phase: 'idle' as const, running: true, appNear: false, lastOutputAt: Date.now() };
      const looks = new Map(['t-lead', 't-ada'].map(id => [id, idle] as const));
      h.link = { linked: true };
      h.checkGoal('p1', now, looks);
      h.link.linked = false;
      h.checkGoal('p1', now, new Map([['t-lead', idle]]));
      expect(h.researchGet('p1')!.plan?.reminders).toBe(0);
      // A completed experiment from an earlier round whose CLI already exited (or has no live run)
      // must NOT block offline goal check-ins while the lead and active aspect are idle.
      const withDoneExp = h.researchGet('p1')!;
      const createdAt = new Date().toISOString();
      const methodNode = withDoneExp.nodes.find((n) => n.type === 'method') ?? { id: 'm-done', type: 'method' as const, parent: withDoneExp.nodes[0]?.id ?? null, title: 'M', status: 'running' as const, createdAt };
      const expNode = { id: 'e-done', type: 'experiment' as const, parent: methodNode.id, title: 'Done v1', status: 'pass' as const, taskId: 't-done-exp', createdAt };
      const doneNodes = withDoneExp.nodes.some((n) => n.id === methodNode.id)
        ? [...withDoneExp.nodes, expNode]
        : [...withDoneExp.nodes, methodNode, expNode];
      h.researchSave('p1', { ...withDoneExp, nodes: doneNodes });
      h.checkGoal('p1', now, looks);
      const resumed = make();
      const looksWithExited = new Map<string, typeof idle & { exit?: number }>([...looks, ['t-done-exp', { ...idle, running: false, exit: 0 }]]);
      resumed.checkGoal('p1', now + 60 * 60_000, looksWithExited);
      expect(resumed.researchGet('p1')!.plan?.reminders).toBe(1);
      expect(JSON.parse(readFileSync(join(base, 'outbox.json'), 'utf8'))).toHaveLength(1);
      await resumed.call('t-lead', 'research_goal', { ...plan, state: 'paused' });
      resumed.tick();
      expect(JSON.parse(readFileSync(join(base, 'outbox.json'), 'utf8'))).toHaveLength(0);
    } finally {
      h.researchSave('p1', before);
    }
  });

  it('queues the legacy batch review for a busy lead and keeps it across a runtime restart', async () => {
    const base = mkdtempSync(join(home, 'round-'));
    const lead = await leftRun(echoCli(['{"type":"assistant","message":{"content":[{"type":"text","text":"busy"}]}}']));
    setWatch([
      { taskId: 't-lead', alias: 'Lead', protocol: 'claude', runId: lead, sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') },
      { taskId: 't-ada', alias: 'Ada', protocol: 'claude', sessionId: 's-ada', task: task('t-ada', 'Ada') },
    ]);
    const make = () => {
      const instance = new HostResearch({ ...paths(), base }, () => watch);
      instance.codeAt = async () => undefined;
      return instance;
    };
    const h = make();
    const before = h.researchGet('p1')!;
    try {
      h.researchSave('p1', { ...before, nodes: [...before.nodes,
        { id: 'm', type: 'method', parent: 'n-data', title: 'First test', status: 'running', createdAt: '' },
        { id: 'e', type: 'experiment', parent: 'm', title: 'First run', status: 'running', createdAt: '' },
      ] });
      const record = (agent: HostResearch) => agent.call('t-ada', 'research_record', { experiment_id: 'e', works: true });
      expect((await record(h)).isError).toBeFalsy();
      const resumed = make();
      expect((await record(resumed)).isError).toBeFalsy();
      const queue = JSON.parse(readFileSync(join(base, 'outbox.json'), 'utf8'));
      expect(queue).toEqual([expect.objectContaining({ taskId: 't-lead', text: expect.stringContaining('[Round complete m]') })]);
      expect(out(lead)).not.toContain('Round complete');
      resumed.researchSave('p1', { ...resumed.researchGet('p1')!, policy: { mode: 'direction' } });
      writeFileSync(join(paths().runs, lead, 'out'), done + '\n', { flag: 'a' });
      resumed.tick();
      await until(() => out(lead).includes('Round complete'), 'lead reviews the completed batch');
      expect(out(lead).split('Round complete')).toHaveLength(2);
      expect(out(lead)).toContain('ask for direction');
    } finally {
      h.researchSave('p1', before);
    }
  });

  it('starts an agent for a node in a new run, linked in the tree with its conversation, for the app to take over', async () => {
    setWatch([{ taskId: 't-lead', alias: 'Lead', protocol: 'claude', sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') }]);
    // A Claude Code in miniature: answers the initialize, says its session, and works a turn on the brief.
    const cli = ['while read line; do case "$line" in', `*'"subtype":"initialize"'*) echo '{"type":"control_response","response":{"subtype":"success","request_id":"amw-init","response":{}}}'; echo '{"type":"system","subtype":"init","session_id":"sess-new-1"}';;`, `*'"type":"user"'*) echo '{"type":"assistant","message":{"content":[{"type":"text","text":"On it"}]}}'; echo '${done}';;`, 'esac; done'].join('\n');
    const h = new HostResearch(paths(), () => watch, { launchCommand: () => `sh -c ${sq(cli)}` });
    const doc = h.researchGet('p1')!;
    h.researchSave('p1', { ...doc, nodes: [...doc.nodes, { id: 'n-model', type: 'aspect', title: 'Model', status: 'active', createdAt: '', updatedAt: '' } as never] });
    const t = await h.researchStartAgent('p1', 'n-model', { isolate: false, message: 'Try a bigger model.' });
    expect(t.alias).toBe('Charlie'); // the next name not in use
    const node = h.researchGet('p1')!.nodes.find((n) => n.id === 'n-model')!;
    expect(node).toMatchObject({ taskId: t.taskId, session: { provider: 'claude', id: 'sess-new-1', host: 'neptune', cwd: dir, name: 'Charlie' } });
    const launched = h.launched().find((l) => l.task.taskId === t.taskId)!;
    expect(launched).toMatchObject({ researchId: 'p1', nodeId: 'n-model', sessionId: 'sess-new-1', protocol: 'claude' });
    runs.push(launched.runId);
    await until(() => out(launched.runId).includes('"result":"ok"'), 'its first turn');
    // It is one of the research's agents now, for the tools too.
    expect(h.researchList()[0].taskIds).toContain(t.taskId);
    expect(h.findAgent('Charlie')?.taskId).toBe(t.taskId);
    // The lead's CLI is not running here: told something, it is started again on its conversation.
    expect(h.tell('t-lead', 'Charlie has started.')).toBe('started');
    await until(() => h.launched().some((l) => l.task.taskId === 't-lead'), 'the lead started again');
    const again = h.launched().find((l) => l.task.taskId === 't-lead')!;
    runs.push(again.runId);
    expect(again).toMatchObject({ resumed: true, researchId: 'p1' });
    await until(() => out(again.runId).includes('"result":"ok"'), 'the lead worked its turn');
    // From now on the lead is that run.
    expect(h.agents().find((a) => a.task.taskId === 't-lead')?.runId).toBe(again.runId);
  });

  it('makes an agent from a phone in a folder here, started by its first message, for the app to take over', async () => {
    setWatch([{ taskId: 't-lead', alias: 'Lead', protocol: 'claude', sessionId: 's-lead', lead: true, task: task('t-lead', 'Lead') }]);
    const cli = ['while read line; do case "$line" in', `*'"subtype":"initialize"'*) echo '{"type":"control_response","response":{"subtype":"success","request_id":"amw-init","response":{}}}'; echo '{"type":"system","subtype":"init","session_id":"sess-plain-1"}';;`, `*'"type":"user"'*) echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Hello"}]}}'; echo '${done}';;`, 'esac; done'].join('\n');
    const h = new HostResearch(paths(), () => watch, { launchCommand: () => `sh -c ${sq(cli)}` });
    const notes = join(home, 'notes');
    mkdirSync(notes, { recursive: true });
    // In a project the app knows here, and in a folder it does not.
    expect(h.projectsHere()).toEqual([{ id: 'p1', name: 'shop', dir }]);
    const inProject = h.newPlain({ projectId: 'p1', provider: 'claude', isolate: false });
    const t = h.newPlain({ path: `${notes}/`, provider: 'claude', isolate: false });
    expect(inProject).toMatchObject({ projectId: 'p1', cwd: dir, host: 'neptune' });
    expect(t).toMatchObject({ projectId: `path:${notes}`, cwd: notes });
    expect(() => h.newPlain({ path: join(home, 'nope'), provider: 'claude', isolate: false })).toThrow('not on this machine');
    // Shown before its CLI runs (nothing said yet), not as a team's.
    const a = h.agents().find((x) => x.task.taskId === t.taskId)!;
    expect(a).toMatchObject({ research: { plain: true, dir: notes, project: 'notes' }, runId: '' });
    expect(h.lookAt(t.taskId)).toMatchObject({ phase: 'idle', said: [] });
    // Its first message starts its CLI, without the research tools.
    expect(h.tell(t.taskId, 'Say hello.')).toBe('started');
    await until(() => !!h.launched().find((l) => l.task.taskId === t.taskId)?.runId, 'its CLI started');
    const l = h.launched().find((x) => x.task.taskId === t.taskId)!;
    runs.push(l.runId);
    expect(l).toMatchObject({ sessionId: 'sess-plain-1', protocol: 'claude', plain: { dir: notes } });
    expect(h.launched().filter((x) => x.task.taskId === t.taskId)).toHaveLength(1);
    await until(() => out(l.runId).includes('"result":"ok"'), 'its first turn');
  });

  it('serves the tools over HTTP for the MCP bridges, by agent', async () => {
    setWatch([{ taskId: 't-ada', alias: 'Ada', protocol: 'acp', task: task('t-ada', 'Ada', 'antigravity') }]);
    const file = join(paths().base, 'tools.json');
    const server = await serveTools(host, file);
    try {
      const { port, token } = JSON.parse(readFileSync(file, 'utf8'));
      const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      const list = await (await fetch(`http://127.0.0.1:${port}/tools?task=t-ada`, { headers: auth })).json();
      expect(list.map((t: { name: string }) => t.name)).toContain('research_record');
      expect((await fetch(`http://127.0.0.1:${port}/tools?task=t-ada`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
      const r = await (await fetch(`http://127.0.0.1:${port}/call`, { method: 'POST', headers: auth, body: JSON.stringify({ task: 't-ada', name: 'research_overview', arguments: {} }) })).json();
      expect(r.text).toContain('Tuning');
      const stranger = await (await fetch(`http://127.0.0.1:${port}/call`, { method: 'POST', headers: auth, body: JSON.stringify({ task: 't-nobody', name: 'research_overview', arguments: {} }) })).json();
      expect(stranger.isError).toBe(true);
      // The Python MCP bridge with the app out of reach (its tunnel gone) falls back to this server, as the agent.
      const { PY_BRIDGE } = await import('../../src/main/providers/acp-mcp');
      const bridge = join(home, 'bridge.py');
      writeFileSync(bridge, PY_BRIDGE);
      const replies = await new Promise<string>((resolve) => {
        const p = spawn('python3', [bridge], { env: { ...process.env, HOME: home, AMW_MCP_URL: 'http://127.0.0.1:9', AMW_MCP_TOKEN: 'x', AMW_TASK_ID: 't-ada' } });
        let got = '';
        p.stdout.on('data', (d) => (got += d));
        p.on('close', () => resolve(got));
        p.stdin.end(
          [
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
            JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'research_overview', arguments: {} } }),
          ].join('\n') + '\n',
        );
      });
      const [listed, called] = replies.trim().split('\n').map((l) => JSON.parse(l));
      expect(listed.result.tools.map((t: { name: string }) => t.name)).toContain('research_tell');
      expect(called.result).toMatchObject({ isError: false });
      expect(called.result.content[0].text).toContain('Tuning');
    } finally {
      server.close();
    }
  });
});
