// What the app answers for an ACP agent's permission request without asking (Antigravity asks for most commands
// and offers no "always"): in the "auto" mode, what only looks (reading, searching, read-only commands), as Claude
// Code's and Codex's auto modes do; in any mode, commands of a program the user allowed for this session. The same
// rules apply in the app, for a run left on a host, and in the research runtime there while the app is away.
import type { PermissionMode } from '../../shared/types';
import { readOnlyCommand } from './acp-content';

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

/** The program of a single plain command (`git log -5` → git), or undefined when it chains, pipes or substitutes. */
export function programOf(command: string): string | undefined {
  const c = command.trim();
  if (!c || /[;&|<>`$(){}\\\r\n]/.test(c)) return undefined;
  const words = c.split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  const head = words[0]?.replace(/^.*\//, '');
  return head && /^[A-Za-z0-9._+-]{1,40}$/.test(head) && !NEVER.has(head) ? head : undefined;
}

export interface ToolAsked {
  kind?: string;
  command?: string;
}

/** Allowed without asking: what only looks, in "auto"; a command of a program allowed for this session, always. */
export function autoAllow(tool: ToolAsked | undefined, mode: PermissionMode, programs: Iterable<string>): boolean {
  if (!tool) return false;
  if (mode === 'auto' && (tool.kind === 'read' || tool.kind === 'search' || tool.kind === 'think')) return true;
  if (tool.kind !== 'execute' || !tool.command) return false;
  if (mode === 'auto' && readOnlyCommand(tool.command)) return true;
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
