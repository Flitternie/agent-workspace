// A project folder reached through a symlink: the agent gets the real folder as its session cwd,
// so its own workspace checks (Antigravity's Auto and Accept-edits) see edits as inside it.
import { mkdirSync, mkdtempSync, existsSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { acpAgent } from '../../src/shared/acp-agents';
import { AcpAdapter } from '../../src/main/providers/acp';
import type { ProviderSession } from '../../src/main/providers/types';
import type { RemoteRunner } from '../../src/main/util/detached';

const FAKE = join(__dirname, '../fixtures/fake-acp-agent.mjs');
const spec = acpAgent('antigravity')!;
let logFile = '';
const sessions: ProviderSession[] = [];
let store = '';
beforeEach(() => {
  logFile = join(mkdtempSync(join(tmpdir(), 'amw-acp-link-log-')), 'log.jsonl');
  process.env.FAKE_ACP_LOG = logFile;
  store = mkdtempSync(join(tmpdir(), 'amw-acp-link-store-'));
  process.env.FAKE_ACP_DIR = store;
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  delete process.env.FAKE_ACP_LOAD;
  delete process.env.FAKE_ACP_DIR;
});
const received = () =>
  existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> }) : [];

function linkedFolder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'amw-acp-link-')));
  const real = join(root, 'data', 'project');
  mkdirSync(real, { recursive: true });
  const link = join(root, 'home-project');
  symlinkSync(real, link, process.platform === 'win32' ? 'junction' : undefined);
  return { real, link };
}

it('starts the session in the real folder when the project folder is a symlink', async () => {
  const { real, link } = linkedFolder();
  const adapter = new AcpAdapter(spec, { command: ['node', FAKE] });
  const session = adapter.createSession({ cwd: link, title: 't', permissionMode: 'auto' }, () => {});
  sessions.push(session);
  await session.start();
  const created = received().find((m) => m.method === 'session/new');
  expect(created?.params?.cwd).toBe(real);
});

it('resolves a folder on a host once, and keeps the folder as given when that fails', async () => {
  const calls: string[] = [];
  const runner = (stdout: string, code = 0): RemoteRunner => ({
    spawn: () => {
      throw new Error('not used');
    },
    run: async (command) => {
      calls.push(command);
      return { code, stdout, stderr: '' };
    },
  });
  const adapter = new AcpAdapter(spec, { runner: () => runner('/data/syx/Project\n') });
  expect(await adapter.physicalCwd('/home/me/Project', 'devbox')).toBe('/data/syx/Project');
  expect(await adapter.physicalCwd('/home/me/Project', 'devbox')).toBe('/data/syx/Project');
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("cd -P -- '/home/me/Project'");
  const failing = new AcpAdapter(spec, { runner: () => runner('', 1) });
  expect(await failing.physicalCwd('/home/me/Missing', 'devbox')).toBe('/home/me/Missing');
  expect(await adapter.physicalCwd('~', 'devbox')).toBe('~');
});

const runnerOf = (run: (command: string) => Promise<{ code: number; stdout: string; stderr: string }>): RemoteRunner => ({
  spawn: () => {
    throw new Error('not used');
  },
  run,
});

it('asks again after a failed lookup instead of keeping the folder as given', async () => {
  const replies: Array<() => Promise<{ code: number; stdout: string; stderr: string }>> = [
    () => Promise.reject(new Error('ssh: connection timed out')),
    async () => ({ code: 255, stdout: '', stderr: 'Connection reset' }),
    async () => ({ code: 0, stdout: '/data/syx/Project\n', stderr: '' }),
  ];
  let calls = 0;
  const adapter = new AcpAdapter(spec, { runner: () => runnerOf(() => replies[calls++]()) });
  expect(await adapter.physicalCwd('/home/me/Project', 'devbox')).toBe('/home/me/Project');
  expect(await adapter.physicalCwd('/home/me/Project', 'devbox')).toBe('/home/me/Project');
  expect(await adapter.physicalCwd('/home/me/Project', 'devbox')).toBe('/data/syx/Project');
  expect(await adapter.physicalCwd('/home/me/Project', 'devbox')).toBe('/data/syx/Project');
  expect(calls).toBe(3);
});

it('takes the last line of the lookup, after a login banner', async () => {
  const adapter = new AcpAdapter(spec, { runner: () => runnerOf(async () => ({ code: 0, stdout: 'Welcome to devbox\nLast login: today\n/data/syx/Project\n', stderr: '' })) });
  expect(await adapter.physicalCwd('/home/me/Project', 'devbox')).toBe('/data/syx/Project');
  const odd = new AcpAdapter(spec, { runner: () => runnerOf(async () => ({ code: 0, stdout: '/etc/motd\nnot a folder\n', stderr: '' })) });
  expect(await odd.physicalCwd('/home/me/Project', 'devbox')).toBe('/home/me/Project');
});

/** A conversation the fake agent saved under `cwd`. */
function saved(cwd: string): string {
  const id = `fake-saved-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(join(store, `${id}.json`), JSON.stringify({ id, cwd, model: 'fake-small', mode: 'default', history: [], turns: 0 }));
  return id;
}

it('reopens a conversation saved under the link path when the agent does not find it in the real folder', async () => {
  const { real, link } = linkedFolder();
  process.env.FAKE_ACP_LOAD = 'strict';
  const id = saved(link);
  const said: string[] = [];
  const adapter = new AcpAdapter(spec, { command: ['node', FAKE] });
  const session = adapter.createSession({ cwd: link, title: 't', permissionMode: 'auto', resumeNativeSessionId: id }, (e) => {
    if (e.type === 'transcriptItem' && e.role === 'system') said.push(e.text);
  });
  sessions.push(session);
  await session.start();
  const loads = received().filter((m) => m.method === 'session/load');
  expect(loads.map((m) => m.params?.cwd)).toEqual([real, link]);
  expect(received().some((m) => m.method === 'session/new')).toBe(false);
  expect(said.join('\n')).not.toContain('Could not reopen');
});

it('does not retry a reopen that timed out', async () => {
  const { link } = linkedFolder();
  process.env.FAKE_ACP_LOAD = 'hang';
  const id = saved(link);
  const said: string[] = [];
  const adapter = new AcpAdapter(spec, { command: ['node', FAKE], openMs: 300 });
  const session = adapter.createSession({ cwd: link, title: 't', permissionMode: 'auto', resumeNativeSessionId: id }, (e) => {
    if (e.type === 'transcriptItem' && e.role === 'system') said.push(e.text);
  });
  sessions.push(session);
  await session.start();
  expect(received().filter((m) => m.method === 'session/load')).toHaveLength(1);
  expect(received().some((m) => m.method === 'session/new')).toBe(true);
  expect(said.join('\n')).toContain('Could not reopen');
});
