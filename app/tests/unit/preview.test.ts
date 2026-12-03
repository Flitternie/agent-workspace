import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { codeLanguage, openableKind, previewKind, resolvePosix } from '../../src/shared/preview';
import { highlightLines, shikiLang } from '../../src/renderer/highlight';

// The "remote" reader runs its shell commands here instead of over SSH, so the
// realpath / size / base64 script itself is exercised without any host.
vi.mock('../../src/main/util/ssh', async (orig) => ({
  ...(await orig<typeof import('../../src/main/util/ssh')>()),
  sshRun: (_host: string, command: string) =>
    new Promise((resolve) =>
      execFile('/bin/sh', ['-c', `echo 'login banner'; ${command}`], { maxBuffer: 64 << 20 }, (e, stdout, stderr) =>
        resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout, stderr }),
      ),
    ),
  sshRunBytes: (_host: string, command: string) =>
    new Promise((resolve) =>
      execFile('/bin/sh', ['-c', command], { maxBuffer: 64 << 20, encoding: 'buffer' }, (e, stdout, stderr) =>
        resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout, stderr: String(stderr) }),
      ),
    ),
}));

const isPosix = process.platform !== 'win32';
const { checkContained, isInside, isPrivate, localPath, readLocal, readLocalAssets, readRemote, readRemoteAssets, statRemote, workDirs, MAX_BYTES } = await import('../../src/main/preview');

/** The agent works in `cwd` with `roots` (its folder, worktree, project). */
const w = (cwd: string, extra: { bases?: string[]; roots?: string[]; allowOutside?: boolean } = {}) => ({ cwd, bases: extra.bases ?? [], roots: extra.roots ?? [cwd], allowOutside: extra.allowOutside });

function fixture(withLinks = isPosix) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'amw-preview-')));
  const root = join(base, 'repo');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'README.md'), '# hi\n');
  writeFileSync(join(root, 'docs', 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(root, 'run.sh'), 'echo hi\n');
  writeFileSync(join(root, 'tool.bin'), Buffer.from([0, 1, 2]));
  writeFileSync(join(base, 'outside.txt'), 'nope');
  if (withLinks) {
    symlinkSync(join(base, 'outside.txt'), join(root, 'escape.txt'));
    symlinkSync(join(root, 'tool.bin'), join(root, 'innocent.txt'));
  }
  return { base, root };
}

