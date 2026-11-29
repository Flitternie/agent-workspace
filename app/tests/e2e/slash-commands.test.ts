import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';
const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

// Typing / in an agent's box lists the commands its CLI reported; choosing one and pressing Enter sends it alone.
it('/ lists the agent’s commands, completes the chosen one, and sends it to the CLI as the whole message', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-slash-')));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, HOME: home, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-slashd-')), AMW_MOCK_DELAY_MS: '20', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' } });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector('.app');
    const inv = (c: string, p: unknown) => page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<any>;
    await inv('settings:update', { onboarding: { dismissed: true } });
    await page.waitForSelector('.app');
    const dir = join(home, 'shop');
    mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const p = await inv('project:add', { rootPath: dir, name: 'shop' });
    const a = await inv('task:create', { projectId: p.projectId, provider: 'mock', title: 'checkout', name: 'checkout', mockScript: 'quick', isolate: false });
    // The mock CLI reports its commands once its session has started (on its first message).
    await inv('task:send', { taskId: a.taskId, text: 'hello', via: 'text' });
    await page.getByTestId('agent-card').first().dblclick();
    const box = page.getByTestId('composer-input');
    await box.click();

    await box.pressSequentially('/');
    await expect.poll(() => page.getByTestId('command-item').allInnerTexts(), { timeout: 10000 }).toEqual([
      expect.stringMatching(/^\/compact/), expect.stringMatching(/^\/review/), expect.stringMatching(/^\/btw/),
    ]);
    if (process.env.AMW_SLASH_SHOT) await page.screenshot({ path: process.env.AMW_SLASH_SHOT });
    await box.pressSequentially('rev');
    await expect.poll(() => page.getByTestId('command-item').allInnerTexts()).toEqual([expect.stringMatching(/^\/review/)]);
    await box.press('Enter'); // completes the name
    await expect.poll(() => box.inputValue()).toBe('/review ');
    await expect.poll(() => page.getByTestId('command-pop').count()).toBe(0);
    await box.press('Enter'); // sends
    await expect.poll(() => box.inputValue()).toBe('');
    // The CLI got exactly the command, with nothing put in front of it.
    await expect.poll(async () => {
      const items = ((await inv('transcript:get', { taskId: a.taskId })) ?? []) as Array<{ role: string; text: string }>;
      return items.filter((i) => i.role === 'user').map((i) => i.text).pop();
    }, { timeout: 10000 }).toBe('/review');

    // Escape hides the list; a path is never a command.
    await box.pressSequentially('/');
    await expect.poll(() => page.getByTestId('command-pop').count(), { timeout: 5000 }).toBe(1);
    await box.press('Escape');
    await expect.poll(() => page.getByTestId('command-pop').count()).toBe(0);
    await box.pressSequentially('home/me');
    await expect.poll(() => page.getByTestId('command-pop').count()).toBe(0);
  } finally {
    await app.close();
  }
});

// An idle agent whose session has not started yet: before any list exists the menu explains why;
// once another agent of the same provider has reported its commands, the idle one lists them too.
it('/ shows a note before any list exists, then the commands another agent of the provider reported', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-slash2-')));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, HOME: home, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-slash2d-')), AMW_MOCK_DELAY_MS: '20', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' } });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector('.app');
    const inv = (c: string, p: unknown) => page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<any>;
    await inv('settings:update', { onboarding: { dismissed: true } });
    const dir = join(home, 'shop');
    mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const p = await inv('project:add', { rootPath: dir, name: 'shop' });
    const idle = await inv('task:create', { projectId: p.projectId, provider: 'mock', title: 'idle', name: 'idle', mockScript: 'quick', isolate: false });
    await page.getByTestId('agent-card').first().dblclick();
    const box = page.getByTestId('composer-input');
    await box.click();
    await box.pressSequentially('/');
    await expect.poll(() => page.getByTestId('command-hint').allInnerTexts(), { timeout: 10000 }).toEqual(['Commands appear once this agent has started']);
    if (process.env.AMW_SLASH_SHOT) await page.screenshot({ path: process.env.AMW_SLASH_SHOT.replace(/\.png$/, '-before.png') });
    await box.fill('');

    // Another agent of the same provider starts and reports its list.
    const other = await inv('task:create', { projectId: p.projectId, provider: 'mock', title: 'other', name: 'other', mockScript: 'quick', isolate: false });
    await inv('task:send', { taskId: other.taskId, text: 'hello', via: 'text' });
    await expect.poll(async () => ((await inv('workspace:snapshot', {})) as any)?.tasks?.find((t: any) => t.taskId === idle.taskId)?.commands?.length ?? 0, { timeout: 15000 }).toBeGreaterThan(0);
    await box.click();
    await box.pressSequentially('/');
    await expect.poll(() => page.getByTestId('command-item').allInnerTexts(), { timeout: 10000 }).toEqual(
      expect.arrayContaining([expect.stringMatching(/^\/compact/), expect.stringMatching(/^\/review/)]),
    );
    await expect.poll(() => page.getByTestId('command-hint').count()).toBe(0);
    if (process.env.AMW_SLASH_SHOT) await page.screenshot({ path: process.env.AMW_SLASH_SHOT.replace(/\.png$/, '-cached.png') });
  } finally {
    await app.close();
  }
});
