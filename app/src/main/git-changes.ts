import { posix } from 'node:path';
import { makeDiff, parseUnifiedHunks, type FileDiff } from '../shared/content';
import type { GitChange } from '../shared/types';
import { shq } from './util/ssh';

// What an agent's repository has not committed yet, for the changes panel: the files git reports
// against HEAD (staged, unstaged and untracked), and one file's diff. The same shell script runs on
// this computer and on an SSH host, so a host needs only git.

const MARK = '__AMW_GIT__';
/** A diff longer than this is cut (its totals still count every line). */
const MAX_DIFF = 2_000_000;
const MAX_FILES = 500;

export function gitChangesScript(): string {
  return [
    `top=$(git rev-parse --show-toplevel 2>/dev/null) || { printf '${MARK}NOREPO\\n'; exit 0; }`,
    `printf '${MARK}TOP %s\\n' "$top"`,
    'cd "$top" || exit 0',
    // A repository without a commit yet compares with the empty tree.
    "base=HEAD; git rev-parse --verify -q HEAD >/dev/null || base=$(git hash-object -t tree /dev/null)",
    `printf '${MARK}STATUS\\n'; git -c core.quotepath=off status --porcelain=v1 -uall 2>/dev/null | head -n ${MAX_FILES}`,
    `printf '${MARK}NUMSTAT\\n'; git -c core.quotepath=off diff "$base" --numstat -M 2>/dev/null | head -n ${MAX_FILES}`,
  ].join('\n');
}

const STATUS: Record<string, GitChange['status']> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'added', T: 'modified', U: 'modified' };

export function parseGitChanges(stdout: string): { top: string; files: GitChange[] } | { noRepo: true } {
  if (stdout.includes(`${MARK}NOREPO`)) return { noRepo: true };
  const top = /__AMW_GIT__TOP (.*)\n/.exec(stdout)?.[1]?.trim() ?? '';
  const section = (name: string, next?: string) => {
    const start = stdout.indexOf(`${MARK}${name}\n`);
    if (start < 0) return [];
    const from = start + MARK.length + name.length + 1;
    const end = next ? stdout.indexOf(`${MARK}${next}\n`, from) : -1;
    return stdout.slice(from, end < 0 ? undefined : end).split('\n').filter(Boolean);
  };
  const counts = new Map<string, { added?: number; removed?: number }>();
  for (const line of section('NUMSTAT')) {
    const [a, r, ...rest] = line.split('\t');
    // A rename shows as "old => new" or "dir/{old => new}/f".
    const name = rest.join('\t').replace(/\{[^{}]* => ([^{}]*)\}/, '$1').replace(/^.* => /, '');
    counts.set(name, a === '-' ? {} : { added: Number(a), removed: Number(r) });
  }
  const files: GitChange[] = [];
  for (const line of section('STATUS', 'NUMSTAT')) {
    const xy = line.slice(0, 2);
    let rel = line.slice(3);
    if (rel.includes(' -> ')) rel = rel.split(' -> ').pop()!;
    rel = rel.replace(/^"(.*)"$/, '$1');
    const status: GitChange['status'] = xy === '??' ? 'untracked' : (STATUS[xy[0]] ?? STATUS[xy[1]] ?? 'modified');
    files.push({ path: posix.join(top, rel), rel, status, ...counts.get(rel) });
  }
  return { top, files };
}

/** One file's diff against HEAD; an untracked file as all new lines. `rel` is relative to the top folder. */
export function gitDiffScript(top: string, rel: string): string {
  return [
    `cd ${shq(top)} || exit 3`,
    "base=HEAD; git rev-parse --verify -q HEAD >/dev/null || base=$(git hash-object -t tree /dev/null)",
    `if git ls-files --error-unmatch -- ${shq(rel)} >/dev/null 2>&1; then git -c core.quotepath=off diff "$base" -M -- ${shq(rel)}; else git -c core.quotepath=off diff --no-index -- /dev/null ${shq(rel)}; fi | head -c ${MAX_DIFF}`,
  ].join('\n');
}

/** The unified diff of one file as the app's diff (applied, with its real line numbers). */
export function parseGitDiff(rel: string, out: string): FileDiff | undefined {
  if (!out.trim()) return undefined;
  const operation: FileDiff['operation'] = /^new file mode/m.test(out) ? 'add' : /^deleted file mode/m.test(out) ? 'delete' : /^rename from /m.test(out) ? 'move' : 'modify';
  const oldPath = /^rename from (.*)$/m.exec(out)?.[1];
  if (/^Binary files /m.test(out)) return makeDiff({ path: rel, operation, phase: 'applied', hunks: [], ...(oldPath ? { oldPath } : {}) });
  const body = out.slice(Math.max(0, out.search(/^@@ /m)));
  return makeDiff({ path: rel, operation, phase: 'applied', hunks: parseUnifiedHunks(body), ...(oldPath ? { oldPath } : {}) });
}
