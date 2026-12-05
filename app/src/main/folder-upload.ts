// Files the user puts into a folder of an agent's project (dropped on it in the file tree, or "Upload
// files here…"): copied there, on this computer or the agent's host. A name already there is replaced or
// kept beside ("name (2).ext"), as the user chose; a copy cut short leaves nothing behind.
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, link, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { maxChatUploadBytes, maxChatUploadPathBytes } from '../shared/chat-uploads';
import { splitName, uploadName } from './chat-uploads';
import { shq, sshError, sshRun, sshRunInput } from './util/ssh';

export interface UploadSource {
  name: string;
  /** A file on this computer. */
  path?: string;
  /** Bytes with no file behind them (pasted). */
  bytes?: Uint8Array;
}

async function sizeOf(source: UploadSource): Promise<number> {
  if (source.path) {
    const st = await stat(source.path).catch(() => undefined);
    if (!st) throw new Error(`${source.name} is not there any more.`);
    if (st.isDirectory()) throw new Error(`${source.name} is a folder; add the files in it instead.`);
    if (st.size > maxChatUploadPathBytes) throw new Error(`${source.name} is larger than ${maxChatUploadPathBytes / 1_000_000} MB.`);
    return st.size;
  }
  if (!source.bytes) throw new Error('Nothing to upload.');
  if (source.bytes.length > maxChatUploadBytes) throw new Error(`${source.name} is larger than ${maxChatUploadBytes / 1_000_000} MB.`);
  return source.bytes.length;
}

/** The names among `names` already in `dir` (to ask whether to replace them). */
export async function existingNames(dir: string, names: string[], host?: string): Promise<string[]> {
  if (!host) return names.filter((n) => existsSync(join(dir, n)));
  const script = [`cd -- ${shq(dir)} || exit 3`, ...names.map((n) => `[ -e ${shq(n)} ] && printf '%s\\n' ${shq(n)}`), 'exit 0'].join('\n');
  const r = await sshRun(host, `sh -c ${shq(script)}`, 20_000);
  if (r.code !== 0) throw new Error(sshError(host, r.stderr));
  return r.stdout.split('\n').filter((n) => names.includes(n));
}

/** Copies a file into `dir` (a folder of the agent's project); returns its path there. */
export async function uploadToFolder(dir: string, source: UploadSource, opts: { replace: boolean; host?: string }): Promise<string> {
  const name = uploadName(source.name);
  const size = await sizeOf(source);
  return opts.host ? toHost(opts.host, dir, name, size, source, opts.replace) : toLocal(dir, name, source, opts.replace);
}

