import { describe, expect, it } from 'vitest';
import { commandsHint, composerMenu } from '../../src/shared/commandMenu';
import {
  accountKey,
  commandsFor,
  commandsKey,
  findSlashCommand,
  isSlashCommand,
  slashCommandName,
  slashCommands,
  type AgentProvider,
  type SlashCommand,
} from '../../src/shared/types';
import { extractLocalCommandOutput, stripAnsi } from '../../src/main/providers/claude';
import { CODEX_BUILTIN_COMMANDS, codexItem, parseCodexReviewTarget } from '../../src/main/providers/codex-content';
import { splitUserCommand } from '../../src/renderer/components/CommandMenu';

const live: SlashCommand[] = [
  { name: 'compact', description: 'Compact context', kind: 'command' },
  { name: 'review', description: 'Review changes', kind: 'command' },
  { name: 'deploy-check', description: 'Deploy checklist', kind: 'skill' },
];

const agent = (provider: AgentProvider, projectId: string, host?: string) => ({ provider, projectId, host });

describe('slash commands', () => {
  it('normalizes lists, strips leading slashes, rejects paths, and deduplicates', () => {
    const out = slashCommands([
      { name: '/compact', description: '  Compact  ', kind: 'command' },
      { name: 'compact', description: 'duplicate' },
      { name: 'home/me' },
      { name: 'has space' },
      { name: '' },
      { name: 'deploy-check', description: 'Checklist', hint: ' [env] ', kind: 'skill' },
    ]);
    expect(out).toEqual([
      { name: 'compact', description: 'Compact', kind: 'command' },
      { name: 'deploy-check', description: 'Checklist', hint: '[env]', kind: 'skill' },
    ]);
  });

  it('parses known commands vs paths and ordinary text', () => {
    expect(slashCommandName('/compact')).toBe('compact');
    expect(slashCommandName('/review src/app.ts')).toBe('review');
    expect(slashCommandName('/plugin:check arg')).toBe('plugin:check');
    expect(slashCommandName('/Users/me/file.ts')).toBeUndefined();
    expect(slashCommandName('/tmp/a/b')).toBeUndefined();
    expect(slashCommandName('check /compact')).toBeUndefined();

    expect(isSlashCommand('/compact keep api', live)).toBe(true);
    expect(findSlashCommand('/deploy-check prod', live)?.kind).toBe('skill');
    expect(isSlashCommand('/tmp is full, clean it', live)).toBe(false);
    expect(isSlashCommand('/Users/me/demo.py has a bug', live)).toBe(false);
  });

  it('resolves cached commands per project first, then falls back to account on same host', () => {
    const a1 = agent('claude', 'p1');
    const a2 = agent('claude', 'p2');
    const remote = agent('claude', 'p1', 'devbox');
    const p1Cmds: SlashCommand[] = [{ name: 'project-only' }];
    const acctCmds: SlashCommand[] = [{ name: 'compact' }];
    const known: Record<string, SlashCommand[]> = {
      [commandsKey(a1)]: p1Cmds,
      [accountKey(a1)]: acctCmds,
    };
    expect(commandsFor(known, a1)).toEqual(p1Cmds);
    expect(commandsFor(known, a2)).toEqual(acctCmds);
    expect(commandsFor(known, remote)).toBeUndefined();
    expect(commandsFor(known, agent('codex', 'p1'))).toBeUndefined();
    expect(commandsFor(undefined, a1)).toBeUndefined();
  });

  it('hides the menu when there is no agent box behind it and shows a hint before commands arrive', () => {
    expect(composerMenu(undefined, { btw: true })).toEqual({ commands: [] });
    expect(composerMenu({ provider: 'claude', commands: live }, { btw: true }).commands.map((c) => c.name)).toEqual([
      'compact',
      'review',
      'deploy-check',
      'btw',
    ]);
    expect(composerMenu({ provider: 'claude' }).hint).toBe('Commands appear once this agent has started');
    expect(composerMenu({ provider: 'codex' }).hint).toBe('Commands appear once this agent has started');
    expect(commandsHint('codex', [...CODEX_BUILTIN_COMMANDS])).toBeUndefined();
  });

  it('strips ANSI escapes and extracts legacy Claude local command stdout/stderr', () => {
    expect(stripAnsi('\u001b[32mCost:\u001b[0m $0.12\u001b]0;title\u0007')).toBe('Cost: $0.12');
    expect(extractLocalCommandOutput('<local-command-stdout>\u001b[1mUsage: 12k\u001b[0m</local-command-stdout>')).toEqual({
      kind: 'output',
      text: 'Usage: 12k',
    });
    expect(extractLocalCommandOutput('<local-command-stderr>Unknown command</local-command-stderr>')).toEqual({
      kind: 'error',
      text: 'Unknown command',
    });
    expect(extractLocalCommandOutput('plain user text')).toBeUndefined();
  });

  it('parses Codex /review targets and renders compaction/review lifecycle items', () => {
    expect(parseCodexReviewTarget('')).toEqual({ type: 'uncommittedChanges' });
    expect(parseCodexReviewTarget('--base main')).toEqual({ type: 'baseBranch', branch: 'main' });
    expect(parseCodexReviewTarget('base:develop')).toEqual({ type: 'baseBranch', branch: 'develop' });
    expect(parseCodexReviewTarget('--commit deadbeef')).toEqual({ type: 'commit', commit: 'deadbeef' });
    expect(parseCodexReviewTarget('focus on security')).toEqual({ type: 'custom', instructions: 'focus on security' });

    expect(codexItem({ id: 'c1', type: 'contextCompaction' }, { history: false, completed: true, cwd: '/repo' })).toEqual({
      id: 'c1',
      role: 'system',
      text: 'Compacted context',
      commandOutput: { command: '/compact', kind: 'status' },
    });
    expect(codexItem({ id: 'r1', type: 'enteredReviewMode', review: '' }, { history: false, completed: true, cwd: '/repo' })).toEqual({
      id: 'r1',
      role: 'system',
      text: 'Started code review',
      commandOutput: { command: '/review', kind: 'status' },
    });
    expect(codexItem({ id: 'r2', type: 'exitedReviewMode', review: 'Looks good.' }, { history: false, completed: true, cwd: '/repo' })).toEqual({
      id: 'r2',
      role: 'assistant',
      text: 'Looks good.',
    });
    expect(codexItem({ id: 'r3', type: 'exitedReviewMode', review: '' }, { history: false, completed: true, cwd: '/repo' })).toEqual({
      id: 'r3',
      role: 'system',
      text: 'Finished code review',
      commandOutput: { command: '/review', kind: 'status' },
    });
  });

  it('splits both live and replayed user slash command messages for bubble chip rendering', () => {
    expect(splitUserCommand({ role: 'user', text: '/deploy-check staging' }, live)).toEqual({
      name: 'deploy-check',
      kind: 'skill',
      rest: 'staging',
    });
    expect(splitUserCommand({ role: 'user', text: '`/deploy-check 你能读到吗`' }, live)).toEqual({
      name: 'deploy-check',
      kind: 'skill',
      rest: '你能读到吗',
    });
    expect(splitUserCommand({ role: 'user', text: '`/model`' }, live)).toEqual({
      name: 'model',
      kind: undefined,
      rest: '',
    });
    expect(splitUserCommand({ role: 'user', text: '/Users/me/demo.ts has a bug' }, live)).toBeUndefined();
    expect(splitUserCommand({ role: 'assistant', text: '/compact' }, live)).toBeUndefined();
  });
});
