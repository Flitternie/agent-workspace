// Files put in a folder of an agent's project from the file tree: on this computer, and on a host (a
// local shell with its own HOME stands in for it); kept beside or replacing a file of the same name.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadCommand, existingNames, makeFolder, moveEntry, restoreOnHost, trashOnHost, uploadToFolder } from '../../src/main/folder-upload';
import { sshRun, sshRunInput } from '../../src/main/util/ssh';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';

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

function fakeHost() {
  const run = (command: string, input?: Buffer) => {
    const r = spawnSync('/bin/sh', ['-c', command], { input, encoding: 'utf8' });
    return { code: r.status ?? 255, stdout: r.stdout, stderr: r.stderr };
  };
  vi.mocked(sshRun).mockImplementation(async (_h, command) => run(command));
  vi.mocked(sshRunInput).mockImplementation(async (_h, command, input) => run(command, await bytesOf(input)));
}

afterEach(() => vi.resetAllMocks());

describe.skipIf(process.platform === 'win32').each([
  ['on this computer', undefined],
  ['on an SSH host', 'h'],
] as const)('a file put in a project folder %s', (_where, host) => {
  const setup = () => {
    if (host) fakeHost();
    const dir = mkdtempSync(join(tmpdir(), 'amw-folder-up-'));
    return dir;
  };

  it('goes in under its name; with the name taken it is kept beside, or replaces it', async () => {
    const dir = setup();
    const first = await uploadToFolder(dir, { name: 'data.csv', bytes: new TextEncoder().encode('a,b\n') }, { replace: false, host });
    expect(first).toBe(join(dir, 'data.csv'));
    expect(await existingNames(dir, ['data.csv', 'other.csv'], host)).toEqual(['data.csv']);
    const beside = await uploadToFolder(dir, { name: 'data.csv', bytes: new TextEncoder().encode('new\n') }, { replace: false, host });
    expect(beside).toBe(join(dir, 'data (2).csv'));
    expect(readFileSync(first, 'utf8')).toBe('a,b\n');
    const replaced = await uploadToFolder(dir, { name: 'data.csv', bytes: new TextEncoder().encode('replaced\n') }, { replace: true, host });
    expect(replaced).toBe(first);
    expect(readFileSync(first, 'utf8')).toBe('replaced\n');
    // Nothing half-written is left, and the file has the folder's usual permissions (not private).
    expect(readdirSync(dir).sort()).toEqual(['data (2).csv', 'data.csv']);
    expect(statSync(first).mode & 0o044).not.toBe(0);
  });

  it('streams a file from this computer, and refuses a folder that is gone', async () => {
    const dir = setup();
    const src = join(mkdtempSync(join(tmpdir(), 'amw-folder-src-')), 'big.bin');
    const big = Buffer.alloc(2_000_000, 3);
    writeFileSync(src, big);
    const path = await uploadToFolder(dir, { name: 'big.bin', path: src }, { replace: false, host });
    expect(readFileSync(path).equals(big)).toBe(true);
    await expect(uploadToFolder(join(dir, 'missing'), { name: 'a.txt', bytes: Uint8Array.of(1) }, { replace: false, host })).rejects.toThrow('not there any more');
  });
});

describe('the workspace', () => {
  it('puts files only in the agent’s own folder', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-folder-ws-'));
    const trashed: string[] = [];
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '', trashItem: async (p) => void trashed.push(p) });
    try {
      const repo = mkdtempSync(join(tmpdir(), 'amw-folder-repo-'));
      mkdirSync(join(repo, 'data'));
      writeFileSync(join(repo, 'README.md'), 'x');
      execFileSync('git', ['init', '-q'], { cwd: repo });
      const p = await ws.addProject(repo, 'shop');
      const task = await ws.createTask({ projectId: p.projectId, provider: 'mock', isolate: false });
      // Folders as the tree shows them: under the agent's folder.
      const data = join(task.cwd, 'data');
      const path = await ws.uploadToFolder(task.taskId, data, { name: 'a.txt', bytes: Uint8Array.of(65) }, false);
      expect(readFileSync(path, 'utf8')).toBe('A');
      expect(await ws.existingNames(task.taskId, data, ['a.txt'])).toEqual(['a.txt']);
      await expect(ws.uploadToFolder(task.taskId, mkdtempSync(join(tmpdir(), 'amw-elsewhere-')), { name: 'b.txt', bytes: Uint8Array.of(66) }, false)).rejects.toThrow();
      await expect(ws.uploadToFolder(task.taskId, join(task.cwd, '..'), { name: 'b.txt', bytes: Uint8Array.of(66) }, false)).rejects.toThrow();
      // Deleting goes to the Trash (here a stand-in), never the agent's folder itself.
      await ws.deleteEntry(task.taskId, path);
      expect(trashed).toEqual([path]);
      await expect(ws.deleteEntry(task.taskId, task.cwd)).rejects.toThrow('stays where it is');
    } finally {
      await ws.shutdown();
    }
  });
});