describe('preview path containment', () => {
  it('accepts the root and paths below it; others need a confirmation, credentials never open', () => {
    expect(isInside('/a/b', '/a/b')).toBe(true);
    expect(isInside('/a/b/c/d.md', '/a/b')).toBe(true);
    expect(isInside('/a/bc/d.md', '/a/b')).toBe(false);
    expect(isInside('/a', '/a/b')).toBe(false);
    expect(isInside('/x/b/d.md', '/a/b')).toBe(false);
    expect(isInside('/a/b/..foo', '/a/b')).toBe(true); // a file named "..foo" is inside
    expect(() => checkContained('/etc/passwd', ['/a/b', '/c'], path.posix)).toThrow(/outside the agent/);
    expect(() => checkContained('/etc/x.md', ['/a/b'], path.posix, { allowOutside: true })).not.toThrow();
    expect(() => checkContained('/c/x.md', ['/a/b', '/c'], path.posix)).not.toThrow();
    for (const f of ['/h/.ssh/config.txt', '/h/.aws/x.json', '/h/.config/gh/hosts.yml', '/h/proj/auth.json', '/h/.codex/auth.json', '/h/Library/Keychains/x.txt'])
      expect(() => checkContained(f, ['/h'], path.posix, { allowOutside: true, home: '/h' }), f).toThrow(/private location/);
    expect(isPrivate('/h/proj/notes.md', '/h', path.posix)).toBe(false);
  });

  it('allows isolated worktrees under ~/Library or ~/AppData while keeping secrets and other app-data private', () => {
    const macWt = '/h/Library/Application Support/Agent Workspace/Workspace/worktrees/p-1/agent-1';
    const macSiblingWt = '/h/Library/Application Support/Agent Workspace/Workspace/worktrees/p-1/agent-2';
    const macWorktrees = '/h/Library/Application Support/Agent Workspace/Workspace/worktrees';

    // Files inside the agent's own isolated worktree open cleanly.
    expect(() => checkContained(`${macWt}/src/app.ts`, [macWt], path.posix, { home: '/h' })).not.toThrow();
    // Sibling worktree works when worktreesDir is passed + allowOutside, but stays outside without allowOutside.
    expect(() => checkContained(`${macSiblingWt}/src/app.ts`, [macWt], path.posix, { home: '/h', allowedAppDataRoots: [macWt, macWorktrees] })).toThrow(/outside the agent/);
    expect(() => checkContained(`${macSiblingWt}/src/app.ts`, [macWt], path.posix, { allowOutside: true, home: '/h', allowedAppDataRoots: [macWt, macWorktrees] })).not.toThrow();

    // Windows AppData isolated worktree works too.
    const winWt = 'C:\\Users\\me\\AppData\\Roaming\\Agent Workspace\\Workspace\\worktrees\\p-1\\agent-1';
    expect(() => checkContained(`${winWt}\\src\\app.ts`, [winWt], path.win32, { home: 'C:\\Users\\me' })).not.toThrow();
    expect(() => checkContained('C:\\Users\\me\\AppData\\Roaming\\OtherApp\\notes.txt', [winWt], path.win32, { allowOutside: true, home: 'C:\\Users\\me' })).toThrow(/private location/);
    expect(() => checkContained('C:\\Users\\me\\AppData\\Roaming\\x.txt', ['C:\\Users\\me\\AppData\\Roaming'], path.win32, { home: 'C:\\Users\\me' })).toThrow(/private location/);

    // Soft-sensitive config files inside a worktree require explicit allowSensitive confirmation, then open read-only.
    for (const soft of [`${macWt}/.env`, `${macWt}/.env.local`, `${macWt}/auth.json`, `${macWt}/token.json`]) {
      expect(() => checkContained(soft, [macWt], path.posix, { allowOutside: true, home: '/h' }), soft).toThrow(/private location/);
      expect(() => checkContained(soft, [macWt], path.posix, { allowOutside: true, allowSensitive: true, home: '/h' }), soft).not.toThrow();
    }
    // Hard-private keys/auth rc files inside a worktree stay refused EVEN with allowSensitive: true.
    for (const hard of [`${macWt}/id_rsa`, `${macWt}/cert.pem`, `${macWt}/.npmrc`, `${macWt}/.netrc`])
      expect(() => checkContained(hard, [macWt], path.posix, { allowOutside: true, allowSensitive: true, home: '/h' }), hard).toThrow(/private location/);

    // Non-worktree files in ~/Library (including workspace.json, Keychains, other apps) and system key dirs stay refused even with allowOutside + allowSensitive.
    for (const priv of [
      '/h/.ssh/config.txt',
      '/h/.aws/credentials.json',
      '/h/.config/gh/hosts.yml',
      '/h/.codex/auth.json',
      '/h/Library/Application Support/Agent Workspace/Workspace/workspace.json',
      '/h/Library/Application Support/Google/Chrome/Default/Preferences',
      '/h/Library/Keychains/login.keychain-db',
    ])
      expect(() => checkContained(priv, [macWt], path.posix, { allowOutside: true, allowSensitive: true, home: '/h', allowedAppDataRoots: [macWt, macWorktrees] }), priv).toThrow(/private location/);

    // Broad or sensitive Library roots are never exempted.
    expect(() => checkContained('/h/Library/Keychains/x.txt', ['/h/Library/Keychains'], path.posix, { allowSensitive: true, home: '/h' })).toThrow(/private location/);
    expect(() => checkContained('/h/Library/Application Support/x.txt', ['/h/Library/Application Support'], path.posix, { allowSensitive: true, home: '/h' })).toThrow(/private location/);
    expect(() => checkContained('/h/Library/x.txt', ['/h/Library'], path.posix, { allowSensitive: true, home: '/h' })).toThrow(/private location/);

    // End-to-end localPath + readLocal + readLocalAssets with a real folder shaped like ~/Library/Application Support/.../worktrees/...
    const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), 'amw-home-')));
    try {
      const wt = join(fakeHome, 'Library', 'Application Support', 'Agent Workspace', 'Workspace', 'worktrees', 'p-1', 'agent-1');
      const dataRoot = join(fakeHome, 'Library', 'Application Support', 'Agent Workspace', 'Workspace');
      mkdirSync(join(wt, 'docs'), { recursive: true });
      writeFileSync(join(wt, 'docs', 'report.html'), '<link href="a.css">');
      writeFileSync(join(wt, 'docs', 'a.css'), 'body{}');
      writeFileSync(join(wt, '.env'), 'SECRET=1');
      writeFileSync(join(wt, 'cert.pem'), 'PRIVATE KEY');
      writeFileSync(join(dataRoot, 'workspace.json'), '{}');

      expect(readLocal('docs/report.html', { cwd: wt, bases: [], roots: [wt], worktreesDir: join(dataRoot, 'worktrees') }, {}, fakeHome)).toMatchObject({ kind: 'html' });
      // Implicit HTML asset loading still strips .env even inside a worktree.
      const assets = readLocalAssets([join(wt, 'docs', 'a.css'), join(wt, '.env')], join(wt, 'docs'), { each: 1024, total: 4096 }, fakeHome);
      expect([...assets.keys()]).toEqual([join(wt, 'docs', 'a.css')]);
      // .env refuses automatically, then opens read-only once allowSensitive is confirmed; cert.pem and workspace.json never open.
      expect(() => readLocal('.env', { cwd: wt, bases: [], roots: [wt], allowOutside: true }, {}, fakeHome)).toThrow(/private location/);
      expect(readLocal('.env', { cwd: wt, bases: [], roots: [wt], allowOutside: true, allowSensitive: true }, {}, fakeHome)).toMatchObject({ kind: 'code', text: 'SECRET=1' });
      expect(() => readLocal('cert.pem', { cwd: wt, bases: [], roots: [wt], allowOutside: true, allowSensitive: true }, {}, fakeHome)).toThrow(/private location/);
      expect(() => readLocal(join(dataRoot, 'workspace.json'), { cwd: wt, bases: [], roots: [wt], worktreesDir: join(dataRoot, 'worktrees'), allowOutside: true, allowSensitive: true }, {}, fakeHome)).toThrow(/private location/);
      if (isPosix) {
        // Symlink inside a normal project pointing into ~/Library stays blocked.
        const normalRepo = join(fakeHome, 'projects', 'repo');
        mkdirSync(normalRepo, { recursive: true });
        symlinkSync(dataRoot, join(normalRepo, 'leak'));
        expect(() => readLocal('leak/workspace.json', { cwd: normalRepo, bases: [], roots: [normalRepo], allowOutside: true, allowSensitive: true }, {}, fakeHome)).toThrow(/private location/);
      }
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it('resolves relative paths and .. against the cwd before checking', () => {
    const { root } = fixture();
    expect(localPath('../README.md', w(join(root, 'docs'), { roots: [root] }))).toBe(join(root, 'README.md'));
    expect(() => localPath('../outside.txt', w(root))).toThrow(/outside the agent/);
    if (isPosix) expect(() => localPath('/etc/hosts', w(root))).toThrow(/outside the agent/);
    expect(() => localPath('missing.md', w(root))).toThrow(/not found/);
  });

  it.runIf(isPosix)('follows symlinks: a link out of the folder needs a confirmation, the target type decides', () => {
    const { root } = fixture();
    expect(() => readLocal('escape.txt', w(root))).toThrow(/outside the agent/);
    expect(readLocal('escape.txt', w(root, { allowOutside: true })).text).toBe('nope');
    expect(() => readLocal('innocent.txt', w(root))).toThrow(/cannot be previewed/);
  });

  it('reads text, code and images, and refuses other types', () => {
    const { root } = fixture();
    expect(readLocal('README.md', w(root))).toMatchObject({ kind: 'markdown', text: '# hi\n', path: join(root, 'README.md') });
    expect(readLocal('docs/a.png', w(root)).dataUrl).toBe('data:image/png;base64,iVBORw==');
    expect(readLocal('run.sh', w(root))).toMatchObject({ kind: 'code', text: 'echo hi\n' });
    expect(() => readLocal('tool.bin', w(root))).toThrow(/cannot be previewed/);
  });

  it('shows the start of a long text file, more on request; other kinds are refused when too large', async () => {
    const { root } = fixture();
    writeFileSync(join(root, 'big.log'), Buffer.alloc(MAX_BYTES.text + 10, 'a'));
    writeFileSync(join(root, 'big.pdf'), Buffer.alloc(MAX_BYTES.pdf + 1, 'a'));
    const local = readLocal('big.log', w(root));
    expect(local.truncated).toEqual({ shown: MAX_BYTES.text, total: MAX_BYTES.text + 10 });
    expect(local.text).toHaveLength(MAX_BYTES.text);
    const all = readLocal('big.log', w(root), { maxBytes: MAX_BYTES.text * 4 });
    expect(all.truncated).toBeUndefined();
    expect(all.text).toHaveLength(MAX_BYTES.text + 10);
    expect(() => readLocal('big.pdf', w(root))).toThrow(/too large/);
    if (isPosix) {
      await expect(readRemote('host', 'big.log', w(root))).resolves.toMatchObject({ truncated: { shown: MAX_BYTES.text, total: MAX_BYTES.text + 10 } });
      await expect(readRemote('host', 'big.pdf', w(root))).rejects.toThrow(/too large/);
    }
  });

  it('tells a binary file from text, whatever its name', async () => {
    const { root } = fixture();
    writeFileSync(join(root, 'dump.log'), Buffer.from([0x41, 0, 0x42, 0xff]));
    const bin = readLocal('dump.log', w(root));
    expect(bin).toMatchObject({ binary: true, size: 4 });
    expect(bin.text).toBeUndefined();
    if (isPosix) await expect(readRemote('host', 'dump.log', w(root))).resolves.toMatchObject({ binary: true, size: 4 });
  });

  it('offers a choice when a searched-for name is in several places', async () => {
    const { root } = fixture();
    mkdirSync(join(root, 'a'), { recursive: true });
    mkdirSync(join(root, 'b'), { recursive: true });
    writeFileSync(join(root, 'a', 'notes.md'), '# a');
    writeFileSync(join(root, 'b', 'notes.md'), '# b');
    expect(readLocal('notes.md', w(root)).candidates?.sort()).toEqual([join(root, 'a', 'notes.md'), join(root, 'b', 'notes.md')]);
    // Where the agent worked decides, when it can.
    expect(readLocal('notes.md', w(root, { bases: [join(root, 'b')] }))).toMatchObject({ text: '# b' });
    if (isPosix) {
      expect((await readRemote('host', 'notes.md', w(root))).candidates?.sort()).toEqual([join(root, 'a', 'notes.md'), join(root, 'b', 'notes.md')]);
      await expect(readRemote('host', join(root, 'a', 'notes.md'), w(root))).resolves.toMatchObject({ text: '# a' });
    }
  });

  it.runIf(isPosix)('reads a host’s file again only when it changed, and can look at its size and time', async () => {
    const { root } = fixture();
    writeFileSync(join(root, 'live.md'), '# one');
    const first = await readRemote('host', 'live.md', w(root));
    expect(first).toMatchObject({ text: '# one', size: 5 });
    expect(first.mtimeMs).toBeGreaterThan(0);
    // Unchanged: the same preview comes back (no second read).
    expect(await readRemote('host', 'live.md', w(root))).toBe(first);
    writeFileSync(join(root, 'live.md'), '# two!');
    expect(await readRemote('host', 'live.md', w(root))).toMatchObject({ text: '# two!', size: 6 });
    expect(await statRemote('host', join(root, 'live.md'))).toMatchObject({ size: 6 });
    expect(await statRemote('host', join(root, 'gone.md'))).toBeNull();
  });
});

