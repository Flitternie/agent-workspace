import { findSlashCommand, type SlashCommand } from './types';

/**
 * The composer's "/" menu, shared by every chat interface so they behave the same: it lists while the
 * message is "/" plus a command name being typed (paths such as "/home/…" never open or match the menu),
 * arrows move, Tab or Enter complete the highlighted name, Enter on a fully typed name sends it, Escape hides it.
 */

/** Built in by Agent Workspace (not the CLI): a side question to a copy of the agent. */
export const BTW_COMMAND: SlashCommand = {
  name: 'btw',
  description: 'Ask a side question without interrupting',
  hint: '<question>',
  kind: 'builtin',
};

/** The commands to offer: the CLI's own list, plus /btw where side questions work. */
export function composerCommands(cli: SlashCommand[] | undefined, opts: { btw?: boolean } = {}): SlashCommand[] {
  const list = [...(cli ?? [])];
  if (opts.btw && !list.some((c) => c.name === BTW_COMMAND.name)) list.push(BTW_COMMAND);
  return list;
}

/**
 * A note under the menu before any session of this provider has reported its commands yet.
 * Returned as an English translation key so the renderer passes it through `t(...)`.
 */
export function commandsHint(_provider: string, cli: SlashCommand[] | undefined): string | undefined {
  return cli?.length ? undefined : 'Commands appear once this agent has started';
}

/**
 * A box's menu and its note: none where the box has no agent's CLI behind it (the research
 * page's box, which may have no agent yet and sends through the research; the main agent).
 */
export function composerMenu(
  agent: { provider: string; commands?: SlashCommand[] } | undefined,
  opts: { btw?: boolean } = {},
): { commands: SlashCommand[]; hint?: string } {
  if (!agent) return { commands: [] };
  return { commands: composerCommands(agent.commands, opts), hint: commandsHint(agent.provider, agent.commands) };
}

/**
 * Whether the message is "/" plus a single command token being typed (no second "/", no spaces).
 * Paths like "/Users/me/app.ts" or "/tmp/foo" return false immediately so typing a path never pops up the menu.
 */
export const typingCommand = (value: string) => /^\/[A-Za-z0-9_.:-]*$/.test(value);

/** Entries for what is typed so far: prefix matches first, then matches inside the name or description. */
export function matchCommands(commands: SlashCommand[], value: string): SlashCommand[] {
  const typed = /^\/([A-Za-z0-9_.:-]*)$/.exec(value);
  if (!typed) return [];
  const q = typed[1].toLowerCase();
  const prefix = commands.filter((c) => c.name.toLowerCase().startsWith(q));
  const inner = commands.filter(
    (c) => !c.name.toLowerCase().startsWith(q) && (c.name.toLowerCase().includes(q) || !!c.description?.toLowerCase().includes(q)),
  );
  return [...prefix, ...inner];
}

/**
 * Whether the menu popup should stay visible for `value`:
 * - Always shown when at least one command matches.
 * - When nothing matches (e.g. "/tmp" while typing a path), closes immediately so Enter sends normally.
 * - Exception: bare "/" with a hint (agent not started yet) still shows the note so the user understands why.
 */
export function shouldShowCommandMenu(value: string, matches: SlashCommand[], hint?: string): boolean {
  return matches.length > 0 || (!!hint && value === '/');
}

/**
 * The known command the current draft will invoke on Enter, or undefined if the draft is ordinary text
 * (e.g. "/tmp is full" or "/Users/me/file.ts"). Used to show a clear indicator before sending.
 */
export function activeSlashCommand(commands: SlashCommand[], value: string): SlashCommand | undefined {
  return findSlashCommand(value, commands);
}

export type MenuKey = { key: string; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean };
export type MenuAction =
  | { type: 'move'; active: number }
  | { type: 'hide' }
  | { type: 'complete'; command: SlashCommand; text: string }
  | null;

/** What a key does while the menu is open (null: the composer handles it, e.g. Enter on a full name sends). */
export function menuKey(e: MenuKey, value: string, matches: SlashCommand[], active: number): MenuAction {
  if (!matches.length || e.isComposing) return null;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const step = e.key === 'ArrowDown' ? 1 : -1;
    return { type: 'move', active: (active + step + matches.length) % matches.length };
  }
  if (e.key === 'Escape') return { type: 'hide' };
  const command = matches[Math.min(active, matches.length - 1)];
  if (command && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.altKey && value !== '/' + command.name)))
    return { type: 'complete', command, text: '/' + command.name + ' ' };
  return null;
}
