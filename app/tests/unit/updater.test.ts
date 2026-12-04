import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { assetFor, installTarget, isNewer, macBundle, macScript, untranslocate, Updater, type Release } from '../../src/main/updater';
import type { UpdateState } from '../../src/shared/types';

const bytes = new TextEncoder().encode('new version');
const sha = createHash('sha256').update(bytes).digest('hex');

function release(over: Partial<Release> = {}, digest = `sha256:${sha}`): Release {
  return {
    tag_name: 'v0.17.0',
    html_url: 'https://github.com/Flitternie/agent-workspace/releases/tag/v0.17.0',
    body: '## Features\n- x',
    assets: [
      { name: 'Agent-Workspace-0.17.0-arm64.dmg', browser_download_url: 'https://dl/dmg', size: bytes.length, digest },
      { name: 'Agent-Workspace-Setup-0.17.0.exe', browser_download_url: 'https://dl/exe', size: bytes.length, digest },
    ],
    ...over,
  };
}

function fakeFetch(rel: Release) {
  return vi.fn(async (url: string | URL | Request) => {
    if (String(url).includes('/releases/latest')) return new Response(JSON.stringify(rel), { status: 200 });
    return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
  }) as unknown as typeof fetch;
}

/** An installed app in a folder the test can write to. */
function installed(): { exe: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'amw-update-'));
  const macos = join(root, 'Applications', 'Agent Workspace.app', 'Contents', 'MacOS');
  mkdirSync(macos, { recursive: true });
  return { exe: join(macos, 'Agent Workspace'), dir: join(root, 'updates') };
}

function updater(rel: Release, over: { version?: string; exe?: string } = {}) {
  const at = installed();
  const states: UpdateState[] = [];
  const quit = vi.fn();
  const u = new Updater({ version: over.version ?? '0.16.1', platform: 'darwin', arch: 'arm64', exe: over.exe ?? at.exe, pid: 4242, dir: at.dir, fetch: fakeFetch(rel), onChange: (s) => states.push(s), quit, dryRun: true });
  return { u, states, quit, at };
}

