import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';

it('opens a floating task on click and workspace overview only on header double-click', async () => {
  const cwd = resolve(__dirname, '../..');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({
    executablePath: require('electron') as string, cwd, args: [cwd],
    env: { ...env, AMW_MODE: 'demo', AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-floating-')), AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.app');
    // Background runs suppress the native panel. Mount its renderer in the trusted test window.
    await app.evaluate(async ({ BrowserWindow, ipcMain }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const url = new URL(win.webContents.getURL());
      url.searchParams.set('window', 'floating');
      url.searchParams.set('mac', '1');
      ipcMain.removeHandler('floating:focusMain');
      ipcMain.handle('floating:focusMain', (_, target) => {
        (globalThis as any).floatingTargets.push(target);
      });
      (globalThis as any).floatingTargets = [];
      await win.loadURL(url.href);
    });
    const targets = () => app.evaluate(() => (globalThis as any).floatingTargets);
    const title = page.locator('.floating-row-name').first();
    await title.waitFor();
    await page.locator('.floating-head').hover();
    const settings = page.getByTestId('floating-settings');
    await settings.click();
    await page.getByTestId('floating-prefs').waitFor();
    expect(await targets()).toEqual([]);
    await settings.click();
    await title.click();
    await expect.poll(targets).toHaveLength(1);
    const summary = page.locator('.floating-summary');
    await summary.click();
    expect(await targets()).toHaveLength(1);
    await summary.dblclick();
    await expect.poll(targets).toHaveLength(2);
    expect((await targets())[1]).toEqual({});
  } finally {
    await app.close();
  }
});
