// What the app answers for an ACP agent's permission request without asking (Antigravity asks for most commands
// and offers no "always"): in the "auto" mode, what only looks (reading, searching, fetching, read-only commands
// and pipelines) plus standard local verification commands (typecheck, lint, unit tests); in any mode, commands
// of a program the user allowed for this session. The same rules apply in the app, for a run left on a host, and
// in the research runtime there while the app is away.
import type { PermissionMode } from '../../shared/types';
import { isReadOnlySegment, isSafeCdSegment, readOnlyCommand, splitSafeShell } from './acp-content';

/** The option id of "allow commands of this program for this session" (the program follows). */
export const ALLOW_PROGRAM = 'amw-allow-program:';

/** Programs never allowed for a whole session at once: they can run anything, or undo anything. */
const NEVER = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'env', 'sudo', 'su', 'doas', 'eval', 'exec', 'xargs', 'nohup', 'time', 'timeout', 'nice', 'rm', 'rmdir', 'dd', 'mkfs', 'shred', 'chmod', 'chown', 'kill', 'killall', 'pkill', 'shutdown', 'reboot', 'ssh', 'scp', 'rsync', 'curl', 'wget', 'osascript']);

/** The command a tool call runs: its input's command, else its title without the agent's "Run command:" label. */
export function toolCommand(tool: { title?: string; rawInput?: unknown }): string {
  const input = tool.rawInput && typeof tool.rawInput === 'object' ? (tool.rawInput as Record<string, unknown>) : {};
  const c = input.command ?? input.cmd ?? input.CommandLine ?? input.commandLine;
  if (typeof c === 'string') return c.trim();
  if (Array.isArray(c)) return c.map(String).join(' ').trim();
  return String(tool.title ?? '').replace(/^\s*(run(ning)?\s+command|command|run)\s*:\s*/i, '').trim();
}

function segmentProgram(words: string[]): string | undefined {
  const rest = words.filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  const head = rest[0]?.replace(/^.*\//, '');
  return head && /^[A-Za-z0-9._+-]{1,40}$/.test(head) && !NEVER.has(head) ? head : undefined;
}

/**
 * The program of a safe command (`git log -5` → git, `cd app && pytest | head -n 40` → pytest),
 * or undefined when it uses unsafe shell syntax, a dangerous program, or mixes distinct non-read-only programs.
 */
export function programOf(command: string): string | undefined {
  const segments = splitSafeShell(command);
  if (!segments) return undefined;
  if (segments.length === 1) return segmentProgram(segments[0]);
  const programs = new Set<string>();
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (isSafeCdSegment(seg)) {
      if (i === segments.length - 1) return undefined;
      continue;
    }
    if (isReadOnlySegment(seg)) continue;
    const p = segmentProgram(seg);
    if (!p) return undefined;
    programs.add(p);
  }
  return programs.size === 1 ? [...programs][0] : undefined;
}

/** Static check/inspection tools (never run arbitrary package scripts) safe to auto-run in `auto` mode. */
const SAFE_STATIC_CHECKS = new Set(['mypy', 'pyright', 'flake8']);

function isAutoDevSegment(words: string[]): boolean {
  if (!words.length) return false;
  const head = words[0].replace(/^.*\//, '');
  const rest = words.slice(1);
  if (head === 'tsc') return rest.includes('--noEmit');
  if (head === 'ruff') return rest[0] === 'check';
  if (head === 'biome') return rest[0] === 'check' || rest[0] === 'lint';
  if (head === 'prettier') return rest.includes('--check');
  if (head === 'eslint') return !rest.includes('--fix') && !rest.includes('--fix-dry-run');
  if (head === 'cargo') return rest[0] === 'check' || rest[0] === 'clippy';
  if (head === 'go') return rest[0] === 'vet';
  if (SAFE_STATIC_CHECKS.has(head)) return true;
  if (head === 'npx') {
    let idx = 0;
    while (idx < rest.length && (rest[idx] === '--prefix' || rest[idx] === '--no-install')) {
      idx += rest[idx] === '--prefix' ? 2 : 1;
    }
    return idx < rest.length && isAutoDevSegment(rest.slice(idx));
  }
  return false;
}

/** Standard local verification commands (typecheck, lint, unit tests, local build) safe to auto-run in `auto` mode. */
export function autoDevCommand(command: string): boolean {
  const segments = splitSafeShell(command);
  if (!segments) return false;
  let hasAction = false;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (isSafeCdSegment(seg)) {
      if (i === segments.length - 1) return false;
      continue;
    }
    if (isReadOnlySegment(seg) || isAutoDevSegment(seg)) {
      hasAction = true;
      continue;
    }
    return false;
  }
  return hasAction;
}

export interface ToolAsked {
  kind?: string;
  command?: string;
}

/** Allowed without asking: what only looks (and standard local checks) in "auto"; a program allowed for this session, always. */
export function autoAllow(tool: ToolAsked | undefined, mode: PermissionMode, programs: Iterable<string>): boolean {
  if (!tool) return false;
  if (mode === 'auto' && (tool.kind === 'read' || tool.kind === 'search' || tool.kind === 'think' || tool.kind === 'fetch')) return true;
  if (tool.kind !== 'execute' || !tool.command) return false;
  if (mode === 'auto' && (readOnlyCommand(tool.command) || autoDevCommand(tool.command))) return true;
  const p = programOf(tool.command);
  return !!p && [...programs].includes(p);
}

/** The "allow this program for this session" option, for a command the agent offers no "always" for. */
export function programOption(tool: ToolAsked | undefined, offersAlways: boolean): { id: string; label: string; kind: 'allow_always' } | undefined {
  if (offersAlways || tool?.kind !== 'execute' || !tool.command) return undefined;
  const p = programOf(tool.command);
  return p ? { id: `${ALLOW_PROGRAM}${p}`, label: `Allow ${p} commands for this session`, kind: 'allow_always' } : undefined;
}

/** The program an answer allowed for the session, if it was that option. */
export const allowedProgram = (decision: string | undefined) => (decision?.startsWith(ALLOW_PROGRAM) ? decision.slice(ALLOW_PROGRAM.length) : undefined);
