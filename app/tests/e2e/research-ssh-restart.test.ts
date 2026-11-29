// Opt-in: an Antigravity agent in a research on an SSH host keeps its research tools across an app restart
// (the host's research tree is fetched before the agent's session is reopened). Works in a scratch folder
// on the host, removed afterwards with the conversation it made there.
//   AMW_E2E_SSH_HOST=<alias> npm run test:e2e -- research-ssh-restart
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import type { Task, TranscriptItem, WorkspaceSnapshot } from '../../src/shared/types';

const host = process.env.AMW_E2E_SSH_HOST ?? '';
const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;
const scratch = `amw-research-e2e-${Date.now().toString(36)}`;
const remote = (cmd: string) => execFileSync('ssh', ['-T', '-o', 'BatchMode=yes', '--', host, cmd], { encoding: 'utf8', timeout: 60_000 }).trim();
const dataDir = mkdtempSync(join(tmpdir(), 'amw-rsr-'));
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

describe.runIf(host)('research tools on an SSH host across a restart', () => {
  it('an Antigravity agent in the research still has research_overview after the app restarts', async () => {
    const now = new Date().toISOString();
    const doc = JSON.stringify({ version: 1, title: 'Restart check', goal: 'See that the tools survive a restart.', nodes: [], evidence: [], createdAt: now, updatedAt: now });
    remote(`mkdir -p ~/${scratch}/.research && cd ~/${scratch} && git init -q && echo hi > README.md && printf '%s' ${JSON.stringify(doc)} > .research/research.json`);
    let page = await launch();
    const inv = <T,>(c: string, p: unknown) => page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<T>;
    await inv('settings:update', { onboarding: { dismissed: true } });
    await inv('ssh:setEnabled', { host, enabled: true });
    await expect.poll(async () => ((await inv<WorkspaceSnapshot>('workspace:snapshot', {})) as unknown as { remoteHosts: Array<{ host: string; ssh: string }> }).remoteHosts.find((h) => h.host === host)?.ssh, { timeout: 60_000 }).toBe('ok');
    const p = await inv<{ projectId: string }>('project:add', { rootPath: `~/${scratch}`, host });
    const t = await inv<Task>('task:create', { projectId: p.projectId, provider: 'antigravity', title: 'Restart check', isolate: false });

    const ask = async (pg: Page, text: string) => {
      const call = <T,>(c: string, x: unknown) => pg.evaluate(([c, x]) => (window as any).amw.invoke(c, x), [c, x] as const) as Promise<T>;
      const before = (await call<TranscriptItem[]>('transcript:get', { taskId: t.taskId })).length;
      await call('task:send', { taskId: t.taskId, text, via: 'text' });
      await expect.poll(async () => (await call<WorkspaceSnapshot>('workspace:snapshot', {})).tasks.find((x) => x.taskId === t.taskId)!.status, { timeout: 240_000, interval: 1000 }).toMatch(/done|idle|waiting_for_user/);
      return (await call<TranscriptItem[]>('transcript:get', { taskId: t.taskId })).slice(before);
    };
    const usedOverview = (items: TranscriptItem[]) => items.some((i) => i.role === 'tool' && /research_overview/.test(`${i.tool?.name ?? ''} ${i.tool?.title ?? ''} ${i.toolLabel ?? ''}`));
    const prompt = 'Call your research_overview tool once, then reply with only the research title it returns.';

    const first = await ask(page, prompt);
    expect(usedOverview(first)).toBe(true);

    // The app restarts: the research tree is no longer in memory, and the session is reopened.
    await app!.close();
    page = await launch();
    const after = await ask(page, prompt);
    console.log('[after restart]', after.filter((i) => i.role === 'tool').map((i) => i.tool?.title ?? i.toolLabel).join(', '), '|', after.filter((i) => i.role === 'assistant').at(-1)?.text);
    expect(usedOverview(after)).toBe(true);
  }, 600_000);
});
