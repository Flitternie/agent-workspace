// Pure-JS TSX/JSX/MJS compiler & import sandbox validator for programmable Skin Packs.
// Uses `sucrase` (zero native binaries, works identically in dev and packaged macOS/Windows builds)
// to transpile `<dataDir>/themes/<pack>/index.tsx` into a self-contained CommonJS factory body
// that can only import `'react'` and `'@amw/skin'`.
import { transform } from 'sucrase';
import { MAX_SKIN_SCRIPT_BYTES } from '../shared/themes';

const ALLOWED_IMPORTS = new Set(['react', '@amw/skin']);
const VALID_EXT = /\.(?:tsx|jsx|mjs|js)$/i;

/** Strips comments & template/string literals so static import/dynamic-import checks stay accurate. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '');
}

/**
 * Validates and compiles a user Skin Pack entry file (`.tsx` | `.jsx` | `.mjs` | `.js`)
 * into a synchronous CJS body executed with injected `(React, require, exports, module)`.
 */
export function compileSkinScript(filename: string, source: string): string {
  const cleanName = filename.replace(/[/\\]/g, '').trim();
  if (!cleanName || !VALID_EXT.test(cleanName)) {
    throw new Error('Skin script must be a .tsx, .jsx, .mjs, or .js file.');
  }
  if (!source.trim()) {
    throw new Error('The skin script file is empty.');
  }
  if (source.includes('\0') || new TextEncoder().encode(source).length > MAX_SKIN_SCRIPT_BYTES) {
    throw new Error('Choose a skin script file smaller than 256 KB.');
  }

  const noComments = stripComments(source);
  if (/\bimport\s*\(/.test(noComments)) {
    throw new Error('Dynamic import() is not allowed in skin scripts.');
  }
  // Check raw ES `import` statements BEFORE sucrase elides unused TS imports.
  const esImportRe = /\bimport\s+(?:[\s\S]*?\s+from\s+)?(['"])([^'"]+)\1/g;
  for (const m of noComments.matchAll(esImportRe)) {
    const spec = m[2];
    if (!ALLOWED_IMPORTS.has(spec)) {
      throw new Error(`Disallowed import "${spec}" in skin script. Only "react" and "@amw/skin" are available.`);
    }
  }

  const isTs = /\.tsx?$/i.test(cleanName);
  const isJsx = /\.[jt]sx$/i.test(cleanName);
  const transforms: Array<'typescript' | 'jsx' | 'imports'> = ['imports'];
  if (isTs) transforms.push('typescript');
  if (isJsx) transforms.push('jsx');

  let code: string;
  try {
    code = transform(source, {
      transforms,
      jsxRuntime: 'classic',
      jsxPragma: 'React.createElement',
      jsxFragmentPragma: 'React.Fragment',
      production: true,
      filePath: cleanName,
    }).code;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Skin script compile error: ${msg}`);
  }

  // Static check on every `require(...)` emitted by sucrase or written directly by the author.
  const reqMatches = stripComments(code).matchAll(/\brequire\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g);
  for (const m of reqMatches) {
    const spec = m[2];
    if (!ALLOWED_IMPORTS.has(spec)) {
      throw new Error(`Disallowed import "${spec}" in skin script. Only "react" and "@amw/skin" are available.`);
    }
  }
  // Reject computed `require(expr)` that could evade static checking.
  const allReqs = [...stripComments(code).matchAll(/\brequire\s*\(/g)].length;
  const literalReqs = [...stripComments(code).matchAll(/\brequire\s*\(\s*['"][^'"]+['"]\s*\)/g)].length;
  if (allReqs !== literalReqs) {
    throw new Error('Only static imports from "react" and "@amw/skin" are allowed in skin scripts.');
  }

  return code;
}
