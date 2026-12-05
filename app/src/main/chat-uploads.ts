// Files attached to a message for an agent on an SSH host: copied to one folder there,
// ~/.agent-workspace/uploads, under their own names (a name already taken gets " (2)", " (3)"…, so a file
// an earlier message points at is never replaced). Every agent on the host may read that folder; what has
// sat there for 30 days is cleared when the next file comes. Agents on this computer read files in place.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { maxChatUploadBytes, maxChatUploadPathBytes } from '../shared/chat-uploads';
import { shq, sshError, sshRun, sshRunInput } from './util/ssh';

/** The folder on a host, under its user's home. */
export const UPLOADS_DIR = '.agent-workspace/uploads';
const MARK = 'AMW_CHAT_UPLOAD=';

/** A name the folder can hold and an @-mention can carry. */
export function uploadName(filename: string): string {
  if (!filename || filename === '.' || filename === '..' || /[/\u0000-\u001f\u007f]/.test(filename)) throw new Error('The file name cannot be used on the SSH host.');
  // Quotes and backslashes would end the mention; punctuation at the end would be read as the sentence's.
  const name = filename.replace(/["\\]/g, '_').replace(/[.,;:!?)）。，；：！？]$/u, '$&_');
  if (Buffer.byteLength(name) > 255) throw new Error('The file name cannot be used on the SSH host.');
  return name;
}

/** "report.pdf" → ["report", ".pdf"]: where " (2)" goes. */
export function splitName(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/**
 * Copies a file to the host's uploads folder and returns its path there. From a file on this computer
 * (`path`, streamed: large files are fine) or from bytes (pasted, with no file behind them).
 */
export async function uploadChatDocument(host: string, source: { name: string; path?: string; bytes?: Uint8Array }): Promise<string> {
  const name = uploadName(source.name);
  let size: number;
  if (source.path) {
    const st = await stat(source.path).catch(() => undefined);
    if (!st) throw new Error(`${source.name} is not there any more.`);
    if (st.isDirectory()) throw new Error(`${source.name} is a folder; add the files in it instead.`);
    size = st.size;
    if (size > maxChatUploadPathBytes) throw new Error(`${source.name} is larger than ${maxChatUploadPathBytes / 1_000_000} MB.`);
  } else if (source.bytes) {
    size = source.bytes.length;
    if (size > maxChatUploadBytes) throw new Error(`${source.name} is larger than ${maxChatUploadBytes / 1_000_000} MB.`);
  } else throw new Error('Nothing to upload.');
  const [base, ext] = splitName(name);
  const script = [
    'umask 077',
    `dir="$HOME"/${UPLOADS_DIR}`,
    'mkdir -p -- "$dir" || exit 1',
    // What has been there for 30 days goes (and anything an interrupted upload left).
    'find "$dir" -maxdepth 1 -type f -mtime +30 -exec rm -f -- {} + 2>/dev/null',
    'tmp=$(mktemp "$dir/.partial.XXXXXXXX") || exit 1',
    `trap 'rm -f -- "$tmp"' EXIT`,
    "trap 'exit 1' HUP INT TERM",
    'cat > "$tmp" || exit 1',
    `[ "$(wc -c < "$tmp" | tr -d "[:space:]")" = "${size}" ] || exit 1`,
    // Its own name, else the first free "name (n).ext": made with ln, which never replaces a file.
    'i=1',
    'while :; do',
    `  if [ "$i" -eq 1 ]; then f="$dir"/${shq(name)}; else f="$dir"/${shq(base)}" ($i)"${shq(ext)}; fi`,
    '  ln -- "$tmp" "$f" 2>/dev/null && break',
    '  [ -e "$f" ] || { mv -n -- "$tmp" "$f" 2>/dev/null && [ ! -e "$tmp" ] && break; }',
    '  i=$((i + 1)); [ "$i" -gt 999 ] && exit 1',
    'done',
    `printf '${MARK}%s\\n' "$f"`,
  ].join('\n');
  // At least 50 kB/s, and never less than two minutes.
  const timeout = Math.max(120_000, Math.ceil(size / 50));
  const input = source.path ? createReadStream(source.path) : Buffer.from(source.bytes!);
  const result = await sshRunInput(host, `sh -c ${shq(script)}`, input, timeout);
  if (result.code !== 0) throw new Error(sshError(host, result.stderr) || `Could not copy ${source.name} to ${host}.`);
  const path = result.stdout
    .split('\n')
    .findLast((line) => line.startsWith(MARK))
    ?.slice(MARK.length);
  if (!path?.startsWith('/') || /["\u0000-\u001f\u007f]/.test(path)) throw new Error(`The upload on ${host} did not return a usable file path.`);
  return path;
}

/** Removes a file this app put in the host's uploads folder (an attachment taken off before sending); nothing else. */
export async function removeChatDocument(host: string, path: string): Promise<void> {
  if (!path.startsWith('/') || /[\u0000-\u001f\u007f]/.test(path)) throw new Error('Not an uploaded file.');
  const script = [`f=${shq(path)}`, `dir="$HOME"/${UPLOADS_DIR}`, 'case "$f" in "$dir"/*/*|"$dir"/.*) exit 3;; "$dir"/?*) rm -f -- "$f";; *) exit 3;; esac'].join('\n');
  const r = await sshRun(host, `sh -c ${shq(script)}`, 30_000);
  if (r.code === 3) throw new Error('Not an uploaded file.');
  if (r.code !== 0) throw new Error(sshError(host, r.stderr));
}

/** The uploads folder on a host, made if missing: every agent there may read it (its CLI is told so). */
export async function uploadsFolder(host: string): Promise<string | undefined> {
  const r = await sshRun(host, `sh -c ${shq(`d="$HOME"/${UPLOADS_DIR}; (umask 077; mkdir -p -- "$d") && printf '%s' "$d"`)}`, 15_000).catch(() => undefined);
  const dir = r?.code === 0 ? r.stdout.trim() : '';
  return dir.startsWith('/') ? dir : undefined;
}
