import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadChatDocument } from '../../src/main/chat-uploads';
import { sshRunInput } from '../../src/main/util/ssh';
import { addChatUploadMentions } from '../../src/shared/chat-uploads';
import { splitMentions } from '../../src/shared/file-match';

vi.mock('../../src/main/util/ssh', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/main/util/ssh')>(),
  sshRunInput: vi.fn(),
}));

const roots: string[] = [];
function fakeHost(truncate = false) {
  const home = mkdtempSync(join(tmpdir(), 'amw-upload-test-'));
  roots.push(home);
  vi.mocked(sshRunInput).mockImplementation(async (_host, command, input) => {
    const result = spawnSync('/bin/sh', ['-c', command], {
      env: { ...process.env, HOME: home },
      input: truncate ? input.subarray(0, -1) : input,
      encoding: 'utf8',
    });
    return { code: result.status ?? 255, stdout: result.stdout, stderr: result.stderr };
  });
  return home;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.resetAllMocks();
});

describe('SSH chat documents', () => {
  it.skipIf(process.platform === 'win32')('preserves bytes and filenames in private, separate uploads and adds readable draft mentions', async () => {
    fakeHost();
    const name = "Q4's $plan 中文.csv";
    const bytes = Uint8Array.of(0, 10, 255);
    const paths: string[] = [];
    const draft: string[] = [];
    await addChatUploadMentions(
      [new File([bytes], name), new File([bytes], name)],
      async (name, bytes) => {
        const path = await uploadChatDocument('test-host', name, bytes);
        paths.push(path);
        return path;
      },
      (mention) => draft.push(mention),
    );
    expect(paths).toHaveLength(2);
    expect(paths[0]).not.toBe(paths[1]);
    for (const path of paths) {
      expect(basename(path)).toBe(name);
      expect(readFileSync(path)).toEqual(Buffer.from(bytes));
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(splitMentions(draft.join('')).flatMap((part) => part.path ? [part.path] : [])).toEqual(paths);
    expect(vi.mocked(sshRunInput).mock.calls.map(([host]) => host)).toEqual(['test-host', 'test-host']);
  });

  it.skipIf(process.platform === 'win32')('discards a truncated upload and rejects paths before contacting SSH', async () => {
    const home = fakeHost(true);
    await expect(uploadChatDocument('test-host', 'document.pdf', Uint8Array.of(1, 2))).rejects.toThrow();
    expect(readdirSync(join(home, '.agent-workspace', 'chat-uploads'))).toEqual([]);
    await expect(uploadChatDocument('test-host', '../document.pdf', Uint8Array.of(1))).rejects.toThrow('file name');
    expect(sshRunInput).toHaveBeenCalledTimes(1);
  });

  it.skipIf(process.platform === 'win32')('keeps unusual file names readable as mentions', async () => {
    fakeHost();
    const name = 'review "draft"!';
    const append = vi.fn();
    await addChatUploadMentions(
      [new File(['draft'], name)],
      (filename, bytes) => uploadChatDocument('test-host', filename, bytes),
      append,
    );
    const path = splitMentions(append.mock.calls[0][0]).find((part) => part.path)?.path;
    expect(basename(path!)).toBe('review _draft_!_');
    expect(readFileSync(path!, 'utf8')).toBe('draft');
  });

  it('keeps completed mentions when a later file fails', async () => {
    const append = vi.fn();
    const first = new File(['first'], 'first.pdf');
    const second = new File(['second'], 'second.pdf');
    const upload = vi.fn().mockResolvedValueOnce('/remote/first.pdf').mockRejectedValueOnce(new Error('SSH unavailable'));
    await expect(addChatUploadMentions([first, second], upload, append)).rejects.toThrow('SSH unavailable');
    expect(append.mock.calls).toEqual([['@"/remote/first.pdf" ']]);
  });
});
