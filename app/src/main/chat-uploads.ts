import { maxChatUploadBytes } from '../shared/chat-uploads';
import { shq, sshError, sshRunInput } from './util/ssh';

const uploadPathPrefix = 'AMW_CHAT_UPLOAD=';

/** Store each selected document separately so a retry cannot overwrite another attachment. */
export async function uploadChatDocument(
  host: string,
  filename: string,
  bytes: Uint8Array,
): Promise<string> {
  if (!filename || filename === '.' || filename === '..' || /[\/\u0000-\u001f\u007f]/.test(filename)) {
    throw new Error('The file name cannot be used on the SSH host.');
  }
  // Keep the uploaded path representable by the composer's @-mention parser.
  const name = filename.replace(/["\\]/g, '_').replace(/[.,;:!?)）。，；：！？]$/u, '$&_');
  if (Buffer.byteLength(name) > 255) throw new Error('The file name cannot be used on the SSH host.');
  if (bytes.length > maxChatUploadBytes) throw new Error('This file exceeds 20 MB.');

  const script = [
    'umask 077',
    'root="$HOME/.agent-workspace/chat-uploads"',
    'mkdir -p -- "$root" || exit 1',
    'folder=$(mktemp -d "$root/upload.XXXXXXXXXX") || exit 1',
    `file="$folder"/${shq(name)}`,
    `trap 'rm -f -- "$file"; rmdir -- "$folder"' EXIT`,
    "trap 'exit 1' HUP INT TERM",
    'cat > "$file" || exit 1',
    `[ "$(wc -c < "$file" | tr -d "[:space:]")" = "${bytes.length}" ] || exit 1`,
    'trap - EXIT HUP INT TERM',
    `printf '${uploadPathPrefix}%s\\n' "$file"`,
  ].join('\n');
  const result = await sshRunInput(host, `sh -c ${shq(script)}`, Buffer.from(bytes));
  if (result.code !== 0) throw new Error(sshError(host, result.stderr));
  const path = result.stdout.split('\n').findLast((line) => line.startsWith(uploadPathPrefix))
    ?.slice(uploadPathPrefix.length);
  if (!path?.startsWith('/') || /["\u0000-\u001f\u007f]/.test(path)) {
    throw new Error(`The upload on ${host} did not return a usable file path.`);
  }
  return path;
}
