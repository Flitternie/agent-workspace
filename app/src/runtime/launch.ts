// Starting an agent's CLI on this machine from the research runtime (while the app is away): as a detached run
// laid out like the app's (util/detached.ts), so the app can take it over when it is back, and handed its first
// turn in its own protocol. The runtime then follows it like any other run and answers its research tool calls.
//
//   claude  stream-json, with the research tools as an MCP server (--mcp-config: the Python bridge to the runtime)
//   acp     ACP JSON-RPC (OpenCode, Antigravity), with the research tools likewise (mcpServers)
// (A Codex agent starts as a thread in Codex's own daemon instead: codex-daemon.ts.)
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PI_RPC } from '../shared/pi-rpc';
import { acpAgent } from '../shared/acp-agents';
import type { AgentProvider, PermissionMode } from '../shared/types';
import type { WorkspaceTool } from '../main/main-agent';
import { PY_BRIDGE, PY_BRIDGE_FILE } from '../main/providers/acp-mcp';
import { detachedSpawn, leaveRun, type RemoteRunner } from '../main/util/detached';
import { shq } from '../main/util/ssh';
import type { RunProtocol } from '../main/away-run';
import { protocolOf } from '../main/away-run';
import type { RunFollower } from './follow';
import { turnLine, writeToRun } from './look';
import { runtimeToolsEnv } from './tools-env';

/** Commands run on this machine itself (the runtime is on the host). */
export const localRunner: RemoteRunner = {
  spawn: (command) => spawn('sh', ['-c', command], { stdio: 'pipe' }),
  run: (command) =>
    new Promise((resolve) => {
      const p = spawn('sh', ['-c', command], { stdio: 'pipe' });
      let stdout = '';
      let stderr = '';
      p.stdout.on('data', (d) => (stdout += d));
      p.stderr.on('data', (d) => (stderr += d));
      p.on('close', (code) => resolve({ code: code ?? 255, stdout, stderr }));
    }),
};

const CLAUDE_MODE: Record<PermissionMode, string> = { auto: 'auto', edits: 'acceptEdits', ask: 'default' };

export interface LaunchSpec {
  provider: AgentProvider;
  taskId: string;
  cwd: string;
  /** Its role and the research's rules (what the app gives as its instructions). */
  instructions: string;
  /** Its first message (its brief). */
  message: string;
  /** A session to continue instead of a new one. */
  resume?: string;
  model?: string;
  permissionMode?: PermissionMode;
  readOnly?: boolean;
  /** Extra directories the research policy permits (also exposed to ACP sessions). */
  additionalDirectories?: string[];
  /** Directories exposed to the CLI terminal sandbox only (e.g. worktree parent `.git`), never auto-approved for edits. */
  sandboxDirs?: string[];
  tools: WorkspaceTool[];
  /** A command line used in place of the CLI's own (tests). */
  command?: string;
}

function realOrSame(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export interface Launched {
  runId: string;
  protocol: RunProtocol;
}

/** The Python MCP bridge for an ACP CLI here: put in ~/.agent-workspace/bin (content-addressed). */
function bridgePath(): string {
  const dir = join(process.env.HOME || homedir(), '.agent-workspace', 'bin');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, PY_BRIDGE_FILE);
  writeFileSync(file, PY_BRIDGE, { mode: 0o700 });
  return file;
}

/** The CLI's command line for a run. */
function commandFor(spec: LaunchSpec): string {
  if (spec.command) return `cd ${shq(spec.cwd)} || exit 3; exec ${spec.command}`;
  const cd = `cd ${shq(spec.cwd)} || exit 3; `;
  if (spec.provider === 'claude') {
    const mcp = { mcpServers: { research: { type: 'stdio', command: 'python3', args: [bridgePath()], env: { AMW_TASK_ID: spec.taskId, ...runtimeToolsEnv() } } } };
    const research = spec.tools.length ? ['--mcp-config', JSON.stringify(mcp), '--allowedTools', spec.tools.map((t) => `mcp__research__${t.name}`).join(',')] : [];
    const args = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--permission-mode', CLAUDE_MODE[spec.permissionMode ?? 'auto'], ...research, ...(spec.model ? ['--model', spec.model] : []), ...(spec.resume ? ['--resume', spec.resume] : [])];
    return `${cd}exec claude ${args.map(shq).join(' ')}`;
  }
  const acp = acpAgent(spec.provider);
  if (spec.provider === 'pi') return `${cd}exec node -e ${shq(PI_RPC)} pi`;
  if (!acp) throw new Error(`${spec.provider} cannot be started from the research runtime.`);
  // Antigravity (`agy acp --add-dir`) needs worktree shared `.git` dirs in its terminal sandbox so local git works without prompts.
  const addDirs =
    spec.provider === 'antigravity' && spec.sandboxDirs?.length
      ? [...new Set(spec.sandboxDirs.map(realOrSame))].flatMap((d) => ['--add-dir', d])
      : [];
  const env = spec.provider === 'dsh' ? 'export DSH_PERMISSION_MODE=read-only; ' : '';
  return `${cd}${env}exec ${[acp.command, ...acp.args, ...addDirs].map(shq).join(' ')}`;
}

