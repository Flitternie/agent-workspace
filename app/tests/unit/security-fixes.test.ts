import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JsonStore } from '../../src/main/store';
import { WorktreeService } from '../../src/main/worktree';
import { ipcSchemas } from '../../src/shared/ipc';

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('remote Claude session store path validation', () => {
  it('rejects .. and traversal sequences in projectKey, sessionId and subpath', async () => {
    const sshRun = vi.fn();
    vi.doMock('../../src/main/util/ssh', async (orig) => ({
      ...(await orig<typeof import('../../src/main/util/ssh')>()),
      sshRun,
    }));
    const { remoteSessionStore } = await import('../../src/main/providers/claude-remote');
    const store = remoteSessionStore('devbox');
    expect(await store.load({ projectKey: '..', sessionId: 'abc' })).toBeNull();
    expect(await store.load({ projectKey: 'proj', sessionId: '..' })).toBeNull();
    expect(await store.load({ projectKey: 'proj', sessionId: 'abc', subpath: '../secret' })).toBeNull();
    expect(await store.load({ projectKey: 'proj', sessionId: 'abc', subpath: '/etc/passwd' })).toBeNull();
    expect(sshRun).not.toHaveBeenCalled();
    vi.doUnmock('../../src/main/util/ssh');
  });

  it('rejects traversal in task:importSession nativeSessionId schema', () => {
    const schema = ipcSchemas['task:importSession'];
    expect(schema.safeParse({ provider: 'claude', nativeSessionId: '../etc', cwd: '/tmp', title: 'x' }).success).toBe(false);
    expect(schema.safeParse({ provider: 'claude', nativeSessionId: '..', cwd: '/tmp', title: 'x' }).success).toBe(false);
    expect(schema.safeParse({ provider: 'claude', nativeSessionId: 'sess-123_abc.1', cwd: '/tmp', title: 'x' }).success).toBe(true);
  });
});

describe('JsonStore resilience and transcript cleanup', () => {
  it('recovers from corrupt workspace.json using .bak and deletes transcript files on deleteTranscript', () => {
    const dir = tempDir('amw-store-');
    const s1 = new JsonStore(dir, 5);
    s1.data.aliasCounter = 7;
    s1.setTranscript('t-1', [{ id: 'm1', taskId: 't-1', role: 'user', text: 'hi', createdAt: '' }]);
    s1.save();
    s1.flush();
    // Second save creates workspace.json.bak.
    s1.data.aliasCounter = 8;
    s1.save();
    s1.flush();

    expect(existsSync(join(dir, 'transcripts', 't-1.json'))).toBe(true);
    s1.deleteTranscript('t-1');
    expect(existsSync(join(dir, 'transcripts', 't-1.json'))).toBe(false);

    // Corrupt workspace.json and verify recovery from .bak.
    writeFileSync(join(dir, 'workspace.json'), '{not valid json');
    const s2 = new JsonStore(dir, 5);
    expect(s2.data.aliasCounter).toBe(7);

    // Corrupt a transcript cache file and verify it falls back cleanly instead of throwing.
    mkdirSync(join(dir, 'transcripts'), { recursive: true });
    writeFileSync(join(dir, 'transcripts', 't-bad.json'), '{broken');
    expect(s2.transcript('t-bad')).toEqual([]);
  });
});

describe('WorktreeService fail-closed keepReason', () => {
  it('refuses to delete a worktree when git rev-list cannot verify commits', async () => {
    const { execFileSync } = await import('node:child_process');
    const repo = tempDir('amw-wt-repo-');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: repo });
    const wtBase = tempDir('amw-wt-base-');
    const svc = new WorktreeService(wtBase);
    const info = await svc.create(repo, 'p1', 'test-slug');
    const reason = await svc.keepReason({ ...info, baseRef: '0000000000000000000000000000000000000000' });
    expect(reason).toMatch(/cannot verify commits/);
  });
});
