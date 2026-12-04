// Updating the app from inside it. The latest GitHub release is looked up now and then; when it is
// newer, its installer for this machine is downloaded in the background and checked against the
// SHA-256 digest GitHub publishes for it. "Restart to update" then quits the app and a small detached
// script puts the new version in place and opens it: on macOS it copies the app out of the DMG over
// the installed one (the builds are not signed with a Developer ID, so Squirrel.Mac cannot be used; a
// file the app downloads itself carries no quarantine flag, so Gatekeeper lets it open); on Windows it
// runs the installer silently, which opens the app when it is done.

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { accessSync, constants, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { UpdateState } from '../shared/types';

const REPO = 'Flitternie/agent-workspace';
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
  /** "sha256:<hex>", as GitHub computes it for each uploaded asset. */
  digest?: string | null;
}

export interface Release {
  tag_name: string;
  html_url: string;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  assets: ReleaseAsset[];
}

/** "v0.16.2" → [0, 16, 2]; anything else → undefined. */
export function parseVersion(v: string): [number, number, number] | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** Pure filename with no path separators, traversal, or shell/batch metacharacters. */
const SAFE_ASSET_NAME = /^[A-Za-z0-9._-]+$/;
const isSafeAssetName = (name: string) => SAFE_ASSET_NAME.test(name) && !name.includes('..');

/** The release's installer for this machine, as the release workflow names them. */
export function assetFor(release: Release, platform: NodeJS.Platform, arch: string): ReleaseAsset | undefined {
  if (platform === 'darwin') return release.assets.find((a) => isSafeAssetName(a.name) && a.name.endsWith(`-${arch}.dmg`));
  if (platform === 'win32' && arch === 'x64') return release.assets.find((a) => isSafeAssetName(a.name) && /^Agent-Workspace-Setup-.*\.exe$/.test(a.name));
  return undefined;
}

/** The installed .app on macOS, from the running executable (…/Agent Workspace.app/Contents/MacOS/Agent Workspace). */
export function macBundle(exe: string): string | undefined {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(exe);
  return m?.[1];
}

/**
 * The installed app behind a translocated one. macOS runs a quarantined app the user never approved
 * from a random read-only folder (App Translocation), a read-only mount of the real one; the mount
 * table names it: "/Applications/X.app on /private/var/…/AppTranslocation/<id> (nullfs, …)".
 */
export function untranslocate(bundle: string, mounts: string): string | undefined {
  const m = /^(.*\/AppTranslocation\/[^/]+)\/d\/[^/]+\.app$/.exec(bundle);
  if (!m) return bundle;
  for (const line of mounts.split('\n')) {
    const at = line.lastIndexOf(` on ${m[1]} (`);
    if (at > 0) return line.slice(0, at);
  }
  return undefined;
}

/**
 * Where the new version can go without asking. A translocated app is updated where it really is;
 * an app run from the DMG itself, or from a folder the user cannot write to, by downloading instead.
 */
