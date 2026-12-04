/** Legacy shorthand layout names (still supported in `@layout:` headers as presets for atomic directives). */
export const THEME_LAYOUTS = ['standard', 'studio', 'editorial', 'workbench'] as const;
export type ThemeLayoutId = (typeof THEME_LAYOUTS)[number];

/** Outer window shell architectures declarable by any skin via `@shell:`. */
export const THEME_SHELLS = ['sidebar', 'rail', 'tabs', 'right'] as const;
export type ThemeShellId = (typeof THEME_SHELLS)[number];

export type SkinControlsPlacement = 'header' | 'composer' | 'statusbar';
export type SkinStatusbarMode = 'none' | 'bottom' | 'composer-meta';
export type SkinEmptyMode = 'default' | 'centered';
export type SkinSidePanelMode = 'docked' | 'floating';
export type SkinVibrancyMode = 'none' | 'sidebar';
export type SkinScheme = 'light' | 'dark';

/**
 * Composable, declarative skin capability descriptor shared by built-in themes and custom `.css` skins.
 * Any `.css` file can freely mix-and-match these atomic header directives without extra Settings toggles.
 */
export interface SkinConfig {
  /** Outer window shell (`sidebar` | `rail` collapsible slim rail | `tabs` workbench tabbar+explorer | `right`). */
  shell: ThemeShellId;
  /** Where Model & Permission controls mount (`header` | `composer` | `statusbar`). */
  controls: SkinControlsPlacement;
  /** Status bar placement (`none` | `bottom` full-width IDE bar | `composer-meta` subtle footer below composer). */
  statusbar: SkinStatusbarMode;
  /** Empty conversation stage rhythm (`default` | `centered` hero + elevated composer). */
  empty: SkinEmptyMode;
  /** Whether the sidebar/explorer can be collapsed cleanly. */
  collapsible: boolean;
  /** Whether hovering the left edge / collapsed rail reveals the full sidebar as a smooth overlay. */
  hoverReveal: boolean;
  /** Right side panel (Preview / Memory / Workmap / Research inspector) presentation (`docked` | `floating`). */
  sidePanel: SkinSidePanelMode;
  /** Native macOS Electron window vibrancy (`none` | `sidebar`). */
  vibrancy: SkinVibrancyMode;
  /** Preferred color scheme for native scrollbars and window background fallback (`light` | `dark`). */
  scheme: SkinScheme;
}

/** Built-in lightweight theme skins (3 desktop interface families × Light/Dark = 6 presets). */
export const BUILTIN_THEMES = [
  'standard',
  'standard-dark',
  'studio',
  'studio-dark',
  'editorial',
  'editorial-dark',
] as const;
export type BuiltinThemeId = (typeof BUILTIN_THEMES)[number];

export const BUILTIN_THEME_LAYOUT: Record<BuiltinThemeId, ThemeLayoutId> = {
  standard: 'standard',
  'standard-dark': 'standard',
  studio: 'studio',
  'studio-dark': 'studio',
  editorial: 'editorial',
  'editorial-dark': 'editorial',
};

const LAYOUT_BASE_SKIN: Record<ThemeLayoutId, SkinConfig> = {
  standard: {
    shell: 'sidebar',
    controls: 'header',
    statusbar: 'none',
    empty: 'default',
    collapsible: false,
    hoverReveal: false,
    sidePanel: 'docked',
    vibrancy: 'none',
    scheme: 'light',
  },
  studio: {
    shell: 'sidebar',
    controls: 'composer',
    statusbar: 'composer-meta',
    empty: 'centered',
    collapsible: true,
    hoverReveal: true,
    sidePanel: 'docked',
    vibrancy: 'sidebar',
    scheme: 'light',
  },
  editorial: {
    shell: 'rail',
    controls: 'composer',
    statusbar: 'composer-meta',
    empty: 'centered',
    collapsible: true,
    hoverReveal: true,
    sidePanel: 'floating',
    vibrancy: 'none',
    scheme: 'light',
  },
  workbench: {
    shell: 'tabs',
    controls: 'statusbar',
    statusbar: 'bottom',
    empty: 'default',
    collapsible: true,
    hoverReveal: false,
    sidePanel: 'docked',
    vibrancy: 'none',
    scheme: 'dark',
  },
};

