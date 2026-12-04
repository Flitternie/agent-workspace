// Multi-tier hot-pluggable theme & programmable Skin Pack storage/watcher:
// - Tier 1: Lightweight single-file `.css` skins in `<dataDir>/themes/*.css` (zero JS, auto-trusted).
// - Tier 2: Programmable Skin Packs in `<dataDir>/themes/<packId>/` (`skin.json` + optional
//   `style.css` + optional `index.tsx`/`.jsx`/`.mjs`/`.js` compiled via pure-JS `sucrase` with
//   strict `'react'` / `'@amw/skin'` import whitelist and explicit per-pack trust opt-in).
// Neither raw CSS nor scripts are ever serialized inside `workspace.json` or `WorkspaceSnapshot`.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs';
import { join } from 'node:path';
import {
  BUILTIN_SKIN_CONFIG,
  BUILTIN_THEME_LAYOUT,
  BUILTIN_THEME_SHELL,
  isSafePackAsset,
  isSafeSkinPackId,
  isSafeThemeFilename,
  MAX_SKIN_SCRIPT_BYTES,
  MAX_THEME_BYTES,
  normalizeAppearance,
  parseSkinConfig,
  parseThemeDisplayName,
  parseThemeLayout,
  parseThemeSwatch,
  sanitizeThemeFilename,
  STARTER_SKIN_PACK,
  STARTER_THEME_CSS,
  validateThemeCss,
  type AppearanceSettings,
  type BuiltinThemeId,
  type CustomThemeFile,
  type SkinConfig,
  type SkinPackManifest,
  type ThemeLayoutId,
  type ThemePayload,
  type ThemeShellId,
} from '../shared/themes';
import { compileSkinScript } from './skin-compiler';
import { slugifySkinId } from './vibe-skin';

const DEFAULT_CUSTOM_FILE = 'custom.css';
const WATCH_DEBOUNCE_MS = 150;
const CSS_EXT = /\.css$/i;
const SCRIPT_EXT = /\.(?:tsx|jsx|mjs|js)$/i;
const DEFAULT_ENTRY_CANDIDATES = ['index.tsx', 'index.jsx', 'index.mjs', 'index.js'] as const;

interface ParsedPack {
  id: string;
  dir: string;
  manifest: SkinPackManifest;
  label: string;
  description?: string;
  styleFile?: string;
  stylePath?: string;
  entryFile?: string;
  entryPath?: string;
}

export class ThemeService {
  private readonly dir: string;
  private watcher?: FSWatcher;
  private debounce?: NodeJS.Timeout;
  private lastGoodCss = '';
  private lastGoodScript = '';
  private lastFilesKey = '';
  private suppressUntil = 0;

  constructor(
    dataDir: string,
    private getAppearance: () => AppearanceSettings | undefined,
    private setAppearance: (next: AppearanceSettings) => void,
    private onPush?: (payload: ThemePayload) => void,
  ) {
    this.dir = join(dataDir, 'themes');
    const cur = this.appearance();
    const active = this.activeRef(cur);
    if (cur.customCss?.enabled) {
      if (active.kind === 'pack') {
        const read = this.readValidatedPack(active.file, this.isTrusted(cur, active.file));
        if (read.ok) {
          this.lastGoodCss = read.css;
          if (read.script) this.lastGoodScript = read.script;
        }
      } else if (existsSync(join(this.dir, active.file))) {
        const read = this.readValidatedCss(active.file);
        if (read.ok) this.lastGoodCss = read.css;
      }
    }
    this.lastFilesKey = this.filesSignature(this.listFiles());
    if (existsSync(this.dir)) this.ensureWatch();
  }

  /** On-disk themes folder where users or agents can drop `.css` files or Skin Pack directories. */
  themesDir(): string {
    return this.dir;
  }

  /** Ensures `<dataDir>/themes/` exists and starts watching it for dropped skins/packs. */
  ensureThemesDir(): string {
    mkdirSync(this.dir, { recursive: true });
    this.ensureWatch();
    return this.dir;
  }

