import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { FilePreview, PreviewKind, TranscriptItem } from '../shared/types';
import { PRIVATE_ERROR, SENSITIVE_ERROR, previewKind } from '../shared/preview';
import { shq, sshError, sshRun, sshRunBytes } from './util/ssh';

// Files an agent mentions or wrote, read for the preview column.
//
// Finding the file: agents often work in a subfolder (or a symlinked repo) of the folder
// they were started in and name files relative to where they are, so a relative path is
// tried against the folders the agent actually worked in (most recent first), then its
// own folder, then searched for by its ending inside the agent's roots.
//
// Who may read what: files inside the agent's folder, worktree or project, including
// folders symlinked from there, open directly. Other files open only after the user
// confirms (allowOutside), and credential locations never do, so a crafted path in a
// transcript cannot quietly turn the preview into a general file reader.

export const MAX_BYTES: Record<PreviewKind, number> = { markdown: 2_000_000, html: 2_000_000, text: 2_000_000, code: 1_000_000, image: 10_000_000, pdf: 50_000_000, document: 20_000_000 };

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

const MARK = '__AMW_FILE__';

type PathApi = Pick<typeof path.posix, 'resolve' | 'relative' | 'isAbsolute' | 'sep' | 'dirname'>;

/** `requested` as an absolute, normalized path (relative ones are taken from `cwd`). */
export function resolveRequested(cwd: string, requested: string, p: PathApi = path, home = homedir()): string {
  // "~/notes.md" as agents write it: the home folder (still checked against the agent's roots).
  if (requested === '~' || requested.startsWith('~/')) return p.resolve(home, requested.slice(2));
  return p.resolve(cwd, requested);
}

/** Whether `target` is `root` or below it. Both must already be absolute, normalized (and symlink-free). */
export function isInside(target: string, root: string, p: PathApi = path): boolean {
  const rel = p.relative(root, target);
  return rel === '' || (!rel.startsWith(`..${p.sep}`) && rel !== '..' && !p.isAbsolute(rel));
}

/**
 * Folders the agent worked in, most recent first: where its shell commands `cd`-ed to or
 * ran, and the folders of files it read or changed. `p` is posix for an agent on a host.
 */
