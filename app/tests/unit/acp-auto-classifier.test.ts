import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildAutoClassifyPrompt, parseAutoClassifyJson, type AutoClassifyInput } from '../../src/main/providers/acp-classifier';
import type { ProviderCapabilities } from '../../src/shared/types';
import type { ProviderAdapter, ProviderEvent, ProviderSession, StartArgs } from '../../src/main/providers/types';
import { Workspace } from '../../src/main/workspace';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
});

async function until(cond: () => boolean, timeoutMs = 4000) {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

function gitRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'amw-acpcls-repo-'));
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo });
  return repo;
}

class StubAcpAdapter implements ProviderAdapter {
  constructor(readonly provider: 'antigravity' | 'codex' | 'claude' = 'antigravity') {}
  readonly startedArgs: StartArgs[] = [];
  readonly responded: Array<{ requestId: string; decision?: string }> = [];
  readonly history: Extract<ProviderEvent, { type: 'transcriptItem' }>[] = [];
  resume = true;
  emitFn?: (ev: ProviderEvent) => void;

  async capabilities(): Promise<ProviderCapabilities> {
    return {
      provider: this.provider,
      available: true,
      createSession: true,
      resumeHistorical: false,
      importHistory: false,
      structuredApprovals: true,
      structuredQuestions: false,
      attachExternalRunning: false,
      readOnlyMonitor: false,
      sideQuestions: false,
    };
  }

  async discoverSessions() {
    return [];
  }

  async readHistory() {
    return this.history;
  }

  async forkPoints() {
    return this.history.slice(1).map((entry, index) => ({ upToMessageId: this.history[index].itemId, prompt: entry.text }));
  }

  createSession(args: StartArgs, emit: (ev: ProviderEvent) => void): ProviderSession {
    this.startedArgs.push(args);
    this.emitFn = emit;
    const self = this;
    return {
      provider: this.provider,
      nativeSessionId: () => 'stub-agy-1',
      async start() {
        emit({ type: 'sessionStarted', nativeSessionId: self.resume ? 'stub-agy-1' : 'stub-agy-2', resumed: !!args.resumeNativeSessionId && self.resume });
      },
      async send(text) {
        self.history.push({ type: 'transcriptItem', itemId: `user-${self.history.length}`, role: 'user', text, history: true });
        emit({ type: 'turnStarted' });
        return 'turn';
      },
      async respond(requestId, response) {
        self.responded.push({ requestId, decision: response.decision });
      },
      async interrupt() {},
      async close() {},
    };
  }
}

describe('ACP Auto-Mode classifier helpers', () => {
  it('parses strict JSON and rejects invalid decisions', () => {
    expect(parseAutoClassifyJson('{"decision":"allow","reason":"Matches user request"}')).toEqual({
      decision: 'allow',
      reason: 'Matches user request',
    });
    expect(parseAutoClassifyJson('```json\n{"decision":"ask","reason":"Pushes to remote without explicit request"}\n```')).toEqual({
      decision: 'ask',
      reason: 'Pushes to remote without explicit request',
    });
    expect(parseAutoClassifyJson('{"decision":"deny"}')).toBeNull();
    expect(parseAutoClassifyJson('not json at all')).toBeNull();
  });

  it('includes workspace, recent user instructions, prior approvals, and command in classifier prompt', () => {
    const prompt = buildAutoClassifyPrompt({
      cwd: '/tmp/wt',
      worktreeBranch: 'feat/test',
      recentUserMessages: ['Fix the bug and run npm test'],
      recentlyApproved: ['$ git add .'],
      headline: 'Run command: npm test',
      command: 'npm test',
    });
    expect(prompt).toContain('/tmp/wt (git worktree branch: feat/test)');
    expect(prompt).toContain('Fix the bug and run npm test');
    expect(prompt).toContain('$ git add .');
    expect(prompt).toContain('npm test');
  });

  it('keeps older authorization and its trailing limits, with proposals marked as context only', () => {
    const authority = `Allow the proposed build and test workflow. ${'Details. '.repeat(80)}Do not publish or spend money.`;
    const prompt = buildAutoClassifyPrompt({
      cwd: '/tmp/project', recentUserMessages: [authority, 'Progress?', 'Continue', 'What is left?'],
      recentAgentMessages: ['I propose building and testing the project.'],
      recentlyApproved: [], headline: 'Run command: npm test',
    });
    expect(prompt).toContain(authority);
    expect(prompt).toContain('NOT user authorization');
    expect(prompt).toContain('I propose building and testing the project.');
  });
});

