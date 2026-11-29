// Opt-in: agents on an SSH host keep working while the app is closed. Each is given a turn that takes a while
// (a command that sleeps, then writes a file), the app quits mid-turn and comes back later: the file was written
// on the host, the conversation shows the agent's reply, and it goes on as usual. Works in a scratch folder on
// the host, removed afterwards.
//   AMW_E2E_SSH_HOST=<alias> [AMW_E2E_AWAY_PROVIDERS=claude,codex,antigravity] npm run test:e2e -- away-ssh
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import type { Task, TranscriptItem, WorkspaceSnapshot } from '../../src/shared/types';

const host = process.env.AMW_E2E_SSH_HOST ?? '';
const providers = (process.env.AMW_E2E_AWAY_PROVIDERS ?? 'claude,codex').split(',') as Array<'claude' | 'codex' | 'antigravity'>;
const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;
const scratch = `amw-away-e2e-${Date.now().toString(36)}`;
const remote = (cmd: string) => execFileSync('ssh', ['-T', '-o', 'BatchMode=yes', '--', host, cmd], { encoding: 'utf8', timeout: 60_000 }).trim();
const dataDir = mkdtempSync(join(tmpdir(), 'amw-away-'));
let app: ElectronApplication | undefined;

afterAll(async () => {
  await app?.close().catch(() => {});
  if (host) remote(`rm -rf ~/${scratch}`);
});

async function launch(): Promise<Page> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !['ELECTRON_RUN_AS_NODE', 'CLAUDECODE'].includes(k)) env[k] = v;
  app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: dataDir, AMW_NO_AUTOLISTEN: '1', AMW_NO_OPENAI: '1' } });
  const page = await app.firstWindow();
  await page.waitForSelector('.app');
  return page;
}

const call = <T,>(pg: Page, c: string, p: unknown) => pg.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<T>;

