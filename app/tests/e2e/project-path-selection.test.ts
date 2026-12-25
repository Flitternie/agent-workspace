import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../src/shared/types';

const appDir = resolve(__dirname, '../..');
const electronPath = require('electron') as unknown as string;

it('keeps an edited folder unconfirmed until Enter or a click selects it, and creates only in that folder', async () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'amw-path-selection-')));
  const fixtureHome = join(scratch, 'home');
  const papers = join(fixtureHome, 'papers');
  const namedFolder = join(fixtureHome, '研究 papers');
  mkdirSync(join(papers, 'child'), { recursive: true });
  mkdirSync(namedFolder);
  const fixture = join(scratch, 'sessions.json');
  writeFileSync(fixture, '[]');
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE'));
  const app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    cwd: appDir,
    env: { ...environment, PATH: '/usr/bin:/bin', HOME: fixtureHome, USERPROFILE: fixtureHome, AMW_MODE: 'demo', AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: join(scratch, 'data'), AMW_DISCOVER_FIXTURE: fixture, AMW_MOCK_DELAY_MS: '20', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1', AMW_ACP_OFF: '1', AMW_BACKGROUND: '1' },
  });
  try {
    const page = await app.firstWindow();
    const invoke = <Result,>(channel: string, payload: unknown) => page.evaluate(([name, input]) => window.amw.invoke(name, input), [channel, payload] as const) as Promise<Result>;
    await page.waitForSelector('.app');
    await invoke('settings:update', { onboarding: { dismissed: true } });
    await expect.poll(async () => (await invoke<WorkspaceSnapshot>('workspace:snapshot', {})).tasks.length, { timeout: 30_000 }).toBe(3);
    await page.getByTestId('new-task').first().click();
    const current = page.getByTestId('project-current');
    const input = page.getByTestId('project-search');
    const create = page.getByTestId('create-agent');
    await current.click();
    await input.fill('~/pap');
    expect(await create.isDisabled()).toBe(true);
    await input.press('Escape');
    expect(await current.innerText()).toContain('~/pap');
    expect(await current.innerText()).not.toContain('demo-shop');
    expect(await create.isDisabled()).toBe(true);
    await current.click();
    expect(await input.inputValue()).toBe('~/pap');
    const folders = page.locator('[data-testid="project-item"][data-kind="dir"]');
    await expect.poll(() => folders.count()).toBe(1);
    await input.press('Tab');
    expect(await input.inputValue()).toBe('~/papers/');
    await expect.poll(() => folders.innerText()).toContain('child/');
    await input.press('Enter');
    await expect.poll(() => page.getByTestId('project-pop').count()).toBe(0);
    expect(await current.innerText()).toContain('papers');
    expect(await current.innerText()).not.toContain('child');
    expect(await create.isEnabled()).toBe(true);
    await current.click();
    await input.fill('~/missing-folder');
    await input.press('Enter');
    await expect.poll(() => page.getByTestId('project-pop').innerText()).toContain('Not a directory');
    expect(await create.isDisabled()).toBe(true);
    await input.press('Escape');
    expect(await current.innerText()).toContain('~/missing-folder');
    expect(await create.isDisabled()).toBe(true);
    await current.click();
    await input.fill('~/研究');
    await expect.poll(() => folders.count()).toBe(1);
    await folders.click();
    await expect.poll(() => page.getByTestId('project-pop').count()).toBe(0);
    expect(await current.innerText()).toContain('研究 papers');
    await current.click();
    await input.fill('~/pap');
    await expect.poll(() => folders.count()).toBe(1);
    await input.press('Tab');
    await page.locator('[data-testid="project-item"][data-kind="use"]').click();
    await expect.poll(() => page.getByTestId('project-pop').count()).toBe(0);
    await page.getByRole('dialog').locator('label.radio').filter({ hasText: 'Mock' }).click();
    await create.click();
    await expect.poll(async () => {
      const snapshot = await invoke<WorkspaceSnapshot>('workspace:snapshot', {});
      return snapshot.tasks.find((task) => task.cwd === papers)?.cwd;
    }).toBe(papers);
  } finally {
    await app.close();
  }
});
