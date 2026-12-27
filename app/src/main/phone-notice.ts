// Phone notifications written by the agent: when a paired phone has notifications on, each agent gets
// notify_phone and drafts, as its last step, what its turn's notification says (what finished, and what
// the user needs to do). Without a draft for that turn, the notification falls back to its latest reply.
import { z } from 'zod';
import type { WorkspaceTool } from './main-agent';

export type PhoneNotice = { title: string; body: string; at: number };

const notice = z.object({
  title: z.string().trim().min(1).max(80).describe('What finished, for a lock screen (under 60 characters), e.g. "Baseline run done: 3 of 4 datasets".'),
  body: z.string().trim().min(1).max(400).describe('The outcome in one or two plain sentences, and anything the user must decide or do next. No Markdown.'),
});

/** One line for the agent's instructions while a phone wants notifications. */
export const PHONE_NOTICE_NOTE = 'The user follows this work on their phone. As your last step in each turn, call notify_phone with what finished and anything they need to do.';

export function phoneNoticeTool(save: (n: { title: string; body: string }) => void): WorkspaceTool {
  return {
    name: 'notify_phone',
    description: 'Write the notification the user’s phone shows when this turn ends: a short title, and the outcome with anything they must decide or do. Call it once, as your last step. Nothing is sent before the turn ends.',
    schema: notice,
    run: async (args) => {
      save(notice.parse(args));
      return 'Saved. The phone shows it when this turn ends.';
    },
  };
}

/** A reply as plain text for a lock screen: no Markdown marks, code blocks or link targets. */
export function plainText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The notification for an agent whose turn ended. The agent's own draft wins when it was written during
 * this turn (`since`: when the turn was first seen working); an error, or no draft, uses the fallback.
 */
export function finishNotice(args: {
  alias: string;
  project?: string;
  failed: boolean;
  drafted?: PhoneNotice;
  since: number;
  reply?: string;
}): { title: string; body: string } {
  const own = !args.failed && args.drafted && args.drafted.at >= args.since ? args.drafted : undefined;
  if (own) return { title: clip(own.title, 80), body: clip(own.body, 400) };
  const who = args.project ? `${args.alias} · ${args.project}` : args.alias;
  return {
    title: args.failed ? `${who} stopped with an error` : `${who} finished`,
    body: clip(plainText(args.reply ?? ''), 180),
  };
}
