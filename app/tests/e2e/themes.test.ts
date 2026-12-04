// Real Electron E2E test for the unified single-select theme gallery, 8 built-in presets,
// multi-file custom CSS skins, optional chrome slot visibility (`--slot-*: none`), and reset.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';

const appDir = resolve(__dirname, '../..');
const dataDir = mkdtempSync(join(tmpdir(), 'amw-theme-e2e-'));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string;
let app: ElectronApplication | undefined;

async function launch(): Promise<Page> {
  mkdirSync(join(dataDir, 'themes'), { recursive: true });
  writeFileSync(
    join(dataDir, 'themes', 'slate-dark.css'),
    '/* @name: Slate Dark */\n:root { --bg: #17191e; --sidebar: #121418; --settings-bg: #17191e; --text: #e8ebf0; }\n',
    'utf8',
  );
  writeFileSync(
    join(dataDir, 'themes', 'minimal-focus.css'),
    '/* @name: Minimal Focus\n * @shell: right\n */\n:root { --bg: #ffffff; --slot-sidebar-avatar: none; --slot-sidebar-tips: none; }\n',
    'utf8',
  );
  // Drop a programmable TSX Skin Pack to verify trust gating + live TSX Shell mounting in Electron!
  const packDir = join(dataDir, 'themes', 'custom-tsx-pack');
  mkdirSync(packDir, { recursive: true });
  writeFileSync(
    join(packDir, 'skin.json'),
    JSON.stringify({ name: 'Custom TSX Pack', scheme: 'dark', style: 'style.css', entry: 'index.tsx' }),
    'utf8',
  );
  writeFileSync(
    join(packDir, 'style.css'),
    ':root { color-scheme: dark; --bg: #12151e; --sidebar: #0d1017; --settings-bg: #12151e; --text: #eef1f7; }\n.tsx-pack-shell { display: grid; grid-template-columns: var(--sidebar-w, 240px) minmax(0, 1fr); grid-template-rows: 34px minmax(0, 1fr); height: 100vh; }\n.tsx-pack-bar { grid-column: 1 / -1; display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 0 12px 0 84px; background: var(--sidebar); border-bottom: 1px solid rgba(255,255,255,0.1); font-size: 12px; -webkit-app-region: drag; }\n.tsx-pack-bar button { -webkit-app-region: no-drag; }\n',
    'utf8',
  );
  writeFileSync(
    join(packDir, 'index.tsx'),
    `import React from 'react';
import { Icon } from '@amw/skin';
export default {
  Shell({ state, actions, blocks }: any) {
    return (
      <div className="app tsx-pack-shell" style={{ ['--sidebar-w' as string]: \`\${state.sidebarWidth}px\` }}>
        <header className="tsx-pack-bar" data-testid="custom-pack-bar">
          <span>Custom TSX Shell</span>
          <button type="button" className="btn btn-icon sidebar-settings" onClick={() => actions.openSettings()} data-testid="open-settings" data-amw-protected="">
            <Icon name="gear" size={14} />
          </button>
        </header>
        <blocks.SidebarResizer />
        <blocks.Sidebar hideHeader hideSettings />
        <blocks.MainStage />
      </div>
    );
  },
};
`,
    'utf8',
  );
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  }
  app = await electron.launch({
    executablePath: electronPath,
    args: [appDir],
    cwd: appDir,
    env: { ...env, AMW_MODE: 'demo', AMW_MAIN_AGENT: 'off', AMW_DATA_DIR: dataDir, AMW_NO_OPENAI: '1', AMW_NO_AUTOLISTEN: '1' },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 }).catch(() => {});
  await page.waitForSelector('.app');
  return page;
}

afterAll(async () => {
  await app?.close().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
});

