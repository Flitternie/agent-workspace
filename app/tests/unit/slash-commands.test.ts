import { describe, expect, it } from 'vitest';
import { isSlashCommand, slashCommands } from '../../src/shared/types';

describe('slash commands', () => {
  it('recognizes "/name args" but not paths or plain text', () => {
    expect(isSlashCommand('/goal finish the audit')).toBe(true);
    expect(isSlashCommand('  /compact  ')).toBe(true);
    expect(isSlashCommand('/review:security')).toBe(true);
    expect(isSlashCommand('/home/ys/BrandConcept is the folder')).toBe(false);
    expect(isSlashCommand('please run /compact')).toBe(false);
    expect(isSlashCommand('/')).toBe(false);
    expect(isSlashCommand('/ goal')).toBe(false);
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

import { withKnownCommands } from '../../src/main/workspace';
import { commandsHint, typingCommand } from '../../src/shared/commandMenu';

describe('commands known before a session starts', () => {
  const live = [{ name: 'compact' }, { name: 'review' }];
  const task = (id: string, provider: string, host?: string, commands?: { name: string }[]) =>
    ({ taskId: id, provider, host, commands }) as never;

  it('an idle task of the same provider and machine shows the cached list; other machines do not', () => {
    const [a, b, c, d] = withKnownCommands(
      [task('a', 'claude'), task('b', 'claude', 'UT'), task('c', 'codex'), task('d', 'claude', undefined, [{ name: 'own' }])],
      { claude: live, 'claude@UT': [{ name: 'ut-skill' }] },
    ) as { commands?: { name: string }[] }[];
    expect(a.commands).toEqual(live);
    expect(b.commands).toEqual([{ name: 'ut-skill' }]);
    expect(c.commands).toBeUndefined();
    expect(d.commands).toEqual([{ name: 'own' }]); // a live list wins
  });

  it('without a cache, a live task seeds the list for idle tasks of the same account', () => {
    const [, idle] = withKnownCommands([task('a', 'claude', undefined, live), task('b', 'claude')], undefined) as {
      commands?: unknown;
    }[];
    expect(idle.commands).toEqual(live);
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