/** ~/projects with a repo symlinked in from another disk, as on the user's server. */
function linkedRepo() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'amw-linked-')));
  const projects = join(base, 'home/projects');
  const disk = join(base, 'mnt/disk/projects/trace');
  mkdirSync(projects, { recursive: true });
  mkdirSync(join(disk, 'slides'), { recursive: true });
  mkdirSync(join(disk, 'outputs/deck'), { recursive: true });
  writeFileSync(join(disk, 'slides/related_work_comparison.html'), '<h1>rw</h1>');
  writeFileSync(join(disk, 'outputs/deck/notes.md'), '# deck');
  symlinkSync(disk, join(projects, 'trace'), process.platform === 'win32' ? 'junction' : undefined);
  return { projects, disk };
}

describe('an HTML page’s own files', () => {
  it.runIf(isPosix)('reads the ones below the page’s folder, within limits, here and from a host', async () => {
    const { base, root } = fixture();
    mkdirSync(join(root, 'site', 'css'), { recursive: true });
    writeFileSync(join(root, 'site', 'css', 'a.css'), 'body{}');
    writeFileSync(join(root, 'site', 'big.js'), 'x'.repeat(50));
    writeFileSync(join(root, 'site', '.env'), 'SECRET=1');
    symlinkSync(join(base, 'outside.txt'), join(root, 'site', 'link.css'));
    const want = ['css/a.css', 'big.js', '.env', 'link.css', 'missing.png'].map((f) => join(root, 'site', f));
    const limits = { each: 40, total: 1000 };
    const local = readLocalAssets(want, join(root, 'site'), limits);
    expect([...local.keys()]).toEqual([join(root, 'site', 'css', 'a.css')]);
    const remote = await readRemoteAssets('host', want, join(root, 'site'), limits, '/nonexistent');
    expect([...remote.keys()]).toEqual([join(root, 'site', 'css', 'a.css')]);
    expect(remote.get(join(root, 'site', 'css', 'a.css'))?.toString()).toBe('body{}');
  });
});

