// Remote access end to end: the relay on `wrangler dev --local`, the app turning it on with an invite code
// (Settings › Phone access), and a phone (this test, speaking the protocol) pairing from the QR code's
// address, reading progress and a conversation, sending a message, starting a task, and being removed.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, expect, it } from 'vitest';
import { importKey, open, parsePairing, seal, type RemoteCall, type RemoteReply, type RemoteState } from '../../src/shared/remote-protocol';
import type { Task } from '../../src/shared/types';

const appDir = resolve(__dirname, '../..');
const relayDir = resolve(appDir, '..', 'relay');
const wrangler = join(relayDir, 'node_modules', '.bin', 'wrangler');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;
let app: ElectronApplication | undefined;
let relay: ChildProcess | undefined;
afterAll(async () => {
  await app?.close().catch(() => {});
  relay?.kill();
});
const invoke = <T,>(page: Page, channel: string, payload: unknown) =>
  page.evaluate(([c, p]) => (window as unknown as { amw: { invoke(c: string, p: unknown): Promise<unknown> } }).amw.invoke(c as string, p), [channel, payload] as const) as Promise<T>;

it.skipIf(!existsSync(wrangler))('a phone pairs with the computer through the relay, sees progress, sends, starts a task, and is removed', async () => {
  // The relay, with its own database and an invite code.
  const persist = mkdtempSync(join(tmpdir(), 'amw-relay-e2e-'));
  const port = 8900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}`;
  const d1 = (args: string[]) => execFileSync(wrangler, ['d1', 'execute', 'agent-workspace-relay', '--local', '--persist-to', persist, ...args], { cwd: relayDir, stdio: 'pipe' });
  d1(['--file', 'schema.sql']);
  d1(['--command', `INSERT INTO invites (code, note, max_hosts, created_at) VALUES ('E2EE-TEST-CODE', 'e2e', 1, ${Date.now()})`]);
  relay = spawn(wrangler, ['dev', '--local', '--port', String(port), '--persist-to', persist, '--ip', '127.0.0.1'], { cwd: relayDir, stdio: 'pipe' });
  await expect.poll(() => fetch(`${base}/v1/vapid`).then((r) => r.ok).catch(() => false), { timeout: 60_000, interval: 500 }).toBe(true);

  // The app, with a project and an agent.
  const dir = mkdtempSync(join(tmpdir(), 'amw-remote-repo-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'README.md'), '# shop\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, AMW_RELAY_URL: base, AMW_PHONE_URL: 'https://phone.test', AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-remote-data-')), AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1', AMW_MOCK_DELAY_MS: '30' } });
  const page = await app.firstWindow();
  await page.waitForSelector('.app');
  await invoke(page, 'settings:update', { onboarding: { dismissed: true } });
  const p = await invoke<{ projectId: string }>(page, 'project:add', { rootPath: dir, name: 'shop' });
  const a = await invoke<Task>(page, 'task:create', { projectId: p.projectId, provider: 'mock', name: 'Orders', instruction: 'Look at the orders.', isolate: false });

  // Settings › Phone access: the invite code turns it on; it connects; a QR code is offered.
  await invoke(page, 'remote:register', { invite: 'E2EE-TEST-CODE' });
  await expect.poll(async () => (await invoke<{ connected: boolean }>(page, 'remote:status', {})).connected, { timeout: 15_000 }).toBe(true);
  const { url } = await invoke<{ url: string }>(page, 'remote:pair', {});
  expect(url.startsWith('https://phone.test/#p=')).toBe(true);
  const pairing = parsePairing(new URL(url).hash)!;

  // The phone pairs (the relay never sees the key: it is only in the fragment) and links.
  const pr = await (await fetch(`${base}/v1/hosts/${pairing.hostId}/pair`, { method: 'POST', body: JSON.stringify({ secret: pairing.secret, name: 'Test phone' }) })).json();
  expect(pr.deviceId).toMatch(/^[a-f0-9]{16}$/);
  const key = await importKey(pairing.key);
  const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/hosts/${pairing.hostId}/ws?device=${pr.deviceId}`, ['amw', pr.token]);
  const got: Array<Record<string, unknown>> = [];
  const replies: RemoteReply[] = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    got.push(m);
    if (m.t === 'msg') void open<RemoteReply>(key, 'to-phone', m.data).then((r) => replies.push(r));
  });
  await new Promise((ok, fail) => (ws.addEventListener('open', ok), ws.addEventListener('error', fail)));
  let next = 1;
  const call = async (req: RemoteCall['req']) => {
    const id = next++;
    ws.send(JSON.stringify({ t: 'msg', data: await seal(key, 'to-computer', { id, req } satisfies RemoteCall) }));
    let r: RemoteReply | undefined;
    await expect.poll(() => (r = replies.find((x) => 're' in x && x.re === id)), { timeout: 15_000 }).toBeTruthy();
    if (!r || !('re' in r) || !r.ok) throw new Error(r && 're' in r && !r.ok ? r.error : 'no reply');
    return r.result;
  };

  // Progress: the agent, with its latest reply; the phone shows in Settings as open.
  await expect.poll(async () => ((await call({ op: 'state' })) as RemoteState).tasks.find((t) => t.id === a.taskId)?.last ?? '', { timeout: 20_000 }).not.toBe('');
  const state = (await call({ op: 'state' })) as RemoteState;
  expect(state.projects.map((x) => x.name)).toEqual(['shop']);
  await expect.poll(async () => (await invoke<{ phones: Array<{ name: string; online: boolean }> }>(page, 'remote:status', {})).phones, { timeout: 10_000 }).toEqual([expect.objectContaining({ name: 'Test phone', online: true })]);
  // A conversation: what was said only.
  const chat = (await call({ op: 'chat', taskId: a.taskId })) as Array<{ role: string; text: string }>;
  expect(chat[0]).toMatchObject({ role: 'user', text: 'Look at the orders.' });
  expect(chat.every((i) => ['user', 'assistant', 'note'].includes(i.role))).toBe(true);
  // A message from the phone reaches the agent.
  await call({ op: 'send', taskId: a.taskId, text: 'Also check refunds.' });
  await expect.poll(async () => (await invoke<Array<{ role: string; text: string }>>(page, 'transcript:get', { taskId: a.taskId })).some((i) => i.role === 'user' && i.text === 'Also check refunds.'), { timeout: 10_000 }).toBe(true);
  // A new task: a new agent in the project.
  await call({ op: 'newTask', text: 'Write the refunds page', projectId: p.projectId, provider: 'mock' });
  await expect.poll(async () => (await invoke<{ tasks: Task[] }>(page, 'workspace:snapshot', {})).tasks.length, { timeout: 10_000 }).toBe(2);
  // Not everything: the app's settings stay out of reach.
  await expect(call({ op: 'settings' } as never)).rejects.toThrow('Not available from a phone');

  // Removed on the computer: the phone is told, and the relay no longer lets it in.
  const phoneId = (await invoke<{ phones: Array<{ id: string }> }>(page, 'remote:status', {})).phones[0].id;
  await invoke(page, 'remote:revoke', { phoneId });
  await expect.poll(() => got.some((m) => m.t === 'revoked'), { timeout: 10_000 }).toBe(true);
  const again = new WebSocket(`${base.replace('http', 'ws')}/v1/hosts/${pairing.hostId}/ws?device=${pr.deviceId}`, ['amw', pr.token]);
  await expect(new Promise((ok, fail) => (again.addEventListener('open', ok), again.addEventListener('error', fail)))).rejects.toBeTruthy();

  // The settings section shows it.
  await page.keyboard.press('Meta+,');
  await page.getByText('Remote machines').first().click();
  await expect.poll(() => page.getByTestId('phone-access').isVisible(), { timeout: 10_000 }).toBe(true);
}, 180_000);
