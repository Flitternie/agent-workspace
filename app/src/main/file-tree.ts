import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { shq } from './util/ssh';

// The agent's folder as a tree, one level at a time, and as a flat list of its files (for quick open).
// On a host the same shell script runs over the existing SSH connection; nothing is installed there.

export interface DirEntry {
  name: string;
  dir: boolean;
  /** git ignores it (shown only when asked). */
  ignored?: boolean;
}

const MAX_ENTRIES = 2000;
const MARK = '__AMW_LS__';

/** Lists `dir` (entries, folders marked) and which of them git ignores. Prints marked lines. */
export function listDirScript(dir: string): string {
  return [
    `d=${shq(dir)}`,
    '[ -d "$d" ] || { echo "' + MARK + 'NODIR"; exit 0; }',
    'cd "$d" || exit 0',
    `n=0; for f in * .[!.]* ..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; n=$((n+1)); [ $n -gt ${MAX_ENTRIES} ] && break; if [ -d "$f" ]; then printf '${MARK}D %s\\n' "$f"; else printf '${MARK}F %s\\n' "$f"; fi; done`,
    // Which of them git ignores (nothing when this is not a repository).
    `for f in * .[!.]* ..?*; do [ -e "$f" ] && printf '%s\\n' "$f"; done 2>/dev/null | git check-ignore --stdin 2>/dev/null | while IFS= read -r f; do printf '${MARK}I %s\\n' "$f"; done`,
  ].join('\n');
}

export function parseListDir(stdout: string): DirEntry[] | null {
  if (stdout.includes(`${MARK}NODIR`)) return null;
  const ignored = new Set<string>();
  const entries: DirEntry[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.startsWith(MARK)) continue;
    const kind = line[MARK.length];
    const name = line.slice(MARK.length + 2);
    if (kind === 'I') ignored.add(name.replace(/\/$/, ''));
    else if (kind === 'D' || kind === 'F') entries.push({ name, dir: kind === 'D' });
  }
  return sortEntries(entries.map((e) => (ignored.has(e.name) ? { ...e, ignored: true } : e)));
}

/** Folders first, then by name as people sort (a2 before a10), dotfiles last within each group. */
export function sortEntries(entries: DirEntry[]): DirEntry[] {
  // A repository's own .git folder is never shown.
  entries = entries.filter((e) => e.name !== '.git');
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return entries.sort((a, b) => Number(b.dir) - Number(a.dir) || Number(a.name.startsWith('.')) - Number(b.name.startsWith('.')) || coll.compare(a.name, b.name));
}

/** The same on this computer. */
export async function listLocalDir(dir: string): Promise<DirEntry[] | null> {
  let names: string[];
  try {
    names = readdirSync(dir).slice(0, MAX_ENTRIES);
  } catch {
    return null;
  }
  const entries = names.map((name) => {
    let isDir = false;
    try {
      isDir = statSync(path.join(dir, name)).isDirectory();
    } catch {
      /* broken link: a file */
    }
    return { name, dir: isDir };
  });
  const ignored = new Set<string>();
  const r = await new Promise<{ code: number; stdout: string }>((resolve) => {
    const p = spawn('git', ['check-ignore', '--stdin'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.on('error', () => resolve({ code: 1, stdout: '' }));
    p.on('close', (code) => resolve({ code: code ?? 1, stdout: out }));
    p.stdin.end(names.join('\n'));
  });
  for (const l of r.stdout.split('\n')) if (l) ignored.add(l.replace(/\/$/, ''));
  return sortEntries(entries.map((e) => (ignored.has(e.name) ? { ...e, ignored: true } : e)));
}
