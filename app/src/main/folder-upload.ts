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
