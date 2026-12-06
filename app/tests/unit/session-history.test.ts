// An agent's conversation read from its CLI's session file on a host (for a phone while the app is away).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeSaid, codexSaid, sessionChat } from '../../src/runtime/session-history';

const claudeLines = [
  { type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } },
  { type: 'user', message: { role: 'user', content: 'Count the rows in metrics.csv' }, timestamp: '2026-12-05T08:00:00Z' },
  { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Let me look.' }] } },
  { type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: '3' }] } },
  { type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'It has 2 data rows.' }] } },
  { type: 'user', isMeta: true, message: { role: 'user', content: 'meta' } },
].map((x) => JSON.stringify(x));

const codexLines = [
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Summarise notes.md' }] }, timestamp: '2026-12-05T08:00:00Z' },
  { type: 'response_item', payload: { type: 'function_call', name: 'shell' } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'They are run notes.' }] } },
].map((x) => JSON.stringify(x));

describe('session files as what was said', () => {
  it('Claude Code: the user’s words and the agent’s text, no tool calls, results or injected turns', () => {
    expect(claudeSaid(claudeLines).map((x) => `${x.role}:${x.text}`)).toEqual(['user:Count the rows in metrics.csv', 'assistant:Let me look.', 'assistant:It has 2 data rows.']);
  });

  it('Codex: the same, without its environment context', () => {
    expect(codexSaid(codexLines).map((x) => `${x.role}:${x.text}`)).toEqual(['user:Summarise notes.md', 'assistant:They are run notes.']);
  });

  it('found by session id under the CLI’s folder, one bubble per turn', () => {
    const home = mkdtempSync(join(tmpdir(), 'amw-sess-'));
    mkdirSync(join(home, '.claude', 'projects', '-mnt-proj'), { recursive: true });
    writeFileSync(join(home, '.claude', 'projects', '-mnt-proj', 'abcd1234-0000-0000-0000-000000000000.jsonl'), claudeLines.join('\n'));
    mkdirSync(join(home, '.codex', 'sessions', '2026', '12', '05'), { recursive: true });
    writeFileSync(join(home, '.codex', 'sessions', '2026', '12', '05', 'rollout-2026-12-05T08-00-00-thread-1234abcd.jsonl'), codexLines.join('\n'));
    const claude = sessionChat('claude', 'abcd1234-0000-0000-0000-000000000000', 60, home)!;
    expect(claude.map((x) => `${x.role}:${x.text}`)).toEqual(['user:Count the rows in metrics.csv', 'assistant:Let me look.\n\nIt has 2 data rows.']);
    expect(sessionChat('codex', 'thread-1234abcd', 60, home)!.map((x) => x.role)).toEqual(['user', 'assistant']);
    expect(sessionChat('claude', 'missing-0000', 60, home)).toBeUndefined();
    expect(sessionChat('acp', 'ses_abcdefgh', 60, home)).toBeUndefined();
    expect(sessionChat('claude', '../etc/passwd', 60, home)).toBeUndefined();
  });
});
