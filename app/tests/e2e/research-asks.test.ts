import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { expect, it } from 'vitest';
import type { ResearchDoc } from '../../src/shared/research';
import type { WorkspaceSnapshot } from '../../src/shared/types';
const appDir = resolve(__dirname, '../..');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;

// Where a research's agents' questions and requests go: one agent set apart from its node's menu shows a mark;
// the goal's menu then ticks neither, and picking one there sets every agent to it.
it('sets where an agent’s questions go, marks it, and the goal’s menu sets them all', async () => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  const app = await electron.launch({ executablePath: electronPath, args: [appDir], cwd: appDir, env: { ...env, AMW_MODE: 'demo', AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: mkdtempSync(join(tmpdir(), 'amw-asks-')), AMW_MOCK_DELAY_MS: '80', AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' } });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1480, 920));
    await page.waitForSelector('.app');
    const inv = <T,>(c: string, p: unknown) => page.evaluate(([c, p]) => (window as any).amw.invoke(c, p), [c, p] as const) as Promise<T>;
    await inv('settings:update', { onboarding: { dismissed: true } });
    await expect.poll(async () => (await inv<WorkspaceSnapshot>('workspace:snapshot', {})).research.length, { timeout: 30_000 }).toBe(1);
    const researchId = (await inv<WorkspaceSnapshot>('workspace:snapshot', {})).research[0].projectId;
    const doc = () => inv<ResearchDoc>('research:get', { researchId });
    await page.getByTestId('research-row').click();
    await expect.poll(() => page.getByTestId('research').isVisible()).toBe(true);
    const aspect = page.locator('[data-testid="research-node"][data-kind="aspect"]').first();
    const title = await aspect.getAttribute('data-title');
    const ticked = (id: string) => page.getByTestId(id).getAttribute('aria-checked');

    // Nothing set apart: the goal ticks "up the research" (the default).
    await page.locator('[data-testid="research-node"][data-kind="goal"]').click({ button: 'right' });
    await page.getByTestId('menu-approvals').hover();
    await expect.poll(() => ticked('menu-approvals-tree')).toBe('true');
    expect(await ticked('menu-approvals-lead')).toBe('false');
    await page.keyboard.press('Escape');

    // One agent to the user: its node is marked, and the goal ticks neither.
    await aspect.click({ button: 'right' });
    await page.getByTestId('menu-asks').hover();
    await page.getByTestId('menu-asks-user').click();
    await expect.poll(async () => (await doc()).nodes.find((n) => n.title === title)?.asks).toBe('user');
    await expect.poll(() => aspect.getByTestId('research-asks').count()).toBe(1);
    await page.locator('[data-testid="research-node"][data-kind="goal"]').click({ button: 'right' });
    await page.getByTestId('menu-approvals').hover();
    await expect.poll(() => ticked('menu-approvals-tree')).toBe('false');
    expect(await ticked('menu-approvals-lead')).toBe('false');
    expect(await ticked('menu-approvals-user')).toBe('false');
    // Picking the lead there sets them all: the agent's own setting goes, and so does its mark.
    await page.getByTestId('menu-approvals-lead').click();
    await expect.poll(async () => (await doc()).policy?.approvals).toBe('lead');
    await expect.poll(async () => (await doc()).nodes.some((n) => n.asks)).toBe(false);
    await expect.poll(() => page.getByTestId('research-asks').count()).toBe(0);
    // An agent set back to going up the research is marked apart from that.
    await aspect.click({ button: 'right' });
    await page.getByTestId('menu-asks').hover();
    await expect.poll(() => ticked('menu-asks-lead')).toBe('true');
    await page.getByTestId('menu-asks-tree').click();
    await expect.poll(async () => (await doc()).nodes.find((n) => n.title === title)?.asks).toBe('tree');
    await expect.poll(() => aspect.getByTestId('research-asks').count()).toBe(1);
  } finally {
    await app.close();
  }
}, 120000);