export const BUILTIN_SKIN_CONFIG: Record<BuiltinThemeId, SkinConfig> = {
  standard: { ...LAYOUT_BASE_SKIN.standard, scheme: 'light' },
  'standard-dark': { ...LAYOUT_BASE_SKIN.standard, scheme: 'dark' },
  studio: { ...LAYOUT_BASE_SKIN.studio, scheme: 'light' },
  'studio-dark': { ...LAYOUT_BASE_SKIN.studio, scheme: 'dark' },
  editorial: { ...LAYOUT_BASE_SKIN.editorial, scheme: 'light' },
  'editorial-dark': { ...LAYOUT_BASE_SKIN.editorial, scheme: 'dark' },
};

/** Each built-in skin owns its cohesive outer window shell (custom `.css` skins use `@shell:`). */
export const BUILTIN_THEME_SHELL: Record<BuiltinThemeId, ThemeShellId> = {
  standard: BUILTIN_SKIN_CONFIG.standard.shell,
  'standard-dark': BUILTIN_SKIN_CONFIG['standard-dark'].shell,
  studio: BUILTIN_SKIN_CONFIG.studio.shell,
  'studio-dark': BUILTIN_SKIN_CONFIG['studio-dark'].shell,
  editorial: BUILTIN_SKIN_CONFIG.editorial.shell,
  'editorial-dark': BUILTIN_SKIN_CONFIG['editorial-dark'].shell,
};

/** Maximum size for an imported or live-reloaded custom CSS skin file (128 KB). */
export const MAX_THEME_BYTES = 128 * 1024;
/** Maximum size for a programmable Skin Pack entry script (`.tsx`/`.jsx`/`.mjs`/`.js`, 256 KB). */
export const MAX_SKIN_SCRIPT_BYTES = 256 * 1024;

export interface SkinPackManifest {
  name: string;
  description?: string;
  author?: string;
  scheme?: SkinScheme;
  vibrancy?: SkinVibrancyMode;
  /** Optional relative CSS filename inside pack folder (defaults to `style.css`). */
  style?: string;
  /** Optional relative script filename inside pack folder (`index.tsx` | `index.jsx` | `index.mjs` | `index.js`). */
  entry?: string;
}

/** Miniature card preview palette shared by built-in themes and discovered custom skins/packs. */
export interface ThemeSwatch {
  sidebar: string;
  bg: string;
  bubble: string;
  composer: string;
  accent: string;
  line: string;
  shell?: ThemeShellId;
  inset?: boolean;
  floatingSide?: boolean;
  statusbar?: boolean;
  sharp?: boolean;
  dark?: boolean;
}

export interface CustomThemeFile {
  /** Safe basename inside `<dataDir>/themes/`: `nord.css` (kind='css') or `my-skin` (kind='pack'). */
  file: string;
  /** `'css'` for single `.css` skins; `'pack'` for `<dir>/skin.json` programmable Skin Packs. */
  kind: 'css' | 'pack';
  /** Display name parsed from `skin.json`, `/* @name: ... *\/` header, or filename stem. */
  label: string;
  /** Optional short description from `skin.json`. */
  description?: string;
  /** Desktop layout shorthand parsed from optional `/* @layout: ... *\/`. */
  layout: ThemeLayoutId;
  /** Full composable skin capability config parsed from manifest / header directives. */
  skin: SkinConfig;
  /** Primary editable file path on disk (CSS file for css skins; entry script or style.css for packs). */
  filePath: string;
  /** Explicit paths for Skin Packs so the UI can open either `style.css` or `index.tsx` directly. */
  stylePath?: string;
  entryPath?: string;
  /** True when this Skin Pack includes executable UI script (`index.tsx`/`.jsx`/`.mjs`/`.js`). */
  hasScript?: boolean;
  /** True when the user has explicitly trusted this Skin Pack's UI script. */
  trusted?: boolean;
  /** Auto-extracted preview swatch for rendering inside the unified theme gallery. */
  swatch: ThemeSwatch;
}

