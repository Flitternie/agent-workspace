// Signing in to Claude Code or Codex from the app: the CLI's own login runs in the background and
// opens the browser; the app only shows the link it prints (for when no browser opened) and notices
// the sign-in through the usual capability check. Credentials never pass through the app, except an
// API key handed straight to `codex login --with-api-key` on stdin (never stored or logged).

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { childEnv, findExecutable, needsShell } from './util/exec';
import { sshRun, sshSpawn } from './util/ssh';
import { INSTALL_SCRIPT } from '../shared/install';

export type LoginMethod = 'claudeai' | 'console' | 'chatgpt' | 'device';

export interface LoginStarted {
  /** A sign-in page the CLI printed (open it if the browser did not come up). */
  url?: string;
  /** A device code to enter on that page (Codex device sign-in). */
  code?: string;
}

const running = new Map<string, ChildProcess>();
const donePromises = new Map<string, Promise<{ ok: boolean; error?: string }>>();
const cancelled = new WeakSet<ChildProcess>();

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
}

function lastErrorLine(out: string): string {
  return (
    stripAnsi(out)
      .split('\n')
      .map((l) => l.trim())
      .filter(
        (l) =>
          l &&
          !/^https?:\/\//.test(l) &&
          !/paste code here if prompted/i.test(l) &&
          !/^open the (following )?(url|link)/i.test(l),
      )
      .pop() ?? ''
  );
}

function killRunning(key: string): void {
  const proc = running.get(key);
  if (!proc) return;
  cancelled.add(proc);
  running.delete(key);
  proc.kill();
}

function trackDone(key: string, proc: ChildProcess, getErr: () => string, onDone: (ok: boolean) => void): void {
  const p = new Promise<{ ok: boolean; error?: string }>((resolve) => {
    let finished = false;
    const finish = (ok: boolean, error?: string) => {
      if (finished) return;
      finished = true;
      if (running.get(key) === proc) running.delete(key);
      if (donePromises.get(key) === p) donePromises.delete(key);
      onDone(ok);
      resolve(ok ? { ok: true } : { ok: false, ...(error ? { error } : {}) });
    };
    proc.on('exit', (code) => {
      if (cancelled.has(proc)) return finish(false, 'Cancelled.');
      finish(code === 0, code === 0 ? undefined : getErr() || `Sign-in exited (${code ?? 'cancelled'}).`);
    });
    proc.on('error', (e) => finish(false, cancelled.has(proc) ? 'Cancelled.' : e.message));
  });
  donePromises.set(key, p);
}

/** Resolves when an in-flight local or host login completes (so account-switch UI knows the exact completion moment). */
export function waitLogin(provider: 'claude' | 'codex', host?: string): Promise<{ ok: boolean; error?: string }> {
  const key = host ? `${host}:${provider}` : provider;
  return donePromises.get(key) ?? Promise.resolve({ ok: false, error: 'No sign-in is under way.' });
}

function args(provider: 'claude' | 'codex', method?: LoginMethod): string[] {
  if (provider === 'claude') return ['auth', 'login', method === 'console' ? '--console' : '--claudeai'];
  return method === 'device' ? ['login', '--device-auth'] : ['login'];
}

function spawnCli(provider: 'claude' | 'codex', argv: string[]): ChildProcess {
  const exe = findExecutable(provider);
  if (!exe) throw new Error(provider === 'claude' ? 'Claude Code is not installed.' : 'Codex is not installed.');
  return spawn(needsShell(exe) ? `"${exe}"` : exe, argv, { env: childEnv(), stdio: 'pipe', shell: needsShell(exe) });
}

/**
 * Starts the CLI's sign-in (it opens the browser). Resolves once it has printed a link or code, or
 * after a few seconds; the process keeps waiting for the browser, and `onDone` runs when it exits.
 */
export function startLogin(provider: 'claude' | 'codex', method: LoginMethod | undefined, onDone: (ok: boolean) => void): Promise<LoginStarted> {
  killRunning(provider);
  const proc = spawnCli(provider, args(provider, method));
  running.set(provider, proc);
  let out = '';
  return new Promise((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(found());
    };
    const found = (): LoginStarted => {
      const url = /https?:\/\/[^\s"'<>]+/.exec(out)?.[0];
      // Device codes look like "ABCD-1234".
      const code = method === 'device' ? /\b[A-Z0-9]{4,}-[A-Z0-9]{4,}\b/.exec(out)?.[0] : undefined;
      return { ...(url ? { url } : {}), ...(code ? { code } : {}) };
    };
    const read = (d: Buffer) => {
      out = (out + d.toString()).slice(-8000);
      const f = found();
      if (f.url && (method !== 'device' || f.code)) settle();
    };
    proc.stdout?.on('data', read);
    proc.stderr?.on('data', read);
    const timer = setTimeout(settle, 4000);
    trackDone(
      provider,
      proc,
      () => lastErrorLine(out),
      (ok) => {
        settle();
        onDone(ok);
      },
    );
  });
}

export function cancelLogin(provider: 'claude' | 'codex'): void {
  killRunning(provider);
}