describe.skipIf(process.platform === 'win32')('a folder downloaded from a host', () => {
  /** The names in a zip, read with Python (as any unzip would). */
  const zipNames = (zip: string) => execFileSync('python3', ['-c', 'import sys, zipfile; print("\\n".join(sorted(zipfile.ZipFile(sys.argv[1]).namelist())))', zip], { encoding: 'utf8' }).trim().split('\n');

  it.each([
    ['with the zip command', false],
    // No zip on PATH, only python3: Python packs it.
    ['with Python only', true],
  ])('comes as a zip %s', (_how, pythonOnly) => {
    const root = mkdtempSync(join(tmpdir(), 'amw-zip-'));
    mkdirSync(join(root, 'results', 'plots'), { recursive: true });
    writeFileSync(join(root, 'results', 'metrics.csv'), 'epoch,loss\n1,0.9\n');
    writeFileSync(join(root, 'results', 'plots', 'loss.svg'), '<svg/>');
    let path = process.env.PATH ?? '';
    if (pythonOnly) {
      const bin = mkdtempSync(join(tmpdir(), 'amw-zip-bin-'));
      symlinkSync(execFileSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).trim(), join(bin, 'python3'));
      path = bin;
    }
    const zip = join(root, 'out.zip');
    const r = spawnSync('/bin/sh', ['-c', `${downloadCommand(join(root, 'results'), true)} > ${JSON.stringify(zip)}`], { env: { ...process.env, PATH: path }, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const names = zipNames(zip).map((n) => n.replace(/\/$/, ''));
    expect(names).toEqual(expect.arrayContaining(['results/metrics.csv', 'results/plots/loss.svg']));
    expect(names.every((n) => n.startsWith('results'))).toBe(true);
  });
});

describe.skipIf(process.platform === 'win32').each([
  ['on this computer', undefined],
  ['on an SSH host', 'h'],
] as const)('moving and renaming in a project %s', (_where, host) => {
  const setup = () => {
    if (host) fakeHost();
    const dir = mkdtempSync(join(tmpdir(), 'amw-move-'));
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'data'));
    writeFileSync(join(dir, 'a.csv'), 'a');
    writeFileSync(join(dir, 'data', 'a.csv'), 'old');
    return dir;
  };

  it('moves into a folder, renames, and treats a taken name as asked', async () => {
    const dir = setup();
    // Taken there: fails unless kept beside or replaced.
    await expect(moveEntry(join(dir, 'a.csv'), join(dir, 'data'), 'a.csv', 'fail', host)).rejects.toThrow('already a file');
    const beside = await moveEntry(join(dir, 'a.csv'), join(dir, 'data'), 'a.csv', 'keep', host);
    expect(beside).toBe(join(dir, 'data', 'a (2).csv'));
    expect(readFileSync(join(dir, 'data', 'a.csv'), 'utf8')).toBe('old');
    const replaced = await moveEntry(beside, join(dir, 'data'), 'a.csv', 'replace', host);
    expect(replaced).toBe(join(dir, 'data', 'a.csv'));
    expect(readFileSync(replaced, 'utf8')).toBe('a');
    // A rename is a move within its own folder.
    const renamed = await moveEntry(replaced, join(dir, 'data'), 'b.csv', 'fail', host);
    expect(readdirSync(join(dir, 'data'))).toEqual(['b.csv']);
    // And back again (what Undo does).
    expect(await moveEntry(renamed, dir, 'a.csv', 'fail', host)).toBe(join(dir, 'a.csv'));
  });

  it('never puts a folder inside itself, never replaces a folder, and numbers new folders', async () => {
    const dir = setup();
    await expect(moveEntry(join(dir, 'src'), join(dir, 'src'), 'src', 'fail', host)).rejects.toThrow('inside itself');
    mkdirSync(join(dir, 'src', 'deep'));
    await expect(moveEntry(join(dir, 'src'), join(dir, 'src', 'deep'), 'src', 'fail', host)).rejects.toThrow('inside itself');
    mkdirSync(join(dir, 'data', 'src'));
    await expect(moveEntry(join(dir, 'src'), join(dir, 'data'), 'src', 'replace', host)).rejects.toThrow('cannot be replaced');
    expect(await moveEntry(join(dir, 'src'), join(dir, 'data'), 'src', 'keep', host)).toBe(join(dir, 'data', 'src (2)'));
    expect(existsSync(join(dir, 'data', 'src (2)', 'deep'))).toBe(true);
    expect(await makeFolder(dir, 'New folder', host)).toBe(join(dir, 'New folder'));
    expect(await makeFolder(dir, 'New folder', host)).toBe(join(dir, 'New folder 2'));
    await expect(moveEntry(join(dir, 'gone.txt'), dir, 'x.txt', 'fail', host)).rejects.toThrow('not there any more');
  });
});