describe('finding the file an agent meant', () => {
  it('accepts the real path of a repo symlinked into the agent’s folder', () => {
    const { projects, disk } = linkedRepo();
    expect(readLocal(join(disk, 'slides/related_work_comparison.html'), w(projects)).text).toBe('<h1>rw</h1>');
  });

  it('tries a relative path where the agent worked (most recent first), then searches by its ending', () => {
    const { projects, disk } = linkedRepo();
    expect(localPath('slides/related_work_comparison.html', w(projects, { bases: [disk] }))).toBe(join(disk, 'slides/related_work_comparison.html'));
    expect(localPath('notes.md', w(projects, { bases: [join(disk, 'outputs/deck'), disk] }))).toBe(join(disk, 'outputs/deck/notes.md'));
    // No record of where it worked: found below its folder, through the symlink.
    expect(localPath('slides/related_work_comparison.html', w(projects))).toBe(join(disk, 'slides/related_work_comparison.html'));
  });

  it.runIf(isPosix)('does the same through the remote (shell) reader, in one round trip', async () => {
    const { projects, disk } = linkedRepo();
    await expect(readRemote('host', join(disk, 'slides/related_work_comparison.html'), w(projects))).resolves.toMatchObject({ kind: 'html', text: '<h1>rw</h1>' });
    await expect(readRemote('host', 'slides/related_work_comparison.html', w(projects, { bases: [disk] }))).resolves.toMatchObject({ kind: 'html' });
    await expect(readRemote('host', 'slides/related_work_comparison.html', w(projects))).resolves.toMatchObject({ kind: 'html' });
    const { root } = fixture();
    await expect(readRemote('host', 'README.md', w(root, { roots: [root, '/no/such/root'] }))).resolves.toMatchObject({ kind: 'markdown', text: '# hi\n' });
    await expect(readRemote('host', 'docs/a.png', w(root))).resolves.toMatchObject({ dataUrl: 'data:image/png;base64,iVBORw==' });
    await expect(readRemote('host', 'escape.txt', w(root))).rejects.toThrow(/outside the agent/);
    await expect(readRemote('host', 'escape.txt', w(root, { allowOutside: true }))).resolves.toMatchObject({ text: 'nope' });
    await expect(readRemote('host', 'missing.md', w(root))).rejects.toThrow(/not found/);
    await expect(readRemote('host', 'innocent.txt', w(root))).rejects.toThrow(/cannot be previewed/);
  });

  it('reads the folders an agent worked in from its tool calls', () => {
    const term = (command: string, cwd?: string) => ({ id: command, taskId: 't', role: 'tool' as const, text: '', createdAt: '', tool: { name: 'Bash', kind: 'execute' as const, title: '', locations: [], content: [{ type: 'terminal' as const, command, cwd, output: '' }] } });
    const read = (p: string) => ({ id: p, taskId: 't', role: 'tool' as const, text: '', createdAt: '', tool: { name: 'Read', kind: 'read' as const, title: '', locations: [{ path: p }], content: [] } });
    const items = [term('cd /mnt/disk/projects/trace && git log'), read('/mnt/disk/projects/trace/outputs/deck/a.html'), term('cd outputs/deck; ls && cd "/x y"')];
    expect(workDirs(items, '/home/me/projects', path.posix)).toEqual(['/x y', '/home/me/projects/outputs/deck', '/mnt/disk/projects/trace/outputs/deck', '/mnt/disk/projects/trace']);
  });
});

