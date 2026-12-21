import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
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
  readonly provider = 'antigravity' as const;
  readonly startedArgs: StartArgs[] = [];
  readonly responded: Array<{ requestId: string; decision?: string }> = [];
  emitFn?: (ev: ProviderEvent) => void;

  async capabilities(): Promise<ProviderCapabilities> {
    return {
      provider: 'antigravity',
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

  createSession(args: StartArgs, emit: (ev: ProviderEvent) => void): ProviderSession {
    this.startedArgs.push(args);
    this.emitFn = emit;
    const self = this;
    return {
      provider: 'antigravity',
      nativeSessionId: () => 'stub-agy-1',
      async start() {
        emit({ type: 'sessionStarted', nativeSessionId: 'stub-agy-1', resumed: false });
      },
      async send() {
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
