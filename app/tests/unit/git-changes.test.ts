import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitChangesScript, gitDiffScript, parseGitChanges, parseGitDiff } from '../../src/main/git-changes';

const sh = (cwd: string, script: string) => execFileSync('/bin/sh', ['-c', script], { cwd, encoding: 'utf8' });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

function repo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'amw-git-')));
  git(dir, 'init', '-q');
  writeFileSync(join(dir, 'a.ts'), 'one\ntwo\nthree\n');
  writeFileSync(join(dir, 'gone.md'), 'bye\n');
  writeFileSync(join(dir, 'old name.txt'), 'same\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

describe.runIf(process.platform !== 'win32')('uncommitted changes', () => {
  it('lists what git has not committed against HEAD, with line counts', () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.ts'), 'one\n2\nthree\nfour\n');
    rmSync(join(dir, 'gone.md'));
    writeFileSync(join(dir, 'new file.py'), 'print(1)\n');
    git(dir, 'mv', 'old name.txt', 'new name.txt');
    const parsed = parseGitChanges(sh(join(dir), gitChangesScript()));
    expect('top' in parsed && parsed.top).toBe(dir);
    const files = 'files' in parsed ? parsed.files : [];
    const by = (rel: string) => files.find((f) => f.rel === rel);
    expect(by('a.ts')).toMatchObject({ status: 'modified', added: 2, removed: 1, path: join(dir, 'a.ts') });
    expect(by('gone.md')).toMatchObject({ status: 'deleted', removed: 1 });
    expect(by('new file.py')).toMatchObject({ status: 'untracked' });
    expect(by('new name.txt')).toMatchObject({ status: 'renamed' });
  });

  it('works in a subfolder, in a repository with no commit yet, and outside a repository', () => {
    const dir = repo();
    execFileSync('mkdir', ['-p', join(dir, 'sub')]);
    expect(parseGitChanges(sh(join(dir, 'sub'), gitChangesScript()))).toMatchObject({ top: dir, files: [] });
    const fresh = realpathSync(mkdtempSync(join(tmpdir(), 'amw-git-fresh-')));
    git(fresh, 'init', '-q');
    writeFileSync(join(fresh, 'x.md'), '# x\n');
    git(fresh, 'add', 'x.md');
    expect(parseGitChanges(sh(fresh, gitChangesScript()))).toMatchObject({ top: fresh, files: [{ rel: 'x.md', status: 'added', added: 1 }] });
    const plain = realpathSync(mkdtempSync(join(tmpdir(), 'amw-plain-')));
    expect(parseGitChanges(sh(plain, gitChangesScript()))).toEqual({ noRepo: true });
  });

  it('diffs one file against HEAD, a new one as all added lines', () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.ts'), 'one\n2\nthree\n');
    writeFileSync(join(dir, 'fresh.md'), '# hi\nthere\n');
    const changed = parseGitDiff('a.ts', sh(dir, gitDiffScript(dir, 'a.ts')));
    expect(changed).toMatchObject({ path: 'a.ts', operation: 'modify', added: 1, removed: 1 });
    expect(changed?.hunks[0].lines).toContain('-two');
    expect(parseGitDiff('fresh.md', sh(dir, gitDiffScript(dir, 'fresh.md')))).toMatchObject({ operation: 'add', added: 2, removed: 0 });
    expect(parseGitDiff('a.ts', '')).toBeUndefined();
  });
});