describe('hot-pluggable themes & optional slots (Electron E2E)', () => {
  it('switches built-in presets and custom .css skins exclusively in one gallery, toggles optional slots, and resets cleanly', async () => {
    const page = await launch();

    // Open Settings › Appearance.
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-appearance').click();
    await page.waitForSelector('[data-testid="appearance-settings"]');

    // 1. Built-in Studio preset applies inset rounded stage frame, sets data-layout=studio, and docks controls into composer.
    await page.getByTestId('theme-studio').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'studio' && document.documentElement.dataset.layout === 'studio');
    const studioMetrics = await page.evaluate(() => ({
      bg: getComputedStyle(document.querySelector('.settings-page')!).backgroundColor,
      stageRadius: getComputedStyle(document.querySelector('.stage')!).borderRadius,
    }));
    expect(studioMetrics.bg).toBe('rgb(255, 255, 255)');
    expect(studioMetrics.stageRadius).toBe('12px');

    // Return to workspace to verify sidebar tips slot hidden and Studio composer controls!
    await page.getByTestId('settings-back').click();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-skin-slot="sidebar-tips"]')!).display)).toBe('none');
    await page.locator('[data-testid="rail-item"]').first().click();
    await page.waitForSelector('[data-testid="composer-controls"]');
    await page.waitForSelector('[data-testid="composer-meta"]');
    expect(await page.locator('[data-testid="composer-controls"] [data-testid="model-chip"]').count()).toBe(1);
    expect(await page.locator('.focus-head [data-testid="model-chip"]').count()).toBe(0);
    // While expanded, the single collapse button sits in `.sidebar-top` (not duplicated in `.focus-head`).
    expect(await page.locator('.focus-head [data-testid="toggle-sidebar"]').count()).toBe(0);
    await page.locator('.sidebar-top [data-testid="toggle-sidebar"]').click();
    await page.waitForFunction(() => document.querySelector('.app')?.classList.contains('sidebar-collapsed'));
    // Once collapsed, hover-edge trigger is present for hover-to-reveal, and the expand button appears cleanly in `.focus-head`.
    await page.waitForSelector('[data-testid="sidebar-edge-trigger"]');
    await page.locator('[data-testid="sidebar-edge-trigger"]').hover();
    await page.waitForSelector('[data-testid="sidebar-peek-overlay"]');
    await page.locator('.focus-head [data-testid="toggle-sidebar"]').click();
    await page.waitForFunction(() => !document.querySelector('.app')?.classList.contains('sidebar-collapsed'));

    // Switch to Editorial preset: unified editorial sidebar (no duplicate slim rail when expanded, floating right panel),
    // collapsing cleanly into flush left Icon Rail with all active Agents, hover-peek drawer beside rail, and zero duplicate toggles!
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-appearance').click();
    await page.getByTestId('theme-editorial').click();
    await page.waitForFunction(() => document.documentElement.dataset.shell === 'rail' && document.documentElement.dataset.sidePanel === 'floating');
    expect(await page.locator('[data-testid="shell-rail"]').count()).toBe(0);
    await page.getByTestId('settings-back').click();
    await page.locator('.sidebar-top [data-testid="toggle-sidebar"]').click();
    await page.waitForSelector('[data-testid="shell-rail"]');
    expect(await page.locator('[data-testid^="rail-agent-"]').count()).toBeGreaterThan(0);
    await page.locator('.shell-railbar').hover();
    await page.waitForSelector('[data-testid="sidebar-peek-overlay"]');
    await page.getByTestId('rail-overview').click();
    expect(await page.locator('[data-testid="toggle-sidebar"]').count()).toBe(0);
    await page.getByTestId('rail-toggle-drawer').click();
    await page.waitForFunction(() => !document.querySelector('.app')?.classList.contains('sidebar-collapsed'));
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-appearance').click();
    await page.waitForSelector('[data-testid="appearance-settings"]');

    // 2. Switching to custom Slate Dark skin is mutually exclusive with built-ins (clears data-theme) and applies across sidebar AND Settings live.
    await page.getByTestId('custom-skin-slate-dark.css').click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.settings-page')!).backgroundColor === 'rgb(23, 25, 30)');
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBeUndefined();
    expect(await page.getByTestId('theme-studio').getAttribute('aria-checked')).toBe('false');
    const sidebarDark = await page.evaluate(() => getComputedStyle(document.querySelector('.sidebar')!).backgroundColor);
    expect(sidebarDark).toBe('rgb(18, 20, 24)');

    // 2b. Switching to built-in Studio Dark automatically turns off Slate Dark cleanly.
    await page.getByTestId('theme-studio-dark').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'studio-dark' && getComputedStyle(document.querySelector('.settings-page')!).backgroundColor === 'rgb(24, 24, 27)');
    expect(await page.getByTestId('custom-skin-slate-dark.css').getAttribute('aria-pressed')).toBe('false');

    // 3. Switching to custom Minimal Focus (`@shell: right`) applies right sidebar + hides optional slots while keeping protected controls visible.
    await page.getByTestId('custom-skin-minimal-focus.css').click();
    await page.waitForFunction(() => document.documentElement.dataset.shell === 'right');
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="appearance-escape"]')!).display)).not.toBe('none');
    await page.getByTestId('settings-back').click();
    const slotState = await page.evaluate(() => ({
      avatar: getComputedStyle(document.querySelector('[data-skin-slot="sidebar-avatar"]')!).display,
      tips: getComputedStyle(document.querySelector('[data-skin-slot="sidebar-tips"]')!).display,
      settingsBtn: getComputedStyle(document.querySelector('[data-testid="open-settings"]')!).display,
    }));
    expect(slotState.avatar).toBe('none');
    expect(slotState.tips).toBe('none');
    expect(slotState.settingsBtn).not.toBe('none');
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-appearance').click();

    // 4. Programmable TSX Skin Pack requires explicit trust confirmation, then mounts its custom React Shell live!
    await page.getByTestId('custom-skin-custom-tsx-pack').click();
    await page.waitForSelector('[data-testid="skin-trust-bar"]');
    expect(await page.locator('[data-testid="custom-pack-bar"]').count()).toBe(0);
    await page.getByTestId('skin-trust-confirm').click();
    await page.waitForSelector('[data-testid="custom-pack-bar"]');
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.settings-page')!).backgroundColor)).toBe('rgb(18, 21, 30)');
    // Protected Settings button inside a draggable Skin Pack header must stay `no-drag` and clickable!
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="open-settings"]')!).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
    // Custom shell mounting blocks.Sidebar automatically renders SettingsSidebar inside the skin!
    await page.waitForSelector('[data-testid="settings-sidebar"]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="settings-page"]'));
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-appearance').click();
    await page.waitForSelector('[data-testid="appearance-settings"]');

    // 5. Reset to Standard restores default palette, left sidebar shell, and brings optional slots back.
    await page.getByTestId('theme-reset').click();
    await page.waitForFunction(() => !document.documentElement.dataset.theme && !document.documentElement.dataset.shell && !document.querySelector('[data-testid="custom-pack-bar"]'));
    await page.getByTestId('settings-back').click();
    await page.waitForFunction(() => {
      const tips = document.querySelector('[data-skin-slot="sidebar-tips"]');
      return !!tips && getComputedStyle(tips).display !== 'none';
    });
    const restoredAvatar = await page.evaluate(() => getComputedStyle(document.querySelector('[data-skin-slot="sidebar-avatar"]')!).display);
    expect(restoredAvatar).not.toBe('none');
  }, 45_000);
});
