// Loads trusted, main-process-compiled Skin Pack scripts via Electron's privileged `amw-skin://`
// protocol (zero `eval`, zero `new Function`, strict CSP intact) and injects only `'react'` & `'@amw/skin'`.
import * as React from 'react';
import { AMW_SKIN_EXPORTS, type SkinModule } from './sdk';

export type LoadedSkinResult =
  | { ok: true; module: SkinModule }
  | { ok: false; error: string };

type SkinFactory = (
  react: typeof React,
  req: (specifier: string) => unknown,
  exportsObj: Record<string, unknown>,
  moduleObj: { exports: unknown },
) => void;

declare global {
  interface Window {
    __amwRegisterSkin?: (packId: string, rev: number, factory: SkinFactory) => void;
  }
}

const SCRIPT_TAG_ID = 'amw-skin-pack-script';

function instantiateFactory(factory: SkinFactory): LoadedSkinResult {
  try {
    const exportsObj: Record<string, unknown> = {};
    const moduleObj: { exports: unknown } = { exports: exportsObj };
    const reactShim = { __esModule: true, default: React, ...React };
    const sdkShim = { __esModule: true, default: AMW_SKIN_EXPORTS, ...AMW_SKIN_EXPORTS };
    const safeRequire = (specifier: string): unknown => {
      if (specifier === 'react') return reactShim;
      if (specifier === '@amw/skin') return sdkShim;
      throw new Error(`Disallowed import "${specifier}" in skin script. Only "react" and "@amw/skin" are available.`);
    };
    factory(React, safeRequire, exportsObj, moduleObj);
    const raw =
      (moduleObj.exports as { default?: unknown } | undefined)?.default ??
      (exportsObj.default as unknown) ??
      moduleObj.exports;
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: 'Skin script must export a default SkinModule object.' };
    }
    const mod = raw as SkinModule;
    if (mod.Shell !== undefined && typeof mod.Shell !== 'function') {
      return { ok: false, error: 'SkinModule.Shell must be a React component function.' };
    }
    return { ok: true, module: mod };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Removes any mounted Skin Pack `<script>` element cleanly. */
export function clearSkinPackScript(doc: Document = document): void {
  doc.getElementById(SCRIPT_TAG_ID)?.remove();
}

/**
 * Fetches and instantiates a trusted Skin Pack's compiled JS via `amw-skin://pack/<packId>/<rev>.js`.
 * Never uses `eval` or `new Function`, keeping strict Electron CSP (`script-src 'self' amw-skin:`).
 */
export function loadSkinPackViaProtocol(
  packId: string,
  rev: number,
  doc: Document = document,
): Promise<LoadedSkinResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: LoadedSkinResult) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    window.__amwRegisterSkin = (id, scriptRev, factory) => {
      if (id !== packId || scriptRev !== rev) return;
      finish(instantiateFactory(factory));
    };

    doc.getElementById(SCRIPT_TAG_ID)?.remove();
    const script = doc.createElement('script');
    script.id = SCRIPT_TAG_ID;
    script.src = `amw-skin://pack/${encodeURIComponent(packId)}/${rev}.js`;
    script.onload = () => {
      if (!settled) finish({ ok: false, error: 'Skin script did not register a module.' });
    };
    script.onerror = () => {
      finish({ ok: false, error: 'Failed to load skin script.' });
    };
    doc.head.append(script);
  });
}