export interface CustomThemeMeta {
  name: string;
  /** Basename inside `<dataDir>/themes/` (`custom.css` or pack folder id). */
  file?: string;
  /** `'css'` for standalone CSS files; `'pack'` for directory Skin Packs. */
  kind?: 'css' | 'pack';
  enabled: boolean;
  rev: number;
}

export interface AppearanceSettings {
  theme: BuiltinThemeId;
  /** Outer window shell geometry (defaults to `'sidebar'`). */
  shell?: ThemeShellId;
  customCss?: CustomThemeMeta | null;
  /** Directory IDs of programmable Skin Packs whose UI scripts the user explicitly trusted. */
  trustedPacks?: string[];
}

export interface ThemePayload {
  theme: BuiltinThemeId;
  /** Active desktop layout shorthand (from active custom `@layout:` or built-in theme). */
  layout: ThemeLayoutId;
  /** Active outer window shell (`sidebar` | `rail` | `tabs` | `right`). */
  shell: ThemeShellId;
  /** Resolved composable skin capability config driving both renderer and native window chrome. */
  skin: SkinConfig;
  customCss: CustomThemeMeta | null;
  /** Raw custom CSS content (only sent over dedicated theme IPC, never inside WorkspaceSnapshot). */
  css: string;
  /** Compiled CJS factory body for an active, trusted programmable Skin Pack (`index.tsx`/`.mjs`). */
  script?: string;
  /** Active Skin Pack directory ID when `customCss.kind === 'pack'`. */
  packId?: string;
  /** True when the selected Skin Pack contains a script that has not been trusted by the user yet. */
  scriptUntrusted?: boolean;
  /** On-disk path of the active custom CSS file when present (for direct editing with hot-reload). */
  filePath?: string;
  /** On-disk path of the active Skin Pack script (`index.tsx`/`.mjs`) when present. */
  scriptPath?: string;
  /** On-disk themes directory (`<dataDir>/themes`) where users/agents can drop `.css` files or Skin Packs. */
  themesDir?: string;
  /** All valid `.css` skins and programmable Skin Packs discovered in `<dataDir>/themes/`. */
  availableFiles: CustomThemeFile[];
  /** Non-fatal error when a live-reloaded file or script on disk failed validation/compilation. */
  error?: string;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = { theme: 'standard', shell: 'sidebar', customCss: null };

const BUILTIN_SET = new Set<string>(BUILTIN_THEMES);
const LAYOUT_SET = new Set<string>(THEME_LAYOUTS);
const SHELL_SET = new Set<string>(THEME_SHELLS);
const CONTROLS_SET = new Set<string>(['header', 'composer', 'statusbar']);
const STATUSBAR_SET = new Set<string>(['none', 'bottom', 'composer-meta']);
const EMPTY_SET = new Set<string>(['default', 'centered']);
const SIDE_PANEL_SET = new Set<string>(['docked', 'floating']);
const VIBRANCY_SET = new Set<string>(['none', 'sidebar']);
const SCHEME_SET = new Set<string>(['light', 'dark']);

const LEGACY_THEME_MAP: Record<string, BuiltinThemeId> = {
  chatgpt: 'studio',
  codex: 'studio',
  'codex-dark': 'studio-dark',
  claude: 'editorial',
  'claude-dark': 'editorial-dark',
  minimal: 'editorial',
  'minimal-dark': 'editorial-dark',
  warm: 'editorial',
  'warm-dark': 'editorial-dark',
  opencode: 'standard-dark',
  'opencode-light': 'standard',
  workbench: 'standard-dark',
  'workbench-light': 'standard',
};
const LEGACY_LAYOUT_MAP: Record<string, ThemeLayoutId> = {
  codex: 'studio',
  claude: 'editorial',
};

export function normalizeAppearance(raw?: Partial<AppearanceSettings> | null): AppearanceSettings {
  const rawTheme = raw?.theme as string | undefined;
  const migrated = rawTheme ? (LEGACY_THEME_MAP[rawTheme] ?? rawTheme) : undefined;
  const theme: BuiltinThemeId = migrated && BUILTIN_SET.has(migrated) ? (migrated as BuiltinThemeId) : 'standard';
  const shell: ThemeShellId = raw?.shell && SHELL_SET.has(raw.shell) ? raw.shell : 'sidebar';
  const rawFile = typeof raw?.customCss?.file === 'string' ? raw.customCss.file : undefined;
  const validKind: 'css' | 'pack' | undefined =
    raw?.customCss?.kind === 'pack' || (rawFile && isSafeSkinPackId(rawFile))
      ? 'pack'
      : rawFile && isSafeThemeFilename(rawFile)
        ? 'css'
        : undefined;
  const validFile =
    rawFile && (validKind === 'pack' ? isSafeSkinPackId(rawFile) : isSafeThemeFilename(rawFile)) ? rawFile : undefined;
  const customCss =
    raw?.customCss && typeof raw.customCss.name === 'string' && raw.customCss.name.trim()
      ? {
          name: raw.customCss.name.trim().slice(0, 200),
          ...(validFile ? { file: validFile } : {}),
          ...(validKind === 'pack' ? { kind: 'pack' as const } : {}),
          enabled: !!raw.customCss.enabled,
          rev: Number.isInteger(raw.customCss.rev) && raw.customCss.rev >= 0 ? raw.customCss.rev : 1,
        }
      : null;
  const trustedPacks = Array.isArray(raw?.trustedPacks)
    ? [...new Set(raw.trustedPacks.filter((x): x is string => typeof x === 'string' && isSafeSkinPackId(x)))]
    : undefined;
  return {
    theme,
    shell,
    customCss,
    ...(trustedPacks?.length ? { trustedPacks } : {}),
  };
}

/** Strict basename check for theme files inside `<dataDir>/themes/` (prevents path traversal). */
export function isSafeThemeFilename(name: string): boolean {
  return (
    name.length > 4 &&
    name.length <= 200 &&
    /\.css$/i.test(name) &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('..') &&
    !name.startsWith('.') &&
    !name.includes('\0')
  );
}

/** Strict directory ID check for programmable Skin Packs inside `<dataDir>/themes/<packId>/`. */
export function isSafeSkinPackId(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= 120 &&
    !/\.css$/i.test(name) &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('..') &&
    !name.startsWith('.') &&
    !name.includes('\0') &&
    /^[A-Za-z0-9._\u4e00-\u9fff-]+$/.test(name)
  );
}

