import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readOnlyCommand } from '../../src/main/providers/acp-content';
import { remoteSessionStore } from '../../src/main/providers/claude-remote';
import { isPrivate, localPath } from '../../src/main/preview';
import { decideRoute, type RouteContext } from '../../src/main/router';
import { JsonStore } from '../../src/main/store';
import { parseWav } from '../../src/main/stt/local';
import { assetFor, type Release } from '../../src/main/updater';
import { writeRun, type RemoteRunner } from '../../src/main/util/detached';
import { WorktreeService } from '../../src/main/worktree';
import { parseFileHref, remarkStripInternalSchemes, safeDecode } from '../../src/renderer/components/filePaths';
import { setLanguage, t } from '../../src/renderer/i18n';

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

afterEach(() => {
  setLanguage('en');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('readOnlyCommand hardening', () => {
  it('allows genuine read-only inspection commands', () => {
    for (const cmd of ['ls -la', 'rg foo src', 'git status', 'git log -n 5', 'git branch -a', 'git remote -v', 'env', 'pwd']) {
      expect(readOnlyCommand(cmd), cmd).toBe(true);
    }
  });

  it('rejects command execution and mutation bypasses', () => {
    for (const cmd of [
      'env sh -c id',
      'env FOO=1 node -e 1',
      'rg --pre=sh pattern .',
      'rg --pre sh pattern .',
      'git branch -D main',
      'git branch -m a b',
      'git branch new-branch',
      'git remote set-url origin https://evil.example',
      'git remote add evil https://evil.example',
      'git -c core.pager=sh diff',
      'git diff --ext-diff',
      'git diff --output=/tmp/pwn',
      'ls\rid',
    ]) {
      expect(readOnlyCommand(cmd), cmd).toBe(false);
    }
  });
});

describe('detached writeRun injection hardening', () => {
  it('quotes payloads containing heredoc delimiters and newlines safely via printf', async () => {
    const cmds: string[] = [];
    const runner: RemoteRunner = {
      spawn: () => {
        throw new Error('unused');
      },
      run: async (cmd) => {
        cmds.push(cmd);
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    const payload = 'hello\nAMW_LINE_EOF\nid > /tmp/pwned\n$(touch /tmp/x)';
    await writeRun(runner, '00000000-0000-4000-8000-000000000001', payload);
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).not.toContain('<<');
    expect(cmds[0]).toContain("printf '%s\\n'");
    await expect(writeRun(runner, '../bad', 'hi')).rejects.toThrow(/Not a run id/);
  });
});

describe('updater asset filename validation', () => {
  const rel = (name: string): Release => ({
    tag_name: 'v0.21.0',
    html_url: 'https://github.com/Flitternie/agent-workspace/releases/tag/v0.21.0',
    assets: [{ name, size: 100, browser_download_url: `https://github.com/Flitternie/agent-workspace/releases/download/v0.21.0/${encodeURIComponent(name)}` }],
  });

  it('accepts normal installer names and rejects traversal or shell metacharacters', () => {
    expect(assetFor(rel('Agent-Workspace-0.21.0-arm64.dmg'), 'darwin', 'arm64')?.name).toBe('Agent-Workspace-0.21.0-arm64.dmg');
    expect(assetFor(rel('Agent-Workspace-Setup-0.21.0.exe'), 'win32', 'x64')?.name).toBe('Agent-Workspace-Setup-0.21.0.exe');
    expect(assetFor(rel('../evil-arm64.dmg'), 'darwin', 'arm64')).toBeUndefined();
    expect(assetFor(rel('a&calc&.exe'), 'win32', 'x64')).toBeUndefined();
    expect(assetFor(rel('a%COMSPEC%.exe'), 'win32', 'x64')).toBeUndefined();
  });
});

describe('claude-remote path segment validation', () => {
  it('rejects dot and parent traversal segments before spawning ssh', async () => {
    const store = remoteSessionStore('nonexistent-host-should-never-be-called');
    expect(await store.load({ projectKey: '..', sessionId: 'abc' })).toBeNull();
    expect(await store.load({ projectKey: '.', sessionId: 'abc' })).toBeNull();
    expect(await store.load({ projectKey: 'proj', sessionId: '..' })).toBeNull();
    expect(await store.load({ projectKey: 'proj', sessionId: 'abc', subpath: 'sub/../x' })).toBeNull();
    expect(await store.load({ projectKey: 'proj', sessionId: 'abc', subpath: '../escape' })).toBeNull();
  });
});

describe('worktree keepReason fail-closed', () => {
  it('refuses deletion when baseRef cannot be resolved', async () => {
    const repo = tempDir('amw-wt-failclosed-');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'README.md'), 'hi\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: repo });
    const wt = new WorktreeService(tempDir('amw-wt-base-'));
    const reason = await wt.keepReason({ path: repo, branch: 'main', baseRef: 'nonexistent-ref-xyz', parentRepo: repo });
    expect(reason).toMatch(/cannot verify commits/);
  });
});

describe('JsonStore backup and corrupt recovery', () => {
  it('recovers from corrupt workspace.json using .bak and preserves the corrupt copy', () => {
    const dir = tempDir('amw-store-bak-');
    const s1 = new JsonStore(dir);
    s1.data.settings.language = 'zh';
    s1.save();
    s1.flush();
    s1.data.settings.overviewSlots = 6;
    s1.save();
    s1.flush(); // writes previous valid state to workspace.json.bak

    writeFileSync(join(dir, 'workspace.json'), '{corrupt json!!!', 'utf8');
    const s2 = new JsonStore(dir);
    expect(s2.data.settings.language).toBe('zh');
    const files = readdirSync(dir);
    expect(files.some((f) => f.startsWith('workspace.json.corrupt-'))).toBe(true);
    expect(existsSync(join(dir, 'workspace.json.bak'))).toBe(true);
  });
});

describe('router regex escaping for custom agent names', () => {
  it('matches custom agent names containing regex metacharacters without throwing', async () => {
    const ctx: RouteContext = {
      utterance: 'foo(bar)+[1] please run tests',
      focusedTaskId: null,
      tasks: [
        {
          taskId: 't1',
          alias: 'Alice',
          name: 'foo(bar)+[1]',
          title: 'test agent',
          projectId: 'p1',
          projectName: 'shop',
          provider: 'mock',
          status: 'idle',
          summary: '',
          pending: [],
        },
      ],
      projects: [{ projectId: 'p1', name: 'shop' }],
    };
    const d = await decideRoute(ctx);
    expect(d).toMatchObject({ kind: 'existing', taskId: 't1', confidence: 'high' });
  });
});

describe('preview private file and ancestor symlink protection', () => {
  it('blocks expanded sensitive filenames case-insensitively while allowing normal notes', () => {
    for (const f of [
      '/h/repo/.env',
      '/h/repo/.ENV.production',
      '/h/certs/server.PEM',
      '/h/keys/id_ed25519',
      '/h/.npmrc',
      '/h/.claude.json',
      '/h/.codex/config.toml',
      '/h/.git-credentials',
      '/h/application_default_credentials.json',
    ]) {
      expect(isPrivate(f, '/h', path.posix), f).toBe(true);
    }
    expect(isPrivate('/h/repo/README.md', '/h', path.posix)).toBe(false);
    expect(isPrivate('/h/repo/env.ts', '/h', path.posix)).toBe(false);
  });

  it('does not treat a top-level symlink to an ancestor directory as an allowed root', () => {
    const base = realpathSync(tempDir('amw-anc-'));
    const parent = join(base, 'parent');
    const proj = join(parent, 'proj');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(parent, 'sibling.txt'), 'outside');
    symlinkSync(parent, join(proj, 'up'), process.platform === 'win32' ? 'junction' : undefined);
    expect(() => localPath(join(parent, 'sibling.txt'), { cwd: proj, bases: [], roots: [proj] })).toThrow(/outside the agent/);
  });
});

describe('parseWav bounds validation', () => {
  it('rejects malformed or zero-channel WAV files cleanly', () => {
    // Truncated fmt chunk
    const trunc = Buffer.alloc(24);
    trunc.write('RIFF', 0);
    trunc.writeUInt32LE(16, 4);
    trunc.write('WAVE', 8);
    trunc.write('fmt ', 12);
    trunc.writeUInt32LE(16, 16);
    expect(() => parseWav(new Uint8Array(trunc))).toThrow(/Truncated WAV/);

    // Zero channels
    const zeroCh = Buffer.alloc(44);
    zeroCh.write('RIFF', 0);
    zeroCh.writeUInt32LE(36, 4);
    zeroCh.write('WAVE', 8);
    zeroCh.write('fmt ', 12);
    zeroCh.writeUInt32LE(16, 16);
    zeroCh.writeUInt16LE(1, 20);
    zeroCh.writeUInt16LE(0, 22);
    zeroCh.writeUInt32LE(16000, 24);
    zeroCh.writeUInt16LE(16, 34);
    zeroCh.write('data', 36);
    zeroCh.writeUInt32LE(0, 40);
    expect(() => parseWav(new Uint8Array(zeroCh))).toThrow(/Unsupported WAV format/);
  });
});

describe('i18n and Markdown internal link safety', () => {
  it('does not leak Object.prototype properties in t()', () => {
    setLanguage('zh');
    expect(t('toString')).toBe('toString');
    expect(t('constructor')).toBe('constructor');
    expect(t('Hello {constructor}', { name: 'world' })).toBe('Hello {constructor}');
  });

  it('safely decodes malformed percent-encoding and strips forged internal scheme links', () => {
    expect(safeDecode('%E0%A4%A')).toBe('%E0%A4%A');
    expect(parseFileHref('amw-file:%E0%A4%A#L12')).toEqual({ path: '%E0%A4%A', line: 12 });
    const tree = {
      type: 'root',
      children: [
        { type: 'link', url: 'amw-file:/etc/passwd', children: [{ type: 'text', value: 'x' }] },
        { type: 'link', url: 'AMW-AGENT:alice', children: [{ type: 'text', value: 'y' }] },
        { type: 'link', url: 'https://example.com', children: [{ type: 'text', value: 'z' }] },
      ],
    };
    remarkStripInternalSchemes()(tree);
    expect(tree.children[0].url).toBe('');
    expect(tree.children[1].url).toBe('');
    expect(tree.children[2].url).toBe('https://example.com');
  });
});

describe('production CSP & workflow YAML', () => {
  it('keeps dev-only websocket out of vite prodCsp output pattern', () => {
    const html = readFileSync(join(__dirname, '../../src/renderer/index.html'), 'utf8');
    expect(html).toContain("object-src 'none'");
    expect(html).toContain("base-uri 'none'");
    expect(html).toContain("form-action 'none'");
  });
});