/** Waits for a JSON-RPC response (by id) from the run. */
async function response(follow: RunFollower, id: string, ms = 120_000): Promise<Record<string, unknown>> {
  const end = Date.now() + ms;
  for (;;) {
    follow.poll();
    const r = follow.responses.get(id);
    if (r) {
      if (r.error) throw new Error(`${JSON.stringify(r.error).slice(0, 300)}`);
      return (r.result as Record<string, unknown>) ?? {};
    }
    if (Date.now() > end) throw new Error(`No answer to request ${id} from the CLI.`);
    await new Promise((res) => setTimeout(res, 250));
  }
}

// Starting a detached CLI is asynchronous. The FIFO can be absent (ENOENT) or have
// no reader yet (ENXIO). Never replay a write that may already have reached the CLI.
export async function initializeRun(dir: string, request: unknown): Promise<void> {
  const line = JSON.stringify(request);
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      return writeToRun(dir, line);
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      if (e.syscall !== 'open' || (e.code !== 'ENOENT' && e.code !== 'ENXIO') ||
          existsSync(join(dir, 'exit')) || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}

/**
 * Starts the run and hands it its first turn. `follow` is called with the run's folder (the caller keeps the
 * follower) and resolves to it. Resolves to the run, and the session (thread) id once the CLI has given it.
 */
export async function launch(spec: LaunchSpec, runsDir: string, follow: (runId: string, protocol: RunProtocol) => RunFollower): Promise<Launched & { sessionId: string }> {
  const protocol = protocolOf(spec.provider);
  if (!protocol) throw new Error(`${spec.provider} cannot be started from the research runtime.`);
  const proc = detachedSpawn(localRunner, commandFor(spec));
  const run = leaveRun(proc);
  if (!run) throw new Error('The CLI could not be started.');
  const f = follow(run.runId, protocol);
  const dir = join(runsDir, run.runId);
  const write = (m: unknown) => writeToRun(dir, typeof m === 'string' ? m : JSON.stringify(m));

  if (protocol === 'claude') {
    // As the SDK does: its role with the initialize (the research tools are its MCP server, in its command line).
    await initializeRun(dir, { type: 'control_request', request_id: 'amw-init', request: { subtype: 'initialize', ...(spec.instructions ? { appendSystemPrompt: spec.instructions } : {}) } });
    await response(f, 'amw-init', 60_000).catch(() => undefined);
    write(turnLine('claude', spec.resume ?? '', spec.message, 0));
    // Its session id comes with its first output (system init).
    const end = Date.now() + 60_000;
    while (!f.sessionId && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 250));
      f.poll();
    }
    return { runId: run.runId, protocol, sessionId: f.sessionId || spec.resume || '' };
  }

  if (protocol === 'codex') throw new Error('A Codex agent starts as a thread in its daemon.');

  // ACP: the research tools through the bridge (to our tool server, by the agent's id); its role with the brief.
  await initializeRun(dir, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
  const initRes = await response(f, '1');
  const capabilities = (initRes.agentCapabilities ?? {}) as Record<string, unknown>;
  const sessionCaps = (capabilities.sessionCapabilities ?? {}) as Record<string, unknown>;
  const extraDirs = [...new Set([...(spec.additionalDirectories ?? []), ...(spec.sandboxDirs ?? [])].map(realOrSame))];
  const dirs = spec.provider === 'pi' ? { readOnly: !!spec.readOnly, model: spec.model }
    : sessionCaps.additionalDirectories && extraDirs.length ? { additionalDirectories: extraDirs } : {};
  const python = spec.tools.length && spec.provider === 'dsh' ? execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim() : 'python3';
  const mcpServers = !spec.tools.length ? [] : [{ name: 'research', command: python, args: [bridgePath()], env: [{ name: 'AMW_TASK_ID', value: spec.taskId }, ...Object.entries(runtimeToolsEnv()).map(([name, value]) => ({ name, value }))] }];
  const cwd = realOrSame(spec.cwd);
  const resumeMethod = capabilities.loadSession !== true && sessionCaps.resume ? 'session/resume' : 'session/load';
  write({ jsonrpc: '2.0', id: 2, method: spec.resume ? resumeMethod : 'session/new', params: spec.resume ? { sessionId: spec.resume, cwd, mcpServers, ...dirs } : { cwd, mcpServers, ...dirs } });
  const got = await response(f, '2', 180_000);
  const sessionId = spec.resume ?? String(got.sessionId ?? '');
  if (!sessionId) throw new Error('The CLI did not start a session.');
  write({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: spec.instructions ? `<system-reminder>\n${spec.instructions}\n</system-reminder>\n\n${spec.message}` : spec.message }] } });
  return { runId: run.runId, protocol, sessionId };
}