  /** On-disk path of the specified `.css` file or Skin Pack asset (`css` | `script`). */
  customFilePath(file?: string, target: 'auto' | 'css' | 'script' = 'auto'): string {
    const a = this.appearance();
    const ref = file
      ? { file, kind: isSafeSkinPackId(file) ? ('pack' as const) : ('css' as const) }
      : this.activeRef(a);
    if (ref.kind === 'pack') {
      if (!isSafeSkinPackId(ref.file)) throw new Error('Invalid skin pack name.');
      const pack = this.inspectPack(ref.file);
      if (!pack) throw new Error('Skin pack not found.');
      if (target === 'css' && pack.stylePath) return pack.stylePath;
      if (target === 'script' && pack.entryPath) return pack.entryPath;
      return pack.entryPath ?? pack.stylePath ?? join(pack.dir, 'skin.json');
    }
    if (!isSafeThemeFilename(ref.file)) throw new Error('Choose a .css style file.');
    return join(this.dir, ref.file);
  }

  private activeRef(a: AppearanceSettings): { file: string; kind: 'css' | 'pack' } {
    const file = a.customCss?.file;
    if (file && (a.customCss?.kind === 'pack' || isSafeSkinPackId(file))) {
      return { file, kind: 'pack' };
    }
    if (file && isSafeThemeFilename(file)) return { file, kind: 'css' };
    return { file: DEFAULT_CUSTOM_FILE, kind: 'css' };
  }

  private appearance(): AppearanceSettings {
    return normalizeAppearance(this.getAppearance());
  }

  private isTrusted(a: AppearanceSettings, packId: string): boolean {
    return !!a.trustedPacks?.includes(packId);
  }

  private inspectPack(packId: string): ParsedPack | null {
    if (!isSafeSkinPackId(packId)) return null;
    const dir = join(this.dir, packId);
    const manifestPath = join(dir, 'skin.json');
    if (!existsSync(manifestPath)) return null;
    try {
      const st = statSync(manifestPath);
      if (!st.isFile() || st.size === 0 || st.size > 32 * 1024) return null;
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as Partial<SkinPackManifest>;
      const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : packId;
      const description = typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim().slice(0, 200) : undefined;
      const scheme = raw.scheme === 'dark' || raw.scheme === 'light' ? raw.scheme : undefined;
      const vibrancy = raw.vibrancy === 'sidebar' || raw.vibrancy === 'none' ? raw.vibrancy : undefined;

      let styleFile: string | undefined;
      if (typeof raw.style === 'string' && isSafePackAsset(raw.style, CSS_EXT) && existsSync(join(dir, raw.style))) {
        styleFile = raw.style;
      } else if (existsSync(join(dir, 'style.css'))) {
        styleFile = 'style.css';
      }

      let entryFile: string | undefined;
      if (typeof raw.entry === 'string' && isSafePackAsset(raw.entry, SCRIPT_EXT) && existsSync(join(dir, raw.entry))) {
        entryFile = raw.entry;
      } else {
        entryFile = DEFAULT_ENTRY_CANDIDATES.find((cand) => existsSync(join(dir, cand)));
      }

      return {
        id: packId,
        dir,
        manifest: { name, description, author: typeof raw.author === 'string' ? raw.author.slice(0, 80) : undefined, scheme, vibrancy, style: styleFile, entry: entryFile },
        label: name,
        description,
        styleFile,
        stylePath: styleFile ? join(dir, styleFile) : undefined,
        entryFile,
        entryPath: entryFile ? join(dir, entryFile) : undefined,
      };
    } catch {
      return null;
    }
  }

  private packSkinConfig(pack: ParsedPack, css: string): SkinConfig {
    const base = parseSkinConfig(css);
    if (pack.manifest.scheme) base.scheme = pack.manifest.scheme;
    if (pack.manifest.vibrancy) base.vibrancy = pack.manifest.vibrancy;
    return base;
  }