/** Codex with an API key: the key goes to the CLI on stdin and nowhere else. */
export function loginWithApiKey(key: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let proc: ChildProcess;
    try {
      proc = spawnCli('codex', ['login', '--with-api-key']);
    } catch (error) {
      resolve({ ok: false, error: (error as Error).message });
      return;
    }
    let err = '';
    proc.stderr?.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    const timer = setTimeout(() => {
      proc.kill();
      resolve({ ok: false, error: 'Codex did not finish signing in.' });
    }, 30_000);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      // The CLI's message, with anything key-like masked, in case it echoes input.
      resolve(code === 0 ? { ok: true } : { ok: false, error: err.trim().replace(/sk-[\w-]{6,}/g, 'sk-…') || 'Codex refused the key.' });
    });
    proc.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: e.message });
    });
    proc.stdin?.end(`${key.trim()}\n`);
  });
}

/** Desktop apps that tell what to suggest: a Claude subscription carries over to Claude Code, a ChatGPT one to Codex. */
export function desktopApps(): { claude: boolean; chatgpt: boolean } {
  if (process.platform !== 'darwin') return { claude: false, chatgpt: false };
  const has = (app: string) => existsSync(`/Applications/${app}.app`) || existsSync(`${homedir()}/Applications/${app}.app`);
  return { claude: has('Claude'), chatgpt: has('ChatGPT') };
}

// ---------------------------------------------------------------- on an SSH host

/** Installs a CLI on the host (the user asked, after seeing the command). Errors carry the last lines it printed. */
export async function installOnHost(host: string, provider: 'claude' | 'codex'): Promise<{ ok: boolean; error?: string }> {
  const r = await sshRun(host, `command -v curl >/dev/null || { echo "curl is not installed on this machine" >&2; exit 3; }; ${INSTALL_SCRIPT[provider]}`, 10 * 60_000);
  if (r.code === 0) return { ok: true };
  const tail = `${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-4).join('\n');
  return { ok: false, error: tail || `The installer exited with ${r.code}.` };
}

/**
 * Signs in on the host without a browser there: Codex with a device code (open the link here, enter
 * the code); Claude Code prints a link and then takes the code its page shows (pasted in the app).
 */
export function startHostLogin(host: string, provider: 'claude' | 'codex', onDone: (ok: boolean) => void): Promise<LoginStarted> {
  const key = `${host}:${provider}`;
  killRunning(key);
  const proc = sshSpawn(host, provider === 'codex' ? 'codex login --device-auth' : 'claude auth login');
  running.set(key, proc);
  let out = '';
  return new Promise((resolve) => {
    let settled = false;
    const found = (): LoginStarted => {
      const url = /https?:\/\/[^\s"'<>]+/.exec(out)?.[0];
      const code = provider === 'codex' ? /\b[A-Z0-9]{4,}-[A-Z0-9]{4,}\b/.exec(out)?.[0] : undefined;
      return { ...(url ? { url } : {}), ...(code ? { code } : {}) };
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(found());
    };
    const read = (d: Buffer) => {
      out = (out + d.toString()).slice(-8000);
      const f = found();
      if (f.url && (provider !== 'codex' || f.code)) settle();
    };
    proc.stdout.on('data', read);
    proc.stderr.on('data', read);
    const timer = setTimeout(settle, 15_000);
    trackDone(
      key,
      proc,
      () => lastErrorLine(out),
      (ok) => {
        settle();
        onDone(ok);
      },
    );
  });
}

/** The code Claude's sign-in page showed, handed to the waiting login on the host. */
export function sendHostLoginCode(host: string, provider: 'claude' | 'codex', code: string): void {
  const proc = running.get(`${host}:${provider}`);
  if (!proc?.stdin) throw new Error('That sign-in is no longer waiting; start it again.');
  proc.stdin.write(`${code.trim()}\n`);
}

export function cancelHostLogin(host: string, provider: 'claude' | 'codex'): void {
  killRunning(`${host}:${provider}`);
}

/** Signs out the CLI on this computer or on an SSH host so the user can switch accounts cleanly. */
export async function logoutCli(provider: 'claude' | 'codex', host?: string): Promise<{ ok: boolean; error?: string }> {
  if (host) {
    const cmd = provider === 'codex' ? 'codex logout' : 'claude auth logout';
    const r = await sshRun(host, cmd, 30_000);
    if (r.code === 0) return { ok: true };
    const tail = `${r.stderr}\n${r.stdout}`.trim().split('\n').pop() ?? '';
    return { ok: false, error: tail || `Could not sign out ${provider} on ${host}.` };
  }
  return new Promise((resolve) => {
    let proc: ChildProcess;
    try {
      proc = spawnCli(provider, provider === 'codex' ? ['logout'] : ['auth', 'logout']);
    } catch (error) {
      resolve({ ok: false, error: (error as Error).message });
      return;
    }
    let out = '';
    proc.stdout?.on('data', (d: Buffer) => (out = (out + d.toString()).slice(-2000)));
    proc.stderr?.on('data', (d: Buffer) => (out = (out + d.toString()).slice(-2000)));
    const timer = setTimeout(() => {
      proc.kill();
      resolve({ ok: false, error: 'Sign out timed out.' });
    }, 20_000);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? { ok: true } : { ok: false, error: out.trim().split('\n').pop() || `Could not sign out ${provider}.` });
    });
    proc.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: e.message });
    });
  });
}

/**
 * Restarts the managed `codex app-server daemon` on an SSH host so it reloads fresh credentials
 * from `~/.codex/auth.json` after an account switch or re-login.
 */
export async function restartRemoteCodexDaemon(host: string): Promise<void> {
  await sshRun(
    host,
    'codex app-server daemon restart >/dev/null 2>&1 || { codex app-server daemon stop >/dev/null 2>&1; codex app-server daemon start >/dev/null 2>&1; }; true',
    30_000,
  ).catch(() => {});
}
