import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Workspace } from '../../src/main/workspace';
import { isNewTypedFolder, splitTyped } from '../../src/renderer/components/ProjectChooser';
import { newResearchFolder } from '../../src/renderer/components/ResearchFolderField';

const temps: string[] = [];
const mk = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('creating new folders in project & team pickers', () => {
  it('ProjectChooser detects non-existent typed folders accurately', () => {
    const existing = { names: ['alpha', 'beta'], exists: true };
    expect(isNewTypedFolder(splitTyped('~/projects/gamma'), existing)).toBe(true);
    expect(isNewTypedFolder(splitTyped('~/projects/alpha'), existing)).toBe(false);
    expect(isNewTypedFolder(splitTyped('~/projects/'), existing)).toBe(false);
    expect(isNewTypedFolder(splitTyped('~/projects/..'), existing)).toBe(false);
    expect(isNewTypedFolder(splitTyped('~/projects/gamma'), null)).toBe(false);
    expect(isNewTypedFolder(splitTyped('~/projects/gamma'), { names: [], exists: false, error: true })).toBe(false);
    // Nested non-existent parent
    expect(isNewTypedFolder(splitTyped('~/projects/new-group/exp1'), { names: [], exists: false })).toBe(true);
    expect(isNewTypedFolder(splitTyped('~/projects/new-group/'), { names: [], exists: false })).toBe(true);
    expect(isNewTypedFolder(splitTyped('~/'), { names: [], exists: false })).toBe(false);
  });

  it('ResearchFolderField offers creating valid new subfolders and rejects invalid/existing ones', () => {
    expect(newResearchFolder('exp-v2', ['exp-v1'], true, true)).toBe('exp-v2');
    expect(newResearchFolder('./exp-v2/', ['exp-v1'], true, true)).toBe('exp-v2');
    expect(newResearchFolder('exp-v1', ['exp-v1'], true, true)).toBeNull();
    expect(newResearchFolder('2026/exp-v2', [], false, true)).toBe('2026/exp-v2');
    expect(newResearchFolder('bad name with spaces', [], true, true)).toBeNull();
    expect(newResearchFolder('../escape', [], true, true)).toBeNull();
    expect(newResearchFolder('.research', [], true, true)).toBeNull();
    expect(newResearchFolder('exp-v2', [], true, false)).toBeNull();
  });

  it('Workspace.addProject creates nested folders when create: true and keeps them independent from ancestor git repos', async () => {
    const dataDir = mk('amw-nf-data-');
    const ws = new Workspace({ dataDir, adapters: {} });
    const base = mk('amw-nf-base-');

    // Without create: true, non-existent folder still throws.
    const missing = join(base, 'fresh', 'project-a');
    await expect(ws.addProject(missing)).rejects.toThrow(/Not a directory/);
    expect(existsSync(missing)).toBe(false);

    // listDirs reports exists: false before creation.
    const before = await ws.listDirs(missing);
    expect(before.exists).toBe(false);
    expect(before.names).toEqual([]);

    // With create: true, creates recursively and registers the project.
    const created = await ws.addProject(missing, undefined, undefined, { create: true });
    expect(existsSync(missing)).toBe(true);
    expect(created.rootPath).toBe(missing);
    expect(created.name).toBe('project-a');
    expect(created.isGitRepo).toBe(false);

    const after = await ws.listDirs(join(base, 'fresh'));
    expect(after.exists).toBe(true);
    expect(after.names).toContain('project-a');

    // Creating a new subfolder inside an existing git repo stays at that subfolder instead of collapsing to the parent repo.
    const repo = join(base, 'parent-repo');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const sub = join(repo, 'brand-new-sub');
    const subProject = await ws.addProject(sub, undefined, undefined, { create: true });
    expect(existsSync(sub)).toBe(true);
    expect(subProject.rootPath).toBe(sub);
    expect(subProject.isGitRepo).toBe(false);

    // If a file already exists at that path, create: true still refuses cleanly.
    const filePath = join(base, 'not-a-folder');
    writeFileSync(filePath, 'hello');
    await expect(ws.addProject(filePath, undefined, undefined, { create: true })).rejects.toThrow(/Not a directory/);
  });

  it('Workspace.researchCreate creates non-existent relative subfolders automatically', async () => {
    const dataDir = mk('amw-nf-rdata-');
    const ws = new Workspace({ dataDir, adapters: {} });
    const root = mk('amw-nf-rproj-');
    const project = await ws.addProject(root, 'demo');

    const doc = await ws.researchCreate(project.projectId, 'New Team', '', false, 'nested/exp-1');
    expect(doc.title).toBe('New Team');
    expect(existsSync(join(root, 'nested', 'exp-1', '.research', 'research.json'))).toBe(true);
  });
});
