// Unified Skin Registry resolving built-in skins (`Standard`, `Studio`, `Editorial`),
// declarative `.css` skins, and hot-reloaded programmable `.tsx`/`.mjs` Skin Packs.
import type { BuiltinThemeId, ThemePayload } from '../../shared/themes';
import { skinFromCssConfig } from './css-shell';
import { editorialDarkSkin, editorialSkin } from './editorial';
import type { SkinModule } from './sdk';
import { createSlottedShell, standardDarkSkin, standardSkin, StandardShell } from './standard';
import { studioDarkSkin, studioSkin } from './studio';

export const BUILTIN_SKIN_MODULES: Record<BuiltinThemeId, SkinModule> = {
  standard: standardSkin,
  'standard-dark': standardDarkSkin,
  studio: studioSkin,
  'studio-dark': studioDarkSkin,
  editorial: editorialSkin,
  'editorial-dark': editorialDarkSkin,
};

export interface ResolvedSkin {
  module: SkinModule;
  Shell: NonNullable<SkinModule['Shell']>;
}

/**
 * Resolves the active `SkinModule` & `Shell` component for the current `ThemePayload`:
 * - Active trusted programmable Skin Pack (`loadedPackModule`) -> uses the protocol-loaded SkinModule.
 * - Active standalone `.css` skin (or CSS-only pack) -> builds `SkinModule` from `payload.skin` directives.
 * - Built-in skin -> returns the corresponding built-in `SkinModule` directly.
 */
export function resolveActiveSkin(payload: ThemePayload, loadedPackModule?: SkinModule | null): ResolvedSkin {
  const customActive = !!payload.customCss?.enabled;
  if (customActive && payload.script && loadedPackModule) {
    const mod: SkinModule = { ...loadedPackModule, scheme: loadedPackModule.scheme ?? payload.skin.scheme };
    const Shell =
      mod.Shell ??
      (mod.slots?.TopBar || mod.slots?.Nav || mod.slots?.StatusBar
        ? createSlottedShell(mod)
        : StandardShell);
    return { module: mod, Shell };
  }
  if (customActive && payload.css) {
    const mod = skinFromCssConfig(payload.skin);
    return { module: mod, Shell: mod.Shell ?? StandardShell };
  }
  const mod = BUILTIN_SKIN_MODULES[payload.theme] ?? standardSkin;
  return { module: mod, Shell: mod.Shell ?? StandardShell };
}

export { SkinErrorBoundary } from './SkinErrorBoundary';
export { ActiveSkinContext, useActiveSkin, type SkinModule, type SkinShellProps, type SkinFocusSlotProps, type SkinFloatingSlotProps } from './sdk';
export { StandardShell } from './standard';
export { clearSkinPackScript, loadSkinPackViaProtocol } from './loader';
