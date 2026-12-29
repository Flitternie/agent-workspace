// Vibe Skin Studio: scaffolds & briefs a coding agent to craft or iterate on live hot-reloaded skins.
import { isSafeSkinPackId } from '../shared/themes';

export interface VibeSkinBriefOptions {
  kind: 'css' | 'pack';
  label: string;
  file: string;
  targetPaths: string[];
  themesDir: string;
  userPrompt: string;
  editing: boolean;
  hasImages?: boolean;
  language?: 'en' | 'zh';
}

/** Converts a user-supplied skin title into a safe lowercase filename/pack slug. */
export function slugifySkinId(raw?: string, fallback = 'vibe-skin'): string {
  const cleaned = (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48);
  const candidate = cleaned && /^[a-z0-9]/.test(cleaned) ? cleaned : fallback;
  return isSafeSkinPackId(candidate) ? candidate : fallback;
}

const CSS_TOKENS_CHEATSHEET = `
### Supported CSS Header Directives (top comment block in .css)
/*
 * @name: Display Name
 * @scheme: light | dark
 * @shell: sidebar | rail | tabs | right
 * @controls: header | composer | statusbar
 * @statusbar: none | bottom | composer-meta
 * @empty: default | centered
 * @collapsible: true | false
 * @hover-reveal: true | false
 * @side-panel: docked | floating
 * @vibrancy: none | sidebar
 */

### Public Design Tokens (:root overrides)
- Palette & surfaces: --bg, --sidebar, --panel, --panel-2, --hover, --selected, --border, --border-strong, --text, --text-2, --text-3, --accent, --accent-soft, --ink, --ink-fg, --code-bg
- Window stage frame: --shell-bg, --stage-bg, --stage-inset, --stage-radius, --stage-border, --stage-shadow
- Status (keep semantic contrast): --needs, --needs-dot, --needs-bg, --needs-border, --risk, --risk-bg, --risk-border, --ok, --run, --live
- Typography & radii: --font, --mono, --radius-sm, --radius-md, --radius-lg, --shadow-1, --shadow-2
- Menus & dropdowns: --menu-bg, --menu-border, --menu-radius, --menu-shadow, --menu-padding, --menu-item-radius, --menu-item-padding, --menu-item-hover, --menu-item-selected
- Sidebar: --sidebar-px, --sidebar-font-size, --sidebar-border, --sidebar-nav-h, --sidebar-active-bg, --sidebar-active-shadow, --sidebar-row-padding, --sidebar-team-color
- Header: --header-h, --header-bg, --header-border, --header-title-size, --header-title-weight
- Chat & messages: --chat-w, --chat-padding, --msg-gap, --msg-font-size, --msg-line-height, --msg-user-bg, --msg-user-border, --msg-user-radius, --msg-user-padding, --msg-assistant-indent, --msg-assistant-dot
- Composer: --composer-bg, --composer-border, --composer-focus-border, --composer-focus-ring, --composer-radius, --composer-shadow, --composer-padding
- Settings & modals: --settings-bg, --settings-card-bg, --settings-card-border, --settings-card-radius, --modal-bg, --modal-radius
- Switches & checkboxes: --switch-track, --switch-track-on, --switch-thumb, --switch-thumb-on, --switch-radius, --checkbox-bg, --checkbox-border, --checkbox-bg-on, --checkbox-check
- Floating status window ([data-skin="floating" | "floating-head" | "floating-row" | "floating-prefs"]): --floating-bg, --floating-mac-bg, --floating-border, --floating-radius, --floating-pill-radius, --floating-head-bg, --floating-head-border, --floating-prefs-bg, --floating-row-radius, --floating-row-hover, --floating-row-padding, --floating-title-size, --floating-title-weight, --floating-title-color, --floating-sub-size, --floating-sub-color, --floating-dot-size, --floating-slider-track, --floating-slider-fill, --floating-slider-thumb; optional slots: --slot-floating-subtitle: none, --slot-floating-time: none
`.trim();