  /** Scans `<dataDir>/themes/` for valid standalone `.css` files AND programmable Skin Packs (`<dir>/skin.json`). */
  listFiles(): CustomThemeFile[] {
    if (!existsSync(this.dir)) return [];
    const cur = this.appearance();
    let entries: string[];
    try {
      entries = readdirSync(this.dir);
    } catch {
      return [];
    }
    const found: CustomThemeFile[] = [];
    for (const entry of entries) {
      const fullPath = join(this.dir, entry);
      let st;
      try {
        st = statSync(fullPath);
      } catch {
        continue;
      }
      if (st.isFile() && isSafeThemeFilename(entry)) {
        if (st.size === 0 || st.size > MAX_THEME_BYTES) continue;
        try {
          const raw = readFileSync(fullPath, 'utf8');
          found.push({
            file: entry,
            kind: 'css',
            label: parseThemeDisplayName(entry, raw),
            layout: parseThemeLayout(raw),
            skin: parseSkinConfig(raw),
            filePath: fullPath,
            stylePath: fullPath,
            hasScript: false,
            trusted: true,
            swatch: parseThemeSwatch(raw),
          });
        } catch {
          /* skip unreadable file */
        }
      } else if (st.isDirectory() && isSafeSkinPackId(entry)) {
        const pack = this.inspectPack(entry);
        if (!pack) continue;
        let css = '';
        if (pack.stylePath) {
          try {
            const sst = statSync(pack.stylePath);
            if (sst.isFile() && sst.size <= MAX_THEME_BYTES) css = readFileSync(pack.stylePath, 'utf8');
          } catch {
            /* ignore unreadable style */
          }
        }
        const skin = this.packSkinConfig(pack, css);
        const swatch = parseThemeSwatch(css);
        if (pack.manifest.scheme) swatch.dark = pack.manifest.scheme === 'dark';
        found.push({
          file: pack.id,
          kind: 'pack',
          label: pack.label,
          description: pack.description,
          layout: parseThemeLayout(css),
          skin,
          filePath: pack.entryPath ?? pack.stylePath ?? join(pack.dir, 'skin.json'),
          stylePath: pack.stylePath,
          entryPath: pack.entryPath,
          hasScript: !!pack.entryPath,
          trusted: this.isTrusted(cur, pack.id),
          swatch,
        });
      }
    }
    return found.sort((a, b) => a.label.localeCompare(b.label) || a.file.localeCompare(b.file));
  }

  private filesSignature(files: CustomThemeFile[]): string {
    return files
      .map(
        (f) =>
          `${f.kind}:${f.file}:${f.label}:${f.hasScript ? '1' : '0'}:${f.trusted ? '1' : '0'}:${f.skin.shell}:${f.swatch.bg}:${f.swatch.sidebar}`,
      )
      .join('|');
  }

