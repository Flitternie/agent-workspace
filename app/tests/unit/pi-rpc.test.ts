import { mkdtempSync, copyFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, afterEach } from 'vitest';
import { z } from 'zod';
import { AcpAdapter } from '../../src/main/providers/acp';
import { parseAuth } from '../../src/main/providers/acp-auth';
import type { ProviderEvent, ProviderSession, StartArgs } from '../../src/main/providers/types';
import { acpAgent } from '../../src/shared/acp-agents';

const sessions: ProviderSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
});

function create(args: Partial<StartArgs> = {}, skip = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'amw-pi-rpc-'));
  const executable = join(cwd, 'fake pi.mjs');
  copyFileSync(join(__dirname, '../fixtures/fake-pi.mjs'), executable);
  chmodSync(executable, 0o755);
  const spec = acpAgent('pi')!;
  const adapter = new AcpAdapter({ ...spec, env: skip ? { FAKE_PI_SKIP_EXTENSION: '1' } : {} });
  adapter.executable = () => executable;
  const events: ProviderEvent[] = [];
  const session = adapter.createSession({ cwd, title: 'Pi', permissionMode: 'ask', ...args }, (e) => events.push(e));
  sessions.push(session);
  const answers = () => events.filter((e) => e.type === 'turnCompleted').map((e) => e.finalText);
  const requests = () => events.filter((e) => e.type === 'approvalRequested');
  return { session, answers, requests };
}

it('distinguishes configured Pi models, sign-in required and an unknown CLI response', () => {
  expect(parseAuth('pi', [{ code: 0, out: 'provider   model   context  max-out\nlocal   mock  8K  1K' }])?.loggedIn).toBe(true);
  expect(parseAuth('pi', [{ code: 1, out: 'No models available. Use /login' }])?.loggedIn).toBe(false);
  expect(parseAuth('pi', [{ code: 2, out: 'unknown flag' }])).toBeUndefined();
});

const posix = it.skipIf(process.platform === 'win32');
posix('does not prompt Pi if the guard extension failed to load', async () => {
  const { session } = create({}, true);
  await expect(session.start()).rejects.toThrow(/extension failed to load/);
});
posix('blocks a denied write and handles the next permission independently', async () => {
  const { session, requests, answers } = create();
  await session.start();
  for (const [i, decision] of ['deny', 'allow'].entries()) {
    await session.send('write');
    await expect.poll(() => requests().length).toBe(i + 1);
    const request = requests()[i];
    expect(request.headline).toContain('file.txt');
    expect(request.preview?.[0].type).toBe('diff');
    await session.respond(request.requestId, { decision });
    await expect.poll(() => answers()[i]).toBe(i ? 'allowed' : 'blocked');
  }
});
posix('uses a session grant for the same program without authorizing unrelated edits', async () => {
  const { session, answers, requests } = create();
  await session.start();
  await session.send('bash');
  await expect.poll(() => requests().length).toBe(1);
  const first = requests()[0];
  const program = first.options.find(o => o.kind === 'allow_always')!;
  expect(program.label).toContain('git');
  await session.respond(first.requestId, { decision: program.id });
  await expect.poll(() => answers().length).toBe(1);
  await session.send('bash');
  await expect.poll(() => answers()[1]).toBe('allowed');
  expect(requests()).toHaveLength(1);
  await session.send('write');
  await expect.poll(() => requests().length).toBe(2);
  await session.respond(requests()[1].requestId, { decision: 'deny' });
  await expect.poll(() => answers()[2]).toBe('blocked');
});
for (const field of ['tools', 'extraTools'] as const) {
  posix('connects Pi ' + field + ' through the workspace bridge while restricting the lead to reads', async () => {
    const name = field === 'tools' ? 'list_workspace_agents' : 'research_overview';
    const { session, answers, requests } = create({ noEdits: true, [field]: [{ name, description: name, schema: z.object({}), run: async () => 'bridge result' }] });
    await session.start();
    await session.send(name);
    await expect.poll(() => answers()[0]).toBe('bridge result');
    await session.send('read');
    await expect.poll(() => answers()[1]).toBe('read,' + name);
    await session.send('write');
    await expect.poll(() => answers()[2]).toBe('blocked');
    expect(requests()).toHaveLength(0);
  });
}
