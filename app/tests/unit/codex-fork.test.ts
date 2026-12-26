import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A fake `codex app-server`: answers JSON-RPC requests by method and records them.
type Req = { id?: number; method: string; params?: Record<string, unknown> };
const calls: Array<{ method: string; params: Record<string, unknown>; cwd: string }> = [];
let handlers: Record<string, (params: Record<string, unknown>) => unknown> = {};

function fakeAppServer(cwd: string) {
  const proc = new EventEmitter() as EventEmitter & { stdin: Writable; stdout: PassThrough; stderr: PassThrough; pid?: number };
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  let buf = '';
  proc.stdin = new Writable({
    write(chunk, _enc, done) {
      buf += chunk.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, nl)) as Req;
        buf = buf.slice(nl + 1);
        if (msg.id === undefined) continue; // a notification (initialized)
        calls.push({ method: msg.method, params: msg.params ?? {}, cwd });
        const handler = handlers[msg.method];
        const reply = handler ? { id: msg.id, result: handler(msg.params ?? {}) } : { id: msg.id, error: { code: -32601, message: `no ${msg.method}` } };
        proc.stdout.write(`${JSON.stringify(reply)}\n`);
      }
      done();
    },
  });
  return proc;
}

vi.mock('node:child_process', async (orig) => ({
  ...(await orig<typeof import('node:child_process')>()),
  spawn: vi.fn((_cmd: string, _args: string[], opts: { cwd: string }) => fakeAppServer(opts.cwd)),
}));
vi.mock('../../src/main/util/exec', async (orig) => ({
  ...(await orig<typeof import('../../src/main/util/exec')>()),
  findExecutable: () => '/fake/bin/codex',
  needsShell: () => false,
}));

const text = (t: string) => [{ type: 'text', text: t, text_elements: [] }];
// A saved thread: the first turn opens with Codex's AGENTS.md preamble, the second has a prompt
// steered in while it ran, the third is a turn without a typed prompt.
const turns = [
  {
    id: 'turn-1',
    status: 'completed',
    items: [
      { type: 'userMessage', id: 'i1', content: text('# AGENTS.md instructions for /repo\n\nBe brief.') },
      { type: 'userMessage', id: 'i2', content: text('Remember the codeword KIWI-3.') },
      { type: 'agentMessage', id: 'i3', text: 'ok' },
    ],
  },
  {
    id: 'turn-2',
    status: 'interrupted',
    items: [
      { type: 'userMessage', id: 'i4', content: text('<environment_context>cwd</environment_context>\nThe codeword is now PLUM-9.') },
      { type: 'userMessage', id: 'i5', content: text('(steered) and reply with ok') },
      { type: 'agentMessage', id: 'i6', text: 'ok' },
    ],
  },
  { id: 'turn-3', status: 'completed', items: [{ type: 'agentMessage', id: 'i7', text: 'compacted' }] },
  { id: 'turn-4', status: 'completed', items: [{ type: 'userMessage', id: 'i8', content: text('What is the codeword?') }] },
];

beforeEach(() => {
  calls.length = 0;
  handlers = {
    initialize: () => ({ userAgent: 'fake' }),
    'skills/list': () => ({ data: [] }),
    'thread/read': () => ({ thread: { id: 'thread-a', turns } }),
    'thread/fork': () => ({ thread: { id: 'thread-fork', turns: [] }, cwd: '/wt/fork', model: 'gpt', modelProvider: 'openai', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: { type: 'readOnly' } }),
    'thread/name/set': () => ({}),
  };
});

describe('Codex network preference', () => {
  it.each(['thread/start', 'thread/resume'])('keeps the permission profile on %s', async (method) => {
    const { CodexAdapter } = await import('../../src/main/providers/codex');
    handlers[method] = () => ({ thread: { id: 'thread-a', turns: [] } });
    const session = new CodexAdapter().createSession({
      cwd: '/tmp', title: 'Network check', codexNetwork: true, permissionMode: 'ask', additionalDirectories: ['/scratch'],
      ...(method === 'thread/resume' ? { resumeNativeSessionId: 'thread-a' } : {}),
    }, () => {});
    try {
      await session.start();
      const params = calls.find((c) => c.method === method)?.params;
      expect(params).toMatchObject({
        approvalPolicy: 'untrusted', approvalsReviewer: 'user',
        config: { default_permissions: 'amw', permissions: { amw: {
          extends: ':workspace', network: { enabled: true }, filesystem: { '/scratch': 'write' },
        } } },
      });
      expect(params).not.toHaveProperty('sandbox');
    } finally {
      await session.close();
    }
  });

  it('preserves the remote bridge and keeps a lead read-only even with extra roots', async () => {
    const { workspaceSandbox } = await import('../../src/main/providers/codex');
    const mcp = { command: 'python3', args: ['bridge.py'] };
    const opts = workspaceSandbox('/srv', 'host', ['/scratch'], { network: true, readOnly: true, mcp });
    expect(opts).toEqual({ config: {
      default_permissions: 'amw',
      permissions: { amw: { extends: ':read-only', filesystem: {}, network: { enabled: true } } },
      mcp_servers: { research: { ...mcp, default_tools_approval_mode: 'approve' } },
    } });
    expect(workspaceSandbox('/srv', 'host')).toEqual({ sandbox: 'workspace-write' });
    expect(workspaceSandbox('/srv', 'host', [], { readOnly: true })).toEqual({ sandbox: 'read-only' });
  });

  it('retains private folder denies and only accepts explicit boolean settings', async () => {
    const { workspaceSandbox } = await import('../../src/main/providers/codex');
    const { privateFolders } = await import('../../src/main/private-folders');
    const { ipcSchemas } = await import('../../src/shared/ipc');
    const schema = ipcSchemas['settings:update'];
    expect(schema.parse({ codexNetwork: true })).toEqual({ codexNetwork: true });
    expect(schema.safeParse({ codexNetwork: 'false' }).success).toBe(false);
    for (const dir of privateFolders('/tmp')) {
      expect(workspaceSandbox('/tmp', undefined, [], { network: true })).toMatchObject({
        config: { permissions: { amw: { filesystem: { [dir]: 'deny' } } } },
      });
    }
  });
});

