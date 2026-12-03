import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compileSkinScript } from '../../src/main/skin-compiler';
import { ThemeService } from '../../src/main/themes';
import { Workspace } from '../../src/main/workspace';
import {
  BUILTIN_THEMES,
  isSafeSkinPackId,
  isSafeThemeFilename,
  MAX_THEME_BYTES,
  normalizeAppearance,
  parseSkinConfig,
  parseThemeDisplayName,
  parseThemeLayout,
  parseThemeShell,
  parseThemeSwatch,
  sanitizeThemeFilename,
  STARTER_SKIN_PACK,
  STARTER_THEME_CSS,
  validateThemeCss,
  wrapUserThemeCss,
  type AppearanceSettings,
  type ThemePayload,
} from '../../src/shared/themes';

const services: ThemeService[] = [];
const workspaces: Workspace[] = [];

afterEach(async () => {
  for (const s of services.splice(0)) s.close();
  for (const ws of workspaces.splice(0)) await ws.shutdown();
});

describe('theme CSS validation, naming, swatches & scoping', () => {
  it('accepts lightweight token overrides and ignores commented-out directives', () => {
    const css = '/* @import url("https://example.com"); */\n:root { --accent: #123456; --chat-w: 880px; }';
    expect(validateThemeCss('warm.CSS', css)).toEqual({ name: 'warm.CSS', css });
    expect(validateThemeCss('starter.css', STARTER_THEME_CSS).css).toBe(STARTER_THEME_CSS);
  });

  it('rejects invalid extensions, empty content, oversized payloads, @import, and internal schemes', () => {
    expect(() => validateThemeCss('notes.txt', 'body {}')).toThrow(/\.css/);
    expect(() => validateThemeCss('empty.css', '   \n\t ')).toThrow(/empty/);
    expect(() => validateThemeCss('bin.css', 'body { color: red; }\0')).toThrow(/128 KB/);
    expect(() => validateThemeCss('huge.css', '界'.repeat(Math.floor(MAX_THEME_BYTES / 3) + 1))).toThrow(/128 KB/);
    expect(() => validateThemeCss('imp.css', '@import "https://evil.example/a.css";')).toThrow(/@import/);
    expect(() => validateThemeCss('proto.css', 'body { background: url("amw-preview://doc/1"); }')).toThrow(/Internal or local URLs/);
    expect(() => validateThemeCss('img.css', 'body { background: url(amw-image://img/1.png); }')).toThrow(/Internal or local URLs/);
    expect(() => validateThemeCss('local.css', 'body { background: url(file:///etc/passwd); }')).toThrow(/Internal or local URLs/);
  });

  it('sanitizes filenames safely, migrates legacy theme ids, and parses @name + swatch metadata', () => {
    expect(isSafeThemeFilename('nord.css')).toBe(true);
    expect(isSafeThemeFilename('../evil.css')).toBe(false);
    expect(isSafeThemeFilename('sub/a.css')).toBe(false);
    expect(isSafeThemeFilename('.hidden.css')).toBe(false);
    expect(sanitizeThemeFilename('My Theme (v2).css')).toBe('My-Theme-v2.css');
    expect(parseThemeDisplayName('custom.css', STARTER_THEME_CSS)).toBe('My Custom Skin');
    expect(parseThemeDisplayName('nord-dark.css', ':root {}')).toBe('nord-dark');
    expect(normalizeAppearance({ theme: 'chatgpt' as unknown as 'studio' }).theme).toBe('studio');
    expect(normalizeAppearance({ theme: 'codex' as unknown as 'studio' }).theme).toBe('studio');
    expect(normalizeAppearance({ theme: 'claude' as unknown as 'editorial' }).theme).toBe('editorial');
    expect(parseThemeLayout('/* @layout: workbench */\n:root {}')).toBe('workbench');
    expect(parseThemeLayout('/* @layout: codex */\n:root {}')).toBe('studio');
    expect(parseThemeLayout('/* @layout: claude */\n:root {}')).toBe('editorial');
    expect(parseThemeLayout('/* @layout: unknown */\n:root {}')).toBe('standard');
    expect(parseThemeShell('/* @shell: tabs */\n:root {}')).toBe('tabs');
    expect(parseThemeShell('/* @shell: rail */\n:root {}')).toBe('rail');
    expect(parseThemeShell('/* @shell: bogus */\n:root {}')).toBeUndefined();

    // Composable atomic directives allow skins to mix-and-match independently of monolithic layouts.
    expect(parseSkinConfig(STARTER_THEME_CSS)).toMatchObject({
      shell: 'sidebar',
      controls: 'composer',
      statusbar: 'composer-meta',
      empty: 'centered',
      collapsible: true,
      hoverReveal: true,
      sidePanel: 'docked',
      vibrancy: 'sidebar',
      scheme: 'light',
    });
    expect(
      parseSkinConfig(
        '/* @shell: right\n * @controls: statusbar\n * @statusbar: bottom\n * @hover-reveal: false\n * @side-panel: floating\n * @vibrancy: sidebar\n * @scheme: dark\n */\n:root {}',
      ),
    ).toEqual({
      shell: 'right',
      controls: 'statusbar',
      statusbar: 'bottom',
      empty: 'default',
      collapsible: true,
      hoverReveal: false,
      sidePanel: 'floating',
      vibrancy: 'sidebar',
      scheme: 'dark',
    });

    const swatch = parseThemeSwatch(':root { color-scheme: dark; --shell-bg: #111113; --stage-bg: #18181b; --stage-radius: 12px; --accent: #60a5fa; }');
    expect(swatch).toMatchObject({ sidebar: '#111113', bg: '#18181b', accent: '#60a5fa', inset: true, dark: true });
  });

  it('wraps user CSS inside @layer user-custom and donut @scope protecting [data-amw-protected], rewriting :root to :scope', () => {
    const wrapped = wrapUserThemeCss('/* :root comment */\n:root { --accent: green; } .msg { content: ":root"; }');
    expect(wrapped).toContain('@layer user-custom');
    expect(wrapped).toContain('@scope (:root) to ([data-amw-protected])');
    expect(wrapped).toContain(':scope { --accent: green; }');
    expect(wrapped).toContain('/* :root comment */');
    expect(wrapped).toContain('content: ":root"');
    expect(wrapUserThemeCss('   ')).toBe('');
  });
});