const PACK_SDK_CHEATSHEET = `
### Programmable Skin Pack SDK (skin.json + style.css + index.tsx)
- skin.json fields: { "name", "description", "scheme": "light"|"dark", "vibrancy": "none"|"sidebar", "style": "style.css", "entry": "index.tsx" }
- index.tsx STRICT import whitelist: ONLY 'react' and '@amw/skin' are allowed (no third-party packages, no fetch/eval/window.amw).
- '@amw/skin' exports: Alias, Icon, ModelPicker, StatusDot, STATUS_LABEL, UsageChips, displayName, isMainAgent, researchColor, t, call.
- Default export a SkinModule object:
  {
    scheme?: 'light' | 'dark',
    vibrancy?: 'none' | 'sidebar',
    options?: { hideHeaderControls?, centeredEmpty?, floatingSidePanel?, collapsibleSidebar?, bottomStatusBar?, shellClass? },
    Shell?: ComponentType<SkinShellProps>, // props: { state, actions, blocks: { Sidebar, SidebarResizer, MainStage, StatusBarPortalLeft, StatusBarPortalRight } }
    slots?: { Nav?, TopBar?, StatusBar?, ComposerControls?, ComposerFooter?, EmptyStage?, Floating? }
  }
- Always keep sidebars resizable via blocks.SidebarResizer and never hide [data-amw-protected] controls.
`.trim();

/** Builds the initial instruction for the Vibe Skin Studio coding agent. */
export function buildVibeSkinPrompt(opts: VibeSkinBriefOptions): string {
  const zh = opts.language === 'zh';
  const filesList = opts.targetPaths.map((p) => `- ${p}`).join('\n');
  const modeNote = opts.editing
    ? zh
      ? `正在迭代修改已有皮肤「${opts.label}」（请先读取上述现有文件再修改）。`
      : `Iterating on existing skin "${opts.label}" (read the current file(s) first before editing).`
    : zh
      ? `正在全新创作皮肤「${opts.label}」，骨架文件已创建并激活。`
      : `Creating a brand-new skin "${opts.label}"; starter file(s) are already created and active.`;

  const imageNote = opts.hasImages
    ? zh
      ? '\n- 用户附带了参考图片，请仔细提取其中的色彩层级、材质氛围、圆角与排版节奏。'
      : '\n- The user attached reference image(s): extract their palette hierarchy, surface mood, radii, and typography rhythm.'
    : '';

  if (zh) {
    return [
      `你是 Agent Workspace 的皮肤设计师。${modeNote}`,
      `该皮肤已经开启实时热重载——你每次保存目标文件后，当前正在运行的应用界面会在 ~150ms 内实时更新，方便用户边看效果边和你继续微调。`,
      '',
      '### 目标文件（请直接编辑这些文件，不要在其他位置新建）',
      filesList,
      '',
      '### 用户的 Vibe 需求',
      opts.userPrompt.trim(),
      '',
      CSS_TOKENS_CHEATSHEET,
      ...(opts.kind === 'pack' ? ['', PACK_SDK_CHEATSHEET] : []),
      '',
      '### 约束与交付要求',
      '- 禁止使用 `@import` 或外部网络 `url(https://...)`，仅使用本地系统字体和纯 CSS / 内联 SVG。',
      '- 确保深浅色模式下文字、边框、菜单、按钮、开关（尤其浅色 `--accent` 时要设置高对比 `--switch-thumb-on`）都清晰可读。',
      '- 保留所有侧边栏可拖拽调宽能力，不要遮挡或隐藏 `[data-amw-protected]` 元素。',
      '- 先读取现有骨架文件，立刻写出完整、质感在线的第一版并保存（让用户马上映入眼帘）；完成后用两三句话简洁说明你设计的配色/布局思路，并邀请用户提出下一轮微调方向。' + imageNote,
    ].join('\n');
  }

  return [
    `You are designing a live theme skin for Agent Workspace. ${modeNote}`,
    `Hot reload is already active: every time you save the target file(s), the live app updates within ~150ms so the user can inspect and iterate with you in real time.`,
    '',
    '### Target File(s) (edit these directly)',
    filesList,
    '',
    "### User's Vibe Request",
    opts.userPrompt.trim(),
    '',
    CSS_TOKENS_CHEATSHEET,
    ...(opts.kind === 'pack' ? ['', PACK_SDK_CHEATSHEET] : []),
    '',
    '### Rules & Delivery',
    '- No `@import` and no external `url(https://...)`; use system fonts and pure CSS / inline SVG only.',
    '- Ensure crisp WCAG contrast across text, borders, menus, buttons, switches (set a contrasting `--switch-thumb-on` when `--accent` is bright), and code blocks.',
    '- Keep sidebars resizable and never hide or obscure `[data-amw-protected]` controls.',
    '- Read the starter file(s) first, write a cohesive, polished first version right away so the user sees the app transform live, then briefly summarize your palette/layout choices and invite follow-up tweaks.' + imageNote,
  ].join('\n');
}
