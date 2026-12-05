// Files attached for an agent on an SSH host: copied to ~/.agent-workspace/uploads there (a local shell
// with its own HOME stands in for the host).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { removeChatDocument, uploadChatDocument, uploadsFolder } from '../../src/main/chat-uploads';
import { sshRun, sshRunInput } from '../../src/main/util/ssh';
import { withFiles } from '../../src/renderer/components/Attachments';
import { splitMentions } from '../../src/shared/file-match';

vi.mock('../../src/main/util/ssh', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/util/ssh')>()),
  sshRun: vi.fn(),
  sshRunInput: vi.fn(),
}));

async function bytesOf(input: Buffer | NodeJS.ReadableStream): Promise<Buffer> {
  if (Buffer.isBuffer(input)) return input;
  const chunks: Buffer[] = [];
  for await (const c of input as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/** A "host": commands run in a local shell whose HOME is a fresh folder. */
function fakeHost(opts: { truncate?: boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'amw-upload-home-'));
  const run = (command: string, input?: Buffer) => {
    const r = spawnSync('/bin/sh', ['-c', command], { env: { ...process.env, HOME: home }, input, encoding: 'utf8' });
    return { code: r.status ?? 255, stdout: r.stdout, stderr: r.stderr };
  };
  vi.mocked(sshRun).mockImplementation(async (_host, command) => run(command));
  vi.mocked(sshRunInput).mockImplementation(async (_host, command, input) => {
    const bytes = await bytesOf(input);
    return run(command, opts.truncate ? bytes.subarray(0, -1) : bytes);
  });
  return { home, dir: join(home, '.agent-workspace', 'uploads') };
}

afterEach(() => vi.resetAllMocks());

describe.skipIf(process.platform === 'win32')('files attached for an agent on an SSH host', () => {
  it('go to the uploads folder under their own names, private; a name already there gets " (2)"', async () => {
    const { dir } = fakeHost();
    const bytes = Uint8Array.of(0, 10, 255);
    const first = await uploadChatDocument('h', { name: "Q4's $plan 中文.csv", bytes });
    expect(first).toBe(join(dir, "Q4's $plan 中文.csv"));
    expect(readFileSync(first)).toEqual(Buffer.from(bytes));
    expect(statSync(first).mode & 0o777).toBe(0o600);
    // The same name again (other contents): the first stays as it was.
    const second = await uploadChatDocument('h', { name: "Q4's $plan 中文.csv", bytes: Uint8Array.of(7) });
    expect(second).toBe(join(dir, "Q4's $plan 中文 (2).csv"));
    expect(readFileSync(first)).toEqual(Buffer.from(bytes));
    expect(readFileSync(second)).toEqual(Buffer.of(7));
    expect(readdirSync(dir).filter((n) => n.startsWith('.partial'))).toEqual([]);
  });

  it('streams a file from this computer, large ones too', async () => {
    const { dir } = fakeHost();
    const src = join(mkdtempSync(join(tmpdir(), 'amw-upload-src-')), 'big.bin');
    const big = Buffer.alloc(3_000_000, 7);
    big.write('end', big.length - 3);
    writeFileSync(src, big);
    const path = await uploadChatDocument('h', { name: 'big.bin', path: src });
    expect(path).toBe(join(dir, 'big.bin'));
    expect(readFileSync(path).equals(big)).toBe(true);
    // Given more time than the default for its size.
    expect(vi.mocked(sshRunInput).mock.calls[0][3]).toBeGreaterThanOrEqual(120_000);
  });

  it('keeps nothing of a transfer cut short, and refuses folders and unusable names before connecting', async () => {
    const { dir } = fakeHost({ truncate: true });
    await expect(uploadChatDocument('h', { name: 'doc.pdf', bytes: Uint8Array.of(1, 2) })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
    vi.mocked(sshRunInput).mockClear();
    await expect(uploadChatDocument('h', { name: '../doc.pdf', bytes: Uint8Array.of(1) })).rejects.toThrow('file name');
    await expect(uploadChatDocument('h', { name: 'notes', path: mkdtempSync(join(tmpdir(), 'amw-upload-dir-')) })).rejects.toThrow('is a folder');
    expect(sshRunInput).not.toHaveBeenCalled();
  });

  it('keeps unusual names readable as @-mentions, and sends cards after the text', async () => {
    const { dir } = fakeHost();
    const path = await uploadChatDocument('h', { name: 'review "draft"!', bytes: new TextEncoder().encode('draft') });
    expect(path).toBe(join(dir, 'review _draft_!_'));
    const text = withFiles('Please read these', [
      { path, name: 'review _draft_!_', uploaded: true },
      { path: 'src/a.ts', name: 'a.ts' },
    ]);
    expect(text.startsWith('Please read these\n\n')).toBe(true);
    expect(splitMentions(text).flatMap((p) => (p.path ? [p.path] : []))).toEqual([path, 'src/a.ts']);
    expect(withFiles('hi', [])).toBe('hi');
  });

  it('clears what has sat there for 30 days when the next file comes', async () => {
    const { dir } = fakeHost();
    mkdirSync(dir, { recursive: true });
    const old = join(dir, 'old.txt');
    writeFileSync(old, 'x');
    const longAgo = Date.now() / 1000 - 31 * 86_400;
    utimesSync(old, longAgo, longAgo);
    writeFileSync(join(dir, 'recent.txt'), 'y');
    await uploadChatDocument('h', { name: 'new.txt', bytes: Uint8Array.of(1) });
    expect(existsSync(old)).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['new.txt', 'recent.txt']);
  });

  it('removes an upload taken off a message, and nothing outside the uploads folder', async () => {
    const { home, dir } = fakeHost();
    const path = await uploadChatDocument('h', { name: 'a.txt', bytes: Uint8Array.of(1) });
    await removeChatDocument('h', path);
    expect(existsSync(path)).toBe(false);
    const other = join(home, 'keep.txt');
    writeFileSync(other, 'mine');
    await expect(removeChatDocument('h', other)).rejects.toThrow('Not an uploaded file');
    await expect(removeChatDocument('h', join(dir, '..', 'keep.txt'))).rejects.toThrow();
    expect(existsSync(other)).toBe(true);
    expect(await uploadsFolder('h')).toBe(dir);
  });
});