describe('ThemeService multi-file persistence & live hot-reload', () => {
  it('stores custom CSS on disk only (never inside workspace.json) and enforces mutually-exclusive switching/reset/remove', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amw-theme-persist-'));
    const ws = new Workspace({ dataDir: dir, adapters: {} });
    workspaces.push(ws);
    const pushed: ThemePayload[] = [];
    const svc = new ThemeService(
      dir,
      () => ws.snapshot().settings.appearance,
      (appearance) => ws.updateSettings({ appearance }),
      (p) => pushed.push(p),
    );
    services.push(svc);

    const starter = svc.createStarter();
    expect(starter.customCss).toMatchObject({ name: 'My Custom Skin', file: 'custom.css', enabled: true, rev: 1 });
    expect(starter.css).toContain('--chat-w');
    expect(starter.availableFiles.map((f) => f.file)).toEqual(['custom.css']);
    expect(existsSync(join(dir, 'themes', 'custom.css'))).toBe(true);

    // Importing a second skin keeps both files on disk and lets the user switch between them.
    const nord = svc.importCustom('nord.css', '/* @name: Nord Frost */\n:root { --bg: #eceff4; }');
    expect(nord.customCss).toMatchObject({ name: 'Nord Frost', file: 'nord.css', enabled: true, rev: 2 });
    expect(nord.availableFiles.map((f) => f.file).sort()).toEqual(['custom.css', 'nord.css']);

    const switched = svc.selectCustom('custom.css');
    expect(switched.theme).toBe('standard');
    expect(switched.customCss).toMatchObject({ name: 'My Custom Skin', file: 'custom.css', enabled: true, rev: 3 });
    expect(() => svc.selectCustom('../escape.css')).toThrow(/\.css/);

    // Built-in themes own their cohesive outer shell and are mutually exclusive with custom `.css` skins.
    const editorial = svc.setTheme('editorial');
    expect(editorial.shell).toBe('rail');
    expect(editorial.skin.hoverReveal).toBe(true);
    expect(editorial.skin.sidePanel).toBe('floating');
    svc.setTheme('studio');
    expect(ws.snapshot().settings.appearance).toEqual({
      theme: 'studio',
      shell: 'sidebar',
      customCss: { name: 'My Custom Skin', file: 'custom.css', enabled: false, rev: 4 },
    });
    // Flush workspace.json and verify raw CSS content is NOT serialized into workspace.json or snapshot.
    await ws.shutdown();
    workspaces.pop();
    const rawWorkspace = readFileSync(join(dir, 'workspace.json'), 'utf8');
    expect(rawWorkspace).not.toContain('Agent Workspace — Lightweight Custom Skin');
    expect(rawWorkspace).toContain('"theme": "studio"');

    // Emergency reset disables custom CSS & switches to standard while keeping the user's files on disk.
    let state: AppearanceSettings | undefined = { theme: 'studio', customCss: { name: 'My Custom Skin', file: 'custom.css', enabled: true, rev: 4 } };
    const svc2 = new ThemeService(dir, () => state, (next) => (state = next));
    services.push(svc2);
    const afterReset = svc2.reset();
    expect(afterReset.theme).toBe('standard');
    expect(afterReset.customCss?.enabled).toBe(false);
    expect(afterReset.css).toBe('');
    expect(existsSync(join(dir, 'themes', 'custom.css'))).toBe(true);

    // Removing deletes only the active file cleanly; other `.css` skins stay available.
    const afterRemove = svc2.removeCustom();
    expect(afterRemove.customCss).toBeNull();
    expect(existsSync(join(dir, 'themes', 'custom.css'))).toBe(false);
    expect(afterRemove.availableFiles.map((f) => f.file)).toEqual(['nord.css']);
    expect(pushed.length).toBeGreaterThanOrEqual(3);
  });

  it('hot-reloads edits and auto-discovers newly dropped .css files on disk, keeping last good CSS on invalid edits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'amw-theme-watch-'));
    let state: AppearanceSettings | undefined;
    const pushed: ThemePayload[] = [];
    const svc = new ThemeService(dir, () => state, (next) => (state = next), (p) => pushed.push(p));
    services.push(svc);

    svc.importCustom('my-skin.css', ':root { --accent: #111111; }');
    // Wait past the internal self-write suppression window (400ms).
    await new Promise((r) => setTimeout(r, 450));

    writeFileSync(svc.customFilePath(), '/* @name: Mint */\n:root { --accent: #22aa44; }', 'utf8');
    const waitFor = async (pred: () => boolean, ms = 4000) => {
      const end = Date.now() + ms;
      while (!pred()) {
        if (Date.now() > end) throw new Error('timed out waiting for hot-reload');
        await new Promise((r) => setTimeout(r, 40));
      }
    };
    await waitFor(() => pushed.some((p) => p.css.includes('#22aa44')));
    expect(pushed.at(-1)?.customCss?.rev).toBe(2);
    expect(pushed.at(-1)?.customCss?.name).toBe('Mint');
    expect(pushed.at(-1)?.error).toBeUndefined();

    // Dropping a brand-new .css file into themes/ is discovered live without restarting.
    writeFileSync(join(svc.themesDir(), 'midnight.css'), '/* @name: Midnight */\n:root { --bg: #111; }', 'utf8');
    await waitFor(() => pushed.some((p) => p.availableFiles.some((f) => f.file === 'midnight.css' && f.label === 'Midnight')));

    // Invalid edit surfaces an error while keeping last known good CSS active.
    writeFileSync(svc.customFilePath(), '@import url("https://bad.example/x.css");', 'utf8');
    await waitFor(() => pushed.some((p) => !!p.error));
    const last = pushed.at(-1)!;
    expect(last.error).toMatch(/@import/);
    expect(last.css).toContain('#22aa44');
  }, 15_000);

  it('compiles TSX Skin Packs safely with strict import whitelist, enforces trust opt-in, and hot-reloads index.tsx', async () => {
    expect(isSafeSkinPackId('my-skin-pack')).toBe(true);
    expect(isSafeSkinPackId('../escape')).toBe(false);
    expect(isSafeSkinPackId('plain.css')).toBe(false);

    // Pure-JS sucrase transpiles starter TSX and allows only `react` & `@amw/skin`.
    const compiled = compileSkinScript('index.tsx', STARTER_SKIN_PACK.entry);
    expect(compiled).toContain('.createElement(');
    expect(compiled).toMatch(/require\(['"]@amw\/skin['"]\)/);
    expect(() => compileSkinScript('bad.tsx', `import fs from 'node:fs'; export default {};`)).toThrow(/Disallowed import/);
    expect(() => compileSkinScript('bad.tsx', `const x = import('node:fs'); export default {};`)).toThrow(/Dynamic import/);

    const dir = mkdtempSync(join(tmpdir(), 'amw-skin-pack-'));
    let state: AppearanceSettings | undefined;
    const pushed: ThemePayload[] = [];
    const svc = new ThemeService(dir, () => state, (next) => (state = next), (p) => pushed.push(p));
    services.push(svc);

    // Drop an external untrusted Skin Pack directory on disk.
    const packDir = join(dir, 'themes', 'demo-pack');
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, 'skin.json'), JSON.stringify({ name: 'Demo Pack', scheme: 'dark', style: 'style.css', entry: 'index.tsx' }), 'utf8');
    writeFileSync(join(packDir, 'style.css'), ':root { --bg: #15171c; }', 'utf8');
    writeFileSync(join(packDir, 'index.tsx'), `import React from 'react';\nexport default { Shell({ blocks }: any) { return <div data-testid="demo-v1"><blocks.MainStage /></div>; } };\n`, 'utf8');

    // Selecting before trusting returns scriptUntrusted=true and omits compiled script.
    const untrusted = svc.selectCustom('demo-pack');
    expect(untrusted.scriptUntrusted).toBe(true);
    expect(untrusted.script).toBeUndefined();
    expect(untrusted.availableFiles.find((f) => f.file === 'demo-pack')).toMatchObject({ kind: 'pack', hasScript: true, trusted: false });

    // Explicit trust compiles & activates the Skin Pack script immediately.
    const trusted = svc.trustPack('demo-pack', true, true);
    expect(trusted.scriptUntrusted).toBeUndefined();
    expect(trusted.script).toContain('demo-v1');

    // Hot-reloading index.tsx on disk recompiles and pushes v2 live; syntax error keeps v2 alive.
    await new Promise((r) => setTimeout(r, 450));
    writeFileSync(join(packDir, 'index.tsx'), `import React from 'react';\nexport default { Shell({ blocks }: any) { return <div data-testid="demo-v2"><blocks.MainStage /></div>; } };\n`, 'utf8');
    const waitFor = async (pred: () => boolean, ms = 4000) => {
      const end = Date.now() + ms;
      while (!pred()) {
        if (Date.now() > end) throw new Error('timed out waiting for pack hot-reload');
        await new Promise((r) => setTimeout(r, 40));
      }
    };
    await waitFor(() => pushed.some((p) => p.script?.includes('demo-v2')));

    writeFileSync(join(packDir, 'index.tsx'), `export default { Shell( { broken <<<`, 'utf8');
    await waitFor(() => pushed.some((p) => !!p.error));
    expect(pushed.at(-1)?.script).toContain('demo-v2');

    // Built-in createStarterPack creates, trusts, and compiles starter TSX pack.
    const starterPack = svc.createStarterPack();
    expect(starterPack.packId).toBe(STARTER_SKIN_PACK.id);
    expect(starterPack.script).toContain('pack-shell');
  }, 15_000);
});

describe('built-in lightweight theme hygiene', () => {
  it('keeps every built-in skin concise, token-driven, and free of broken header dropdown overrides', () => {
    const dir = join(__dirname, '../../src/renderer/styles/themes');
    for (const id of BUILTIN_THEMES) {
      if (id === 'standard') continue;
      const css = readFileSync(join(dir, `${id}.css`), 'utf8');
      expect(css.split('\n').length, `${id}.css should remain lightweight`).toBeLessThan(150);
      expect(css).not.toMatch(/:(?:is|not)\([^)]*:root/);
      expect(css).not.toContain('.model-menu');
    }
  });
});
