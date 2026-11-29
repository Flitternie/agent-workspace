// A project folder reached through a symlink: the agent gets the real folder as its session cwd,
// so its own workspace checks (Antigravity's Auto and Accept-edits) see edits as inside it.
import { mkdirSync, mkdtempSync, existsSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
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
beforeEach(() => {
  logFile = join(mkdtempSync(join(tmpdir(), 'amw-acp-link-log-')), 'log.jsonl');
  process.env.FAKE_ACP_LOG = logFile;
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
});
const received = () =>
  existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> }) : [];

function linkedFolder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'amw-acp-link-')));
  const real = join(root, 'data', 'project');
  mkdirSync(real, { recursive: true });
  const link = join(root, 'home-project');
  symlinkSync(real, link);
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