/** Strict relative filename check for `style` / `entry` inside a Skin Pack directory. */
export function isSafePackAsset(name: string, extRe: RegExp): boolean {
  return (
    name.length >= 3 &&
    name.length <= 120 &&
    extRe.test(name) &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('..') &&
    !name.startsWith('.') &&
    !name.includes('\0')
  );
}

/** Converts an imported file name into a safe `.css` basename inside `<dataDir>/themes/`. */
export function sanitizeThemeFilename(name: string): string {
  const base = name
    .replace(/^.*[/\\]/, '')
    .replace(/\.css$/i, '')
    .replace(/[^A-Za-z0-9._\u4e00-\u9fff-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120);
  return `${base || 'custom'}.css`;
}

function parseDirective(css: string | undefined, key: string): string | undefined {
  if (!css) return undefined;
  const head = css.slice(0, 1024);
  const match = head.match(new RegExp(`@${key}\\s*:\\s*([^\\r\\n*]{1,80})`, 'i'));
  return match?.[1]?.trim();
}

/** Parses a single lowercase keyword token after `@key:` (ignoring trailing inline help notes). */
function parseTokenDirective(css: string | undefined, key: string): string | undefined {
  const raw = parseDirective(css, key);
  if (!raw) return undefined;
  return raw.match(/^([a-z0-9-]{1,32})/i)?.[1]?.toLowerCase();
}

/** Parses optional `/* @name: My Skin *\/` from the top of a `.css` file, falling back to filename stem. */
export function parseThemeDisplayName(file: string, css?: string): string {
  const name = parseDirective(css, 'name');
  if (name) return name;
  return file.replace(/\.css$/i, '');
}

/** Parses optional `/* @layout: studio | editorial | workbench | standard *\/` from the top of a `.css` file. */
export function parseThemeLayout(css?: string): ThemeLayoutId {
  const raw = parseTokenDirective(css, 'layout');
  const candidate = raw ? (LEGACY_LAYOUT_MAP[raw] ?? raw) : undefined;
  if (candidate && LAYOUT_SET.has(candidate)) return candidate as ThemeLayoutId;
  return 'standard';
}

/** Parses optional `/* @shell: sidebar | rail | tabs | right *\/` from the top of a `.css` file. */
export function parseThemeShell(css?: string): ThemeShellId | undefined {
  const candidate = parseTokenDirective(css, 'shell');
  if (candidate && SHELL_SET.has(candidate)) return candidate as ThemeShellId;
  return undefined;
}

/** Strips CSS block comments so safety checks cannot be bypassed or fooled by comments. */
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

const SAFE_COLOR = /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.,\s/%]+\)|hsla?\(\s*[\d.,\s/%deg]+\))$/;

