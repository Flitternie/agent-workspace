import type { SlashCommand } from './types';

/**
 * The composer's "/" menu, shared by every chat interface so they behave the same: it lists while the
 * message is "/" plus a name being typed (paths such as "/home/…" never match a command), arrows move,
 * Tab or Enter complete the highlighted name, Enter on a fully typed name sends it, Escape hides it.
 */

/** Built in by Agent Workspace (not the CLI): a side question to a copy of the agent. */
export const BTW_COMMAND: SlashCommand = { name: 'btw', description: 'Ask a side question without interrupting', hint: '<question>' };

/** The commands to offer: the CLI's own list, plus /btw where side questions work. */
export function composerCommands(cli: SlashCommand[] | undefined, opts: { btw?: boolean } = {}): SlashCommand[] {
  const list = [...(cli ?? [])];
  if (opts.btw && !list.some((c) => c.name === BTW_COMMAND.name)) list.push(BTW_COMMAND);
  return list;
}

/**
 * A line under the menu when the CLI has no list for it: Codex takes no "/" commands from apps, and the
 * others report theirs only once a session has run on that machine.
 */
export function commandsHint(provider: string, cli: SlashCommand[] | undefined): string | undefined {
  if (provider === 'codex') return "Codex doesn't accept / commands from apps";
  return cli?.length ? undefined : 'Commands appear once this agent has started';
}

/**
 * A box's menu and the line under it: none where the box has no agent's CLI behind it (the research
 * page's box, which may have no agent yet and sends through the research; the main agent).
 */
export function composerMenu(agent: { provider: string; commands?: SlashCommand[] } | undefined, opts: { btw?: boolean } = {}): { commands: SlashCommand[]; hint?: string } {
  if (!agent) return { commands: [] };
  return { commands: composerCommands(agent.commands, opts), hint: commandsHint(agent.provider, agent.commands) };
}

/** Whether the message is "/" plus a name being typed (the menu may show). */
export const typingCommand = (value: string) => /^\/\S*$/.test(value);

/** Entries for what is typed so far: prefix matches first, then matches inside the name or description. */
export function matchCommands(commands: SlashCommand[], value: string): SlashCommand[] {
  const typed = /^\/(\S*)$/.exec(value);
  if (!typed) return [];
  const q = typed[1].toLowerCase();
  const prefix = commands.filter((c) => c.name.toLowerCase().startsWith(q));
  const inner = commands.filter(
    (c) => !c.name.toLowerCase().startsWith(q) && (c.name.toLowerCase().includes(q) || !!c.description?.toLowerCase().includes(q)),
  );
  return [...prefix, ...inner];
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
