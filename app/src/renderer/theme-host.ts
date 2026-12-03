// Hot-pluggable theme & programmable Skin Module host:
// - Resolves active SkinModule (built-in Standard/Studio/Editorial, standalone .css, or compiled .tsx Skin Pack).
// - Applies theme/skin data attributes & scoped custom CSS reversibly.
// - Protects core invariants via SkinErrorBoundary crash recovery + post-mount `verifyProtectedShell()` auto-rollback.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_SKIN_CONFIG,
  BUILTIN_THEME_LAYOUT,
  DEFAULT_APPEARANCE,
  wrapUserThemeCss,
  type BuiltinThemeId,
  type SkinConfig,
  type ThemeLayoutId,
  type ThemePayload,
} from '../shared/themes';
import { call } from './api';
import { clearSkinPackScript, loadSkinPackViaProtocol, resolveActiveSkin, type ResolvedSkin, type SkinModule } from './skins';

const STYLE_ID = 'amw-user-theme';

export type EffectDisposer = () => void;

export interface StatusBarSlots {
  left: HTMLElement | null;
  right: HTMLElement | null;
}

export const StatusBarSlot = createContext<StatusBarSlots>({ left: null, right: null });

export function useStatusBarSlot(): StatusBarSlots {
  return useContext(StatusBarSlot);
}

/**
 * Pure reversible effect: applies the active built-in theme, skin attributes,
 * and optional scoped custom CSS. Calling the returned disposer cleanly strips custom CSS.
 */
export function applyThemeEffect(
  theme: BuiltinThemeId,
  rawCss: string,
  _settingsOpen = false,
  doc: Document = document,
  layout: ThemeLayoutId = BUILTIN_THEME_LAYOUT[theme],
  skin: SkinConfig = BUILTIN_SKIN_CONFIG[theme],
  floatingSidePanelOverride?: boolean,
  schemeOverride?: 'light' | 'dark',
): EffectDisposer {
  const root = doc.documentElement;
  if (theme === 'standard') delete root.dataset.theme;
  else root.dataset.theme = theme;

  const scheme = schemeOverride ?? skin.scheme;
  if (scheme === 'dark') root.dataset.scheme = 'dark';
  else delete root.dataset.scheme;

  if (layout === 'standard') delete root.dataset.layout;
  else root.dataset.layout = layout;

  if (skin.shell === 'sidebar') delete root.dataset.shell;
  else root.dataset.shell = skin.shell;

  const floatingSide = floatingSidePanelOverride ?? skin.sidePanel === 'floating';
  if (!floatingSide) delete root.dataset.sidePanel;
  else root.dataset.sidePanel = 'floating';

  if (skin.controls === 'header') delete root.dataset.controls;
  else root.dataset.controls = skin.controls;

  if (skin.statusbar === 'none') delete root.dataset.statusbar;
  else root.dataset.statusbar = skin.statusbar;

  const wrapped = wrapUserThemeCss(rawCss);
  let style = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!wrapped) {
    style?.remove();
    return () => {
      /* nothing mounted */
    };
  }
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    doc.head.append(style);
  }
  if (style.textContent !== wrapped) style.textContent = wrapped;
  style.media = 'all';
  return () => {
    const el = doc.getElementById(STYLE_ID);
    if (el) el.textContent = '';
  };
}

/**
 * Runtime invariant check: ensures required core harness elements stay visible and clickable
 * after a custom CSS or programmable Skin Pack is mounted.
 */