function extractCssVar(activeCss: string, name: string): string | undefined {
  const m = activeCss.match(new RegExp(`--${name}\\s*:\\s*([^;\\r\\n}]+)`));
  const val = m?.[1]?.trim();
  return val && SAFE_COLOR.test(val) ? val : undefined;
}

function isDarkHex(color?: string): boolean {
  if (!color || !color.startsWith('#')) return false;
  const hex = color.slice(1);
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.slice(0, 6);
  if (full.length !== 6) return false;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 110;
}

/**
 * Resolves a complete `SkinConfig` for any custom `.css` file.
 * Starts from the optional `@layout:` shorthand defaults, then layers every explicit atomic
 * header directive (`@shell`, `@controls`, `@statusbar`, `@empty`, `@collapsible`, `@side-panel`,
 * `@vibrancy`, `@scheme`) and infers dark `scheme` from CSS declarations when unspecified.
 */
export function parseSkinConfig(css?: string): SkinConfig {
  const layout = parseThemeLayout(css);
  const base: SkinConfig = { ...LAYOUT_BASE_SKIN[layout] };
  if (!css) return base;

  const shell = parseThemeShell(css);
  if (shell) {
    base.shell = shell;
    if (shell === 'rail' || shell === 'tabs' || shell === 'right') base.collapsible = true;
  }

  const controls = parseTokenDirective(css, 'controls');
  if (controls && CONTROLS_SET.has(controls)) base.controls = controls as SkinControlsPlacement;

  const statusbar = parseTokenDirective(css, 'statusbar');
  if (statusbar && STATUSBAR_SET.has(statusbar)) base.statusbar = statusbar as SkinStatusbarMode;

  const empty = parseTokenDirective(css, 'empty');
  if (empty && EMPTY_SET.has(empty)) base.empty = empty as SkinEmptyMode;

  const collapsible = parseTokenDirective(css, 'collapsible');
  if (collapsible === 'true' || collapsible === 'yes' || collapsible === '1') base.collapsible = true;
  else if (collapsible === 'false' || collapsible === 'no' || collapsible === '0') base.collapsible = false;

  const hoverReveal = parseTokenDirective(css, 'hover-reveal');
  if (hoverReveal === 'true' || hoverReveal === 'yes' || hoverReveal === '1') base.hoverReveal = true;
  else if (hoverReveal === 'false' || hoverReveal === 'no' || hoverReveal === '0') base.hoverReveal = false;

  const sidePanel = parseTokenDirective(css, 'side-panel');
  if (sidePanel && SIDE_PANEL_SET.has(sidePanel)) base.sidePanel = sidePanel as SkinSidePanelMode;

  const vibrancy = parseTokenDirective(css, 'vibrancy');
  if (vibrancy && VIBRANCY_SET.has(vibrancy)) base.vibrancy = vibrancy as SkinVibrancyMode;

  const active = stripCssComments(css);
  const scheme = parseTokenDirective(css, 'scheme');
  if (scheme && SCHEME_SET.has(scheme)) {
    base.scheme = scheme as SkinScheme;
  } else {
    const bg = extractCssVar(active, 'stage-bg') ?? extractCssVar(active, 'bg');
    base.scheme = /color-scheme\s*:\s*dark/i.test(active) || isDarkHex(bg) ? 'dark' : 'light';
  }
  return base;
}

