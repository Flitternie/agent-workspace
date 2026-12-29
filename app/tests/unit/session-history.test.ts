// An agent's conversation read from its CLI's session file on a host (for a phone while the app is away).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEAM_LANGUAGE } from '../../src/shared/research';
import { agySaid, claudeSaid, codexSaid, sessionChat } from '../../src/runtime/session-history';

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

describe("Antigravity's transcript log", () => {
  it.each(['zh', 'en'] as const)('keeps the message after the %s team instructions', (lang) => {
    const heading = lang === 'zh' ? '你在研究里的角色' : 'Your place in a research';
    const content = `## ${heading}\n\n${TEAM_LANGUAGE[lang]}\n\nCheck the latest result`;
    expect(agySaid([JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content })]))
      .toMatchObject([{ role: 'user', text: 'Check the latest result' }]);
  });

  it('reads what the user and the agent said, without tool steps, metadata or the app\'s instructions', () => {
    const home = mkdtempSync(join(tmpdir(), 'amw-agy-'));
    const id = 'b3aef768-58c4-4ce7-a637-23adfcd66499';
    const dir = join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs');
    mkdirSync(dir, { recursive: true });
    const meta = '\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-08T07:13:08Z.\n</ADDITIONAL_METADATA>';
    const lines = [
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: '2026-12-08T07:13:08Z', content: `<USER_REQUEST>\n## 你在研究里的角色（由 Agent Workspace 提供）\n\n你是负责人。\n\n回复用户和其他 agent 时都用中文。\n\n现在有新数据吗\n</USER_REQUEST>${meta}` },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: '2026-12-08T07:13:20Z', content: '', tool_calls: '[{"name":"run_command"}]' },
      { type: 'GENERIC', source: 'MODEL', created_at: '2026-12-08T07:13:30Z', content: 'Command output: ...' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: '2026-12-08T07:16:08Z', content: '有，刚 fetch 到 4 个新的。' },
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: '2026-12-08T07:20:00Z', content: `<USER_REQUEST>\n<system-reminder>\nYour role…\n</system-reminder>\n\n看一下第一个\n</USER_REQUEST>${meta}` },
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: '2026-12-08T07:21:00Z', content: '<USER_REQUEST>\n<conversation-copy>\n{"role":"user"}\n</conversation-copy>\n</USER_REQUEST>' },
      { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', created_at: '2026-12-08T07:22:00Z', content: 'The following is a <SYSTEM_MESSAGE>' },
    ];
    writeFileSync(join(dir, 'transcript_full.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
    const chat = sessionChat('acp', id, 60, home, 'antigravity')!;
    expect(chat.map((c) => [c.role, c.text, c.at])).toEqual([
      ['user', '现在有新数据吗', '2026-12-08T07:13:08Z'],
      ['assistant', '有，刚 fetch 到 4 个新的。', '2026-12-08T07:16:08Z'],
      ['user', '看一下第一个', '2026-12-08T07:20:00Z'],
    ]);
    // OpenCode's are not read (yet): nothing from a file.
    expect(sessionChat('acp', id, 60, home, 'opencode')).toBeUndefined();
  });
});

it('reads only the latest Pi branch and hides tool results, reasoning and workspace instructions', () => {
  const home = mkdtempSync(join(tmpdir(), 'amw-pi-history-'));
  const dir = join(home, '.pi/agent/sessions/--project--');
  mkdirSync(dir, { recursive: true });
  const rows = [
    { id: 'a', message: { role: 'user', content: '<system-reminder>private</system-reminder>\nquestion' } },
    { id: 'b', parentId: 'a', message: { role: 'assistant', content: 'old branch' } },
    { id: 'c', parentId: 'a', message: { role: 'toolResult', content: 'tool data' } },
    { id: 'd', parentId: 'c', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'answer' }] } },
  ];
  writeFileSync(join(dir, '2026-01-01_abc01234-defa-0000-0000-0123456789ab.jsonl'), rows.map((r) => JSON.stringify({ type: 'message', ...r })).join('\n'));
  expect(sessionChat('acp', 'abc01234-defa-0000-0000-0123456789ab', 10, home, 'pi')?.map((x) => x.text)).toEqual(['question', 'answer']);
});