describe.runIf(host)('agents on an SSH host while the app is closed', () => {
  it('keep working, and come back with what they did', async () => {
    remote(`mkdir -p ~/${scratch} && cd ~/${scratch} && git init -q && echo hi > README.md`);
    let page = await launch();
    await call(page, 'settings:update', { onboarding: { dismissed: true } });
    await call(page, 'ssh:setEnabled', { host, enabled: true });
    await expect.poll(async () => ((await call<WorkspaceSnapshot>(page, 'workspace:snapshot', {})) as unknown as { remoteHosts: Array<{ host: string; ssh: string }> }).remoteHosts.find((h) => h.host === host)?.ssh, { timeout: 60_000 }).toBe('ok');
    const p = await call<{ projectId: string }>(page, 'project:add', { rootPath: `~/${scratch}`, host });
    const tasks: Array<{ t: Task; word: string; file: string }> = [];
    for (const provider of providers) {
      const t = await call<Task>(page, 'task:create', { projectId: p.projectId, provider, title: `Away ${provider}`, isolate: false });
      const word = `AWAY-${provider.toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;
      const file = `done-${provider}.txt`;
      tasks.push({ t, word, file });
      await call(page, 'task:send', { taskId: t.taskId, text: `Run this exact shell command in the foreground and wait for it to finish (it takes about a minute): python3 -c 'import time; time.sleep(60); open("${file}", "w").write("${word}\\n")'\nThen reply with only the contents of ${file}.`, via: 'text' });
    }
    // Every agent is at work (its command running), then the app quits.
    for (const { t } of tasks)
      await expect.poll(async () => (await call<TranscriptItem[]>(page, 'transcript:get', { taskId: t.taskId })).some((i) => i.role === 'tool' && /time\.sleep\(60\)/.test(JSON.stringify(i.tool ?? i.text))), { timeout: 180_000, interval: 1000 }).toBe(true);
    await app!.close();
    app = undefined;

    // Away for longer than the commands take.
    await new Promise((r) => setTimeout(r, 75_000));
    for (const { file, word } of tasks) expect(remote(`cat ~/${scratch}/${file} 2>/dev/null || echo MISSING`)).toBe(word);

    page = await launch();
    for (const { t, word } of tasks) {
      await expect.poll(async () => (await call<TranscriptItem[]>(page, 'transcript:get', { taskId: t.taskId })).filter((i) => i.role === 'assistant').some((i) => i.text.includes(word)), { timeout: 180_000, interval: 2000 }).toBe(true);
      const items = await call<TranscriptItem[]>(page, 'transcript:get', { taskId: t.taskId });
      console.log(`[${t.provider}]`, items.filter((i) => i.role === 'system').map((i) => i.text).slice(-3).join(' | '));
      expect(items.some((i) => i.role === 'system' && /finished on .* while the app was closed/.test(i.text))).toBe(true);
      const snap = await call<WorkspaceSnapshot>(page, 'workspace:snapshot', {});
      expect(snap.tasks.find((x) => x.taskId === t.taskId)!.awayRun).toBeUndefined();
    }
    // And they go on as usual.
    for (const { t } of tasks) {
      const before = (await call<TranscriptItem[]>(page, 'transcript:get', { taskId: t.taskId })).filter((i) => i.role === 'assistant').length;
      await call(page, 'task:send', { taskId: t.taskId, text: 'Reply with only: ok', via: 'text' });
      await expect.poll(async () => (await call<TranscriptItem[]>(page, 'transcript:get', { taskId: t.taskId })).filter((i) => i.role === 'assistant').length, { timeout: 180_000, interval: 1000 }).toBeGreaterThan(before);
    }
    // Idle before the app quits (an agent still at work would be left running on the host, by design).
    for (const { t } of tasks) await expect.poll(async () => (await call<WorkspaceSnapshot>(page, 'workspace:snapshot', {})).tasks.find((x) => x.taskId === t.taskId)!.status, { timeout: 120_000, interval: 1000 }).toMatch(/done|idle|waiting_for_user/);
    await app!.close();
    app = undefined;
    // Nothing of this test is left running on the host (a stopped run's folder goes a few seconds after).
    await new Promise((r) => setTimeout(r, 6000));
    expect(remote(`cd ~/.cache/agent-workspace/run 2>/dev/null && grep -l ${scratch} */run.sh 2>/dev/null | wc -l || echo 0`)).toBe('0');
  }, 900_000);

  it('a request it was waiting on when the app quit is asked again, and the answer reaches it on the host', async () => {
    remote(`mkdir -p ~/${scratch}-ask && cd ~/${scratch}-ask && git init -q && echo hi > README.md`);
    let page = await launch();
    await call(page, 'ssh:setEnabled', { host, enabled: true });
    await expect.poll(async () => ((await call<WorkspaceSnapshot>(page, 'workspace:snapshot', {})) as unknown as { remoteHosts: Array<{ host: string; ssh: string }> }).remoteHosts.find((h) => h.host === host)?.ssh, { timeout: 60_000 }).toBe('ok');
    const p = await call<{ projectId: string }>(page, 'project:add', { rootPath: `~/${scratch}-ask`, host });
    const asks: Array<{ t: Task; file: string }> = [];
    for (const provider of providers) {
      const t = await call<Task>(page, 'task:create', { projectId: p.projectId, provider, title: `Ask ${provider}`, isolate: false });
      await call(page, 'task:setPermissionMode', { taskId: t.taskId, mode: 'ask' });
      const file = `approved-${provider}.txt`;
      asks.push({ t, file });
      await call(page, 'task:send', { taskId: t.taskId, text: `Use your shell tool to run exactly: touch ${file}\nThen reply with only: created`, via: 'text' });
    }
    const openFor = async (pg: Page, taskId: string) => (await call<WorkspaceSnapshot>(pg, 'workspace:snapshot', {})).attention.find((a) => a.taskId === taskId && a.state === 'open' && a.kind === 'approval');
    for (const { t } of asks) await expect.poll(() => openFor(page, t.taskId), { timeout: 180_000, interval: 1000 }).toBeTruthy();
    // Waiting on the user, the app quits.
    await app!.close();
    app = undefined;
    await new Promise((r) => setTimeout(r, 5000));
    for (const { file } of asks) expect(remote(`test -e ~/${scratch}-ask/${file} && echo yes || echo no`)).toBe('no');

    page = await launch();
    for (const { t, file } of asks) {
      await expect.poll(() => openFor(page, t.taskId), { timeout: 60_000, interval: 1000 }).toBeTruthy();
      const a = (await openFor(page, t.taskId))!;
      console.log(`[${t.provider} asks again]`, a.headline);
      const yes = a.options!.find((o) => o.kind === 'allow_once') ?? a.options![0];
      await call(page, 'attention:respond', { attentionId: a.id, decision: yes.id });
      await expect.poll(() => remote(`test -e ~/${scratch}-ask/${file} && echo yes || echo no`), { timeout: 120_000, interval: 2000 }).toBe('yes');
      await expect.poll(async () => (await call<WorkspaceSnapshot>(page, 'workspace:snapshot', {})).tasks.find((x) => x.taskId === t.taskId)!.awayRun, { timeout: 120_000, interval: 1000 }).toBeUndefined();
    }
    for (const { t } of asks) await expect.poll(async () => (await call<WorkspaceSnapshot>(page, 'workspace:snapshot', {})).tasks.find((x) => x.taskId === t.taskId)!.status, { timeout: 120_000, interval: 1000 }).toMatch(/done|idle|waiting_for_user/);
    await app!.close();
    app = undefined;
    remote(`rm -rf ~/${scratch}-ask`);
  }, 900_000);
});
