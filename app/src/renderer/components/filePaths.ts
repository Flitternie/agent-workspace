import { createContext } from 'react';
import { PREVIEW_EXTENSIONS, previewKind } from '../../shared/preview';
import { splitMentions } from '../../shared/file-match';

/** Set by the agent view: what a click on a file (a tool row's Preview, a path in a message) does. */
export const PreviewContext = createContext<{
  preview(path: string, opts?: { line?: number }): void;
  openExternal?: (path: string) => void;
  /** The agent whose conversation a mentioned file holds (an agent dropped on the box), by name. */
  agentFor?: (path: string) => string | undefined;
  /** Another agent mentioned by name (@结账页方案), by its name as shown; undefined for anything else. */
  agentNamed?: (ref: string) => string | undefined;
  /** Opens that agent's page (an agent mentioned by name, or the file its conversation is in). */
  openAgent?: (refOrPath: string) => void;
} | null>(null);

// File paths in agent messages become preview links: absolute (/…), home (~/…) and
// relative (docs/a.md, ./a.md, ../a.md, src/app.ts) paths to a file the preview can show
// (documents, images, text and source code).
// A trailing :line or :line:col (as agents write them) travels with the link as #L<line>, so the
// preview opens at that line. The main process still checks every path (inside the agent's
// folder or project only).

/** The scheme the links carry inside the Markdown tree (never a real URL). */
export const FILE_SCHEME = 'amw-file:';
/** @-mentions the user wrote (shown as file chips); also never a real URL. */
export const MENTION_SCHEME = 'amw-mention:';
/** Another agent the user mentioned by name; never a real URL. */
export const AGENT_SCHEME = 'amw-agent:';

// Longest first, so "tsx" is not read as "ts" followed by a letter.
const EXT = `(?:${[...PREVIEW_EXTENSIONS].sort((a, b) => b.length - a.length).join('|')})`;

/** Names that look like files but, in prose, are products: "Node.js", "Vue.js", "Next.js"… */
const NOT_FILES = /^(node|vue|next|nuxt|react|three|d3|chart|express|nest|ember|backbone|angular|deno|bun|moment|lodash|alpine|solid|svelte|socket\.io|p5|pdf|ml5|tf)\.js$/i;
// Not inside a URL or a longer word; segments are path-ish characters (no spaces in plain text).
const PATH_RE = new RegExp(`(?<![\\w/.~:@-])((?:~/|\\.{1,2}/|/)?(?:[\\w@+.-]+/)*[\\w@+.-]*[\\w@+-]\\.${EXT})(?::\\d+(?::\\d+)?)?(?![\\w/-])`, 'gi');

/** The line a path names: "src/a.ts:42", "src/a.ts:42:7" or "src/a.ts#L42". */
export function fileLine(raw: string): number | undefined {
  const m = /(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)\s*$/.exec(raw.trim());
  const n = Number(m?.[1] ?? m?.[2]);
  return n > 0 ? n : undefined;
}

/** The link for a file (and line) in the Markdown tree. */
export function fileHref(path: string, line?: number): string {
  return FILE_SCHEME + encodeURIComponent(path) + (line ? `#L${line}` : '');
}

/** Safe decodeURIComponent that returns the raw string instead of throwing on malformed % sequences. */
export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** A FILE_SCHEME link back to its path and line. */
export function parseFileHref(href: string): { path: string; line?: number } {
  const [enc, frag] = href.slice(FILE_SCHEME.length).split('#');
  const line = Number(/^L(\d+)$/.exec(frag ?? '')?.[1]);
  return { path: safeDecode(enc), ...(line > 0 ? { line } : {}) };
}