/** Extracts a safe miniature preview swatch from any lightweight `.css` skin file. */
export function parseThemeSwatch(css: string): ThemeSwatch {
  const active = stripCssComments(css);
  const skin = parseSkinConfig(css);
  const bg = extractCssVar(active, 'stage-bg') ?? extractCssVar(active, 'bg');
  const dark = skin.scheme === 'dark';
  const inset = /--stage-radius\s*:\s*[1-9]/.test(active);
  const sharp = parseThemeLayout(css) === 'workbench';
  const shellBg = extractCssVar(active, 'shell-bg');
  const sidebar = extractCssVar(active, 'sidebar') ?? shellBg ?? (dark ? '#121418' : '#eceef2');
  const resolvedBg = bg ?? (dark ? '#18181b' : '#ffffff');
  return {
    sidebar,
    bg: resolvedBg,
    bubble: extractCssVar(active, 'msg-user-bg') ?? (dark ? '#27272c' : '#eef1f6'),
    composer: extractCssVar(active, 'composer-bg') ?? (dark ? '#202024' : '#ffffff'),
    accent: extractCssVar(active, 'accent') ?? extractCssVar(active, 'ink') ?? (dark ? '#60a5fa' : '#2563eb'),
    line: extractCssVar(active, 'border') ?? (dark ? '#323642' : '#d4d8e0'),
    shell: skin.shell,
    inset,
    floatingSide: skin.sidePanel === 'floating',
    statusbar: skin.statusbar === 'bottom',
    sharp,
    dark,
  };
}

/**
 * Validates a user-supplied CSS skin file before saving or hot-reloading.
 * Returns a clean English error key (translated at call site) or throws with it.
 */
