// Light, dark, or as the phone is set: chosen in the drawer, kept on this phone.
export type ThemeChoice = 'system' | 'light' | 'dark';
const KEY = 'amw.phone.theme';

export function themeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

const dark = (c: ThemeChoice) => c === 'dark' || (c === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

/** Applies a choice to the page and to the status bar colour (the Home Screen app's top). */
export function applyTheme(choice = themeChoice()): void {
  const root = document.documentElement;
  if (choice === 'system') delete root.dataset.theme;
  else root.dataset.theme = choice;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])');
  if (!meta) {
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = dark(choice) ? '#111113' : '#f4f4f1';
}

export function setTheme(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    /* private mode: for this visit */
  }
  applyTheme(choice);
}

/** As the phone switches between light and dark (when following it). */
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());
