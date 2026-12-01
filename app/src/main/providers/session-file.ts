import { readdir, rm } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { shq, sshRun } from '../util/ssh';

/** Session ids are uuid-like (OpenCode's: ses_…); anything else never reaches a path or a shell. */
export const SAFE_ID = /^[A-Za-z0-9_-]{8,80}$/;

/**
 * The first file under `root` (searched `depth` folders deep) named `<anything><id>.jsonl`:
 * where Claude Code (projects/<folder>/<id>.jsonl) and Codex (sessions/Y/M/D/rollout-…-<id>.jsonl)
 * keep a conversation. On a host, the same search there over SSH.
 */
export async function findSessionFile(root: string, remoteRoot: string, id: string, depth: number, host?: string): Promise<string | undefined> {
  if (!SAFE_ID.test(id)) return undefined;
  if (host) {
    const r = await sshRun(host, `find ${remoteRoot} -mindepth ${depth} -maxdepth ${depth} -name ${shq(`*${id}.jsonl`)} 2>/dev/null | head -n 1`, 20_000);
    return r.stdout.trim().split('\n')[0] || undefined;
  }
  const walk = async (dir: string, left: number): Promise<string | undefined> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    if (left === 1) return entries.find((e) => e.isFile() && e.name.endsWith(`${id}.jsonl`)) ? join(dir, entries.find((e) => e.isFile() && e.name.endsWith(`${id}.jsonl`))!.name) : undefined;
    // Newest folders first (Codex's dated folders), so a recent conversation is found quickly.
    for (const e of entries.filter((x) => x.isDirectory()).sort((a, b) => b.name.localeCompare(a.name))) {
      const found = await walk(join(dir, e.name), left - 1);
      if (found) return found;
    }
    return undefined;
  };
  return walk(root, depth);
}

/**
 * Deletes files and folders a CLI keeps a conversation in: absolute paths, or `~/…` under the home folder
 * (here, or on `host` over SSH). Missing ones are fine. Only for paths built from a SAFE_ID.
 */
export async function removePaths(paths: string[], host?: string): Promise<void> {
  const ok = paths.filter((p) => p && (isAbsolute(p) || p.startsWith('~/')) && !p.includes('/../'));
  if (!ok.length) return;
  if (host) {
    const args = ok.map((p) => (p.startsWith('~/') ? `"$HOME"/${shq(p.slice(2))}` : shq(p))).join(' ');
    const r = await sshRun(host, `rm -rf -- ${args}`, 30_000);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `rm exited with ${r.code} on ${host}`);
    return;
  }
  for (const p of ok) await rm(p.startsWith('~/') ? join(process.env.AMW_SESSION_HOME || homedir(), p.slice(2)) : p, { recursive: true, force: true });
}

/** Deletes a folder that holds no files any more (only empty folders, if any): here, or on `host`. */
export async function removeIfNoFiles(dir: string, host?: string): Promise<void> {
  if (!isAbsolute(dir) || dir.split('/').filter(Boolean).length < 3) return;
  if (host) {
    await sshRun(host, `d=${shq(dir)}; [ -d "$d" ] && [ -z "$(find "$d" -type f -print -quit)" ] && rm -rf -- "$d"; true`, 20_000);
    return;
  }
  const hasFile = (d: string): boolean => {
    try {
      return readdirSync(d, { withFileTypes: true }).some((e) => !e.isDirectory() || hasFile(join(d, e.name)));
    } catch {
      return true;
    }
  };
  if (!hasFile(dir)) await rm(dir, { recursive: true, force: true });
}