export function verifyProtectedShell(doc: Document = document, win: Window = window): string | null {
  const isVisible = (el: HTMLElement): boolean => {
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (parseFloat(cs.opacity || '1') < 0.05) return false;
    if (cs.pointerEvents === 'none') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const appEl = doc.querySelector<HTMLElement>('.app');
  if (appEl) {
    const rect = appEl.getBoundingClientRect();
    if (!isVisible(appEl) || rect.width < 100 || rect.height < 100) {
      return 'app-hidden';
    }
  }
  const collapsed = !!doc.querySelector('.app.sidebar-collapsed');
  if (!collapsed) {
    const settingsBtn = doc.querySelector<HTMLElement>('[data-testid="open-settings"]');
    if (settingsBtn && !isVisible(settingsBtn)) {
      return 'settings-hidden';
    }
  }
  const settingsPage = doc.querySelector<HTMLElement>('[data-testid="settings-page"]');
  if (settingsPage && !isVisible(settingsPage)) {
    return 'settings-hidden';
  }
  const escapeBar = doc.querySelector<HTMLElement>('[data-testid="appearance-escape"]');
  if (escapeBar && !isVisible(escapeBar)) {
    return 'settings-hidden';
  }
  return null;
}

const INITIAL_PAYLOAD: ThemePayload = {
  theme: DEFAULT_APPEARANCE.theme,
  layout: 'standard',
  shell: 'sidebar',
  skin: BUILTIN_SKIN_CONFIG.standard,
  customCss: null,
  css: '',
  availableFiles: [],
};

/**
 * Manages live theme & Skin Module state, IPC hot-reload subscription, reversible CSS effect,
 * and automatic self-healing rollback if custom CSS or a programmable Skin Pack crashes or hides core UI.
 */
export function useThemeHost(settingsOpen: boolean, mounted: boolean): {
  payload: ThemePayload;
  resolved: ResolvedSkin;
  skinKey: string;
  recoveryNotice: string | null;
  onSkinCrash: (reason: string) => void;
  dismissRecovery: () => void;
} {
  const [payload, setPayload] = useState<ThemePayload>(INITIAL_PAYLOAD);
  const [loadedPack, setLoadedPack] = useState<{ key: string; module: SkinModule } | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  const rollingBack = useRef(false);

  useEffect(() => {
    let live = true;
    let pushed = false;
    const off = window.amw.onTheme?.((next) => {
      pushed = true;
      setPayload(next);
      if (next.customCss?.enabled && !next.error) setRecoveryNotice(null);
    });
    void call('theme:get', {})
      .then((initial) => {
        if (live && !pushed) setPayload(initial);
      })
      .catch(() => {});
    return () => {
      live = false;
      off?.();
    };
  }, []);

  const customActive = !!payload.customCss?.enabled;
  const activeCss = customActive ? payload.css : '';
  const activeScript = customActive ? (payload.script ?? '') : '';
  const activePackId = customActive ? payload.packId : undefined;
  const activeBuiltin: BuiltinThemeId = customActive && (activeCss || activeScript) ? 'standard' : payload.theme;
  const activeLayout: ThemeLayoutId = payload.layout ?? BUILTIN_THEME_LAYOUT[activeBuiltin];
  const activeSkin: SkinConfig = payload.skin ?? BUILTIN_SKIN_CONFIG[activeBuiltin];
  const rev = payload.customCss?.rev ?? 0;
  const packLoadKey = activePackId && activeScript ? `${activePackId}:${rev}` : '';

  const activeLoadedModule = packLoadKey && loadedPack?.key === packLoadKey ? loadedPack.module : null;
  const resolved = useMemo(() => resolveActiveSkin(payload, activeLoadedModule), [payload, activeLoadedModule]);
  const skinKey = `${activeBuiltin}:${customActive ? (payload.customCss?.file ?? 'custom') : ''}:${rev}:${activeLoadedModule ? 'mod' : 'base'}`;

  const rollbackCustom = useCallback(
    (reason: string) => {
      if (rollingBack.current) return;
      rollingBack.current = true;
      clearSkinPackScript();
      setLoadedPack(null);
      applyThemeEffect(payload.theme, '', settingsOpen, document, BUILTIN_THEME_LAYOUT[payload.theme], BUILTIN_SKIN_CONFIG[payload.theme]);
      setRecoveryNotice(reason);
      void call('theme:setCustomEnabled', { enabled: false })
        .then((next) => setPayload(next))
        .catch(() => {})
        .finally(() => {
          rollingBack.current = false;
        });
    },
    [payload.theme, settingsOpen],
  );

  // Load trusted programmable Skin Pack via privileged `amw-skin://` protocol (zero `unsafe-eval`).
  useEffect(() => {
    if (!packLoadKey || !activePackId) {
      clearSkinPackScript();
      setLoadedPack(null);
      return;
    }
    let cancelled = false;
    void loadSkinPackViaProtocol(activePackId, rev).then((res) => {
      if (cancelled) return;
      if (res.ok) {
        setLoadedPack({ key: packLoadKey, module: res.module });
      } else {
        rollbackCustom(res.error);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [packLoadKey, activePackId, rev, rollbackCustom]);

  useLayoutEffect(() => {
    applyThemeEffect(
      activeBuiltin,
      activeCss,
      settingsOpen,
      document,
      activeLayout,
      activeSkin,
      resolved.module.options?.floatingSidePanel,
      resolved.module.scheme,
    );
  }, [activeBuiltin, activeCss, settingsOpen, activeLayout, activeSkin, resolved.module.options?.floatingSidePanel, resolved.module.scheme]);

  // Self-healing invariant check: verify core controls stay usable both in chat and in Settings.
  useEffect(() => {
    if (!mounted || (!activeCss && !activeScript) || rollingBack.current) return;
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      const problem = verifyProtectedShell();
      if (!problem) return;
      rollbackCustom(problem);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [mounted, settingsOpen, activeCss, activeScript, rev, rollbackCustom]);

  return {
    payload,
    resolved,
    skinKey,
    recoveryNotice,
    onSkinCrash: rollbackCustom,
    dismissRecovery: () => setRecoveryNotice(null),
  };
}