function approval(requestId: string, command = 'npm test'): Extract<ProviderEvent, { type: 'approvalRequested' }> {
  return {
    type: 'approvalRequested', requestId, headline: `Run command: ${command}`, details: '',
    options: [{ id: 'allow_once', label: 'Allow once', kind: 'allow_once' }, { id: 'reject_once', label: 'Deny', kind: 'reject_once' }],
    preview: [{ type: 'terminal', command, output: '' }],
  };
}

async function classifierWorkspace(classifier: (input: AutoClassifyInput) => Promise<{ decision: 'allow' | 'ask' } | null>) {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-acpcls-data-'));
  const adapter = new StubAcpAdapter();
  const workspace = new Workspace({ dataDir, adapters: { antigravity: adapter }, noMonitors: true, autoClassifier: classifier });
  opened.push(workspace);
  const project = await workspace.addProject(gitRepo(), 'demo');
  const task = await workspace.createTask({ projectId: project.projectId, provider: 'antigravity', isolate: false, instruction: 'Build and test this project.' });
  return { dataDir, adapter, workspace, task };
}

describe('ACP conversational authorization and persisted session grants', () => {
  it('applies a session-wide program grant to matching requests already waiting, without approving other programs', async () => {
    const { adapter, workspace, task } = await classifierWorkspace(async () => ({ decision: 'ask' }));
    await workspace.setPermissionMode(task.taskId, 'ask');
    const first = approval('first', 'npm run build');
    first.options.push({ id: 'amw-allow-program:npm', label: 'Allow npm commands for this session', kind: 'allow_always' });
    for (const request of [first, approval('second', 'npm test'), approval('other', 'gh pr create --fill')]) adapter.emitFn!(request);
    await until(() => workspace.snapshot().attention.filter((item) => item.state === 'open').length === 3);
    const pending = workspace.snapshot().attention.find((item) => item.providerRequestId === 'first')!;
    await workspace.respondAttention(pending.id, 'amw-allow-program:npm');
    expect(adapter.responded).toEqual([
      { requestId: 'first', decision: 'amw-allow-program:npm' }, { requestId: 'second', decision: 'allow_once' },
    ]);
    expect(workspace.snapshot().attention.filter((item) => item.state === 'open').map((item) => item.providerRequestId)).toEqual(['other']);
  });

  it('rechecks a waiting request using supplementary consent and the proposal without treating peer messages as consent', async () => {
    const inputs: AutoClassifyInput[] = [];
    const authority = '这批构建和测试操作全部同意，不用再逐条问我。';
    const { adapter, workspace, task } = await classifierWorkspace(async (input) => {
      inputs.push(input);
      return { decision: input.recentUserMessages.includes(authority) ? 'allow' : 'ask' };
    });
    adapter.emitFn!({ type: 'transcriptItem', itemId: 'proposal', role: 'assistant', text: '接下来构建项目并运行测试。' });
    adapter.emitFn!(approval('pending'));
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'pending'));
    await workspace.send(task.taskId, authority, 'agent');
    await workspace.send(task.taskId, authority, 'main');
    expect(inputs).toHaveLength(1);
    await workspace.send(task.taskId, authority, 'text');
    await until(() => adapter.responded.length === 1);
    expect(adapter.responded[0]).toEqual({ requestId: 'pending', decision: 'allow_once' });
    expect(workspace.snapshot().attention.find((item) => item.providerRequestId === 'pending')?.state).toBe('resolved');
    expect(inputs.at(-1)?.recentAgentMessages).toContain('接下来构建项目并运行测试。');
    for (const text of ['进度如何？', '继续', '测试结果呢？', '还有什么？']) await workspace.send(task.taskId, text, 'text');
    adapter.emitFn!(approval('followup'));
    await until(() => adapter.responded.length === 2);
    expect(inputs.at(-1)?.recentUserMessages).toContain(authority);
  });

  it('discards an in-flight allow when newer user restrictions arrive', async () => {
    let finish!: (result: { decision: 'allow' }) => void;
    const inputs: AutoClassifyInput[] = [];
    const { adapter, workspace, task } = await classifierWorkspace(async (input) => {
      inputs.push(input);
      if (inputs.length === 1) return new Promise((resolve) => { finish = resolve; });
      return { decision: 'ask' };
    });
    adapter.emitFn!(approval('inflight'));
    await until(() => inputs.length === 1);
    await workspace.send(task.taskId, '先不要运行测试，每一步先问我。', 'text');
    finish({ decision: 'allow' });
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'inflight'));
    expect(inputs.at(-1)?.recentUserMessages.at(-1)).toContain('先不要运行测试');
    expect(adapter.responded).toHaveLength(0);
  });

  it('does not answer twice if the user clicks a waiting request while it is being rechecked', async () => {
    let finish!: (result: { decision: 'allow' }) => void;
    let calls = 0;
    const { adapter, workspace, task } = await classifierWorkspace(async () => {
      if (++calls === 1) return { decision: 'ask' };
      return new Promise((resolve) => { finish = resolve; });
    });
    adapter.emitFn!(approval('manual'));
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'manual'));
    await workspace.send(task.taskId, '同意运行测试。', 'text');
    await until(() => calls === 2);
    const pending = workspace.snapshot().attention.find((item) => item.providerRequestId === 'manual')!;
    await workspace.respondAttention(pending.id, 'reject_once');
    finish({ decision: 'allow' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(adapter.responded).toEqual([{ requestId: 'manual', decision: 'reject_once' }]);
  });

  it('persists program, folder and action grants and restores them only when resuming the same conversation', async () => {
    const { adapter, workspace, task, dataDir } = await classifierWorkspace(async () => ({ decision: 'ask' }));
    const programRequest = approval('program', 'npm run build');
    programRequest.options.push({ id: 'amw-allow-program:npm', label: 'Allow npm commands for this session', kind: 'allow_always' });
    adapter.emitFn!(programRequest);
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'program'));
    await workspace.respondAttention(workspace.snapshot().attention.find((item) => item.providerRequestId === 'program')!.id, 'amw-allow-program:npm');
    const folderRequest = approval('folder');
    folderRequest.details = '/tmp/allowed-output';
    folderRequest.options.push({ id: 'amw-allow-folder', label: 'Allow this folder for this session', kind: 'allow_always' });
    adapter.emitFn!(folderRequest);
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'folder'));
    await workspace.respondAttention(workspace.snapshot().attention.find((item) => item.providerRequestId === 'folder')!.id, 'amw-allow-folder');
    await workspace.shutdown();
    opened.splice(opened.indexOf(workspace), 1);
    const saved = JSON.parse(readFileSync(join(dataDir, 'workspace.json'), 'utf8'));
    expect(saved.tasks.find((entry: { taskId: string }) => entry.taskId === task.taskId)).toMatchObject({
      allowPrograms: { programs: ['npm'] }, allowFolders: { folders: ['/tmp/allowed-output'] }, approvedActions: { items: expect.arrayContaining(['$ npm run build']) },
    });
    const savedTask = saved.tasks.find((entry: { taskId: string }) => entry.taskId === task.taskId);
    const savedSession = saved.sessions.find((entry: { localId: string }) => entry.localId === savedTask.sessionLocalId);
    saved.sessions.push({ ...savedSession, localId: 'reconnected-before-upgrade' });
    savedTask.sessionLocalId = 'reconnected-before-upgrade';
    writeFileSync(join(dataDir, 'workspace.json'), JSON.stringify(saved));
    const resumedAdapter = new StubAcpAdapter();
    const inputs: AutoClassifyInput[] = [];
    const resumed = new Workspace({ dataDir, adapters: { antigravity: resumedAdapter }, noMonitors: true, autoClassifier: async (input) => { inputs.push(input); return { decision: 'ask' }; } });
    opened.push(resumed);
    await resumed.send(task.taskId, 'Continue.', 'text');
    expect(resumedAdapter.startedArgs[0]).toMatchObject({ resumeNativeSessionId: 'stub-agy-1', allowPrograms: ['npm'], allowFolders: ['/tmp/allowed-output'] });
    resumedAdapter.emitFn!(approval('after-restart'));
    await until(() => inputs.length === 1);
    expect(inputs[0].recentlyApproved).toContain('$ npm run build');
    resumedAdapter.emitFn!({ type: 'requestResolved', requestId: 'after-restart', reason: 'cancelled' });
    resumedAdapter.emitFn!({ type: 'turnCompleted', status: 'completed', finalText: '' });
    await resumed.shutdown();
    opened.splice(opened.indexOf(resumed), 1);
    const newAdapter = new StubAcpAdapter();
    newAdapter.resume = false;
    const freshInputs: AutoClassifyInput[] = [];
    const fresh = new Workspace({ dataDir, adapters: { antigravity: newAdapter }, noMonitors: true, autoClassifier: async (input) => { freshInputs.push(input); return { decision: 'ask' }; } });
    opened.push(fresh);
    await fresh.send(task.taskId, 'Continue again.', 'text');
    newAdapter.emitFn!(approval('new-session'));
    await until(() => freshInputs.length === 1);
    expect(freshInputs[0].recentlyApproved).toEqual([]);
  });
});

