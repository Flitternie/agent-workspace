// Files put in a folder of an agent's project from the file tree: on this computer, and on a host (a
// local shell with its own HOME stands in for it); kept beside or replacing a file of the same name.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadCommand, existingNames, uploadToFolder } from '../../src/main/folder-upload';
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
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '' });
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
