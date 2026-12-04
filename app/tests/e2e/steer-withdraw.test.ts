import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';

const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

it('shows Withdraw on a pending mid-turn steer and recalls its text back into the composer', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-steer-e2e-')));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    cwd: appDir,
    env: {
      ...env,
      HOME: home,
      AMW_MAIN_AGENT: 'off',
      AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-steer-data-')),
      // A first turn long enough to send into, also on a busy machine.
      AMW_MOCK_DELAY_MS: '1500',
      AMW_NO_OPENAI: '1',
      AMW_NO_AUTOLISTEN: '1',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector('.app');
    const inv = <T,>(c: string, p: unknown) =>
      page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<T>;
    await inv('settings:update', { onboarding: { dismissed: true } });

    const dir = join(home, 'shop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'README.md'), '# shop\n');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const p = await inv<{ projectId: string }>('project:add', { rootPath: dir, name: 'shop' });
    const t = await inv<{ taskId: string }>('task:create', { projectId: p.projectId, provider: 'mock', title: 'build', name: 'build', mockScript: 'work', instruction: 'Build project', isolate: false });

    await page.getByTestId('agent-card').first().dblclick();
    const box = page.getByTestId('composer-input');
    await box.waitFor({ state: 'visible' });

    // Send a mid-turn steer while the mock agent is still running its first turn (sent once it is under way).
    await expect.poll(async () => (await inv<{ tasks: Array<{ taskId: string; status: string }> }>('workspace:snapshot', {})).tasks.find((x) => x.taskId === t.taskId)?.status, { timeout: 15_000 }).toBe('running');
    await box.fill('Wait, skip the lint step');
    await box.press('Enter');

    await expect.poll(() => page.getByTestId('steer-withdraw').count(), { timeout: 5000 }).toBe(1);
    await page.getByTestId('steer-withdraw').click();

    // The withdrawn steer disappears from the transcript and returns to the composer box.
    await expect.poll(() => page.getByTestId('steer-withdraw').count(), { timeout: 5000 }).toBe(0);
    await expect.poll(() => box.inputValue(), { timeout: 5000 }).toBe('Wait, skip the lint step');
    await expect.poll(() => page.locator('.msg.assistant').count(), { timeout: 20_000 }).toBeGreaterThan(0);
    expect(await page.locator('.msg.assistant').last().innerText()).not.toContain('skip the lint step');
  } finally {
    await app.close();
  }
});