describe('portable task authorization across CLIs', () => {
  it('carries semantic authorization from agy to Codex to Claude, but never native option ids or blanket session rules', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-cross-cli-auth-'));
    const adapters = { antigravity: new StubAcpAdapter(), codex: new StubAcpAdapter('codex'), claude: new StubAcpAdapter('claude') };
    const inputs: AutoClassifyInput[] = [];
    const workspace = new Workspace({ dataDir, adapters, noMonitors: true, autoClassifier: async (input) => {
      inputs.push(input);
      return { decision: input.authorizedScopes?.length && !input.recentUserMessages.at(-1)?.includes('先不要') ? 'allow' : 'ask' };
    } });
    opened.push(workspace);
    const project = await workspace.addProject(gitRepo(), 'demo');
    const authority = '同意这一批构建和测试，不要部署，也不要新增费用。';
    const source = await workspace.createTask({ projectId: project.projectId, provider: 'antigravity', isolate: false, instruction: authority });
    const request = approval('source-build', 'npm run build');
    request.options.push({ id: 'amw-allow-program:npm', label: 'Allow npm commands for this session', kind: 'allow_always' });
    adapters.antigravity.emitFn!(request);
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === request.requestId));
    await workspace.respondAttention(workspace.snapshot().attention.find((item) => item.providerRequestId === request.requestId)!.id, 'amw-allow-program:npm');
    adapters.antigravity.emitFn!({ type: 'turnCompleted', status: 'completed', finalText: '' });
    const codex = await workspace.forkTask(source.taskId, { provider: 'codex', isolate: false });
    expect(codex.authorizationContext).toMatchObject({ projectId: project.projectId, cwd: source.cwd, sourceTaskId: source.taskId, instructions: [authority] });
    expect(codex.allowPrograms).toBeUndefined();
    await workspace.send(codex.taskId, '继续原来的任务。', 'text');
    expect(adapters.codex.startedArgs[0].allowPrograms).toBeUndefined();
    const codexRequest = approval('codex-test');
    codexRequest.options[0].id = 'codex-accept';
    adapters.codex.emitFn!(codexRequest);
    await until(() => adapters.codex.responded.length === 1);
    expect(adapters.codex.responded[0]).toEqual({ requestId: 'codex-test', decision: 'codex-accept' });
    expect(inputs.at(-1)?.authorizedScopes).toContain('The user allowed npm commands for this conversation.');
    expect(inputs.at(-1)?.recentUserMessages).toContain(authority);
    expect(buildAutoClassifyPrompt(inputs.at(-1)!)).toContain('not native permission rules');
    await workspace.send(codex.taskId, '先不要运行了，接下来每步问我。', 'text');
    adapters.codex.emitFn!(approval('codex-revoked'));
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'codex-revoked'));
    expect(inputs.at(-1)?.recentUserMessages.at(-1)).toContain('先不要');
    await workspace.respondAttention(workspace.snapshot().attention.find((item) => item.providerRequestId === 'codex-revoked')!.id, 'reject_once');
    adapters.codex.emitFn!({ type: 'turnCompleted', status: 'completed', finalText: '' });
    const claude = await workspace.forkTask(codex.taskId, { provider: 'claude', isolate: false });
    await workspace.send(claude.taskId, '先不要运行，保持刚才的限制。', 'text');
    adapters.claude.emitFn!(approval('claude-revoked'));
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'claude-revoked'));
    expect(inputs.at(-1)?.recentUserMessages).toContain(authority);
    expect(inputs.at(-1)?.recentUserMessages).toContain('先不要运行了，接下来每步问我。');
    expect(adapters.claude.responded).toHaveLength(0);
    const savedScope = claude.authorizationContext;
    await workspace.shutdown();
    opened.splice(opened.indexOf(workspace), 1);
    const saved = JSON.parse(readFileSync(join(dataDir, 'workspace.json'), 'utf8'));
    expect(saved.tasks.find((entry: { taskId: string }) => entry.taskId === claude.taskId).authorizationContext).toEqual(savedScope);
  });

  it('does not transfer authorization to a rewind, isolated checkout, unrelated task, or changed folder', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-cross-cli-boundary-'));
    const adapters = { antigravity: new StubAcpAdapter(), codex: new StubAcpAdapter('codex') };
    const inputs: AutoClassifyInput[] = [];
    const workspace = new Workspace({ dataDir, adapters, noMonitors: true, autoClassifier: async (input) => { inputs.push(input); return { decision: 'allow' }; } });
    opened.push(workspace);
    const project = await workspace.addProject(gitRepo(), 'demo');
    const source = await workspace.createTask({ projectId: project.projectId, provider: 'antigravity', isolate: false, instruction: 'Build the project.' });
    await workspace.send(source.taskId, 'Allow this workflow.', 'text');
    adapters.antigravity.emitFn!({ type: 'turnCompleted', status: 'completed', finalText: '' });
    const rewound = await workspace.forkTask(source.taskId, { provider: 'codex', isolate: false, upToMessageId: 'user-0' });
    const isolated = await workspace.forkTask(source.taskId, { provider: 'codex', isolate: true });
    const unrelated = await workspace.createTask({ projectId: project.projectId, provider: 'codex', isolate: false });
    for (const task of [rewound, isolated, unrelated]) expect(task.authorizationContext).toBeUndefined();
    await workspace.send(unrelated.taskId, 'Start.', 'text');
    adapters.codex.emitFn!(approval('unrelated'));
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'unrelated'));
    expect(inputs).toHaveLength(0);
    const moved = await workspace.forkTask(source.taskId, { provider: 'codex', isolate: false });
    const other = await workspace.addProject(gitRepo(), 'other');
    const stored = (workspace as unknown as { store: { data: { tasks: Array<typeof moved> } } }).store.data.tasks.find((task) => task.taskId === moved.taskId)!;
    stored.cwd = other.rootPath;
    await workspace.send(moved.taskId, 'Continue.', 'text');
    adapters.codex.emitFn!(approval('other-folder'));
    await until(() => workspace.snapshot().attention.some((item) => item.providerRequestId === 'other-folder'));
    expect(inputs).toHaveLength(0);
  });
});