export function workDirs(items: TranscriptItem[], cwd: string, p: Pick<typeof path.posix, 'resolve' | 'dirname' | 'isAbsolute'> = path, max = 12): string[] {
  const out: string[] = [];
  const add = (dir: string | undefined) => {
    if (!dir || dir === '-' || /[$`*?]/.test(dir)) return;
    const d = p.resolve(cwd, dir.replace(/^(["'])(.*)\1$/, '$2'));
    if (!out.includes(d)) out.push(d);
  };
  for (let i = items.length - 1; i >= 0 && out.length < max; i--) {
    const tool = items[i].tool;
    if (!tool) continue;
    for (const c of [...tool.content].reverse()) {
      if (c.type === 'terminal') {
        const cds = [...c.command.matchAll(/(?:^|[;&|(]\s*|\n\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g)].map((m) => m[1]);
        for (const d of cds.reverse()) add(d);
        add(c.cwd);
      } else if (c.type === 'diff') add(p.dirname(c.diff.path));
    }
    for (const l of tool.locations) if (p.isAbsolute(l.path)) add(p.dirname(l.path));
  }
  return out.slice(0, max);
}

/** Error for a file outside the agent's folder and project when the caller did not allow those. */
export const OUTSIDE = 'This file is outside the agent’s folder and project.';

const SENSITIVE_LIBRARY_SUBDIRS = new Set(['keychains', 'cookies', 'accounts', 'passwords', 'safari', 'mail', 'messages', 'calendars', 'contacts', 'homekit']);

/** Private keys and global auth rc files: never previewed, even with confirmation. */
export function isHardPrivateName(file: string): boolean {
  const name = file.split(/[\\/]/).pop() ?? '';
  return (
    /^\.(netrc|npmrc|pypirc|git-credentials)$/i.test(name) ||
    /\.(pem|key|p12|pfx)$/i.test(name) ||
    /^id_(rsa|ed25519|ecdsa|dsa)$/i.test(name)
  );
}

/** Project/local config files that may contain secrets: require explicit read-only confirmation. */
export function isSensitiveConfigName(file: string): boolean {
  const name = file.split(/[\\/]/).pop() ?? '';
  return (
    /^(auth|credentials|\.credentials|application_default_credentials|token|tokens|secrets?)\.(json|ya?ml|toml|txt)$/i.test(name) ||
    /^\.env(\..+)?$/i.test(name)
  );
}

/** Filenames that hold keys, tokens, or secrets regardless of which folder they sit in. */
export function isPrivateName(file: string): boolean {
  return isHardPrivateName(file) || isSensitiveConfigName(file);
}

/**
 * Whether an explicit workspace/worktree root lives in an allowed subfolder of `~/Library` or
 * `~/AppData` (e.g. Agent Workspace's own `worktrees/` or `main-agent/`, or an iCloud Drive repo).
 * Never approves `~`, `~/Library`, `~/Library/Application Support`, `~/Library/Keychains`, or
 * `~/AppData/Roaming` wholesale.
 */
function isAllowedAppDataRoot(root: string, home: string, p: PathApi): boolean {
  const ci = p !== path.posix && process.platform !== 'linux';
  const norm = (s: string) => (ci ? s.toLowerCase() : s);
  if (!isInside(norm(root), norm(home), p)) return false;
  const rel = p
    .relative(norm(home), norm(root))
    .split(p.sep)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
  if (rel.length < 2) return false;
  if (rel[0] === 'library') {
    if (SENSITIVE_LIBRARY_SUBDIRS.has(rel[1])) return false;
    if (rel[1] === 'application support' && rel.length < 3) return false;
    return true;
  }
  if (rel[0] === 'appdata') {
    return rel.length >= 3;
  }
  return false;
}

/** System keystores, private keys, and OS app-data dirs outside allowed roots: never previewed. */
export function isHardPrivate(file: string, home: string, p: PathApi = path, allowedAppDataRoots: string[] = []): boolean {
  if (isHardPrivateName(file)) return true;
  const ci = p !== path.posix && process.platform !== 'linux';
  const norm = (s: string) => (ci ? s.toLowerCase() : s);
  const rel = isInside(norm(file), norm(home), p)
    ? p
        .relative(norm(home), norm(file))
        .split(p.sep)
        .filter(Boolean)
        .map((s) => s.toLowerCase())
    : [];
  const dirs = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.password-store', '.azure'];
  if (rel.length && dirs.includes(rel[0])) return true;
  if (rel[0] === '.config' && ['gh', 'gcloud', 'op'].includes(rel[1] ?? '')) return true;
  if (rel[0] === '.claude.json') return true;
  if (rel[0] === '.codex' && /^(auth|config)\.(json|toml)$/i.test(rel[1] ?? '')) return true;
  if (rel[0] === 'library' || rel[0] === 'appdata') {
    // OS app-data folders stay private by default, except inside explicit workspace/worktree roots.
    const inAllowedRoot = allowedAppDataRoots.some((r) => isAllowedAppDataRoot(r, home, p) && isInside(norm(file), norm(r), p));
    return !inAllowedRoot;
  }
  return false;
}

/** Credentials and keys (hard-private locations OR sensitive config files): never auto-loaded. */
export function isPrivate(file: string, home: string, p: PathApi = path, allowedAppDataRoots: string[] = []): boolean {
  return isHardPrivate(file, home, p, allowedAppDataRoots) || isSensitiveConfigName(file);
}

/** A symlink inside a project root may point to a repo on another disk, never to `/`, `~`, an ancestor, or a private folder. */
function isSafeLinkedRoot(target: string, realRoot: string, home: string, p: PathApi): boolean {
  if (!target || p.dirname(target) === target) return false;
  if (isInside(home, target, p)) return false;
  if (isInside(realRoot, target, p)) return false;
  if (isPrivate(target, home, p)) return false;
  return true;
}

export function checkContained(
  target: string,
  roots: string[],
  p: PathApi = path,
  opts: { allowOutside?: boolean; allowSensitive?: boolean; home?: string; allowedAppDataRoots?: string[] } = {},
): void {
  const home = opts.home ?? homedir();
  const allowedAppDataRoots = opts.allowedAppDataRoots ?? roots;
  if (isHardPrivate(target, home, p, allowedAppDataRoots)) {
    throw new Error(PRIVATE_ERROR);
  }
  if (!opts.allowSensitive && isSensitiveConfigName(target)) {
    throw new Error(SENSITIVE_ERROR);
  }
  if (roots.some((r) => isInside(target, r, p)) || opts.allowOutside) return;
  throw new Error(OUTSIDE);
}

/** Where to look for a file and who may read it, from the workspace. */
export interface PreviewWhere {
  cwd: string;
  /** Folders the agent worked in, most recent first (relative paths are tried here first). */
  bases: string[];
  /** The agent's folder, worktree and project. */
  roots: string[];
  /** App-managed local worktrees root (may live under ~/Library or ~/AppData). */
  worktreesDir?: string;
  allowOutside?: boolean;
  /** Explicit user confirmation for read-only preview of soft-sensitive config files (.env, auth.json…). */
  allowSensitive?: boolean;
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache', 'dist', 'build']);

/** `rel` (e.g. "slides/a.html") somewhere below `root`, following symlinks, a few levels deep: up to `limit` matches. */
function searchLocal(root: string, rel: string, limit = MAX_CANDIDATES, depth = 6): string[] {
  const parts = rel.split(/[\\/]/).filter((x) => x && x !== '.');
  if (!parts.length || parts.some((x) => x === '..')) return [];
  let seen = 0;
  const found: string[] = [];
  const visited = new Set<string>();
  const walk = (dir: string, d: number): void => {
    if (d > depth || ++seen > 20_000 || found.length >= limit) return;
    try {
      const realDir = realpathSync(dir);
      if (visited.has(realDir)) return;
      visited.add(realDir);
    } catch {
      return;
    }
    const direct = path.join(dir, ...parts);
    if (existsSync(direct) && statSync(direct).isFile()) found.push(direct);
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e) || e.startsWith('.')) continue;
      const full = path.join(dir, e);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      walk(full, d + 1);
    }
  };
  walk(root, 0);
  return found;
}

/** The agent's explicit roots, plus safe folders symlinked directly inside them (a repo linked into ~/projects). */
function realRootsLocal(roots: string[], home = homedir()): { explicit: string[]; all: string[] } {
  const explicit = new Set<string>();
  const all = new Set<string>();
  for (const r of roots) {
    try {
      const realRoot = realpathSync(r);
      explicit.add(realRoot);
      all.add(realRoot);
      for (const e of readdirSync(r)) {
        const full = path.join(r, e);
        try {
          if (statSync(full).isDirectory()) {
            const target = realpathSync(full);
            if (target !== path.join(realRoot, e) && isSafeLinkedRoot(target, realRoot, home, path)) all.add(target);
          }
        } catch {
          /* broken link */
        }
      }
    } catch {
      /* missing root */
    }
  }
  return { explicit: [...explicit], all: [...all] };
}

/** How many files with the same name are offered to choose from. */
const MAX_CANDIDATES = 20;

/**
 * The file `requested` names, as the agent meant it (see the top of this file). A name found in a
 * folder the agent worked in wins; one found only by searching, in several places, is a choice.
 */
export function findLocal(requested: string, where: PreviewWhere, home = homedir()): string | string[] | undefined {
  const isFile = (f: string) => existsSync(f) && statSync(f).isFile();
  if (path.isAbsolute(requested) || requested.startsWith('~/')) {
    const f = resolveRequested(where.cwd, requested, path, home);
    return isFile(f) ? f : undefined;
  }
  for (const base of [...where.bases, where.cwd]) {
    const f = path.resolve(base, requested);
    if (isFile(f)) return f;
  }
  const found = new Set<string>();
  for (const root of where.roots) {
    for (const f of searchLocal(root, requested)) {
      try {
        found.add(realpathSync(f));
      } catch {
        /* gone */
      }
    }
    if (found.size >= MAX_CANDIDATES) break;
  }
  const list = [...found];
  return list.length > 1 ? list : list[0];
}

function kindOf(file: string): PreviewKind {
  const kind = previewKind(file);
  if (!kind) throw new Error(`This file type cannot be previewed: ${path.basename(file)}`);
  return kind;
}

/** Text kinds: a long one is shown from its start rather than refused. */
const TEXTUAL = new Set<PreviewKind>(['markdown', 'text', 'code']);
/** The most of a text file "Load more" goes to. */
export const MAX_TEXT_BYTES = 16_000_000;

/** How much of a file to read: all of it, or the start of a long text file. */
export function readPlan(kind: PreviewKind, size: number, maxBytes?: number): number {
  const limit = TEXTUAL.has(kind) ? Math.min(Math.max(maxBytes ?? MAX_BYTES[kind], 1), MAX_TEXT_BYTES) : MAX_BYTES[kind];
  if (size <= limit) return size;
  if (!TEXTUAL.has(kind)) throw tooLarge(kind, size);
  return limit;
}

/** Text has no zero bytes; a file whose start does is binary, whatever its name says. */
export function looksBinary(start: Uint8Array): boolean {
  return start.subarray(0, 8000).includes(0);
}

function tooLarge(kind: PreviewKind, size: number): Error {
  return new Error(`File is too large to preview (${(size / 1e6).toFixed(1)} MB; limit ${MAX_BYTES[kind] / 1e6} MB).`);
}

function toPreview(file: string, kind: PreviewKind, data: Buffer, total: number, mtimeMs?: number): FilePreview {
  const base = { path: file, kind, size: total, ...(mtimeMs ? { mtimeMs } : {}) };
  if (TEXTUAL.has(kind) && looksBinary(data)) return { ...base, binary: true };
  if (kind === 'image') return { ...base, dataUrl: `data:${MIME[path.extname(file).slice(1).toLowerCase()]};base64,${data.toString('base64')}` };
  if (kind === 'pdf' || kind === 'document') return { ...base, data };
  // Cut at a whole character: a multi-byte one split at the end is dropped.
  const text = data.length < total ? data.toString('utf8').replace(/\uFFFD$/, '') : data.toString('utf8');
  return { ...base, text, ...(data.length < total ? { truncated: { shown: data.length, total } } : {}) };
}

function localCheckContext(where: PreviewWhere, home: string): { roots: string[]; allowedAppDataRoots: string[] } {
  const { explicit, all } = realRootsLocal(where.roots, home);
  const allowedAppDataRoots = [...explicit];
  if (where.worktreesDir) {
    try {
      allowedAppDataRoots.push(realpathSync(where.worktreesDir));
    } catch {
      /* worktrees folder does not exist yet */
    }
  }
  return { roots: all, allowedAppDataRoots };
}

/** Finds `requested` on this computer (see findLocal), resolves symlinks and checks who may read it. */
export function localPath(requested: string, where: PreviewWhere, home = homedir()): string {
  const found = findLocal(requested, where, home);
  if (!found) throw new Error(`File not found: ${requested}`);
  if (Array.isArray(found)) throw new Error(`Several files are named ${requested}; open one by its full path.`);
  const real = realpathSync(found);
  const { roots, allowedAppDataRoots } = localCheckContext(where, home);
  checkContained(real, roots, path, { allowOutside: where.allowOutside, allowSensitive: where.allowSensitive, home, allowedAppDataRoots });
  return real;
}

export function readLocal(requested: string, where: PreviewWhere, opts: { maxBytes?: number } = {}, home = homedir()): FilePreview {
  const found = findLocal(requested, where, home);
  if (Array.isArray(found)) {
    // Only the ones the user may open are offered.
    const { roots, allowedAppDataRoots } = localCheckContext(where, home);
    const ok = found.filter((f) => {
      try {
        checkContained(f, roots, path, { allowOutside: where.allowOutside, allowSensitive: where.allowSensitive, home, allowedAppDataRoots });
        return true;
      } catch {
        return false;
      }
    });
    if (ok.length > 1) return { path: requested, kind: kindOf(requested), size: 0, candidates: ok };
    if (ok.length === 1) return readLocal(ok[0], where, opts, home);
  }
  const file = localPath(requested, where, home);
  const kind = kindOf(file);
  const st = statSync(file);
  if (!st.isFile()) throw new Error(`Not a file: ${requested}`);
  const n = readPlan(kind, st.size, opts.maxBytes);
  let data: Buffer;
  if (n < st.size) {
    data = Buffer.alloc(n);
    const fd = openSync(file, 'r');
    try {
      readSync(fd, data, 0, n, 0);
    } finally {
      closeSync(fd);
    }
  } else data = readFileSync(file);
  return toPreview(file, kind, data, st.size, st.mtimeMs);
}

/**
 * The same on an SSH host, in one round trip: the shell there finds the file (bases, own
 * folder, then a search below the roots), and prints its real path (or every match, when a
 * search finds several), its size and modification time, the real roots (with the folders
 * symlinked inside them) and the home folder. The check runs here before anything is read.
 */
export function remoteFindScript(requested: string, where: PreviewWhere): string {
  const q = shq;
  const lines = [`req=${q(requested)}`, 'cand=""', 'many=""'];
  if (requested.startsWith('/')) lines.push('[ -f "$req" ] && cand="$req"');
  else if (requested.startsWith('~/')) lines.push(`[ -f "$HOME"/${q(requested.slice(2))} ] && cand="$HOME"/${q(requested.slice(2))}`);
  else {
    for (const b of [...where.bases, where.cwd]) lines.push(`[ -z "$cand" ] && [ -f ${q(b)}/"$req" ] && cand=${q(b)}/"$req"`);
    const prune = [...SKIP_DIRS].map((d) => `-name ${q(d)}`).join(' -o ');
    const roots = where.roots.map(q).join(' ');
    if (roots) {
      lines.push(`if [ -z "$cand" ]; then many=$(find -L ${roots} -maxdepth 6 \\( ${prune} \\) -prune -o -type f -path "*/$req" -print 2>/dev/null | head -n ${MAX_CANDIDATES * 2}); fi`);
      lines.push(`if [ -n "$many" ]; then n=$(printf '%s\\n' "$many" | wc -l); if [ "$n" -eq 1 ]; then cand="$many"; else printf '%s\\n' "$many" | while IFS= read -r f; do printf '${MARK}CAND %s\\n' "$(realpath "$f" 2>/dev/null)"; done; fi; fi`);
    }
  }
  lines.push(`f="$( [ -n "$cand" ] && realpath "$cand" 2>/dev/null)"`);
  lines.push(`printf '${MARK}FILE %s\\n' "$f"`);
  // Size and modification time (GNU or BSD stat), so an unchanged file is not read again.
  lines.push(`[ -n "$f" ] && printf '${MARK}STAT %s\\n' "$(stat -c '%s %Y' "$f" 2>/dev/null || stat -f '%z %m' "$f" 2>/dev/null)"`);
  lines.push(`printf '${MARK}HOME %s\\n' "$HOME"`);
  for (const r of where.roots) {
    lines.push(
      `rr=$(realpath ${q(r)} 2>/dev/null); [ -n "$rr" ] && printf '${MARK}ROOT %s\\n' "$rr"; for l in ${q(r)}/*; do [ -L "$l" ] && [ -d "$l" ] && printf '${MARK}LINK %s\\t%s\\n' "$rr" "$(realpath "$l" 2>/dev/null)"; done`,
    );
  }
  return lines.join('\n');
}

export function parseRemoteFind(stdout: string): {
  file: string;
  home: string;
  roots: string[];
  links: { root: string; target: string }[];
  candidates: string[];
  size?: number;
  mtimeMs?: number;
} {
  const get = (k: string) => stdout.split('\n').filter((l) => l.startsWith(`${MARK}${k} `)).map((l) => l.slice(MARK.length + k.length + 1).trim());
  const [size, mtime] = (get('STAT')[0] ?? '').split(' ').map(Number);
  const links = get('LINK')
    .map((line) => {
      const tab = line.indexOf('\t');
      return tab > 0 ? { root: line.slice(0, tab), target: line.slice(tab + 1) } : null;
    })
    .filter((x): x is { root: string; target: string } => !!x && !!x.target);
  return {
    file: get('FILE')[0] ?? '',
    home: get('HOME')[0] ?? '',
    roots: get('ROOT').filter(Boolean),
    links,
    candidates: [...new Set(get('CAND').filter(Boolean))].slice(0, MAX_CANDIDATES),
    ...(Number.isFinite(size) && get('STAT')[0] ? { size, mtimeMs: mtime * 1000 } : {}),
  };
}

/** Each host's home folder, as its last preview found it (for telling private places there). */
const hostHomes = new Map<string, string>();
export const remoteHome = (host: string): string => hostHomes.get(host) ?? '/nonexistent';

/** Files read from hosts, by host and path, kept while unchanged (same size and time); the latest few. */
const remoteCache = new Map<string, { size: number; mtimeMs: number; bytes: number; preview: FilePreview }>();
const CACHE_BYTES = 64_000_000;

function cached(key: string, size: number, mtimeMs: number, bytes: number): FilePreview | undefined {
  const hit = remoteCache.get(key);
  if (!hit || hit.size !== size || hit.mtimeMs !== mtimeMs || hit.bytes < bytes) return undefined;
  remoteCache.delete(key);
  remoteCache.set(key, hit); // most recent last
  return hit.preview;
}

function keep(key: string, entry: { size: number; mtimeMs: number; bytes: number; preview: FilePreview }): void {
  remoteCache.delete(key);
  remoteCache.set(key, entry);
  let total = 0;
  for (const e of remoteCache.values()) total += e.bytes;
  for (const k of remoteCache.keys()) {
    if (total <= CACHE_BYTES) break;
    total -= remoteCache.get(k)!.bytes;
    remoteCache.delete(k);
  }
}

export async function readRemote(host: string, requested: string, where: PreviewWhere, opts: { maxBytes?: number } = {}): Promise<FilePreview> {
  kindOf(requested); // no round trip for a type we would refuse anyway
  const r = await sshRun(host, `sh -c ${shq(remoteFindScript(requested, where))}`, 30_000);
  if (r.code !== 0 && !r.stdout.includes(MARK)) throw new Error(sshError(host, r.stderr));
  const found = parseRemoteFind(r.stdout);
  const home = found.home || '/nonexistent';
  if (found.home) hostHomes.set(host, found.home);
  const safeLinked = found.links.filter((l) => isSafeLinkedRoot(l.target, l.root, home, path.posix)).map((l) => l.target);
  const allRoots = [...found.roots, ...safeLinked];
  const allowed = (f: string) => {
    try {
      checkContained(f, allRoots, path.posix, { allowOutside: where.allowOutside, allowSensitive: where.allowSensitive, home, allowedAppDataRoots: found.roots });
      return true;
    } catch {
      return false;
    }
  };
  if (!found.file && found.candidates.length) {
    const ok = found.candidates.filter(allowed);
    if (ok.length === 1) return readRemote(host, ok[0], where, opts);
    if (ok.length > 1) return { path: requested, kind: kindOf(requested), size: 0, candidates: ok };
  }
  const { file } = found;
  if (!file) throw new Error(`File not found: ${requested}`);
  checkContained(file, allRoots, path.posix, { allowOutside: where.allowOutside, allowSensitive: where.allowSensitive, home, allowedAppDataRoots: found.roots });
  const kind = kindOf(file); // a symlink's target decides, as on this computer
  if (found.size === undefined) throw new Error(`Not a file: ${requested}`);
  const n = readPlan(kind, found.size, opts.maxBytes);
  const key = `${host}\n${file}`;
  const hit = found.mtimeMs !== undefined ? cached(key, found.size, found.mtimeMs, n) : undefined;
  if (hit) return hit;
  // Raw bytes, only as many as shown; exit 3 marks "not a regular file".
  const read = await sshRunBytes(host, `f=${shq(file)}; [ -f "$f" ] || exit 3; head -c ${n} "$f"`, 120_000, n + 1024 * 1024);
  if (read.code === 3) throw new Error(`Not a file: ${requested}`);
  if (read.code !== 0) throw new Error(sshError(host, read.stderr));
  const preview = toPreview(file, kind, read.stdout, found.size, found.mtimeMs);
  if (found.mtimeMs !== undefined) keep(key, { size: found.size, mtimeMs: found.mtimeMs, bytes: n, preview });
  return preview;
}

/** Size and modification time of a file already previewed from a host (for its live refresh). */
export async function statRemote(host: string, file: string): Promise<{ mtimeMs: number; size: number } | null> {
  const r = await sshRun(host, `f=${shq(file)}; stat -c '%s %Y' "$f" 2>/dev/null || stat -f '%z %m' "$f" 2>/dev/null`, 15_000);
  // The last line: a login banner may come first.
  const [size, mtime] = (r.stdout.trim().split('\n').pop() ?? '').trim().split(' ').map(Number);
  return r.code === 0 && Number.isFinite(size) && Number.isFinite(mtime) ? { size, mtimeMs: mtime * 1000 } : null;
}

/**
 * Files an HTML page refers to, read for putting inside it (see html-assets.ts): each one below
 * `pageDir` once symlinks are resolved, not private, within the limits; others are left out.
 */
export function readLocalAssets(files: string[], pageDir: string, limits: { each: number; total: number }, home = homedir()): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let total = 0;
  let realDir: string;
  try {
    realDir = realpathSync(pageDir);
  } catch {
    return out;
  }
  for (const f of files) {
    try {
      const real = realpathSync(f);
      if (!isInside(real, realDir) || isPrivate(real, home, path, [realDir])) continue;
      const st = statSync(real);
      if (!st.isFile() || st.size > limits.each || total + st.size > limits.total) continue;
      out.set(f, readFileSync(real));
      total += st.size;
    } catch {
      /* missing: left out */
    }
  }
  return out;
}

const ASSET = '__AMW_ASSET__';

/** The same from a host, in one round trip: each file as a marked header with its size, then its bytes. */
export async function readRemoteAssets(host: string, files: string[], pageDir: string, limits: { each: number; total: number }, home: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  const list = files.filter((f) => !isPrivate(f, home, path.posix, [pageDir]));
  if (!list.length) return out;
  const script = [
    `dir=$(realpath ${shq(pageDir)} 2>/dev/null) || exit 0`,
    'total=0',
    `for f in ${list.map(shq).join(' ')}; do`,
    '  r=$(realpath "$f" 2>/dev/null) || continue',
    '  case "$r" in "$dir"/*) ;; *) continue ;; esac',
    '  [ -f "$r" ] || continue',
    "  n=$(wc -c < \"$r\" | tr -d ' ')",
    `  [ "$n" -le ${limits.each} ] || continue`,
    `  [ $((total + n)) -le ${limits.total} ] || continue`,
    '  total=$((total + n))',
    `  printf '${ASSET} %s %s\\n' "$n" "$f"; cat "$r"`,
    'done',
  ].join('\n');
  const r = await sshRunBytes(host, `sh -c ${shq(script)}`, 60_000, limits.total + 1024 * 1024);
  const buf = r.stdout;
  const marker = Buffer.from(`${ASSET} `);
  let at = buf.indexOf(marker);
  while (at >= 0) {
    const nl = buf.indexOf(0x0a, at);
    if (nl < 0) break;
    const header = buf.subarray(at + marker.length, nl).toString('utf8');
    const sp = header.indexOf(' ');
    const n = Number(header.slice(0, sp));
    const name = header.slice(sp + 1);
    if (!Number.isFinite(n) || nl + 1 + n > buf.length) break;
    out.set(name, Buffer.from(buf.subarray(nl + 1, nl + 1 + n)));
    at = buf.indexOf(marker, nl + 1 + n);
  }
  return out;
}
