// ACP session updates → provider-neutral content (src/shared/content.ts), which was shaped after
// ACP in the first place: tool kinds and permission option kinds carry over as they are; diffs
// (whole old/new texts in ACP) become hunks with line numbers; plans keep their entries.
import { clipOutput, lineDiffHunks, makeDiff, wholeFileHunks, type FileDiff, type PlanEntry, type ToolCallInfo, type ToolContent, type ToolKind } from '../../shared/content';
import type { ToolStatus } from '../../shared/types';
import { displayPath, firstLine } from './claude-content';

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const KINDS: ToolKind[] = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other'];

/** A tool call as the agent has described it so far (`tool_call`, then `tool_call_update`s). */
export interface AcpTool {
  id: string;
  title: string;
  name?: string;
  kind: ToolKind;
  status: string;
  content: unknown[];
  locations: unknown[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

/** Fields given in an update replace the stored ones (content and locations as whole lists, per ACP). */
export function mergeAcpTool(prev: AcpTool | undefined, u: Rec): AcpTool {
  const kind = KINDS.includes(u.kind as ToolKind) ? (u.kind as ToolKind) : undefined;
  return {
    id: str(u.toolCallId) || prev?.id || '',
    title: str(u.title) || prev?.title || '',
    name: str(u.name) || prev?.name,
    kind: kind ?? prev?.kind ?? 'other',
    status: str(u.status) || prev?.status || 'pending',
    content: Array.isArray(u.content) ? keepDiffs(prev?.content ?? [], u.content) : (prev?.content ?? []),
    locations: Array.isArray(u.locations) ? u.locations : (prev?.locations ?? []),
    rawInput: u.rawInput !== undefined && u.rawInput !== null ? u.rawInput : prev?.rawInput,
    rawOutput: u.rawOutput !== undefined && u.rawOutput !== null ? u.rawOutput : prev?.rawOutput,
  };
}

/**
 * A later update's content replaces the earlier (ACP), but CLIs send the diff only while asking
 * permission and then just a result line (OpenCode: "Created file successfully"): the diff is kept.
 */
function keepDiffs(prev: unknown[], next: unknown[]): unknown[] {
  if (next.some((c) => rec(c).type === 'diff')) return next;
  const diffs = prev.filter((c) => rec(c).type === 'diff');
  return diffs.length ? [...diffs, ...next] : next;
}

const pick = (o: Rec, keys: string[]): unknown => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null);

/** A diff from a file tool's input when the CLI sent none (a whole file written, or one replacement). */
function inputDiff(t: AcpTool): Rec | undefined {
  if (t.kind !== 'edit') return undefined;
  const input = rec(t.rawInput);
  const path = pick(input, ['filePath', 'file_path', 'path', 'Path', 'TargetFile', 'AbsolutePath']);
  if (typeof path !== 'string' || !path) return undefined;
  const oldText = pick(input, ['oldString', 'old_string', 'oldText', 'TargetContent']);
  const newText = pick(input, ['newString', 'new_string', 'newText', 'ReplacementContent']);
  if (typeof oldText === 'string' && typeof newText === 'string') return { type: 'diff', path, oldText, newText };
  const content = pick(input, ['content', 'Content', 'CodeContent']);
  if (typeof content === 'string') return { type: 'diff', path, oldText: null, newText: content };
  return undefined;
}

export function acpToolStatus(status: string, history = false): ToolStatus {
  const s: ToolStatus = status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'running';
  return history && s === 'running' ? 'interrupted' : s;
}

/** Text of a content block (text, or what a resource stands for). */
export function acpBlockText(block: unknown): string {
  const b = rec(block);
  if (b.type === 'text') return str(b.text);
  if (b.type === 'resource_link') return str(b.title) || str(b.name) || str(b.uri);
  if (b.type === 'resource') return str(rec(b.resource).text) || str(rec(b.resource).uri);
  if (b.type === 'image') return '[image]';
  return '';
}

export function acpDiff(d: Rec, phase: FileDiff['phase'], cwd: string): FileDiff {
  const path = displayPath(str(d.path), cwd);
  const oldText = typeof d.oldText === 'string' ? d.oldText : null;
  const newText = str(d.newText);
  if (oldText === null) return makeDiff({ path, operation: 'add', phase, hunks: wholeFileHunks(newText, '+') });
  return makeDiff({ path, operation: 'modify', phase, hunks: lineDiffHunks(oldText, newText) });
}

/** The command an execute tool runs, from its input (`command` as text or argv) or its title. */
export function commandOf(t: AcpTool): string {
  const input = rec(t.rawInput);
  const c = input.command ?? input.cmd ?? input.CommandLine;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(String).join(' ');
  return t.title;
}

function outputOf(t: AcpTool, texts: string[]): { output: string; exitCode?: number } {
  const raw = rec(t.rawOutput);
  const meta = rec(raw.metadata);
  let exit = [raw.exitCode, raw.exit_code, meta.exit, meta.exitCode].find((v) => typeof v === 'number') as number | undefined;
  let output = (texts.join('\n') || str(raw.output) || [str(raw.stdout), str(raw.stderr)].filter(Boolean).join('\n') || (typeof t.rawOutput === 'string' ? t.rawOutput : '')).replace(/\r\n/g, '\n');
  // Antigravity puts a header before the output: "Created At: …\nCompleted At: …\nCommand exited with code 0.\n\nCommand output:\n".
  const header = /^Created At:[^\n]*\n(?:Completed At:[^\n]*\n)?(?:Command exited with code (-?\d+)\.\n)?\n?Command output:\n/.exec(output);
  if (header) {
    output = output.slice(header[0].length);
    if (exit === undefined && header[1]) exit = Number(header[1]);
  }
  return { output: clipOutput(output), exitCode: exit };
}

export function acpToolInfo(t: AcpTool, cwd: string): ToolCallInfo {
  const phase: FileDiff['phase'] = t.status === 'completed' ? 'applied' : 'proposed';
  const texts: string[] = [];
  const content: ToolContent[] = [];
  const given = arr(t.content).map(rec);
  const synth = given.some((c) => c.type === 'diff') ? undefined : inputDiff(t);
  for (const c of synth ? [synth, ...given] : given) {
    if (c.type === 'diff') content.push({ type: 'diff', diff: acpDiff(c, phase, cwd) });
    else if (c.type === 'content') {
      const text = acpBlockText(c.content);
      if (text) texts.push(text);
    }
    // 'terminal' content points at a client terminal: never created here (no terminal capability).
  }
  if (t.kind === 'execute') {
    const { output, exitCode } = outputOf(t, texts);
    content.unshift({ type: 'terminal', command: commandOf(t), output, ...(exitCode !== undefined ? { exitCode } : {}) });
  } else if (texts.length) content.push({ type: 'text', text: clipOutput(texts.join('\n\n')) });
  const locations = arr(t.locations)
    .map(rec)
    .filter((l) => str(l.path))
    .map((l) => ({ path: displayPath(str(l.path), cwd), ...(typeof l.line === 'number' ? { line: l.line } : {}) }));
  // A sub-agent (OpenCode's subagent / task, Antigravity's invoke_subagent): what it is for, not the tool's name.
  const helper = t.name === 'subagent' || t.name === 'task' || t.name === 'invoke_subagent' ? firstLine(str(rec(t.rawInput).description) || str(rec(t.rawInput).Role)) : '';
  const title = helper ? `Sub-agent: ${helper}` : t.kind === 'execute' && !t.title ? `$ ${firstLine(commandOf(t))}` : t.title || t.name || t.kind;
  return { name: t.name || t.kind, kind: t.kind, title, locations, content };
}

/** The approval card's headline for a permission request about this tool. */
export function acpApprovalHeadline(t: AcpTool, cwd: string): string {
  if (t.kind === 'execute') return `Run command: ${firstLine(commandOf(t)) || '(command)'}`;
  const paths = [...new Set([...arr(t.content).map(rec).filter((c) => c.type === 'diff').map((c) => str(c.path)), ...arr(t.locations).map((l) => str(rec(l).path))].filter(Boolean))];
  if (t.kind === 'edit' || t.kind === 'delete' || t.kind === 'move')
    return `${t.kind === 'delete' ? 'Delete' : t.kind === 'move' ? 'Move' : 'Apply changes to'} ${paths.length === 1 ? displayPath(paths[0], cwd) : paths.length ? `${paths.length} files` : t.title || 'files'}`;
  return t.title || 'Permission request';
}

export function acpPlan(entries: unknown): PlanEntry[] {
  return arr(entries)
    .map(rec)
    .filter((e) => str(e.content))
    .map((e) => ({ content: str(e.content), status: e.status === 'completed' ? 'completed' : e.status === 'in_progress' ? 'in_progress' : 'pending' }));
}

const READ_ONLY = new Set([
  'echo',
  'printf',
  'ls',
  'pwd',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'rg',
  'which',
  'whoami',
  'date',
  'file',
  'stat',
  'du',
  'df',
  'tree',
  'uname',
  'true',
  'false',
  'sort',
  'uniq',
  'cut',
  'tr',
  'realpath',
  'dirname',
  'basename',
  'readlink',
  'ps',
  'pgrep',
  'lsof',
  'diff',
  'cmp',
  'comm',
  'shasum',
  'sha256sum',
  'md5',
  'md5sum',
  'jq',
  'id',
  'hostname',
  'uptime',
  'nl',
  'fold',
  'rev',
  'paste',
  'column',
]);
const READ_ONLY_GIT = new Set([
  'status',
  'diff',
  'log',
  'show',
  'branch',
  'rev-parse',
  'ls-files',
  'blame',
  'remote',
  'describe',
  'shortlog',
  'rev-list',
  'merge-base',
  'cat-file',
  'ls-tree',
  'check-ignore',
]);
const READ_ONLY_GH_TOP = new Set(['pr', 'issue', 'run', 'release', 'repo', 'workflow']);
const READ_ONLY_GH_SUB = new Set(['view', 'list', 'status', 'diff', 'checks']);
const VERSION_PROGS = new Set(['node', 'npm', 'pnpm', 'yarn', 'bun', 'python', 'python3', 'uv', 'pytest', 'cargo', 'rustc', 'go', 'java', 'javac', 'adb', 'tsc', 'git', 'gh', 'docker', 'kubectl']);
const FIND_DANGEROUS = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fls', '-fprint', '-fprint0', '-fprintf']);

/**
 * Splits a shell command into safe pipeline/chain segments (`|`, `&&`, `||`, or unquoted `\n`)
 * while honoring quotes. Allows newlines inside quotes (e.g. multiline `git commit -m "..."`)
 * and multi-line lists of simple commands (e.g. `echo ...\nls -la\nsha256sum ...`) while rejecting
 * carriage returns `\r` and unsafe shell syntax: command/parameter substitution, subshells,
 * semicolons, background `&`, brace expansion, input redirection, or output redirection other
 * than `/dev/null` / `2>&1` / `1>&2`.
 */
export function splitSafeShell(command: string): string[][] | null {
  const c = command.trim();
  if (!c) return null;
  const segments: string[][] = [];
  let words: string[] = [];
  let cur = '';
  let hasToken = false;
  let expectSegment = false;
  let quote: "'" | '"' | null = null;

  const pushWord = () => {
    if (hasToken) {
      words.push(cur);
      cur = '';
      hasToken = false;
    }
  };
  const pushSegment = () => {
    pushWord();
    if (!words.length) return false;
    segments.push(words);
    words = [];
    return true;
  };

  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === '`' || (ch === '$' && (c[i + 1] === '(' || c[i + 1] === '{'))) return null;
      if (ch === '\\') {
        const next = c[i + 1];
        if (next === undefined) return null;
        cur += next;
        i++;
        continue;
      }
      cur += ch;
      continue;
    }

    // Unquoted context
    if (ch === '\r') return null;
    if (ch === '\n') {
      if (expectSegment) return null;
      if (hasToken || words.length) {
        if (!pushSegment()) return null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      expectSegment = false;
      continue;
    }
    if (/\s/.test(ch)) {
      pushWord();
      continue;
    }
    if (ch === '`' || ch === ';' || ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === '<' || ch === '\\') return null;
    if (ch === '$' && (c[i + 1] === '(' || c[i + 1] === '{')) return null;

    // Safe null / stderr redirections only: 2>/dev/null, 1>/dev/null, >/dev/null, &>/dev/null, 2>&1, 1>&2
    if (ch === '>' || ((ch === '1' || ch === '2' || ch === '&') && c[i + 1] === '>' && !hasToken)) {
      const rest = c.slice(i);
      const redir = /^(?:(?:[12&])?>\s*\/dev\/null|2>&1|1>&2)(?=$|\s|[|&])/.exec(rest);
      if (!redir) return null;
      pushWord();
      i += redir[0].length - 1;
      continue;
    }

    if (ch === '|') {
      if (!pushSegment()) return null;
      expectSegment = true;
      if (c[i + 1] === '|') i++;
      continue;
    }
    if (ch === '&') {
      if (c[i + 1] !== '&') return null;
      if (!pushSegment()) return null;
      expectSegment = true;
      i++;
      continue;
    }

    cur += ch;
    hasToken = true;
    expectSegment = false;
  }
  if (quote !== null || expectSegment) return null;
  if (hasToken || words.length) pushSegment();
  return segments.length ? segments : null;
}