describe('updater', () => {
  it('compares versions and picks this machine’s installer', () => {
    expect(isNewer('0.17.0', '0.16.1')).toBe(true);
    expect(isNewer('0.16.10', '0.16.9')).toBe(true);
    expect(isNewer('0.16.1', '0.16.1')).toBe(false);
    expect(isNewer('0.15.9', '0.16.0')).toBe(false);
    expect(assetFor(release(), 'darwin', 'arm64')?.name).toBe('Agent-Workspace-0.17.0-arm64.dmg');
    expect(assetFor(release(), 'darwin', 'x64')).toBeUndefined();
    expect(assetFor(release(), 'win32', 'x64')?.name).toBe('Agent-Workspace-Setup-0.17.0.exe');
  });

  it('replaces only an installed app it can write to', () => {
    expect(macBundle('/Applications/Agent Workspace.app/Contents/MacOS/Agent Workspace')).toBe('/Applications/Agent Workspace.app');
    expect(installTarget('darwin', '/Volumes/Agent Workspace 0.16.1/Agent Workspace.app/Contents/MacOS/Agent Workspace')).toBeUndefined();
    const translocated = '/private/var/folders/x/T/AppTranslocation/ABC-1/d/Agent Workspace.app';
    // Unknown to the mount table: not updated from inside.
    expect(untranslocate(translocated, '')).toBeUndefined();
    expect(untranslocate(translocated, '/dev/disk3s1 on / (apfs)\n/Applications/Agent Workspace.app on /private/var/folders/x/T/AppTranslocation/ABC-1 (nullfs, local, read-only, nobrowse)')).toBe('/Applications/Agent Workspace.app');
    expect(untranslocate('/Applications/Agent Workspace.app', '')).toBe('/Applications/Agent Workspace.app');
    const { exe } = installed();
    expect(installTarget('darwin', exe)).toBe(exe.replace(/\/Contents\/MacOS\/.*$/, ''));
  });

  it('downloads a newer release, checks it, and installs it on restart', async () => {
    const { u, states, quit, at } = updater(release());
    await u.check();
    expect(u.snapshot).toMatchObject({ status: 'ready', latest: '0.17.0', manual: false, notes: '## Features\n- x' });
    expect(states.some((s) => s.status === 'downloading')).toBe(true);
    const file = join(at.dir, 'Agent-Workspace-0.17.0-arm64.dmg');
    expect(readFileSync(file, 'utf8')).toBe('new version');
    u.install();
    expect(quit).toHaveBeenCalled();
    const script = readFileSync(join(at.dir, 'install-update.sh'), 'utf8');
    expect(script).toBe(macScript(4242, file, at.exe.replace(/\/Contents\/MacOS\/.*$/, '')));
    expect(script).toContain('hdiutil attach');
    expect(u.snapshot.status).toBe('installing');
  });

  it('keeps one installer at most: older ones go when a newer one is downloaded, and all once up to date', async () => {
    const { u, at } = updater(release());
    mkdirSync(at.dir, { recursive: true });
    // Left from before: an older version downloaded but never installed, an unfinished download, the last install's script.
    for (const f of ['Agent-Workspace-0.16.5-arm64.dmg', 'Agent-Workspace-0.16.9-arm64.dmg.part', 'install-update.sh']) writeFileSync(join(at.dir, f), 'old');
    await u.check();
    expect(readdirSync(at.dir).sort()).toEqual(['Agent-Workspace-0.17.0-arm64.dmg', 'install-update.sh']);
    // After installing 0.17.0 the app opens up to date: its installer goes too.
    const after = new Updater({ version: '0.17.0', platform: 'darwin', arch: 'arm64', exe: at.exe, pid: 1, dir: at.dir, fetch: fakeFetch(release()), onChange: () => {}, quit: () => {}, dryRun: true });
    await after.check();
    expect(after.snapshot.status).toBe('current');
    expect(readdirSync(at.dir)).toEqual(['install-update.sh']);
  });

  it('refuses a download that does not match the release’s checksum', async () => {
    const { u, at } = updater(release({}, `sha256:${'0'.repeat(64)}`));
    await u.check();
    expect(u.snapshot.status).toBe('error');
    expect(u.snapshot.error).toMatch(/checksum/);
    expect(existsSync(join(at.dir, 'Agent-Workspace-0.17.0-arm64.dmg'))).toBe(false);
    expect(() => u.install()).toThrow(/No update is ready/);
  });

  it('says it is up to date, or sends to the release page when it cannot install here', async () => {
    const current = updater(release(), { version: '0.17.0' });
    await current.u.check();
    expect(current.u.snapshot.status).toBe('current');
    const fromDmg = updater(release(), { exe: '/Volumes/AW/Agent Workspace.app/Contents/MacOS/Agent Workspace' });
    await fromDmg.u.check();
    expect(fromDmg.u.snapshot).toMatchObject({ status: 'available', manual: true, url: release().html_url });
  });

  it('checks again while ready, skips an older downloaded version when a newer release appears, and keeps the ready fallback on failure', async () => {
    const at = installed();
    const bytes2 = new TextEncoder().encode('newer 0.17.1');
    const sha2 = createHash('sha256').update(bytes2).digest('hex');
    const rel1 = release();
    const rel2 = release(
      {
        tag_name: 'v0.17.1',
        html_url: 'https://github.com/Flitternie/agent-workspace/releases/tag/v0.17.1',
        body: '## Fixes\n- skip 0.17.0',
        assets: [
          { name: 'Agent-Workspace-0.17.1-arm64.dmg', browser_download_url: 'https://dl/dmg-171', size: bytes2.length, digest: `sha256:${sha2}` },
        ],
      },
      `sha256:${sha2}`,
    );

    let currentRel: Release = rel1;
    let failLatest = false;
    let failDownload = false;
    let downloadCalls = 0;
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes('/releases/latest')) {
        if (failLatest) return new Response('boom', { status: 503 });
        return new Response(JSON.stringify(currentRel), { status: 200 });
      }
      downloadCalls++;
      if (failDownload) return new Response('err', { status: 500 });
      const body = s.includes('171') ? bytes2 : bytes;
      return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } });
    }) as unknown as typeof fetch;

    const quit = vi.fn();
    const u = new Updater({ version: '0.16.1', platform: 'darwin', arch: 'arm64', exe: at.exe, pid: 4242, dir: at.dir, fetch: fetchMock, onChange: () => {}, quit, dryRun: true });

    // 1. Download 0.17.0 -> ready.
    await u.check();
    expect(u.snapshot).toMatchObject({ status: 'ready', latest: '0.17.0' });
    expect(downloadCalls).toBe(1);

    // 2. Re-checking when GitHub still serves 0.17.0 does NOT re-download.
    await u.check();
    expect(u.snapshot).toMatchObject({ status: 'ready', latest: '0.17.0', error: undefined });
    expect(downloadCalls).toBe(1);

    // 3. Re-checking when GitHub fails keeps 0.17.0 ready (does not break existing downloaded update).
    failLatest = true;
    await u.check();
    expect(u.snapshot.status).toBe('ready');
    expect(u.snapshot.latest).toBe('0.17.0');
    expect(u.snapshot.error).toMatch(/503/);
    failLatest = false;

    // 4. 0.17.1 published, download fails transiently -> still keeps 0.17.0 ready as fallback.
    currentRel = rel2;
    failDownload = true;
    await u.check();
    expect(u.snapshot.status).toBe('ready');
    expect(u.snapshot.latest).toBe('0.17.0');
    expect(u.snapshot.error).toMatch(/Could not download 0\.17\.1/);
    failDownload = false;

    // 5. Next check downloads 0.17.1, prunes 0.17.0, and installs 0.17.1 directly.
    await u.check();
    expect(u.snapshot).toMatchObject({ status: 'ready', latest: '0.17.1', error: undefined });
    expect(readdirSync(at.dir)).toEqual(['Agent-Workspace-0.17.1-arm64.dmg']);
    u.install();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(at.dir, 'install-update.sh'), 'utf8')).toContain('Agent-Workspace-0.17.1-arm64.dmg');
  });
});