describe('Codex forking through app-server', () => {
  it('fork points are the typed prompts that start a turn, each keeping the turns before it', async () => {
    const { CodexAdapter } = await import('../../src/main/providers/codex');
    const points = await new CodexAdapter().forkPoints('thread-a', '/does/not/exist');
    expect(points).toEqual([
      { upToMessageId: 'turn-1', prompt: 'The codeword is now PLUM-9.' },
      { upToMessageId: 'turn-3', prompt: 'What is the codeword?' },
    ]);
    expect(calls.find((c) => c.method === 'thread/read')?.params).toEqual({ threadId: 'thread-a', includeTurns: true });
  });

  it('forkSession forks through the chosen turn into the fork’s own folder, and names it', async () => {
    const { CodexAdapter } = await import('../../src/main/providers/codex');
    const id = await new CodexAdapter().forkSession('thread-a', { cwd: '/repo', targetCwd: '/tmp', upToMessageId: 'turn-1', title: 'Codewords (fork)' });
    expect(id).toBe('thread-fork');
    const fork = calls.find((c) => c.method === 'thread/fork')!;
    expect(fork.params).toEqual({ threadId: 'thread-a', cwd: '/tmp', excludeTurns: true, lastTurnId: 'turn-1' });
    // The app-server runs in the fork's folder.
    expect(fork.cwd).toBe('/tmp');
    expect(calls.find((c) => c.method === 'thread/name/set')?.params).toEqual({ threadId: 'thread-fork', name: 'Codewords (fork)' });
  });

  it('forkSession without a fork point copies the whole thread, in the original folder when no target is given', async () => {
    const { CodexAdapter } = await import('../../src/main/providers/codex');
    delete handlers['thread/name/set']; // naming fails (an RPC error): the fork still stands
    await expect(new CodexAdapter().forkSession('thread-a', { cwd: '/tmp', title: 'x' })).resolves.toBe('thread-fork');
    expect(calls.find((c) => c.method === 'thread/fork')?.params).toEqual({ threadId: 'thread-a', cwd: '/tmp', excludeTurns: true });
  });

  it('a failed fork is an error, not an empty id', async () => {
    const { CodexAdapter } = await import('../../src/main/providers/codex');
    handlers['thread/fork'] = () => ({ thread: {} });
    await expect(new CodexAdapter().forkSession('thread-a', { cwd: '/tmp' })).rejects.toThrow(/did not return/);
  });
});

describe('deleting a Codex conversation', () => {
  it('asks Codex to delete the thread (its own records), and removes the rollout if one is left', async () => {
    const { mkdirSync, mkdtempSync, writeFileSync, existsSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { CodexAdapter } = await import('../../src/main/providers/codex');
    const home = mkdtempSync(`${tmpdir()}/amw-cx-del-`);
    const before = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    try {
      const day = `${home}/sessions/2026/11/29`;
      mkdirSync(day, { recursive: true });
      const id = '0b5f3c1e-1111-4222-8333-944445555666';
      const file = `${day}/rollout-2026-11-29T10-00-00-${id}.jsonl`;
      writeFileSync(file, '{}');
      writeFileSync(`${day}/rollout-2026-11-29T10-00-00-another-0000.jsonl`, '{}');
      calls.length = 0;
      handlers = { initialize: () => ({}), 'thread/delete': () => ({}) };
      await new CodexAdapter().deleteSession(id, '/tmp');
      expect(calls.map((c) => c.method)).toEqual(['initialize', 'thread/delete']);
      expect(calls[1].params).toEqual({ threadId: id });
      expect(existsSync(file)).toBe(false);
      expect(existsSync(`${day}/rollout-2026-11-29T10-00-00-another-0000.jsonl`)).toBe(true);
      // An older Codex without thread/delete: the rollout file still goes.
      writeFileSync(file, '{}');
      handlers = { initialize: () => ({}) };
      await new CodexAdapter().deleteSession(id, '/tmp');
      expect(existsSync(file)).toBe(false);
    } finally {
      if (before === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = before;
    }
  });
});