/** A single safe `cd <dir>` prefix inside a chain (`cd app && ...`). */
export function isSafeCdSegment(words: string[]): boolean {
  if (words[0] !== 'cd') return false;
  if (words.length === 2) return !words[1].startsWith('-');
  if (words.length === 3 && words[1] === '--') return !!words[2];
  return false;
}

/** Whether a single tokenized command segment only inspects and never mutates or executes arbitrary code. */
export function isReadOnlySegment(words: string[]): boolean {
  const [rawHead, ...afterHead] = words;
  if (!rawHead) return false;
  const head = rawHead.replace(/^.*\//, '');
  // `env` with arguments launches an arbitrary command; bare `env` only prints environment variables.
  if (head === 'env') return words.length === 1;
  if (head === 'find') return !afterHead.some((w) => FIND_DANGEROUS.has(w));
  if (head === 'sed') {
    // Allow `sed -n '<range>p' <file>` inspection only (never in-place `-i` or write/exec scripts).
    if (afterHead.some((w) => w === '-i' || w.startsWith('-i') || w === '--in-place' || w.startsWith('--in-place='))) return false;
    if (!afterHead.includes('-n')) return false;
    const script = afterHead.find((w) => !w.startsWith('-'));
    return !!script && /^\d+(?:,\d+|,\$)?p$/.test(script);
  }
  if (head === 'rg' && afterHead.some((w) => w === '--pre' || w.startsWith('--pre=') || w === '--pre-glob' || w.startsWith('--pre-glob='))) return false;
  if (VERSION_PROGS.has(head) && afterHead.length === 1 && (afterHead[0] === '--version' || afterHead[0] === '-v' || afterHead[0] === '-V' || afterHead[0] === 'version')) return true;
  if (head === 'git') {
    // Allow leading safe global flags (`-C <dir>`, `--no-pager`, `-P`) before the subcommand.
    let idx = 0;
    while (idx < afterHead.length) {
      const w = afterHead[idx];
      if (w === '-C') {
        if (idx + 1 >= afterHead.length) return false;
        idx += 2;
        continue;
      }
      if (w === '--no-pager' || w === '-P') {
        idx++;
        continue;
      }
      break;
    }
    const sub = afterHead[idx];
    const rest = afterHead.slice(idx + 1);
    if (!sub) return false;
    if (words.some((w) => w === '-c' || w === '-o' || /^--(output|exec|ext-diff|textconv|git-dir|work-tree|config-env|exec-path)/.test(w))) return false;
    if (sub === 'stash') return rest.length >= 1 && rest[0] === 'list';
    if (sub === 'worktree') return rest.length >= 1 && rest[0] === 'list';
    if (sub === 'tag') return rest.length === 0 || rest.every((w) => w === '-l' || w === '--list' || w.startsWith('--sort=') || w.startsWith('-n'));
    if (!READ_ONLY_GIT.has(sub)) return false;
    if (sub === 'branch' && rest.some((w) => /^-(d|D|m|M|c|C|f|u)$/.test(w) || /^--(delete|move|copy|force|set-upstream|unset-upstream|edit-description)/.test(w) || (!w.startsWith('-') && !rest.some((f) => f === '--list' || f === '-l'))))
      return false;
    if (sub === 'remote' && rest.some((w) => !w.startsWith('-') && w !== 'show' && w !== 'get-url')) return false;
    return true;
  }
  if (head === 'gh') {
    const [top, sub] = afterHead;
    if (top === 'auth' && sub === 'status') return true;
    if (top && sub && READ_ONLY_GH_TOP.has(top) && READ_ONLY_GH_SUB.has(sub)) return !afterHead.some((w) => w === '-w' || w === '--web');
    return false;
  }
  return READ_ONLY.has(head);
}

/**
 * A command that only looks (for "Decide automatically"): one or more chained/piped read-only
 * inspection commands (optionally preceded by `cd <dir>` and with `/dev/null` or `2>&1` stderr
 * redirects), with no shell syntax that could write files, substitute commands or run anything else.
 */
export function readOnlyCommand(command: string): boolean {
  const segments = splitSafeShell(command);
  if (!segments) return false;
  let hasAction = false;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (isSafeCdSegment(seg)) {
      if (i === segments.length - 1) return false;
      continue;
    }
    if (!isReadOnlySegment(seg)) return false;
    hasAction = true;
  }
  return hasAction;
}