export function installTarget(platform: NodeJS.Platform, exe: string, mounts = ''): string | undefined {
  if (platform === 'win32') return exe;
  if (platform !== 'darwin') return undefined;
  const run = macBundle(exe);
  const bundle = run && untranslocate(run, mounts);
  if (!bundle || bundle.startsWith('/Volumes/') || !bundle.endsWith('.app')) return undefined;
  try {
    accessSync(dirname(bundle), constants.W_OK);
    accessSync(bundle, constants.W_OK);
    return bundle;
  } catch {
    return undefined;
  }
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The script that replaces the installed app once this one has quit, then opens it (the old one again if anything fails). */
export function macScript(pid: number, dmg: string, bundle: string, env: Record<string, string> = {}): string {
  const envArgs = Object.entries(env).map(([k, v]) => ` --env ${shq(`${k}=${v}`)}`).join('');
  return `#!/bin/bash
PID=${pid}
DMG=${shq(dmg)}
DEST=${shq(bundle)}
for _ in $(seq 1 600); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
MNT=$(mktemp -d /tmp/amw-update.XXXXXX)
if hdiutil attach -nobrowse -noautoopen -readonly -mountpoint "$MNT" "$DMG" >/dev/null; then
  SRC=$(find "$MNT" -maxdepth 1 -name '*.app' | head -n 1)
  if [ -n "$SRC" ] && rm -rf "$DEST.new" && ditto "$SRC" "$DEST.new"; then
    rm -rf "$DEST.old"
    if mv "$DEST" "$DEST.old" && mv "$DEST.new" "$DEST"; then
      rm -rf "$DEST.old"
      rm -f "$DMG"
    else
      [ -d "$DEST" ] || mv "$DEST.old" "$DEST"
      rm -rf "$DEST.new"
    fi
  fi
  hdiutil detach "$MNT" -quiet || hdiutil detach "$MNT" -force -quiet
fi
rmdir "$MNT" 2>/dev/null
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null
open${envArgs} "$DEST"
`;
}

/** Windows: once the app has quit, its installer runs silently over the installed copy and opens it (--force-run). */
export function winScript(pid: number, installer: string): string {
  return `@echo off\r
:wait\r
tasklist /FI "PID eq ${pid}" 2>NUL | find "${pid}" >NUL && (timeout /t 1 /nobreak >NUL & goto wait)\r
"${installer}" --updated /S --force-run\r
`;
}

export interface UpdaterDeps {
  version: string;
  platform: NodeJS.Platform;
  arch: string;
  exe: string;
  /** The mount table (`mount`), to find a translocated app's real place (macOS). */
  mounts?: () => string;
  pid: number;
  /** Where downloads and the install script go. */
  dir: string;
  fetch: typeof fetch;
  /** The latest-release endpoint (tests: a local one). */
  api?: string;
  onChange: (state: UpdateState) => void;
  /** Quits the app (agents are stopped first); the install script waits for the process to end. */
  quit: () => void;
  log?: (...args: unknown[]) => void;
  /** Environment the new version opens with (a data folder given by AMW_DATA_DIR stays the same). */
  env?: Record<string, string>;
  /** Tests: the script is written but not run. */
  dryRun?: boolean;
}

export class Updater {
  private state: UpdateState;
  private timer?: NodeJS.Timeout;
  private file?: string;
  private busy?: Promise<void>;

  constructor(private deps: UpdaterDeps) {
    this.state = { current: deps.version, status: 'idle' };
  }

  get snapshot(): UpdateState {
    return this.state;
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onChange(this.state);
  }

  /** Looks now, a little after launch, and every few hours. */
  start(firstAfterMs = 15_000): void {
    setTimeout(() => void this.check(), firstAfterMs).unref?.();
    this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Looks for a newer release and, when there is one this machine can install, downloads it. */
  check(): Promise<void> {
    if (this.busy || this.state.status === 'downloading' || this.state.status === 'installing') return this.busy ?? Promise.resolve();
    return (this.busy = this.doCheck().finally(() => (this.busy = undefined)));
  }

  private async doCheck(): Promise<void> {
    // If an older update is already downloaded and ready, keep it as a fallback while looking for a newer one.
    const readyBackup =
      this.state.status === 'ready' && this.file && existsSync(this.file) && this.state.latest
        ? { state: { ...this.state }, file: this.file }
        : undefined;
    const checkedAt = new Date().toISOString();
    this.set({ status: 'checking', error: undefined, checkedAt });
    let release: Release;
    try {
      const r = await this.deps.fetch(this.deps.api ?? `https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agent-workspace' } });
      if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
      release = (await r.json()) as Release;
    } catch (error) {
      const message = `Could not check for updates: ${(error as Error).message}`;
      if (readyBackup && existsSync(readyBackup.file)) {
        this.file = readyBackup.file;
        return this.set({ ...readyBackup.state, checkedAt, error: message });
      }
      return this.set({ status: 'error', error: message });
    }
    const latest = release.tag_name.replace(/^v/, '');
    if (release.draft || release.prerelease || !isNewer(latest, this.deps.version)) {
      // Up to date (an update just installed, say): no installer is needed any more.
      this.file = undefined;
      this.prune();
      return this.set({ status: 'current', latest, error: undefined });
    }
    // Already downloaded this exact version (or newer): stay ready without re-downloading.
    if (readyBackup && !isNewer(latest, readyBackup.state.latest!) && existsSync(readyBackup.file)) {
      this.file = readyBackup.file;
      return this.set({ ...readyBackup.state, checkedAt, error: undefined });
    }
    const asset = assetFor(release, this.deps.platform, this.deps.arch);
    const target = installTarget(this.deps.platform, this.deps.exe, this.deps.mounts?.());
    const base = { latest, notes: release.body?.trim() || undefined, url: release.html_url };
    // Nothing to install here by itself (no build for this machine, or an app it cannot replace): the release page.
    if (!asset || !target) return this.set({ ...base, status: 'available', manual: true, error: undefined });
    await this.download(asset, base, readyBackup);
  }

  private async download(
    asset: ReleaseAsset,
    base: Pick<UpdateState, 'latest' | 'notes' | 'url'>,
    fallback?: { state: UpdateState; file: string },
  ): Promise<void> {
    const expected = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1]?.toLowerCase();
    if (!expected || !isSafeAssetName(asset.name)) return this.set({ ...base, status: 'available', manual: true });
    // Production downloads against the default GitHub feed must stay on official GitHub download hosts.
    if (!this.deps.api && !this.deps.dryRun) {
      let host = '';
      let proto = '';
      try {
        const u = new URL(asset.browser_download_url);
        host = u.hostname.toLowerCase();
        proto = u.protocol;
      } catch {
        return this.set({ ...base, status: 'available', manual: true });
      }
      if (proto !== 'https:' || !(host === 'github.com' || host.endsWith('.githubusercontent.com')))
        return this.set({ ...base, status: 'available', manual: true });
    }
    mkdirSync(this.deps.dir, { recursive: true });
    const file = join(this.deps.dir, asset.name);
    // Downloaded before (an earlier check, or before a restart that did not install it): kept if it checks out.
    if (existsSync(file) && (await sha256File(file)) === expected) {
      this.file = file;
      this.prune(file);
      return this.set({ ...base, status: 'ready', progress: 1, manual: false, error: undefined });
    }
    this.set({ ...base, status: 'downloading', progress: 0, manual: false, error: undefined });
    const part = `${file}.part`;
    let out: ReturnType<typeof createWriteStream> | undefined;
    try {
      const r = await this.deps.fetch(asset.browser_download_url, { headers: { 'User-Agent': 'agent-workspace' } });
      if (!r.ok || !r.body) throw new Error(`download answered ${r.status}`);
      const hash = createHash('sha256');
      out = createWriteStream(part);
      let streamErr: Error | null = null;
      out.on('error', (e) => (streamErr = e));
      const total = asset.size || Number(r.headers.get('content-length')) || 0;
      let got = 0;
      let shown = 0;
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (streamErr) throw streamErr;
        hash.update(value);
        got += value.length;
        if (!out.write(value)) {
          await new Promise<void>((res, rej) => {
            const onDrain = () => {
              out!.off('error', onErr);
              res();
            };
            const onErr = (e: Error) => {
              out!.off('drain', onDrain);
              rej(e);
            };
            out!.once('drain', onDrain);
            out!.once('error', onErr);
          });
        }
        const progress = total ? got / total : 0;
        if (progress - shown >= 0.02) {
          shown = progress;
          this.set({ progress });
        }
      }
      if (streamErr) throw streamErr;
      await new Promise<void>((res, rej) => out!.end((e?: Error | null) => (e ? rej(e) : res())));
      if (hash.digest('hex') !== expected) throw new Error('the download does not match the release’s checksum');
      rmSync(file, { force: true });
      renameSync(part, file);
      this.file = file;
      this.prune(file);
      this.set({ status: 'ready', progress: 1, error: undefined });
    } catch (error) {
      out?.destroy();
      rmSync(part, { force: true });
      const message = `Could not download ${base.latest}: ${(error as Error).message}`;
      if (fallback && existsSync(fallback.file)) {
        this.file = fallback.file;
        this.set({ ...fallback.state, error: message });
        return;
      }
      this.set({ status: 'error', error: message });
    }
  }

  /**
   * Deletes downloaded installers other than `keep` (older versions, ones already installed, unfinished
   * downloads), so one at most stays on disk. The install script is left: it may be what is running.
   */
  private prune(keep?: string): void {
    let names: string[] = [];
    try {
      names = readdirSync(this.deps.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(this.deps.dir, name);
      if (path === keep || name.startsWith('install-update.')) continue;
      try {
        rmSync(path, { force: true, recursive: true });
      } catch (error) {
        this.deps.log?.('[update] could not delete', path, error);
      }
    }
  }

  /** Quits and installs the downloaded version, which then opens by itself. */
  install(): void {
    if (this.state.status !== 'ready' || !this.file) throw new Error('No update is ready to install.');
    const target = installTarget(this.deps.platform, this.deps.exe, this.deps.mounts?.());
    if (!target) throw new Error('This copy of the app cannot be replaced from inside it; download the new version instead.');
    const { pid, dir } = this.deps;
    if (this.deps.platform === 'darwin') {
      const script = join(dir, 'install-update.sh');
      writeFileSync(script, macScript(pid, this.file, target, this.deps.env), { mode: 0o755 });
      if (!this.deps.dryRun) spawn('/bin/bash', [script], { detached: true, stdio: 'ignore' }).unref();
    } else {
      const script = join(dir, 'install-update.cmd');
      writeFileSync(script, winScript(pid, this.file));
      if (!this.deps.dryRun) spawn('cmd.exe', ['/d', '/c', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
    this.deps.log?.('installing update', this.state.latest, 'over', target);
    this.set({ status: 'installing' });
    this.deps.quit();
  }
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}
