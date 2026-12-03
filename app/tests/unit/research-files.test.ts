import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MockAdapter } from '../../src/main/providers/mock';
import { Workspace } from '../../src/main/workspace';
import { researchId } from '../../src/shared/research';

const opened: Workspace[] = [];
afterEach(async () => {
  for (const ws of opened.splice(0)) await ws.shutdown();
});

describe.runIf(process.platform !== 'win32')('a research’s files', () => {
  it('previews, lists, searches and diffs files in the research’s own folder', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'amw-rf-'));
    const ws = new Workspace({ dataDir, adapters: { mock: new MockAdapter(join(dataDir, 'mock'), 5) }, backgroundModel: async () => '' });
    opened.push(ws);
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'amw-rf-repo-')));
    mkdirSync(join(repo, 'exp', 'results'), { recursive: true });
    writeFileSync(join(repo, 'README.md'), '# shop\n');
    writeFileSync(join(repo, 'exp', 'results', 'run1.csv'), 'step,acc\n1,0.5\n');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: repo });
    const p = await ws.addProject(repo, 'shop');
    await ws.researchCreate(p.projectId, 'Tuning', 'Raise accuracy', false, 'exp');
    const scope = `research:${researchId(p.projectId, 'exp')}`;
    // Relative to the research's folder, not the project's.
    expect(await ws.previewFile(scope, 'results/run1.csv')).toMatchObject({ path: join(repo, 'exp', 'results', 'run1.csv'), text: 'step,acc\n1,0.5\n' });
    const top = await ws.listDir(scope);
    expect(top.dir).toBe(join(repo, 'exp'));
    expect(top.entries.map((e) => e.name)).toContain('results');
    expect((await ws.searchFiles(scope, 'run1')).map((m) => m.path)).toContain('results/run1.csv');
    writeFileSync(join(repo, 'exp', 'results', 'run1.csv'), 'step,acc\n1,0.5\n2,0.7\n');
    const git = await ws.gitChanges(scope);
    // (The research's own files, new, are listed too.)
    expect('files' in git && git.files.find((f) => f.rel === 'exp/results/run1.csv')).toMatchObject({ status: 'modified', added: 1 });
    expect(await ws.gitDiff(scope, join(repo, 'exp', 'results', 'run1.csv'))).toMatchObject({ added: 1, removed: 0 });
    // Still only the research's project: a file elsewhere is not shown without asking.
    await expect(ws.previewFile(scope, '/etc/hosts')).rejects.toThrow(/outside/);
  });
});
