import { describe, expect, it } from 'vitest';
import { commandsFor, isSlashCommand, slashCommandName, slashCommands } from '../../src/shared/types';

describe('slash commands', () => {
  it('recognizes "/name args" only for a command the CLI accepts, never paths or plain text', () => {
    const known = [{ name: 'goal' }, { name: 'compact' }, { name: 'review:security' }];
    expect(isSlashCommand('/goal finish the audit', known)).toBe(true);
    expect(isSlashCommand('  /compact  ', known)).toBe(true);
    expect(isSlashCommand('/review:security', known)).toBe(true);
    expect(isSlashCommand('/tmp is full, clean it', known)).toBe(false);
    expect(isSlashCommand('/goal finish the audit', undefined)).toBe(false);
    expect(isSlashCommand('/home/ys/BrandConcept is the folder', known)).toBe(false);
    expect(isSlashCommand('please run /compact', known)).toBe(false);
    expect(isSlashCommand('/', known)).toBe(false);
    expect(isSlashCommand('/ goal', known)).toBe(false);
    expect(slashCommandName('/tmp is full')).toBe('tmp');
    expect(slashCommandName('/home/ys')).toBeUndefined();
  });

  it('normalizes a CLI command list', () => {
    expect(slashCommands([
      { name: '/goal', description: ' Run until done ', hint: 'goal' },
      { name: 'goal', description: 'duplicate' },
      { name: 'two words' },
      { name: '' },
      { name: 42 },
      { name: 'compact' },
    ])).toEqual([
      { name: 'goal', description: 'Run until done', hint: 'goal' },
      { name: 'compact' },
    ]);
  });
});

import { commandsHint, composerMenu, typingCommand } from '../../src/shared/commandMenu';

describe('commands known before a session starts', () => {
  const live = [{ name: 'compact' }, { name: 'review' }];
  const agent = (provider: string, projectId: string, host?: string) => ({ provider, projectId, host }) as never;

  it('an agent lists what its CLI reported in its project, else anywhere on the same account; other machines do not', () => {
    const known = { 'claude#p1': [{ name: 'project-skill' }], claude: live, 'claude@UT': [{ name: 'ut-skill' }] };
    expect(commandsFor(known, agent('claude', 'p1'))).toEqual([{ name: 'project-skill' }]);
    expect(commandsFor(known, agent('claude', 'p2'))).toEqual(live);
    expect(commandsFor(known, agent('claude', 'p1', 'UT'))).toEqual([{ name: 'ut-skill' }]);
    expect(commandsFor(known, agent('codex', 'p1'))).toBeUndefined();
    expect(commandsFor(undefined, agent('claude', 'p1'))).toBeUndefined();
  });

  it('a box with no agent behind it (the research page) has no menu', () => {
    expect(composerMenu(undefined, { btw: true })).toEqual({ commands: [] });
    expect(composerMenu({ provider: 'claude', commands: live }, { btw: true }).commands.map((c) => c.name)).toEqual(['compact', 'review', 'btw']);
    expect(composerMenu({ provider: 'claude' }).hint).toMatch(/once this agent has started/);
  });

  it('explains an empty menu instead of showing nothing', () => {
    expect(commandsHint('codex', undefined)).toMatch(/Codex/);
    expect(commandsHint('claude', [])).toMatch(/once this agent has started/);
    expect(commandsHint('claude', live)).toBeUndefined();
    expect(typingCommand('/')).toBe(true);
    expect(typingCommand('/rev')).toBe(true);
    expect(typingCommand('/home/x y')).toBe(false);
  });
});