/** A previewable path in a whole string (an inline code span or a link target), or undefined. */
export function fileTarget(raw: string): string | undefined {
  let s = raw.trim().replace(/^file:\/\//i, '');
  if (!s || /^[a-z][\w+.-]*:\/\//i.test(s) || /^(mailto|data):/i.test(s)) return undefined;
  s = s.replace(/:\d+(?::\d+)?$/, '').replace(/#.*$/, '');
  try {
    s = decodeURI(s);
  } catch {
    /* keep as written */
  }
  if (/[\n\r]/.test(s) || !previewKind(s)) return undefined;
  return s;
}

/** Plain text split into text and file-path pieces. */
export function splitPaths(text: string): Array<{ text: string; path?: string }> {
  const out: Array<{ text: string; path?: string }> = [];
  let last = 0;
  for (const m of text.matchAll(PATH_RE)) {
    const at = m.index ?? 0;
    // "github.com/x/README.md" is a URL without its scheme, not a file (full URLs never match: see the lookbehind).
    if (/^[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\//i.test(m[1])) continue;
    if (NOT_FILES.test(m[1])) continue;
    if (at > last) out.push({ text: text.slice(last, at) });
    out.push({ text: m[0], path: m[1] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

type Node = { type: string; value?: string; url?: string; children?: Node[] };

const INTERNAL_SCHEME_RE = /^(?:amw-file|amw-mention|amw-agent):/i;

/**
 * remark plugin: strips author-supplied internal scheme links (amw-file:, amw-mention:, amw-agent:)
 * before our own plugins rewrite genuine mentions and file paths into them.
 */
export function remarkStripInternalSchemes() {
  const walk = (node: Node) => {
    if (!node.children) return;
    for (const child of node.children) {
      if (child.type === 'link' && child.url && INTERNAL_SCHEME_RE.test(child.url.trim())) {
        child.url = '';
      }
      if (child.type !== 'code') walk(child);
    }
  };
  return (tree: Node) => walk(tree);
}

/**
 * remark plugin: text and inline code naming a previewable file become links with the
 * FILE_SCHEME, and so do Markdown links whose target is such a file. Code blocks and
 * existing web links stay as they are.
 */
export function remarkFilePaths() {
  const walk = (node: Node, inLink: boolean) => {
    if (!node.children) return;
    const next: Node[] = [];
    for (const child of node.children) {
      if (child.type === 'link' && (child.url?.startsWith(MENTION_SCHEME) || child.url?.startsWith(AGENT_SCHEME))) {
        next.push(child);
      } else if (child.type === 'link') {
        const target = fileTarget(child.url ?? '');
        if (target) child.url = fileHref(target, fileLine(child.url ?? ''));
        walk(child, true);
        next.push(child);
      } else if (!inLink && child.type === 'inlineCode' && child.value) {
        const target = fileTarget(child.value);
        next.push(target ? { type: 'link', url: fileHref(target, fileLine(child.value)), children: [child] } : child);
      } else if (!inLink && child.type === 'text' && child.value) {
        for (const piece of splitPaths(child.value))
          next.push(piece.path ? { type: 'link', url: fileHref(piece.path, fileLine(piece.text)), children: [{ type: 'text', value: piece.text }] } : { type: 'text', value: piece.text });
      } else {
        if (child.type !== 'code') walk(child, inLink);
        next.push(child);
      }
    }
    node.children = next;
  };
  return (tree: Node) => walk(tree, false);
}

/**
 * remark plugin for what the user wrote: @path mentions (as typed with the @ list) become chips.
 * Runs before remarkFilePaths, which leaves them alone; code stays as it is.
 */
export function remarkMentions(isAgent?: (ref: string) => boolean) {
  const walk = (node: Node) => {
    if (!node.children) return;
    const next: Node[] = [];
    for (const child of node.children) {
      if (child.type === 'text' && child.value) {
        for (const piece of splitMentions(child.value, isAgent))
          next.push(
            piece.path || piece.agent
              ? { type: 'link', url: (piece.agent ? AGENT_SCHEME + encodeURIComponent(piece.agent) : MENTION_SCHEME + encodeURIComponent(piece.path!)), children: [{ type: 'text', value: piece.text }] }
              : { type: 'text', value: piece.text },
          );
      } else {
        if (child.type !== 'code' && child.type !== 'inlineCode' && child.type !== 'link') walk(child);
        next.push(child);
      }
    }
    node.children = next;
  };
  return (tree: Node) => walk(tree);
}
