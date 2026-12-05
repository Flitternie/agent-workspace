// Files put in a folder of the agent's project from the file tree: its menu, the upload, and a name
// already there kept beside or replaced (mock agent, on this computer).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, expect, it } from 'vitest';
import type { Task } from '../../src/shared/types';

const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;
let app: ElectronApplication | undefined;
afterAll(async () => {
  await app?.close().catch(() => {});
});
const invoke = <T,>(page: Page, channel: string, payload: unknown) =>
  page.evaluate(([c, p]) => (window as unknown as { amw: { invoke(c: string, p: unknown): Promise<unknown> } }).amw.invoke(c as string, p), [channel, payload] as const) as Promise<T>;

it('uploads files into a folder from the tree, keeping or replacing a file of the same name', async () => {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), 'amw-tree-up-'))), 'shop');
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'README.md'), '# docs\n');
  writeFileSync(join(dir, 'src', 'a.ts'), 'export {};\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const from = realpathSync(mkdtempSync(join(tmpdir(), 'amw-tree-from-')));
  writeFileSync(join(from, 'notes.txt'), 'first\n');
  writeFileSync(join(from, 'data.csv'), 'a,b\n');

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const trash = mkdtempSync(join(tmpdir(), 'amw-tree-trash-'));
  app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, AMW_TEST_TRASH: trash, AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-tree-up-data-')), AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' } });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector('.app');
  await invoke(page, 'settings:update', { onboarding: { dismissed: true } });
  const p = await invoke<{ projectId: string }>(page, 'project:add', { rootPath: dir, name: 'shop' });
  const a = await invoke<Task>(page, 'task:create', { projectId: p.projectId, provider: 'mock', name: 'Shop', isolate: false });
  await page.locator(`[data-testid="rail-item"][data-alias="${a.alias}"]`).first().click();
  await page.getByTestId('open-files').click();
  await page.getByTestId('files-filter-all').click();
  const src = page.locator(`[data-testid="tree-row"][data-path="${join(a.cwd, 'src')}"]`);
  await src.waitFor();

  // A folder's menu: upload here, copy its path, show it in Finder (no download: it is on this computer).
  await src.click({ button: 'right' });
  await page.getByTestId('menu-upload').waitFor();
  expect(await page.getByTestId('menu-download').count()).toBe(0);
  expect(await page.getByTestId('menu-copy-path').count()).toBe(1);
  expect(await page.getByTestId('menu-reveal').count()).toBe(1);
  const pick = async (files: string[]) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('menu-upload').click();
    await (await chooser).setFiles(files);
  };
  await pick([join(from, 'notes.txt'), join(from, 'data.csv')]);
  await expect.poll(() => existsSync(join(a.cwd, 'src', 'data.csv')), { timeout: 10_000 }).toBe(true);
  expect(readFileSync(join(a.cwd, 'src', 'notes.txt'), 'utf8')).toBe('first\n');
  await expect.poll(() => page.getByTestId('tree-status').innerText()).toContain('2');
  await expect.poll(() => page.locator(`[data-testid="tree-row"][data-path="${join(a.cwd, 'src', 'notes.txt')}"]`).count()).toBe(1);

  // The same name again: asked; "Keep both" puts it beside, "Replace" overwrites.
  writeFileSync(join(from, 'notes.txt'), 'second\n');
  await src.click({ button: 'right' });
  await pick([join(from, 'notes.txt')]);
  await page.getByTestId('conflict-keep').click();
  await expect.poll(() => existsSync(join(a.cwd, 'src', 'notes (2).txt')), { timeout: 10_000 }).toBe(true);
  expect(readFileSync(join(a.cwd, 'src', 'notes.txt'), 'utf8')).toBe('first\n');
  await src.click({ button: 'right' });
  await pick([join(from, 'notes.txt')]);
  await page.getByTestId('conflict-replace').click();
  await expect.poll(() => readFileSync(join(a.cwd, 'src', 'notes.txt'), 'utf8'), { timeout: 10_000 }).toBe('second\n');
  // A file or folder dragged from the tree into the message box: its @path at the caret.
  const box = page.getByTestId('composer-input');
  await box.fill('Look at ');
  await page.locator(`[data-testid="tree-row"][data-path="${join(a.cwd, 'src', 'a.ts')}"]`).dragTo(box);
  await expect.poll(() => box.inputValue()).toBe('Look at @src/a.ts ');
  await src.dragTo(box);
  await expect.poll(() => box.inputValue()).toBe('Look at @src/a.ts @src/');
  await box.fill('');

  // A row dragged onto another folder moves there; Undo puts it back.
  const notes = page.locator(`[data-testid="tree-row"][data-path="${join(a.cwd, 'src', 'notes.txt')}"]`);
  await notes.dragTo(page.locator(`[data-testid="tree-row"][data-path="${join(a.cwd, 'docs')}"]`));
  await expect.poll(() => existsSync(join(a.cwd, 'docs', 'notes.txt')), { timeout: 10_000 }).toBe(true);
  expect(existsSync(join(a.cwd, 'src', 'notes.txt'))).toBe(false);
  await page.getByTestId('tree-undo').click();
  await expect.poll(() => existsSync(join(a.cwd, 'src', 'notes.txt')), { timeout: 10_000 }).toBe(true);
  expect(existsSync(join(a.cwd, 'docs', 'notes.txt'))).toBe(false);

  // Rename in place: Enter keeps the new name; a name already there is refused.
  await notes.click({ button: 'right' });
  await page.getByTestId('menu-rename').click();
  const field = page.getByTestId('tree-rename');
  await field.fill('todo.txt');
  await field.press('Enter');
  await expect.poll(() => existsSync(join(a.cwd, 'src', 'todo.txt')), { timeout: 10_000 }).toBe(true);
  await page.locator(`[data-testid="tree-row"][data-path="${join(a.cwd, 'src', 'todo.txt')}"]`).click({ button: 'right' });
  await page.getByTestId('menu-rename').click();
  await page.getByTestId('tree-rename').fill('data.csv');
  await page.getByTestId('tree-rename').press('Enter');
  await expect.poll(() => page.getByTestId('tree-status').innerText()).toContain('already');
  expect(readFileSync(join(a.cwd, 'src', 'data.csv'), 'utf8')).toBe('a,b\n');

  // A new folder, named in place.
  await src.click({ button: 'right' });
  await page.getByTestId('menu-new-folder').click();
  await page.getByTestId('tree-rename').fill('plots');
  await page.getByTestId('tree-rename').press('Enter');
  await expect.poll(() => existsSync(join(a.cwd, 'src', 'plots')), { timeout: 10_000 }).toBe(true);

  // Delete: asked first; on this computer it goes to the Trash (a test folder here).
  await page.locator(`[data-testid="tree-row"][data-path="${join(a.cwd, 'src', 'notes (2).txt')}"]`).click({ button: 'right' });
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-cancel').click();
  expect(existsSync(join(a.cwd, 'src', 'notes (2).txt'))).toBe(true);
  await page.locator(`[data-testid="tree-row"][data-path="${join(a.cwd, 'src', 'notes (2).txt')}"]`).click({ button: 'right' });
  await page.getByTestId('menu-delete').click();
  await page.getByTestId('confirm-ok').click();
  await expect.poll(() => existsSync(join(a.cwd, 'src', 'notes (2).txt')), { timeout: 10_000 }).toBe(false);
  await expect.poll(() => readdirSync(trash).some((n) => n.endsWith('notes (2).txt'))).toBe(true);
  // The agent's own folder has no Delete.
  await page.locator('.file-tree .tree-ignored span').first().click({ button: 'right' });
  await page.getByTestId('menu-upload').waitFor();
  expect(await page.getByTestId('menu-delete').count()).toBe(0);
  await page.keyboard.press('Escape');

  // Cancel leaves everything as it was.
  await src.click({ button: 'right' });
  await pick([join(from, 'data.csv')]);
  await page.getByTestId('conflict-cancel').click();
  await expect.poll(() => page.getByTestId('upload-conflict').count()).toBe(0);
  expect(existsSync(join(a.cwd, 'src', 'data (2).csv'))).toBe(false);
}, 120_000);
