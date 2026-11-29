// Forking from a message: its context menu opens the fork dialog at the point just before it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';
const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

it('a message’s menu forks from just before it, with the message back in the new box', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-ff-')));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-ffd-')), AMW_MOCK_DELAY_MS: '10', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' } });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.app');
    const inv = (c: string, p: unknown) => page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<any>;
    await inv('settings:update', { onboarding: { dismissed: true } });
    const dir = join(home, 'shop'); mkdirSync(dir); writeFileSync(join(dir, 'README.md'), 'x'); execFileSync('git', ['init', '-q'], { cwd: dir });
    const p = await inv('project:add', { rootPath: dir, name: 'shop' });
    const a = await inv('task:create', { projectId: p.projectId, provider: 'mock', title: 'Orders', name: 'Orders', mockScript: 'work', instruction: 'First request.', isolate: false });
    const idle = async () => expect.poll(async () => (await inv('workspace:snapshot', {})).tasks.find((t: any) => t.taskId === a.taskId).status, { timeout: 20_000 }).toMatch(/done|idle|waiting_for_user/);
    await idle();
    await inv('task:send', { taskId: a.taskId, text: 'Second request.', via: 'text' });
    await idle();
    await inv('task:send', { taskId: a.taskId, text: 'Third request.', via: 'text' });
    await idle();
    // (The CLIs are looked at once the app is up: forking is offered once the mock's is known.)
    await expect.poll(async () => !!(await inv('workspace:snapshot', {})).capabilities.find((c: any) => c.provider === 'mock' && (c.fork || c.forkElsewhere)), { timeout: 30_000 }).toBe(true);
    await page.locator(`[data-testid="rail-item"][data-alias="${a.alias}"]`).click();
    const second = page.locator('.msg.user', { hasText: 'Second request.' });
    await second.waitFor();
    // The first message has no fork point (that would be a new agent).
    await page.locator('.msg.user', { hasText: 'First request.' }).click({ button: 'right' });
    expect(await page.getByTestId('menu-fork-from').count()).toBe(0);
    await page.keyboard.press('Escape');
    await second.click({ button: 'right' });
    await page.getByTestId('menu-fork-from').click();
    const chosen = page.locator('[data-testid="fork-points"] .radio.selected');
    await expect.poll(() => chosen.innerText()).toContain('Second request.');
    // (Same folder: this test's repository has no commit to start a worktree from.)
    await page.locator('.modal label').filter({ hasText: 'own git worktree' }).locator('input[type="checkbox"]').uncheck();
    await page.getByTestId('fork-confirm').click();
    // The new agent opens with that message back in its box, to edit and send.
    await expect.poll(() => page.getByTestId('composer-input').inputValue(), { timeout: 20_000 }).toBe('Second request.');
  } finally {
    await app.close();
  }
}, 120000);
