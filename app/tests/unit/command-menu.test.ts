import { describe, expect, it } from 'vitest';
import {
  activeSlashCommand,
  BTW_COMMAND,
  composerCommands,
  matchCommands,
  menuKey,
  shouldShowCommandMenu,
  typingCommand,
} from '../../src/shared/commandMenu';
import type { SlashCommand } from '../../src/shared/types';

const cmds: SlashCommand[] = [
  { name: 'compact', description: 'Summarize the conversation so far', kind: 'command' },
  { name: 'review', description: 'Review the current changes', hint: '[focus]', kind: 'command' },
  { name: 'usage', description: 'Show session token and cost summary', kind: 'command' },
  { name: 'deploy-check', description: 'Run pre-release deployment checklist', hint: '[env]', kind: 'skill' },
  BTW_COMMAND,
];

describe('commandMenu', () => {
  it('filters commands prefix-first, then substring in name or description', () => {
    expect(matchCommands(cmds, '/').map((c) => c.name)).toEqual(['compact', 'review', 'usage', 'deploy-check', 'btw']);
    expect(matchCommands(cmds, '/re').map((c) => c.name)).toEqual(['review', 'deploy-check']);
    expect(matchCommands(cmds, '/token').map((c) => c.name)).toEqual(['usage']);
  });

  it('distinguishes file paths and ordinary text from slash commands', () => {
    expect(typingCommand('/')).toBe(true);
    expect(typingCommand('/rev')).toBe(true);
    expect(typingCommand('/my:skill')).toBe(true);

    // Paths containing a second slash or spaces never open or match the menu.
    for (const sample of ['/home/me', '/Users/lynie/app.ts', '/tmp/foo.log', '//comment', '/ hello', 'check /tmp', '/review src']) {
      expect(typingCommand(sample), sample).toBe(false);
      expect(matchCommands(cmds, sample), sample).toEqual([]);
    }

    // Unknown single-word prefixes like "/tmp" close the menu even when a startup hint is set.
    expect(shouldShowCommandMenu('/', [], 'Commands appear once this agent has started')).toBe(true);
    expect(shouldShowCommandMenu('/tmp', [], 'Commands appear once this agent has started')).toBe(false);
    expect(shouldShowCommandMenu('/home/me', [], 'Commands appear once this agent has started')).toBe(false);
  });

  it('identifies active slash command for the composer mode indicator without misclassifying paths', () => {
    expect(activeSlashCommand(cmds, '/compact')?.name).toBe('compact');
    expect(activeSlashCommand(cmds, '/review src/api.ts')?.name).toBe('review');
    expect(activeSlashCommand(cmds, '/deploy-check staging')?.kind).toBe('skill');
    expect(activeSlashCommand(cmds, '/btw what changed?')?.kind).toBe('builtin');

    expect(activeSlashCommand(cmds, '/tmp is full')).toBeUndefined();
    expect(activeSlashCommand(cmds, '/Users/lynie/app.ts')).toBeUndefined();
    expect(activeSlashCommand(cmds, '/compact/extra')).toBeUndefined();
  });

  it('handles keyboard navigation, completion, send-on-exact-name, Escape, and IME', () => {
    const matches = matchCommands(cmds, '/');
    expect(menuKey({ key: 'ArrowDown' }, '/', matches, 0)).toEqual({ type: 'move', active: 1 });
    expect(menuKey({ key: 'ArrowUp' }, '/', matches, 0)).toEqual({ type: 'move', active: matches.length - 1 });
    expect(menuKey({ key: 'Escape' }, '/', matches, 0)).toEqual({ type: 'hide' });
    expect(menuKey({ key: 'Tab' }, '/re', matchCommands(cmds, '/re'), 0)).toEqual({
      type: 'complete',
      command: cmds[1],
      text: '/review ',
    });
    expect(menuKey({ key: 'Enter' }, '/re', matchCommands(cmds, '/re'), 0)).toEqual({
      type: 'complete',
      command: cmds[1],
      text: '/review ',
    });
    // Exact full command name + Enter falls through so the composer sends it immediately.
    expect(menuKey({ key: 'Enter' }, '/compact', matchCommands(cmds, '/compact'), 0)).toBeNull();
    // IME composition is never intercepted.
    expect(menuKey({ key: 'Enter', isComposing: true }, '/re', matchCommands(cmds, '/re'), 0)).toBeNull();
  });

  it('appends /btw only when side questions are supported and avoids duplicates', () => {
    expect(composerCommands([{ name: 'compact' }], { btw: true }).map((c) => c.name)).toEqual(['compact', 'btw']);
    expect(composerCommands([{ name: 'compact' }], { btw: false }).map((c) => c.name)).toEqual(['compact']);
    expect(composerCommands([{ name: 'btw', description: 'custom' }], { btw: true }).map((c) => c.name)).toEqual(['btw']);
  });
});