  private writeAtomic(targetPath: string, content: string): string {
    const tmp = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
    this.suppressUntil = Date.now() + 400;
    writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, targetPath);
    return targetPath;
  }

  private readValidatedCss(file: string): { ok: true; css: string; label: string; layout: ThemeLayoutId; skin: SkinConfig; filePath: string } | { ok: false; error: string } {
    if (!isSafeThemeFilename(file)) return { ok: false, error: 'Choose a .css style file.' };
    const filePath = join(this.dir, file);
    try {
      if (!existsSync(filePath)) return { ok: false, error: 'Custom CSS file not found.' };
      const raw = readFileSync(filePath, 'utf8');
      const css = validateThemeCss(file, raw).css;
      return { ok: true, css, label: parseThemeDisplayName(file, css), layout: parseThemeLayout(css), skin: parseSkinConfig(css), filePath };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private readValidatedPack(
    packId: string,
    trusted: boolean,
  ):
    | {
        ok: true;
        css: string;
        script?: string;
        scriptUntrusted?: boolean;
        label: string;
        layout: ThemeLayoutId;
        skin: SkinConfig;
        stylePath?: string;
        entryPath?: string;
      }
    | { ok: false; error: string } {
    const pack = this.inspectPack(packId);
    if (!pack) return { ok: false, error: 'Skin pack not found or skin.json is invalid.' };
    let css = '';
    if (pack.stylePath && pack.styleFile) {
      try {
        const rawCss = readFileSync(pack.stylePath, 'utf8');
        if (rawCss.trim()) css = validateThemeCss(pack.styleFile, rawCss).css;
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    const skin = this.packSkinConfig(pack, css);
    const layout = parseThemeLayout(css);
    if (!pack.entryPath || !pack.entryFile) {
      return { ok: true, css, label: pack.label, layout, skin, stylePath: pack.stylePath };
    }
    if (!trusted) {
      return { ok: true, css, scriptUntrusted: true, label: pack.label, layout, skin, stylePath: pack.stylePath, entryPath: pack.entryPath };
    }
    try {
      const st = statSync(pack.entryPath);
      if (st.size > MAX_SKIN_SCRIPT_BYTES) return { ok: false, error: 'Choose a skin script file smaller than 256 KB.' };
      const rawScript = readFileSync(pack.entryPath, 'utf8');
      const script = compileSkinScript(pack.entryFile, rawScript);
      return { ok: true, css, script, label: pack.label, layout, skin, stylePath: pack.stylePath, entryPath: pack.entryPath };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Returns the current theme state, composable skin config, discovered skins/packs, and active CSS/script. */
  current(): ThemePayload {
    const a = this.appearance();
    const availableFiles = this.listFiles();
    this.lastFilesKey = this.filesSignature(availableFiles);
    const builtinLayout = BUILTIN_THEME_LAYOUT[a.theme];
    const builtinSkin = BUILTIN_SKIN_CONFIG[a.theme];
    const base = { theme: a.theme, layout: builtinLayout, shell: builtinSkin.shell, skin: builtinSkin, themesDir: this.dir, availableFiles };
    if (!a.customCss) return { ...base, customCss: null, css: '' };
    const ref = this.activeRef(a);
    if (!a.customCss.enabled) {
      return { ...base, customCss: a.customCss, css: '' };
    }

    if (ref.kind === 'pack') {
      const read = this.readValidatedPack(ref.file, this.isTrusted(a, ref.file));
      if (read.ok) {
        this.lastGoodCss = read.css;
        if (read.script !== undefined) this.lastGoodScript = read.script;
        return {
          ...base,
          layout: read.layout,
          shell: read.skin.shell,
          skin: read.skin,
          customCss: { ...a.customCss, file: ref.file, kind: 'pack', name: read.label },
          packId: ref.file,
          css: read.css,
          ...(read.script ? { script: read.script } : {}),
          ...(read.scriptUntrusted ? { scriptUntrusted: true } : {}),
          ...(read.stylePath ? { filePath: read.stylePath } : {}),
          ...(read.entryPath ? { scriptPath: read.entryPath } : {}),
        };
      }
      const fallbackSkin = this.lastGoodCss ? parseSkinConfig(this.lastGoodCss) : builtinSkin;
      return {
        ...base,
        layout: this.lastGoodCss ? parseThemeLayout(this.lastGoodCss) : builtinLayout,
        shell: fallbackSkin.shell,
        skin: fallbackSkin,
        customCss: a.customCss,
        packId: ref.file,
        css: this.lastGoodCss,
        ...(this.lastGoodScript ? { script: this.lastGoodScript } : {}),
        error: read.error,
      };
    }

    const filePath = join(this.dir, ref.file);
    const exists = existsSync(filePath);
    const read = this.readValidatedCss(ref.file);
    if (read.ok) {
      this.lastGoodCss = read.css;
      this.lastGoodScript = '';
      return {
        ...base,
        layout: read.layout,
        shell: read.skin.shell,
        skin: read.skin,
        customCss: { ...a.customCss, file: ref.file, kind: 'css', name: read.label },
        css: read.css,
        filePath,
      };
    }
    const fallbackSkin = this.lastGoodCss ? parseSkinConfig(this.lastGoodCss) : builtinSkin;
    return {
      ...base,
      layout: this.lastGoodCss ? parseThemeLayout(this.lastGoodCss) : builtinLayout,
      shell: fallbackSkin.shell,
      skin: fallbackSkin,
      customCss: a.customCss,
      css: this.lastGoodCss,
      ...(exists ? { filePath } : {}),
      error: read.error,
    };
  }

  /** Switches to a built-in skin (skin owns its cohesive outer shell & composable capabilities). */
  setTheme(theme: BuiltinThemeId): ThemePayload {
    const prev = this.appearance();
    const customCss = prev.customCss?.enabled
      ? { ...prev.customCss, enabled: false, rev: prev.customCss.rev + 1 }
      : prev.customCss ?? null;
    this.setAppearance({ ...prev, theme, shell: BUILTIN_THEME_SHELL[theme], customCss });
    const payload = this.current();
    this.onPush?.(payload);
    return payload;
  }

  /** Optional programmatic override for outer window shell. */
  setShell(shell: ThemeShellId): ThemePayload {
    const prev = this.appearance();
    this.setAppearance({ ...prev, shell });
    const payload = this.current();
    this.onPush?.(payload);
    return payload;
  }

  importCustom(name: string, css: string): ThemePayload {
    const valid = validateThemeCss(name, css);
    const file = sanitizeThemeFilename(valid.name);
    const prev = this.appearance();
    const rev = (prev.customCss?.rev ?? 0) + 1;
    mkdirSync(this.dir, { recursive: true });
    this.writeAtomic(join(this.dir, file), valid.css);
    const label = parseThemeDisplayName(file, valid.css);
    const skin = parseSkinConfig(valid.css);
    this.lastGoodCss = valid.css;
    this.lastGoodScript = '';
    this.setAppearance({ ...prev, theme: 'standard', shell: skin.shell, customCss: { name: label, file, kind: 'css', enabled: true, rev } });
    this.ensureWatch();
    const payload = this.current();
    this.onPush?.(payload);
    return payload;
  }

  /** Activates an existing `.css` file OR programmable Skin Pack directory inside `<dataDir>/themes/`. */
  selectCustom(file: string): ThemePayload {
    const prev = this.appearance();
    const rev = (prev.customCss?.rev ?? 0) + 1;
    if (isSafeSkinPackId(file)) {
      const read = this.readValidatedPack(file, this.isTrusted(prev, file));
      if (!read.ok) throw new Error(read.error);
      this.lastGoodCss = read.css;
      this.lastGoodScript = read.script ?? '';
      this.setAppearance({
        ...prev,
        theme: 'standard',
        shell: read.skin.shell,
        customCss: { name: read.label, file, kind: 'pack', enabled: true, rev },
      });
      this.ensureWatch();
      const payload = this.current();
      this.onPush?.(payload);
      return payload;
    }
    if (!isSafeThemeFilename(file)) throw new Error('Choose a .css style file.');
    const read = this.readValidatedCss(file);
    if (!read.ok) throw new Error(read.error);
    this.lastGoodCss = read.css;
    this.lastGoodScript = '';
    this.setAppearance({ ...prev, theme: 'standard', shell: read.skin.shell, customCss: { name: read.label, file, kind: 'css', enabled: true, rev } });
    this.ensureWatch();
    const payload = this.current();
    this.onPush?.(payload);
    return payload;
  }

  /** Explicitly grants or revokes UI script execution trust for an external Skin Pack directory. */
  trustPack(packId: string, trusted: boolean, activate = true): ThemePayload {
    if (!isSafeSkinPackId(packId)) throw new Error('Invalid skin pack name.');
    const prev = this.appearance();
    const set = new Set(prev.trustedPacks ?? []);
    if (trusted) set.add(packId);
    else set.delete(packId);
    const trustedPacks = [...set];
    if (trusted && activate) {
      const read = this.readValidatedPack(packId, true);
      if (!read.ok) throw new Error(read.error);
      const rev = (prev.customCss?.rev ?? 0) + 1;
      this.lastGoodCss = read.css;
      this.lastGoodScript = read.script ?? '';
      this.setAppearance({
        ...prev,
        theme: 'standard',
        shell: read.skin.shell,
        trustedPacks,
        customCss: { name: read.label, file: packId, kind: 'pack', enabled: true, rev },
      });
      this.ensureWatch();
    } else {
      const rev = (prev.customCss?.rev ?? 0) + 1;
      const customCss = prev.customCss ? { ...prev.customCss, rev } : null;
      this.setAppearance({ ...prev, trustedPacks, customCss });
    }
    const payload = this.current();
    this.onPush?.(payload);
    return payload;
  }

  createStarter(): ThemePayload {
    return this.importCustom(DEFAULT_CUSTOM_FILE, STARTER_THEME_CSS);
  }

  /** Creates a documented starter programmable Skin Pack (`skin.json` + `style.css` + `index.tsx`) and activates it. */
  createStarterPack(packId = STARTER_SKIN_PACK.id): ThemePayload {
    if (!isSafeSkinPackId(packId)) throw new Error('Invalid skin pack name.');
    const packDir = join(this.dir, packId);
    mkdirSync(packDir, { recursive: true });
    this.writeAtomic(join(packDir, 'skin.json'), STARTER_SKIN_PACK.manifest);
    this.writeAtomic(join(packDir, 'style.css'), STARTER_SKIN_PACK.style);
    this.writeAtomic(join(packDir, 'index.tsx'), STARTER_SKIN_PACK.entry);
    return this.trustPack(packId, true, true);
  }

  /**
   * Scaffolds a fresh `.css` skin or `.tsx` Skin Pack (or activates an existing one) so a Vibe Skin
   * agent can immediately edit it with live 150ms hot reload.
   */
  scaffoldVibeSkin(opts: {
    name?: string;
    kind: 'css' | 'pack';
    existingFile?: string;
  }): { file: string; kind: 'css' | 'pack'; label: string; targetPaths: string[]; dir: string; payload: ThemePayload; editing: boolean } {
    const dir = this.ensureThemesDir();
    if (opts.existingFile) {
      if (isSafeSkinPackId(opts.existingFile)) {
        const pack = this.inspectPack(opts.existingFile);
        if (!pack) throw new Error('Skin pack not found.');
        const payload = pack.entryPath ? this.trustPack(pack.id, true, true) : this.selectCustom(pack.id);
        const targetPaths = [join(pack.dir, 'skin.json'), pack.stylePath, pack.entryPath].filter((p): p is string => !!p);
        return { file: pack.id, kind: 'pack', label: pack.label, targetPaths, dir, payload, editing: true };
      }
      if (isSafeThemeFilename(opts.existingFile)) {
        const filePath = join(dir, opts.existingFile);
        if (!existsSync(filePath)) throw new Error('Custom CSS file not found.');
        const payload = this.selectCustom(opts.existingFile);
        const label = payload.customCss?.name ?? opts.existingFile;
        return { file: opts.existingFile, kind: 'css', label, targetPaths: [filePath], dir, payload, editing: true };
      }
      throw new Error('Invalid skin target.');
    }

    const displayName = opts.name?.trim().slice(0, 60) || 'Vibe Skin';
    const baseSlug = slugifySkinId(opts.name, 'vibe-skin');
    const uniqueSlug = (ext: '' | '.css'): string => {
      for (let i = 1; i <= 99; i++) {
        const candidate = i === 1 ? baseSlug : `${baseSlug}-${i}`;
        if (!existsSync(join(dir, `${candidate}${ext}`))) return candidate;
      }
      return `${baseSlug}-${Date.now().toString(36).slice(-4)}`;
    };

    if (opts.kind === 'pack') {
      const packId = uniqueSlug('');
      const packDir = join(dir, packId);
      mkdirSync(packDir, { recursive: true });
      const manifest = JSON.stringify(
        {
          name: displayName,
          description: 'Created with Vibe Skin Studio',
          scheme: 'light',
          vibrancy: 'none',
          style: 'style.css',
          entry: 'index.tsx',
        },
        null,
        2,
      ) + '\n';
      const style = STARTER_SKIN_PACK.style.replace(/@name:[^\n]*/, `@name: ${displayName}`);
      this.writeAtomic(join(packDir, 'skin.json'), manifest);
      this.writeAtomic(join(packDir, 'style.css'), style);
      this.writeAtomic(join(packDir, 'index.tsx'), STARTER_SKIN_PACK.entry);
      const payload = this.trustPack(packId, true, true);
      return {
        file: packId,
        kind: 'pack',
        label: displayName,
        targetPaths: [join(packDir, 'skin.json'), join(packDir, 'style.css'), join(packDir, 'index.tsx')],
        dir,
        payload,
        editing: false,
      };
    }

    const slug = uniqueSlug('.css');
    const file = `${slug}.css`;
    const css = STARTER_THEME_CSS.replace(/@name:[^\n]*/, `@name: ${displayName}`);
    const payload = this.importCustom(file, css);
    return {
      file,
      kind: 'css',
      label: displayName,
      targetPaths: [join(dir, file)],
      dir,
      payload,
      editing: false,
    };
  }

  setCustomEnabled(enabled: boolean): ThemePayload {
    const prev = this.appearance();
    if (!prev.customCss) return this.current();
    const next: AppearanceSettings = {
      ...prev,
      theme: enabled ? 'standard' : prev.theme,
      customCss: { ...prev.customCss, enabled, rev: prev.customCss.rev + 1 },
    };
    this.setAppearance(next);
    if (enabled || existsSync(this.dir)) this.ensureWatch();
    const payload = this.current();
    this.onPush?.(payload);
    return payload;
  }

  removeCustom(targetFile?: string): ThemePayload {
    const prev = this.appearance();
    const active = this.activeRef(prev);
    const file = targetFile && (isSafeThemeFilename(targetFile) || isSafeSkinPackId(targetFile)) ? targetFile : active.file;
    const isPack = isSafeSkinPackId(file);
    if (file === active.file) {
      this.lastGoodCss = '';
      this.lastGoodScript = '';
    }
    this.suppressUntil = Date.now() + 400;
    try {
      rmSync(join(this.dir, file), { force: true, recursive: isPack });
    } catch {
      /* ignore */
    }
    const trustedPacks = prev.trustedPacks?.filter((id) => id !== file);
    if (file === active.file) {
      this.setAppearance({ ...prev, customCss: null, trustedPacks });
    } else if (trustedPacks?.length !== prev.trustedPacks?.length) {
      this.setAppearance({ ...prev, trustedPacks });
    }
    const payload = this.current();
    this.onPush?.(payload);
    return payload;
  }

  /** Emergency escape hatch: restores Standard theme, left sidebar shell, and disables custom skin/pack. */
  reset(): ThemePayload {
    const prev = this.appearance();
    const next: AppearanceSettings = {
      ...prev,
      theme: 'standard',
      shell: 'sidebar',
      customCss: prev.customCss ? { ...prev.customCss, enabled: false, rev: prev.customCss.rev + 1 } : null,
    };
    this.setAppearance(next);
    const payload = this.current();
    this.onPush?.(payload);
    return payload;
  }

  private ensureWatch(): void {
    if (this.watcher) return;
    mkdirSync(this.dir, { recursive: true });
    try {
      this.watcher = watch(this.dir, { recursive: true }, (_event, filename) => {
        if (filename && String(filename).includes('.tmp-')) return;
        if (Date.now() < this.suppressUntil) return;
        if (this.debounce) clearTimeout(this.debounce);
        this.debounce = setTimeout(() => {
          this.debounce = undefined;
          this.handleExternalChange();
        }, WATCH_DEBOUNCE_MS);
      });
      this.watcher.on('error', () => this.stopWatch());
    } catch {
      /* fs.watch recursive unavailable on this filesystem */
    }
  }

  private handleExternalChange(): void {
    const prev = this.appearance();
    const availableFiles = this.listFiles();
    const filesKey = this.filesSignature(availableFiles);
    const filesChanged = filesKey !== this.lastFilesKey;
    this.lastFilesKey = filesKey;

    if (!prev.customCss?.enabled) {
      if (filesChanged) this.onPush?.(this.current());
      return;
    }

    const ref = this.activeRef(prev);
    if (ref.kind === 'pack') {
      const read = this.readValidatedPack(ref.file, this.isTrusted(prev, ref.file));
      if (read.ok) {
        const nextScript = read.script ?? '';
        if (read.css === this.lastGoodCss && nextScript === this.lastGoodScript && !filesChanged && read.label === prev.customCss.name) return;
        this.lastGoodCss = read.css;
        this.lastGoodScript = nextScript;
        const rev = prev.customCss.rev + 1;
        this.setAppearance({
          ...prev,
          shell: read.skin.shell,
          customCss: { ...prev.customCss, name: read.label, file: ref.file, kind: 'pack', rev },
        });
        this.onPush?.(this.current());
      } else {
        const fallbackSkin = this.lastGoodCss ? parseSkinConfig(this.lastGoodCss) : BUILTIN_SKIN_CONFIG[prev.theme];
        this.onPush?.({
          theme: prev.theme,
          layout: this.lastGoodCss ? parseThemeLayout(this.lastGoodCss) : BUILTIN_THEME_LAYOUT[prev.theme],
          shell: fallbackSkin.shell,
          skin: fallbackSkin,
          customCss: prev.customCss,
          packId: ref.file,
          css: this.lastGoodCss,
          ...(this.lastGoodScript ? { script: this.lastGoodScript } : {}),
          themesDir: this.dir,
          availableFiles,
          error: read.error,
        });
      }
      return;
    }

    const filePath = join(this.dir, ref.file);
    const read = this.readValidatedCss(ref.file);
    if (read.ok) {
      if (read.css === this.lastGoodCss && !filesChanged && read.label === prev.customCss.name) return;
      this.lastGoodCss = read.css;
      const rev = prev.customCss.rev + 1;
      const customCss = { ...prev.customCss, name: read.label, file: ref.file, kind: 'css' as const, rev };
      this.setAppearance({ ...prev, shell: read.skin.shell, customCss });
      this.onPush?.({
        theme: prev.theme,
        layout: read.layout,
        shell: read.skin.shell,
        skin: read.skin,
        customCss,
        css: read.css,
        filePath,
        themesDir: this.dir,
        availableFiles,
      });
    } else {
      const fallbackSkin = this.lastGoodCss ? parseSkinConfig(this.lastGoodCss) : BUILTIN_SKIN_CONFIG[prev.theme];
      this.onPush?.({
        theme: prev.theme,
        layout: this.lastGoodCss ? parseThemeLayout(this.lastGoodCss) : BUILTIN_THEME_LAYOUT[prev.theme],
        shell: fallbackSkin.shell,
        skin: fallbackSkin,
        customCss: prev.customCss,
        css: this.lastGoodCss,
        ...(existsSync(filePath) ? { filePath } : {}),
        themesDir: this.dir,
        availableFiles,
        error: read.error,
      });
    }
  }

  private stopWatch(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = undefined;
    this.watcher?.close();
    this.watcher = undefined;
  }

  close(): void {
    this.stopWatch();
  }
}
