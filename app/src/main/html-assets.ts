import path from 'node:path';

// An HTML file previewed in its sandboxed frame loads nothing from disk or the network, so its own
// stylesheets, scripts and images (relative paths next to it) are put inside it: CSS and JS inline,
// images (and images a stylesheet names) as data URLs. Only files below the page's own folder, and
// within limits, as other previewers do (DeepSeek Harness: 4 MiB each, 32 MiB in all, 64 files).

export const ASSET_LIMITS = { each: 4_000_000, total: 32_000_000, count: 64 };

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf' };

/** A relative reference worth fetching: no scheme, no protocol-relative or absolute path, no fragment-only link. */
function local(ref: string): boolean {
  return !!ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(ref.trim());
}

const strip = (ref: string) => ref.trim().split(/[?#]/)[0];

/** The relative files an HTML page refers to (stylesheets, scripts, images), resolved below its folder. */
export function htmlRefs(html: string, file: string, p: typeof path.posix = path.posix): string[] {
  const dir = p.dirname(file);
  const refs = new Set<string>();
  const add = (ref: string) => {
    if (!local(ref)) return;
    const abs = p.resolve(dir, decodeURI(strip(ref)));
    if (abs.startsWith(`${dir}${p.sep}`)) refs.add(abs);
  };
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) if (/rel\s*=\s*["']?stylesheet/i.test(m[0])) add(/href\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1] ?? '');
  for (const m of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) add(m[1]);
  for (const m of html.matchAll(/<(?:img|source)\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) add(m[1]);
  return [...refs].slice(0, ASSET_LIMITS.count);
}

/** Images and fonts a stylesheet names with url(), resolved below the page's folder. */
export function cssRefs(css: string, cssFile: string, pageDir: string, p: typeof path.posix = path.posix): string[] {
  const out = new Set<string>();
  for (const m of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
    if (!local(m[1])) continue;
    const abs = p.resolve(p.dirname(cssFile), decodeURI(strip(m[1])));
    if (abs.startsWith(`${pageDir}${p.sep}`)) out.add(abs);
  }
  return [...out];
}

const dataUrl = (file: string, data: Buffer) => `data:${MIME[file.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream'};base64,${data.toString('base64')}`;

/**
 * The page with its assets put inside it. `read` returns the files it could read (within limits);
 * a reference to anything else is left as it was (and simply does not load in the frame).
 */
export async function inlineAssets(html: string, file: string, read: (files: string[]) => Promise<Map<string, Buffer>>, p: typeof path.posix = path.posix): Promise<string> {
  const pageDir = p.dirname(file);
  const refs = htmlRefs(html, file, p);
  if (!refs.length) return html;
  const got = await read(refs);
  // Images named by the stylesheets, in a second read.
  const cssFiles = refs.filter((f) => f.toLowerCase().endsWith('.css') && got.has(f));
  const more = [...new Set(cssFiles.flatMap((f) => cssRefs(got.get(f)!.toString('utf8'), f, pageDir, p)))].filter((f) => !got.has(f));
  if (more.length) for (const [k, v] of await read(more)) got.set(k, v);
  const abs = (ref: string, from = pageDir) => (local(ref) ? p.resolve(from, decodeURI(strip(ref))) : '');
  const cssText = (f: string) =>
    got.get(f)!.toString('utf8').replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, (m, ref: string) => {
      const a = abs(ref, p.dirname(f));
      return got.has(a) ? `url("${dataUrl(a, got.get(a)!)}")` : m;
    });
  let out = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) return tag;
    const a = abs(/href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? '');
    return got.has(a) ? `<style data-from="${p.basename(a)}">\n${cssText(a)}\n</style>` : tag;
  });
  out = out.replace(/<script\b([^>]*)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (tag, pre: string, ref: string, post: string) => {
    const a = abs(ref);
    if (!got.has(a)) return tag;
    // "</script" inside the code would end the inline element early.
    return `<script${pre}${post}>\n${got.get(a)!.toString('utf8').replace(/<\/script/gi, '<\\/script')}\n</script>`;
  });
  out = out.replace(/(<(?:img|source)\b[^>]*\bsrc\s*=\s*["'])([^"']+)(["'])/gi, (m, pre: string, ref: string, post: string) => {
    const a = abs(ref);
    return got.has(a) ? `${pre}${dataUrl(a, got.get(a)!)}${post}` : m;
  });
  return out;
}
