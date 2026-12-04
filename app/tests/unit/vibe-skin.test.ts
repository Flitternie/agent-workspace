import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ThemeService } from '../../src/main/themes';
import { buildVibeSkinPrompt, slugifySkinId } from '../../src/main/vibe-skin';
import type { AppearanceSettings } from '../../src/shared/themes';

const dirs: string[] = [];
const makeDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'amw-vibe-skin-'));
  dirs.push(d);
  return d;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('vibe skin studio', () => {
  it('slugifies names safely and falls back cleanly for non-ASCII names', () => {
    expect(slugifySkinId('Kyoto Matcha')).toBe('kyoto-matcha');
    expect(slugifySkinId('  Cyber Terminal!!  ')).toBe('cyber-terminal');
    expect(slugifySkinId('京都抹茶')).toBe('vibe-skin');
    expect(slugifySkinId('---')).toBe('vibe-skin');
  });

  it('scaffolds collision-free CSS and TSX Skin Packs, activates them, and reuses existing targets', () => {
    const dir = makeDir();
    let appearance: AppearanceSettings | undefined;
    const svc = new ThemeService(
      dir,
      () => appearance,
      (next) => {
        appearance = next;
      },
    );
    try {
      const first = svc.scaffoldVibeSkin({ name: 'Kyoto Matcha', kind: 'css' });
      expect(first.file).toBe('kyoto-matcha.css');
      expect(first.editing).toBe(false);
      expect(existsSync(first.targetPaths[0])).toBe(true);
      expect(readFileSync(first.targetPaths[0], 'utf8')).toContain('@name: Kyoto Matcha');
      expect(first.payload.customCss?.enabled).toBe(true);
      expect(first.payload.customCss?.file).toBe('kyoto-matcha.css');

      // Second creation with the same name never overwrites the first.
      const second = svc.scaffoldVibeSkin({ name: 'Kyoto Matcha', kind: 'css' });
      expect(second.file).toBe('kyoto-matcha-2.css');
      expect(existsSync(second.targetPaths[0])).toBe(true);

      // TSX Skin Pack is scaffolded with skin.json, style.css, index.tsx and auto-trusted.
      const pack = svc.scaffoldVibeSkin({ name: 'Neon Deck', kind: 'pack' });
      expect(pack.file).toBe('neon-deck');
      expect(pack.kind).toBe('pack');
      expect(pack.targetPaths).toHaveLength(3);
      expect(pack.targetPaths.every((p) => existsSync(p))).toBe(true);
      expect(pack.payload.packId).toBe('neon-deck');
      expect(pack.payload.scriptUntrusted).toBeUndefined();

      // Re-opening an existing skin activates it in edit mode without overwriting.
      const edit = svc.scaffoldVibeSkin({ kind: 'css', existingFile: 'kyoto-matcha.css' });
      expect(edit.editing).toBe(true);
      expect(edit.file).toBe('kyoto-matcha.css');
      expect(edit.targetPaths).toEqual([join(dir, 'themes', 'kyoto-matcha.css')]);
      expect(edit.payload.customCss?.file).toBe('kyoto-matcha.css');
    } finally {
      svc.close();
    }
  });

  it('builds localized CSS and TSX Pack authoring briefs with exact tokens and guardrails', () => {
    const cssZh = buildVibeSkinPrompt({
      kind: 'css',
      label: '京都抹茶',
      file: 'vibe-skin.css',
      targetPaths: ['/tmp/themes/vibe-skin.css'],
      themesDir: '/tmp/themes',
      userPrompt: '温暖抹茶纸感，细窄侧边栏',
      editing: false,
      hasImages: true,
      language: 'zh',
    });
    expect(cssZh).toContain('/tmp/themes/vibe-skin.css');
    expect(cssZh).toContain('温暖抹茶纸感');
    expect(cssZh).toContain('--switch-thumb-on');
    expect(cssZh).toContain('--menu-bg');
    expect(cssZh).toContain('参考图片');
    expect(cssZh).not.toContain('@amw/skin');

    const packEn = buildVibeSkinPrompt({
      kind: 'pack',
      label: 'Neon Deck',
      file: 'neon-deck',
      targetPaths: ['/tmp/themes/neon-deck/skin.json', '/tmp/themes/neon-deck/style.css', '/tmp/themes/neon-deck/index.tsx'],
      themesDir: '/tmp/themes',
      userPrompt: 'Dark cyberpunk layout with top bar',
      editing: true,
      language: 'en',
    });
    expect(packEn).toContain('Iterating on existing skin "Neon Deck"');
    expect(packEn).toContain('@amw/skin');
    expect(packEn).toContain('SidebarResizer');
    expect(packEn).toContain('data-amw-protected');
  });
});
