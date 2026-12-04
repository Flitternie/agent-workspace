import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';
import type { Task, WorkspaceSnapshot } from '../../src/shared/types';

const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

it('archives and unarchives an entire project from the sidebar project context menu', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'amw-parch-e2e-')));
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
      AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-parch-data-')),
      AMW_MOCK_DELAY_MS: '20',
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

    const mkRepo = (name: string) => {
      const dir = join(home, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'README.md'), `# ${name}\n`);
      execFileSync('git', ['init', '-q'], { cwd: dir });
      return dir;
    };
    const p1 = await inv<{ projectId: string }>('project:add', { rootPath: mkRepo('shop'), name: 'shop' });
    const p2 = await inv<{ projectId: string }>('project:add', { rootPath: mkRepo('billing'), name: 'billing' });
    const a1 = await inv<Task>('task:create', { projectId: p1.projectId, provider: 'mock', title: 'Orders', name: 'Orders', mockScript: 'work', isolate: false });
    await inv<Task>('task:create', { projectId: p1.projectId, provider: 'mock', title: 'Search', name: 'Search', mockScript: 'work', isolate: false });
    await inv<Task>('task:create', { projectId: p2.projectId, provider: 'mock', title: 'Invoices', name: 'Invoices', mockScript: 'work', isolate: false });

    const liveTeam = (name: string) => page.locator(`.agent-list > [data-testid="team"][data-project="${name}"]`);
    const archivedTeam = (name: string) => page.getByTestId('team-archive').locator(`[data-testid="team"][data-project="${name}"]`);

    await expect.poll(() => liveTeam('shop').count(), { timeout: 10_000 }).toBe(1);
    await expect.poll(() => liveTeam('billing').count(), { timeout: 10_000 }).toBe(1);

    // Right-click `shop` project header -> Archive project.
    await liveTeam('shop').getByTestId('team-head').click({ button: 'right' });
    await page.getByTestId('menu-archive-project').click();

    await expect.poll(() => liveTeam('shop').count(), { timeout: 5000 }).toBe(0);
    await expect.poll(() => liveTeam('billing').count(), { timeout: 5000 }).toBe(1);
    await expect.poll(() => page.locator(`[data-testid="agent-card"][data-alias="${a1.alias}"]`).count(), { timeout: 5000 }).toBe(0);

    // Expand Archived section -> `shop` with both its agents is shown there.
    await page.getByTestId('team-archive-head').click();
    await expect.poll(() => archivedTeam('shop').count(), { timeout: 5000 }).toBe(1);
    expect(await archivedTeam('shop').getByTestId('rail-item').count()).toBe(2);

    // Right-click `shop` inside Archived -> Unarchive project -> returns to live list cleanly.
    await archivedTeam('shop').getByTestId('team-head').click({ button: 'right' });
    await page.getByTestId('menu-archive-project').click();
    await expect.poll(() => liveTeam('shop').count(), { timeout: 5000 }).toBe(1);
    await expect.poll(() => archivedTeam('shop').count(), { timeout: 5000 }).toBe(0);

    // Archive again, then restore via the inline hover restore button on the archived project header.
    await liveTeam('shop').getByTestId('team-head').click({ button: 'right' });
    await page.getByTestId('menu-archive-project').click();
    await expect.poll(() => archivedTeam('shop').count(), { timeout: 5000 }).toBe(1);
    await archivedTeam('shop').getByTestId('team-head').hover();
    await archivedTeam('shop').getByTestId('unarchive-project-btn').click();
    await expect.poll(() => liveTeam('shop').count(), { timeout: 5000 }).toBe(1);
    const snap = await inv<WorkspaceSnapshot>('workspace:snapshot', {});
    expect(snap.projects.find((p) => p.projectId === p1.projectId)?.archived).toBeUndefined();
  } finally {
    await app.close();
  }
});