describe('Workspace ACP worktree sandbox, native allow_always memory, and Auto-Mode classifier', () => {
  it('passes worktree repoRoot/.git via sandboxDirs, auto-approves aligned commands via classifier, blocks destructive commands from classifier, and captures native allow_always', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-acpcls-data-'));
    const repo = gitRepo();
    const adapter = new StubAcpAdapter();
    const seenInputs: AutoClassifyInput[] = [];
    let nextVerdict: { decision: 'allow' | 'ask'; reason?: string } | null = {
      decision: 'allow',
      reason: 'Aligned with user request to run tests',
    };

    const ws = new Workspace({
      dataDir,
      adapters: { antigravity: adapter },
      noMonitors: true,
      autoClassifier: async (input) => {
        seenInputs.push(input);
        return nextVerdict;
      },
    });
    opened.push(ws);

    const p = await ws.addProject(repo, 'demo');
    const task = await ws.createTask({
      projectId: p.projectId,
      provider: 'antigravity',
      title: 'Fix and test',
      isolate: true,
      instruction: 'Fix the failing test and commit the fix',
    });
    await until(() => adapter.startedArgs.length === 1);

    // 1) Worktree shared `.git` directory is exposed to the CLI sandbox via sandboxDirs (NOT additionalDirectories)
    expect(adapter.startedArgs[0].sandboxDirs).toEqual([join(realpathSync(repo), '.git')]);
    expect(adapter.startedArgs[0].additionalDirectories).toBeUndefined();

    // 2) Auto-Mode classifier auto-allows a task-aligned command without interrupting the user
    adapter.emitFn!({
      type: 'approvalRequested',
      requestId: 'req-test-1',
      headline: 'Run command: npm test',
      details: '',
      options: [
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'reject_once', label: 'Deny', kind: 'reject_once' },
      ],
      highRisk: false,
      preview: [{ type: 'terminal', command: 'npm test', output: '' }],
    });
    await until(() => adapter.responded.some((r) => r.requestId === 'req-test-1'));
    expect(adapter.responded[0]).toEqual({ requestId: 'req-test-1', decision: 'allow_once' });
    expect(ws.snapshot().attention.filter((a) => a.state === 'open')).toHaveLength(0);
    expect(seenInputs[0].recentUserMessages).toContain('Fix the failing test and commit the fix');
    expect(ws.transcript(task.taskId).some((i) => i.role === 'system' && i.text.includes('Auto-allowed'))).toBe(true);

    // 3) Hard destructive guardrail NEVER invokes the classifier and always prompts the user
    const beforeCount = seenInputs.length;
    adapter.emitFn!({
      type: 'approvalRequested',
      requestId: 'req-force-push',
      headline: 'Run command: git push --force origin main',
      details: '',
      options: [
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'reject_once', label: 'Deny', kind: 'reject_once' },
      ],
      highRisk: false,
      preview: [{ type: 'terminal', command: 'git push --force origin main', output: '' }],
    });
    await until(() => ws.snapshot().attention.some((a) => a.providerRequestId === 'req-force-push' && a.state === 'open'));
    expect(seenInputs.length).toBe(beforeCount);
    // Deny it to keep queue clean
    const forceItem = ws.snapshot().attention.find((a) => a.providerRequestId === 'req-force-push')!;
    await ws.respondAttention(forceItem.id, 'reject_once');

    // 4) When classifier returns 'ask', user gets prompted; choosing native `allow_always` remembers `git` and records session approval
    nextVerdict = { decision: 'ask', reason: 'Needs user confirmation first' };
    adapter.emitFn!({
      type: 'approvalRequested',
      requestId: 'req-git-commit',
      headline: 'Run command: git commit -m "Fix\n\nDetails"',
      details: '',
      options: [
        { id: 'agy_always', label: 'Always allow', kind: 'allow_always' },
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'reject_once', label: 'Deny', kind: 'reject_once' },
      ],
      highRisk: false,
      preview: [{ type: 'terminal', command: 'git commit -m "Fix\n\nDetails"', output: '' }],
    });
    await until(() => ws.snapshot().attention.some((a) => a.providerRequestId === 'req-git-commit' && a.state === 'open'));
    const commitItem = ws.snapshot().attention.find((a) => a.providerRequestId === 'req-git-commit')!;
    await ws.respondAttention(commitItem.id, 'agy_always');
    // Native `allow_always` taught `git` to task.allowPrograms (even with a multiline commit message!)
    const updatedTask = ws.snapshot().tasks.find((t) => t.taskId === task.taskId)!;
    expect(updatedTask.allowPrograms?.programs).toContain('git');

    // 5) Next classifier invocation receives the user's prior approval in `recentlyApproved`
    nextVerdict = { decision: 'allow', reason: 'Follow-up to approved git workflow' };
    adapter.emitFn!({
      type: 'approvalRequested',
      requestId: 'req-followup',
      headline: 'Run command: gh pr create --fill',
      details: '',
      options: [
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'reject_once', label: 'Deny', kind: 'reject_once' },
      ],
      highRisk: false,
      preview: [{ type: 'terminal', command: 'gh pr create --fill', output: '' }],
    });
    await until(() => adapter.responded.some((r) => r.requestId === 'req-followup'));
    expect(seenInputs.at(-1)!.recentlyApproved.some((x) => x.includes('git commit'))).toBe(true);

    // 6) Switching to 'ask' mode disables the Auto-Mode classifier completely
    await ws.setPermissionMode(task.taskId, 'ask');
    const countBeforeAsk = seenInputs.length;
    adapter.emitFn!({
      type: 'approvalRequested',
      requestId: 'req-in-ask-mode',
      headline: 'Run command: npm test',
      details: '',
      options: [
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'reject_once', label: 'Deny', kind: 'reject_once' },
      ],
      highRisk: false,
      preview: [{ type: 'terminal', command: 'npm test', output: '' }],
    });
    await until(() => ws.snapshot().attention.some((a) => a.providerRequestId === 'req-in-ask-mode' && a.state === 'open'));
    expect(seenInputs.length).toBe(countBeforeAsk);
  });
});