async function toLocal(dir: string, name: string, source: UploadSource, replace: boolean): Promise<string> {
  const st = await stat(dir).catch(() => undefined);
  if (!st?.isDirectory()) throw new Error('That folder is not there any more.');
  const tmp = join(dir, `.amw-upload.${randomBytes(4).toString('hex')}`);
  try {
    if (source.path) await copyFile(source.path, tmp);
    else await writeFile(tmp, source.bytes!);
    if (replace) {
      const target = join(dir, name);
      await rename(tmp, target);
      return target;
    }
    // Its own name, else the first free "name (n).ext": link never replaces a file.
    const [base, ext] = splitName(name);
    for (let i = 1; i < 1000; i++) {
      const target = join(dir, i === 1 ? name : `${base} (${i})${ext}`);
      try {
        await link(tmp, target);
        return target;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    throw new Error(`Too many files named ${name} in ${dirname(join(dir, name))}.`);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function toHost(host: string, dir: string, name: string, size: number, source: UploadSource, replace: boolean): Promise<string> {
  const [base, ext] = splitName(name);
  const MARK = 'AMW_UPLOADED=';
  const script = [
    `dir=${shq(dir)}`,
    '[ -d "$dir" ] || { echo "That folder is not there any more." >&2; exit 4; }',
    'tmp=$(mktemp "$dir/.amw-upload.XXXXXXXX") || exit 1',
    `trap 'rm -f -- "$tmp"' EXIT`,
    "trap 'exit 1' HUP INT TERM",
    'cat > "$tmp" || exit 1',
    `[ "$(wc -c < "$tmp" | tr -d "[:space:]")" = "${size}" ] || exit 1`,
    // mktemp makes it private; a file in the project gets the usual permissions.
    `chmod "$(printf '%o' $(( 0666 & ~0$(umask) )))" "$tmp" 2>/dev/null`,
    replace
      ? `f="$dir"/${shq(name)}; mv -f -- "$tmp" "$f" || exit 1`
      : [
          'i=1',
          'while :; do',
          `  if [ "$i" -eq 1 ]; then f="$dir"/${shq(name)}; else f="$dir"/${shq(base)}" ($i)"${shq(ext)}; fi`,
          '  ln -- "$tmp" "$f" 2>/dev/null && break',
          '  [ -e "$f" ] || { mv -n -- "$tmp" "$f" 2>/dev/null && [ ! -e "$tmp" ] && break; }',
          '  i=$((i + 1)); [ "$i" -gt 999 ] && exit 1',
          'done',
        ].join('\n'),
    `printf '${MARK}%s\\n' "$f"`,
  ].join('\n');
  const input = source.path ? createReadStream(source.path) : Buffer.from(source.bytes!);
  const r = await sshRunInput(host, `sh -c ${shq(script)}`, input, Math.max(120_000, Math.ceil(size / 50)));
  if (r.code === 4) throw new Error('That folder is not there any more.');
  if (r.code !== 0) throw new Error(sshError(host, r.stderr) || `Could not copy ${source.name} to ${host}.`);
  const path = r.stdout
    .split('\n')
    .findLast((l) => l.startsWith(MARK))
    ?.slice(MARK.length);
  if (!path?.startsWith('/')) throw new Error(`The upload on ${host} did not return a usable file path.`);
  return path;
}

/** Writes a folder as a zip to stdout, in Python: for hosts without the zip command (python3 nearly always is there). */
const PY_ZIP = String.raw`import os, sys, zipfile
root = sys.argv[1]
with zipfile.ZipFile(sys.stdout.buffer, 'w', zipfile.ZIP_DEFLATED) as z:
    for d, dirs, files in os.walk(root):
        dirs.sort()
        z.write(d)
        for f in sorted(files):
            p = os.path.join(d, f)
            if os.path.isfile(p):
                z.write(p)
`;

/**
 * The command that writes a file (as it is) or a folder (as a zip, which every desktop opens) to stdout on a
 * host: the zip command when it is there, else Python.
 */
export function downloadCommand(path: string, dir: boolean): string {
  if (!dir) return `cat -- ${shq(path)}`;
  const parent = path.replace(/\/+$/, '').replace(/\/[^/]+$/, '') || '/';
  const name = path.replace(/\/+$/, '').split('/').pop() || '.';
  return [
    `cd -- ${shq(parent)} || exit 3`,
    `if command -v zip >/dev/null 2>&1; then exec zip -qry - ${shq(name)}`,
    `elif command -v python3 >/dev/null 2>&1; then exec python3 -c ${shq(PY_ZIP)} ${shq(name)}`,
    `else echo 'Neither zip nor python3 is installed there, so the folder cannot be packed.' >&2; exit 5; fi`,
  ].join('\n');
}

// ---- moving, renaming and new folders in the agent's folder (the file tree)

export type OnConflict = 'fail' | 'replace' | 'keep';

const MOVE_ERRORS: Record<number, string> = {
  4: 'That file is not there any more.',
  5: 'That folder is not there any more.',
  6: 'A folder cannot go inside itself.',
  7: 'There is already a file with that name.',
  8: 'A folder cannot be replaced; keep both instead.',
};

/** The first "name (n).ext" not taken in `dir`, by a test of existence. */
function freeName(name: string, taken: (n: string) => boolean): string {
  if (!taken(name)) return name;
  const [base, ext] = splitName(name);
  for (let i = 2; i < 1000; i++) if (!taken(`${base} (${i})${ext}`)) return `${base} (${i})${ext}`;
  throw new Error(`Too many files named ${name}.`);
}

/**
 * Moves `from` into folder `dir` as `name` (a rename when `dir` is its own folder); a name already there
 * fails, is replaced (files only) or kept beside. Returns its new path.
 */
export async function moveEntry(from: string, dir: string, name: string, onConflict: OnConflict, host?: string): Promise<string> {
  const safe = uploadName(name);
  if (host) return moveOnHost(host, from, dir, safe, onConflict);
  const { lstat, rename } = await import('node:fs/promises');
  const src = await lstat(from).catch(() => undefined);
  if (!src) throw new Error(MOVE_ERRORS[4]);
  const st = await stat(dir).catch(() => undefined);
  if (!st?.isDirectory()) throw new Error(MOVE_ERRORS[5]);
  if (`${dir}/`.startsWith(`${from}/`)) throw new Error(MOVE_ERRORS[6]);
  let target = join(dir, safe);
  if (target === from) return from;
  const there = await lstat(target).catch(() => undefined);
  if (there) {
    if (onConflict === 'fail') throw new Error(MOVE_ERRORS[7]);
    if (onConflict === 'replace') {
      if (there.isDirectory() || src.isDirectory()) throw new Error(MOVE_ERRORS[8]);
    } else target = join(dir, freeName(safe, (n) => existsSync(join(dir, n))));
  }
  await rename(from, target);
  return target;
}

async function moveOnHost(host: string, from: string, dir: string, name: string, onConflict: OnConflict): Promise<string> {
  const [base, ext] = splitName(name);
  const MARK = 'AMW_MOVED=';
  const script = [
    `from=${shq(from)}; dir=${shq(dir)}`,
    '[ -e "$from" ] || [ -L "$from" ] || exit 4',
    '[ -d "$dir" ] || exit 5',
    'case "$dir/" in "$from"/*) exit 6;; esac',
    `t="$dir"/${shq(name)}`,
    `[ "$t" = "$from" ] && { printf '${MARK}%s\\n' "$t"; exit 0; }`,
    'if [ -e "$t" ] || [ -L "$t" ]; then',
    onConflict === 'fail'
      ? '  exit 7'
      : onConflict === 'replace'
        ? '  { [ -d "$t" ] || [ -d "$from" ]; } && exit 8\n  mv -f -- "$from" "$t" || exit 1'
        : `  i=2\n  while t="$dir"/${shq(base)}" ($i)"${shq(ext)}; [ -e "$t" ] || [ -L "$t" ]; do i=$((i + 1)); [ "$i" -gt 999 ] && exit 1; done\n  mv -- "$from" "$t" || exit 1`,
    'else',
    '  mv -- "$from" "$t" || exit 1',
    'fi',
    `printf '${MARK}%s\\n' "$t"`,
  ].join('\n');
  const r = await sshRun(host, `sh -c ${shq(script)}`, 30_000);
  if (MOVE_ERRORS[r.code]) throw new Error(MOVE_ERRORS[r.code]);
  if (r.code !== 0) throw new Error(sshError(host, r.stderr) || 'Could not move it.');
  const path = r.stdout
    .split('\n')
    .findLast((l) => l.startsWith(MARK))
    ?.slice(MARK.length);
  if (!path?.startsWith('/')) throw new Error('The move did not return a usable path.');
  return path;
}

/** A new, empty folder in `dir` named `name` (or "name 2"… when taken); its path. */
export async function makeFolder(dir: string, name: string, host?: string): Promise<string> {
  const safe = uploadName(name);
  if (host) {
    const MARK = 'AMW_MADE=';
    const script = [`dir=${shq(dir)}`, '[ -d "$dir" ] || exit 5', `n=${shq(safe)}; t="$dir/$n"; i=2`, 'while ! mkdir -- "$t" 2>/dev/null; do [ -e "$t" ] || exit 1; t="$dir/$n $i"; i=$((i + 1)); [ "$i" -gt 999 ] && exit 1; done', `printf '${MARK}%s\\n' "$t"`].join('\n');
    const r = await sshRun(host, `sh -c ${shq(script)}`, 20_000);
    if (MOVE_ERRORS[r.code]) throw new Error(MOVE_ERRORS[r.code]);
    if (r.code !== 0) throw new Error(sshError(host, r.stderr) || 'Could not make the folder.');
    const path = r.stdout
      .split('\n')
      .findLast((l) => l.startsWith(MARK))
      ?.slice(MARK.length);
    if (!path?.startsWith('/')) throw new Error('The new folder did not return a usable path.');
    return path;
  }
  const { mkdir } = await import('node:fs/promises');
  const st = await stat(dir).catch(() => undefined);
  if (!st?.isDirectory()) throw new Error(MOVE_ERRORS[5]);
  for (let i = 1; i < 1000; i++) {
    const target = join(dir, i === 1 ? safe : `${safe} ${i}`);
    try {
      await mkdir(target);
      return target;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`Too many folders named ${safe}.`);
}

// ---- deleting from the file tree: on a host, into a trash folder there (Undo puts it back; 30 days)

/** The trash folder on a host, under its user's home. */
export const TRASH_DIR = '.agent-workspace/trash';
const TRASH_MARK = 'AMW_TRASHED=';

/**
 * Moves a file or folder on a host into ~/.agent-workspace/trash there (a folder of its own per deletion, so
 * names never clash) and returns where it went, to put it back. What has been there for 30 days goes.
 */
export async function trashOnHost(host: string, path: string): Promise<string> {
  const script = [
    `f=${shq(path)}`,
    '[ -e "$f" ] || [ -L "$f" ] || exit 4',
    `dir="$HOME"/${TRASH_DIR}`,
    '(umask 077; mkdir -p -- "$dir") || exit 1',
    'find "$dir" -mindepth 1 -maxdepth 1 -mtime +30 -exec rm -rf -- {} + 2>/dev/null',
    'slot=$(mktemp -d "$dir/XXXXXXXX") || exit 1',
    'mv -- "$f" "$slot"/ || { rmdir -- "$slot"; exit 1; }',
    `printf '${TRASH_MARK}%s\\n' "$slot/\${f##*/}"`,
  ].join('\n');
  // A folder on another disk is copied across: given time.
  const r = await sshRun(host, `sh -c ${shq(script)}`, 600_000);
  if (MOVE_ERRORS[r.code]) throw new Error(MOVE_ERRORS[r.code]);
  if (r.code !== 0) throw new Error(sshError(host, r.stderr) || 'Could not delete it.');
  const trashed = r.stdout
    .split('\n')
    .findLast((l) => l.startsWith(TRASH_MARK))
    ?.slice(TRASH_MARK.length);
  if (!trashed?.startsWith('/')) throw new Error('The deletion did not return a usable path.');
  return trashed;
}

/** Puts back what trashOnHost moved away (Undo): to `path`, unless something has taken its place. */
export async function restoreOnHost(host: string, trashed: string, path: string): Promise<void> {
  const script = [
    `t=${shq(trashed)}; f=${shq(path)}`,
    `dir="$HOME"/${TRASH_DIR}`,
    // Only what is in the trash folder, one deletion's folder down.
    'case "$t" in "$dir"/*/*/*) exit 9;; "$dir"/?*/?*) ;; *) exit 9;; esac',
    '[ -e "$t" ] || [ -L "$t" ] || exit 4',
    '{ [ -e "$f" ] || [ -L "$f" ]; } && exit 7',
    '[ -d "${f%/*}" ] || exit 5',
    'mv -- "$t" "$f" || exit 1',
    'rmdir -- "${t%/*}" 2>/dev/null; exit 0',
  ].join('\n');
  const r = await sshRun(host, `sh -c ${shq(script)}`, 600_000);
  if (r.code === 9) throw new Error('Not something this app deleted.');
  if (MOVE_ERRORS[r.code]) throw new Error(MOVE_ERRORS[r.code]);
  if (r.code !== 0) throw new Error(sshError(host, r.stderr) || 'Could not put it back.');
}