export function validateThemeCss(name: string, css: string): { name: string; css: string } {
  const cleanName = name.replace(/[/\\]/g, '').trim();
  if (!cleanName || cleanName.length > 200 || !/\.css$/i.test(cleanName)) {
    throw new Error('Choose a .css style file.');
  }
  if (!css.trim()) {
    throw new Error('The CSS file is empty.');
  }
  if (css.includes('\0') || new TextEncoder().encode(css).length > MAX_THEME_BYTES) {
    throw new Error('Choose a CSS text file smaller than 128 KB.');
  }
  const active = stripCssComments(css);
  if (/@import\b/i.test(active)) {
    throw new Error('@import is not allowed in custom themes.');
  }
  if (/url\(\s*['"]?\s*(?:amw-preview|amw-image|amw-skin|file|javascript):/i.test(active)) {
    throw new Error('Internal or local URLs are not allowed in custom themes.');
  }
  return { name: cleanName, css };
}

/**
 * Rewrites `:root` pseudo-class selectors (outside comments and strings) to `:scope` so they
 * match the root element inside `@scope (:root) to ([data-amw-protected])`.
 */
function rewriteRootToScope(css: string): string {
  return css.replace(
    /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|:root\b/g,
    (m) => (m === ':root' ? ':scope' : m),
  );
}

/**
 * Wraps user CSS inside the `user-custom` cascade layer and a donut `@scope` rooted at `:root`
 * that stops at `[data-amw-protected]` boundaries (escape bar, approval prompts, recovery banner).
 * All visual regions (`sidebar`, `header`, `chat`, `composer`, `settings`, `side-panel`, `workmap`)
 * stay open to customization.
 */
export function wrapUserThemeCss(css: string): string {
  if (!css.trim()) return '';
  return `@layer user-custom {\n  @scope (:root) to ([data-amw-protected]) {\n${rewriteRootToScope(css)}\n  }\n}`;
}

/** Starter stylesheet documenting composable skin directives, tokens, and optional chrome slots. */
export const STARTER_THEME_CSS = `/* @name: My Custom Skin
 * @shell: sidebar          (sidebar | rail | tabs | right)
 * @controls: composer      (header | composer | statusbar)
 * @statusbar: composer-meta (none | bottom | composer-meta)
 * @empty: centered         (default | centered)
 * @collapsible: true       (true | false)
 * @hover-reveal: true      (true | false — edge hover overlay when collapsed)
 * @side-panel: docked      (docked | floating)
 * @vibrancy: sidebar       (none | sidebar — macOS frosted sidebar frame)
 * @scheme: light           (light | dark)
 *
 * Agent Workspace — Composable Custom Skin (auto hot-reloads on save)
 * Drop any .css file into this themes/ folder to hot-load it without restarting.
 * Public regions: [data-skin="sidebar" | "header" | "chat" | "composer" | "settings" | "side-panel" | "workmap"]
 * Safety invariants (Settings entry reachability, reset escape bar, approval prompts) stay protected.
 */
:root {
  /* 0. Optional inset macOS outer shell & floating rounded stage frame */
  --shell-bg: rgba(243, 243, 244, 0.78);
  --stage-bg: #ffffff;
  --stage-inset: 8px 8px 8px 0;
  --stage-radius: 12px;
  --stage-border: 1px solid rgba(0, 0, 0, 0.08);
  --stage-overflow: hidden;

  /* 1. Palette & typography */
  --bg: #ffffff;
  --sidebar: transparent;
  --sidebar-border: transparent;
  --panel: #ffffff;
  --panel-2: #f6f6f7;
  --hover: rgba(0, 0, 0, 0.045);
  --selected: rgba(0, 0, 0, 0.075);
  --border: rgba(0, 0, 0, 0.08);
  --border-strong: rgba(0, 0, 0, 0.14);
  --text: #18181b;
  --text-2: #52525b;
  --text-3: #8a8a93;
  --accent: #2563eb;
  --accent-soft: rgba(37, 99, 235, 0.12);
  --code-bg: #f5f5f7;

  /* 2. Chat & composer */
  --chat-w: min(860px, 94cqw);
  --msg-gap: 20px;
  --msg-font-size: 14px;
  --msg-line-height: 1.7;
  --msg-user-bg: #f1f2f6;
  --msg-user-border: 0;
  --msg-user-radius: 18px;
  --msg-assistant-indent: 0px;
  --msg-assistant-dot: none;
  --composer-bg: #ffffff;
  --composer-radius: 20px;

  /* 3. Optional chrome visibility (set any line to none to hide that helper element) */
  --slot-sidebar-avatar: none;
  --slot-sidebar-tips: none;
  --slot-header-avatar: none;
  --slot-composer-target: none;
  --slot-composer-hints: none;
}
`;

/** Starter programmable Skin Pack (`skin.json` + `style.css` + `index.tsx`) demonstrating Shell & Slot overrides. */
export const STARTER_SKIN_PACK = {
  id: 'my-skin-pack',
  manifest: JSON.stringify(
    {
      name: 'My Skin Pack',
      description: 'Programmable TSX + CSS skin pack (top tabs + explorer + custom slots)',
      scheme: 'dark',
      vibrancy: 'none',
      style: 'style.css',
      entry: 'index.tsx',
    },
    null,
    2,
  ),
  style: `/* Scoped styles for My Skin Pack (hot-reloads automatically on save). */
:root {
  color-scheme: dark;
  --shell-bg: #0f1117;
  --stage-bg: #141720;
  --bg: #141720;
  --sidebar: #0f1117;
  --panel: #1a1e2a;
  --panel-2: #161a24;
  --hover: rgba(255, 255, 255, 0.06);
  --selected: rgba(125, 179, 255, 0.14);
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.18);
  --text: #eef1f7;
  --text-2: #a0a9bc;
  --text-3: #6c768a;
  --accent: #7db3ff;
  --accent-soft: rgba(125, 179, 255, 0.16);
  --ink: #7db3ff;
  --ink-fg: #0b101a;
  --code-bg: #0c0e14;
  --header-h: 44px;
  --header-bg: #141720;
  --header-border: rgba(255, 255, 255, 0.08);
  --composer-bg: #1a1e2a;
  --composer-radius: 14px;
  --settings-bg: #141720;
  --settings-nav-bg: #0f1117;
  --settings-card-bg: #1a1e2a;
  --settings-card-border: rgba(255, 255, 255, 0.09);
}

.pack-shell {
  display: grid;
  grid-template-columns: var(--sidebar-w, 240px) minmax(0, 1fr);
  grid-template-rows: 40px minmax(0, 1fr) 26px;
  height: 100vh;
  background: var(--shell-bg);
}
.pack-shell.collapsed {
  grid-template-columns: minmax(0, 1fr);
}
.pack-tabs {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px 0 80px;
  background: var(--sidebar);
  border-bottom: 1px solid var(--border);
  -webkit-app-region: drag;
}
.pack-tabs button {
  -webkit-app-region: no-drag;
}
.pack-tab-list {
  flex: 1;
  min-width: 0;
  display: flex;
  gap: 4px;
  overflow-x: auto;
}
.pack-tab {
  height: 28px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}
.pack-tab:hover {
  background: var(--hover);
  color: var(--text);
}
.pack-tab.active {
  background: var(--panel);
  border-color: var(--border);
  color: var(--text);
  box-shadow: inset 0 2px 0 var(--accent);
}
.pack-statusbar {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px;
  font-size: 11.5px;
  color: var(--text-2);
  background: var(--sidebar);
  border-top: 1px solid var(--border);
}
`,
  entry: `import React from 'react';
import { Icon, displayName } from '@amw/skin';

/**
 * Programmable Skin Pack entry (hot-reloads automatically on save).
 * Export a \`Shell\` to own the entire outer window layout, and/or \`slots\` to override
 * specific regions inside FocusView (FocusHeader, ComposerControls, ComposerFooter, EmptyStage).
 */
export default {
  options: {
    hideHeaderControls: true,
    collapsibleSidebar: true,
  },

  Shell({ state, actions, blocks }: any) {
    const { snapshot, focusId, researchOpen, settingsOpen, sidebarCollapsed, sidebarWidth, needYou, working } = state;
    const onOverview = !focusId && !researchOpen && !settingsOpen;
    const archivedProjects = new Set((snapshot.projects ?? []).filter((p: any) => p.archived).map((p: any) => p.projectId));
    const tasks = snapshot.tasks.filter((task: any) => (!task.setAside && !archivedProjects.has(task.projectId)) || task.taskId === focusId);

    return (
      <div
        className={\`app pack-shell\${sidebarCollapsed ? ' collapsed sidebar-collapsed' : ''}\`}
        style={{ ['--sidebar-w' as string]: \`\${sidebarWidth}px\` }}
      >
        <header className="pack-tabs drag">
          <button
            type="button"
            className="btn btn-icon"
            onClick={() => actions.setSidebarCollapsed((c: boolean) => !c)}
            title="Toggle explorer (⌘B)"
            data-testid="toggle-sidebar"
          >
            <Icon name="sidebar" size={14} />
          </button>
          <div className="pack-tab-list">
            <button
              type="button"
              className={\`pack-tab\${onOverview ? ' active' : ''}\`}
              onClick={actions.openOverview}
            >
              <Icon name="grid" size={12} /> Overview
            </button>
            {tasks.map((task: any) => (
              <button
                key={task.taskId}
                type="button"
                className={\`pack-tab\${focusId === task.taskId && !settingsOpen ? ' active' : ''}\`}
                onClick={() => actions.selectTask(task.taskId)}
              >
                <span className={\`status status-\${task.status}\`}><span className="dot" /></span>
                <span>{displayName(task)}</span>
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-icon" onClick={actions.newTask} title="New agent">
            <Icon name="plus" size={14} />
          </button>
          <button
            type="button"
            className={\`btn btn-icon sidebar-settings\${settingsOpen ? ' active' : ''}\`}
            onClick={() => actions.openSettings()}
            data-testid="open-settings"
            data-amw-protected=""
            title="Settings (⌘,)"
          >
            <Icon name="gear" size={14} />
          </button>
        </header>

        {!sidebarCollapsed ? (
          <>
            <blocks.SidebarResizer />
            <blocks.Sidebar hideHeader hideSettings />
          </>
        ) : null}

        <blocks.MainStage />

        <footer className="pack-statusbar">
          <span>{snapshot.tasks.length} agents{working ? \` · \${working} working\` : ''}{needYou ? \` · \${needYou} need you\` : ''}</span>
          <span>Custom TSX Skin Pack · Live Reload</span>
        </footer>
      </div>
    );
  },

  slots: {
    ComposerControls({ modelControl, permControl }: any) {
      return (
        <>
          {modelControl}
          {permControl}
        </>
      );
    },
  },
};
`,
};

