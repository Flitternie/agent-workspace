// An agent's conversation read from its CLI's own session file on this machine (for a phone while the app is
// away): what the user and the agent said, without tool calls, their results, or text the app or the CLI
// added. Claude Code keeps ~/.claude/projects/<folder>/<session>.jsonl; Codex ~/.codex/sessions/Y/M/D/rollout-…-<thread>.jsonl.
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RunProtocol } from '../main/away-run';
import type { RemoteChatItem } from '../shared/remote-protocol';

const SAFE_ID = /^[A-Za-z0-9_-]{8,80}$/;
/** The end of a session file read (a long conversation's latest part). */
const TAIL = 3 * 1024 * 1024;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The newest file `depth` folders under `root` ending in `<id>.jsonl`. */
function find(root: string, id: string, depth: number): string | undefined {
  const walk = (dir: string, left: number): string | undefined => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    if (left === 1) {
      const f = entries.find((e) => e.isFile() && e.name.endsWith(`${id}.jsonl`));
      return f ? join(dir, f.name) : undefined;
    }
    for (const e of entries.filter((x) => x.isDirectory()).sort((a, b) => b.name.localeCompare(a.name))) {
      const found = walk(join(dir, e.name), left - 1);
      if (found) return found;
    }
    return undefined;
  };
  return walk(root, depth);
}

export function sessionFile(protocol: RunProtocol, sessionId: string, home = homedir()): string | undefined {
  if (!SAFE_ID.test(sessionId)) return undefined;
  if (protocol === 'claude') return find(join(home, '.claude', 'projects'), sessionId, 2);
  if (protocol === 'codex') return find(join(home, '.codex', 'sessions'), sessionId, 4);
  return undefined;
}

function tail(file: string): string[] {
  const fd = openSync(file, 'r');
  try {
    const size = statSync(file).size;
    const len = Math.min(size, TAIL);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift(); // a partial first line
    return lines;
  } finally {
    closeSync(fd);
  }
}

/** Text the CLI or the app put in a user turn (commands, reminders, injected context): not the user's words. */
const injected = (text: string) => /^\s*<(command-|local-command|system-reminder|environment_context|user_instructions|turn_aborted)/.test(text) || /^\s*# AGENTS\.md/.test(text) || /^Caveat: The messages below/.test(text);

/** Claude Code's session lines as what was said. */
export function claudeSaid(lines: string[]): Array<{ role: 'user' | 'assistant'; text: string; at?: string }> {
  const out: Array<{ role: 'user' | 'assistant'; text: string; at?: string }> = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let m: Rec;
    try {
      m = rec(JSON.parse(line));
    } catch {
      continue;
    }
    if (m.isMeta || m.isSidechain) continue;
    const content = rec(m.message).content;
    const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map(rec).filter((b) => b.type === 'text').map((b) => str(b.text)) : [];
    const text = texts.join('\n').trim();
    if (!text) continue;
    if (m.type === 'user' && !injected(text)) out.push({ role: 'user', text, at: str(m.timestamp) || undefined });
    else if (m.type === 'assistant') {
      // A reply comes in several lines (one per content block): joined while it goes on.
      const prev = out.at(-1);
      if (prev?.role === 'assistant' && str(rec(m.message).id) && prev.at === `id:${str(rec(m.message).id)}`) prev.text += `\n\n${text}`;
      else out.push({ role: 'assistant', text, at: str(rec(m.message).id) ? `id:${str(rec(m.message).id)}` : str(m.timestamp) || undefined });
    }
  }
  return out.map((x) => (x.at?.startsWith('id:') ? { ...x, at: undefined } : x));
}

/** Codex's rollout lines as what was said. */
export function codexSaid(lines: string[]): Array<{ role: 'user' | 'assistant'; text: string; at?: string }> {
  const out: Array<{ role: 'user' | 'assistant'; text: string; at?: string }> = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let m: Rec;
    try {
      m = rec(JSON.parse(line));
    } catch {
      continue;
    }
    const p = rec(m.payload);
    if (m.type !== 'response_item' || p.type !== 'message') continue;
    const role = str(p.role);
    if (role !== 'user' && role !== 'assistant') continue;
    const text = (Array.isArray(p.content) ? p.content.map(rec).map((c) => str(c.text)) : []).join('\n').trim();
    if (!text || (role === 'user' && injected(text))) continue;
    out.push({ role, text, at: str(m.timestamp) || undefined });
  }
  return out;
}

/** The latest of an agent's conversation from its session file here, or undefined when there is none to read. */
export function sessionChat(protocol: RunProtocol, sessionId: string | undefined, limit = 60, home = homedir()): RemoteChatItem[] | undefined {
  if (!sessionId) return undefined;
  const file = sessionFile(protocol, sessionId, home);
  if (!file) return undefined;
  let said: ReturnType<typeof claudeSaid>;
  try {
    said = protocol === 'claude' ? claudeSaid(tail(file)) : codexSaid(tail(file));
  } catch {
    return undefined;
  }
  // One bubble per turn: what the agent said between tool calls, together.
  const turns: typeof said = [];
  for (const x of said) {
    const prev = turns.at(-1);
    if (prev && prev.role === 'assistant' && x.role === 'assistant') prev.text += `\n\n${x.text}`;
    else turns.push({ ...x });
  }
  said = turns;
  const now = new Date().toISOString();
  return said.slice(-limit).map((x, i, list) => ({ id: `s${said.length - list.length + i}`, role: x.role, text: x.text.length > 20_000 ? `${x.text.slice(0, 20_000)}…` : x.text, at: x.at ?? now }));
}