describe.skipIf(process.platform === 'win32')('deleting on an SSH host', () => {
  /** A host whose HOME is a fresh folder (its trash folder is there, never the real one). */
  const hostWithHome = () => {
    const home = mkdtempSync(join(tmpdir(), 'amw-trash-home-'));
    const run = (command: string) => {
      const r = spawnSync('/bin/sh', ['-c', command], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
      return { code: r.status ?? 255, stdout: r.stdout, stderr: r.stderr };
    };
    vi.mocked(sshRun).mockImplementation(async (_h, command) => run(command));
    return { home, trash: join(home, '.agent-workspace', 'trash') };
  };

  it('goes to the trash folder there, and Undo puts it back', async () => {
    const { trash } = hostWithHome();
    const proj = mkdtempSync(join(tmpdir(), 'amw-trash-proj-'));
    mkdirSync(join(proj, 'results', 'plots'), { recursive: true });
    writeFileSync(join(proj, 'results', 'plots', 'a.svg'), '<svg/>');
    writeFileSync(join(proj, 'notes.md'), 'n');
    const t1 = await trashOnHost('h', join(proj, 'results'));
    const t2 = await trashOnHost('h', join(proj, 'notes.md'));
    expect(existsSync(join(proj, 'results'))).toBe(false);
    expect(t1.startsWith(`${trash}/`)).toBe(true);
    expect(readFileSync(join(t1, 'plots', 'a.svg'), 'utf8')).toBe('<svg/>');
    await restoreOnHost('h', t1, join(proj, 'results'));
    expect(readFileSync(join(proj, 'results', 'plots', 'a.svg'), 'utf8')).toBe('<svg/>');
    // Something has taken its place: not put back over it.
    writeFileSync(join(proj, 'notes.md'), 'new');
    await expect(restoreOnHost('h', t2, join(proj, 'notes.md'))).rejects.toThrow('already');
    expect(readFileSync(join(proj, 'notes.md'), 'utf8')).toBe('new');
    // Only from the trash folder.
    await expect(restoreOnHost('h', join(proj, 'notes.md'), join(proj, 'x.md'))).rejects.toThrow('Not something this app deleted');
    await expect(trashOnHost('h', join(proj, 'gone'))).rejects.toThrow('not there any more');
  });

  it('clears what has been in the trash for 30 days', async () => {
    const { trash } = hostWithHome();
    mkdirSync(join(trash, 'oldslot'), { recursive: true });
    writeFileSync(join(trash, 'oldslot', 'x'), 'x');
    const longAgo = Date.now() / 1000 - 31 * 86_400;
    utimesSync(join(trash, 'oldslot'), longAgo, longAgo);
    const proj = mkdtempSync(join(tmpdir(), 'amw-trash-proj-'));
    writeFileSync(join(proj, 'a.txt'), 'a');
    await trashOnHost('h', join(proj, 'a.txt'));
    expect(existsSync(join(trash, 'oldslot'))).toBe(false);
    expect(readdirSync(trash)).toHaveLength(1);
  });
});
