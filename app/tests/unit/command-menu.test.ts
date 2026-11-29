import { expect, it } from 'vitest';
import { BTW_COMMAND, composerCommands, matchCommands, menuKey } from '../../src/shared/commandMenu';

const cli = [
  { name: 'compact', description: 'Summarize the conversation' },
  { name: 'review', description: 'Review the current changes' },
  { name: 'init', description: 'Write CLAUDE.md' },
];

it('lists commands while the message is "/" plus a name, prefix matches first; paths never match', () => {
  expect(matchCommands(cli, '/').map((c) => c.name)).toEqual(['compact', 'review', 'init']);
  expect(matchCommands(cli, '/re').map((c) => c.name)).toEqual(['review']);
  expect(matchCommands(cli, '/conv').map((c) => c.name)).toEqual(['compact']); // matches the description
  expect(matchCommands(cli, 'hello /re')).toEqual([]);
  expect(matchCommands(cli, '/review now')).toEqual([]);
  expect(matchCommands(cli, '/home/me/file')).toEqual([]);
});

it('adds the built-in /btw only where side questions work, once', () => {
  expect(composerCommands(cli, { btw: true }).map((c) => c.name)).toEqual(['compact', 'review', 'init', 'btw']);
  expect(composerCommands(cli).map((c) => c.name)).not.toContain('btw');
  expect(composerCommands([BTW_COMMAND], { btw: true })).toHaveLength(1);
  expect(composerCommands(undefined, { btw: true })).toEqual([BTW_COMMAND]);
});

it('arrows move, Tab/Enter complete, Enter on a full name falls through to send, Escape hides', () => {
  const m = matchCommands(cli, '/');
  expect(menuKey({ key: 'ArrowDown' }, '/', m, 0)).toEqual({ type: 'move', active: 1 });
  expect(menuKey({ key: 'ArrowUp' }, '/', m, 0)).toEqual({ type: 'move', active: 2 });
  expect(menuKey({ key: 'Tab' }, '/', m, 1)).toMatchObject({ type: 'complete', text: '/review ' });
  expect(menuKey({ key: 'Enter' }, '/', m, 0)).toMatchObject({ type: 'complete', text: '/compact ' });
  const full = matchCommands(cli, '/review');
  expect(menuKey({ key: 'Enter' }, '/review', full, 0)).toBeNull();
  expect(menuKey({ key: 'Escape' }, '/', m, 0)).toEqual({ type: 'hide' });
  expect(menuKey({ key: 'Enter', isComposing: true }, '/', m, 0)).toBeNull();
  expect(menuKey({ key: 'Enter', shiftKey: true }, '/', m, 0)).toBeNull();
  expect(menuKey({ key: 'a' }, '/', m, 0)).toBeNull();
});