describe('preview kinds and renderer paths', () => {
  it('maps extensions', () => {
    expect(previewKind('a/README.MD')).toBe('markdown');
    expect(previewKind('x.htm')).toBe('html');
    expect(previewKind('logo.svg')).toBe('image');
    expect(previewKind('data.json')).toBe('text');
    expect(previewKind('main.ts')).toBe('code');
    expect(previewKind('a.tsx')).toBe('code');
    expect(previewKind('photo.heic')).toBeUndefined();
    expect(previewKind('Makefile')).toBe('code');
    expect(previewKind('docker/Dockerfile.dev')).toBe('code');
    expect(previewKind('.bashrc')).toBe('code');
    expect(previewKind('LICENSE')).toBe('text');
    expect(previewKind('readme.md')).toBe('markdown');
    expect(previewKind('.env')).toBe('code');
    expect(previewKind('.env.local')).toBe('code');
    expect(codeLanguage('.env')).toBe('ini');
    expect(openableKind('.env')).toBe(false);
    expect(previewKind('id_rsa')).toBeUndefined();
    expect(previewKind('somefile')).toBeUndefined();
  });

  it('colours source and structured text; only documents open in the default app', () => {
    expect(codeLanguage('src/app.tsx')).toBe('typescript');
    expect(codeLanguage('run.sh')).toBe('bash');
    expect(codeLanguage('config.yml')).toBe('yaml');
    expect(codeLanguage('notes.txt')).toBeUndefined();
    expect(openableKind('report.md')).toBe(true);
    expect(openableKind('run.sh')).toBe(false); // its default app might run it
    expect(openableKind('tool.bin')).toBe(false);
  });

  it('resolves like path.posix.resolve', () => {
    for (const [b, p] of [['/a/b', 'c.md'], ['/a/b', '../c/./d.md'], ['/a', '/x/y.md'], ['/a', '../../..'], ['/a/', 'b//c']])
      expect(resolvePosix(b, p)).toBe(path.posix.resolve(b, p));
  });

  it('highlights source with light and dark Shiki palettes and recognizes .env', async () => {
    expect(shikiLang('.env')).toBe('ini');
    expect(shikiLang('app/.env.local')).toBe('ini');
    const light = await highlightLines('const x = "hi";', 'javascript', 'light');
    const dark = await highlightLines('const x = "hi";', 'javascript', 'dark');
    expect(light?.[0]?.length).toBeGreaterThan(0);
    expect(dark?.[0]?.length).toBeGreaterThan(0);
    const lightColors = light![0].map((tk) => tk.color);
    const darkColors = dark![0].map((tk) => tk.color);
    expect(darkColors).not.toEqual(lightColors);
    // Dark palette must not emit github-light's near-black default text (#24292E) or navy strings (#032F62).
    expect(darkColors).not.toContain('#24292E');
    expect(darkColors).not.toContain('#032F62');
  });
});
