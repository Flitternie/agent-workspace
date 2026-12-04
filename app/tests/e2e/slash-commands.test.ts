import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';
const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

// Typing / in an agent's box lists CLI commands + skills + /btw, shows a mode indicator for matched
// commands (not file paths), and renders structured output cards / compaction dividers when run.
it('/ menu completes commands, distinguishes paths, and renders command output & status dividers', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-slash-')));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    cwd: appDir,
    env: { ...env, HOME: home, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-slashd-')), AMW_MOCK_DELAY_MS: '20', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' },
  });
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
    // The mock CLI reports its commands once its session has started.
    await inv('task:send', { taskId: a.taskId, text: 'hello', via: 'text' });
    await page.getByTestId('agent-card').first().dblclick();
    const box = page.getByTestId('composer-input');
    await box.click();

    await box.pressSequentially('/');
    await expect.poll(() => page.getByTestId('command-item').allInnerTexts(), { timeout: 10000 }).toEqual([
      expect.stringMatching(/^\/compact/),
      expect.stringMatching(/^\/review/),
      expect.stringMatching(/^\/usage/),
      expect.stringMatching(/^\/deploy-check/),
      expect.stringMatching(/^\/btw/),
    ]);

    // Completing a command shows the active command mode indicator in the composer footer.
    await box.pressSequentially('usa');
    await expect.poll(() => page.getByTestId('command-item').allInnerTexts()).toEqual([expect.stringMatching(/^\/usage/)]);
    await box.press('Enter');
    await expect.poll(() => box.inputValue()).toBe('/usage ');
    await expect.poll(() => page.getByTestId('command-pop').count()).toBe(0);
    await expect.poll(() => page.getByTestId('composer-command-mode').getAttribute('data-command')).toBe('/usage');

    // Running /usage renders a structured command output card.
    await box.press('Enter');
    await expect.poll(() => box.inputValue()).toBe('');
    await expect.poll(() => page.getByTestId('command-output').innerText(), { timeout: 10000 }).toMatch(/Estimated cost/);

    // Running /compact renders a compaction status divider with token delta.
    await box.pressSequentially('/compact');
    await expect.poll(() => page.getByTestId('composer-command-mode').getAttribute('data-command')).toBe('/compact');
    await box.press('Enter');
    await expect.poll(() => page.getByTestId('command-status').innerText(), { timeout: 10000 }).toMatch(/48\.2k → 11\.4k tokens/);

    // Typing a file path immediately hides the menu and does not activate command mode.
    await box.pressSequentially('/Users/me/demo.ts');
    await expect.poll(() => page.getByTestId('command-pop').count()).toBe(0);
    await expect.poll(() => page.getByTestId('composer-command-mode').count()).toBe(0);
  } finally {
    await app.close();
  }
});

// An idle agent whose session has not started yet: before any list exists, bare "/" explains why;
// typing an unknown prefix like "/tmp" closes the hint; once another agent reports commands, the idle one inherits them.
it('/ shows a note before any list exists, hides on unknown paths, then inherits commands from another agent', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-slash2-')));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    cwd: appDir,
    env: { ...env, HOME: home, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-slashd2-')), AMW_MOCK_DELAY_MS: '20', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' },
  });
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
    await inv('task:create', { projectId: p.projectId, provider: 'mock', title: 'idle-agent', name: 'idle-agent', mockScript: 'quick', isolate: false });
    await page.getByTestId('agent-card').first().dblclick();
    const box = page.getByTestId('composer-input');
    await box.click();

    await box.pressSequentially('/');
    await expect.poll(() => page.getByTestId('command-hint').innerText(), { timeout: 5000 }).toMatch(/once this agent has started/);

    // Typing an unknown word like "/tmp" hides the menu so paths are never blocked.
    await box.pressSequentially('tmp');
    await expect.poll(() => page.getByTestId('command-pop').count()).toBe(0);

    // Another agent of the same provider starts and reports commands; the idle agent immediately lists them.
    const other = await inv('task:create', { projectId: p.projectId, provider: 'mock', title: 'worker', name: 'worker', mockScript: 'quick', isolate: false });
    await inv('task:send', { taskId: other.taskId, text: 'hi', via: 'text' });
    await box.fill('/');
    await expect.poll(() => page.getByTestId('command-item').allInnerTexts(), { timeout: 10000 }).toContainEqual(expect.stringMatching(/^\/compact/));
    await expect.poll(() => page.getByTestId('command-hint').count()).toBe(0);
  } finally {
    await app.close();
  }
});
