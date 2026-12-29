import { asksTo, aspectOf, leadMayReviewApproval, type ResearchDoc } from './research';

/** Desktop and offline runtime supply their own view of reachable tasks. */
export function nextReviewer(doc: ResearchDoc, asker: string, available: (id: string) => boolean, from?: string, forUser = false): string | undefined {
  const node = doc.nodes.find((n) => n.taskId === asker);
  if (!node || asker === doc.leadTaskId) return;
  const way = asksTo(doc, node);
  if (way === 'user' || (from && from === doc.leadTaskId)) return;
  const aspect = aspectOf(doc, node)?.taskId;
  if (from && from !== aspect) return;
  if (!from && !forUser && way === 'tree' && aspect && aspect !== asker && available(aspect)) return aspect;
  const lead = doc.leadTaskId;
  return lead && available(lead) ? lead : undefined;
}

export const reviewTimeoutMs = (lead: boolean) => (lead ? 30 : 20) * 60_000;

export function leadCanReview(doc: ResearchDoc, asker: string, holder?: string): boolean {
  return leadMayReviewApproval(doc, asker) && (!holder || holder === doc.leadTaskId);
}

/** Recheck the policy at decision time. A late side-channel result cannot reclaim an escalation. */
export function reviewAuthority(doc: ResearchDoc, asker: string, holder: string | undefined, caller: string,
  decision: string, note?: string, sideChannel?: boolean): 'assigned' | 'reclaim' | undefined {
  const node = doc.nodes.find((n) => n.taskId === asker);
  if (!node || caller === asker || asker === doc.leadTaskId || asksTo(doc, node) === 'user') return;
  if (holder === caller) {
    if (doc.leadTaskId === caller || (asksTo(doc, node) === 'tree' && aspectOf(doc, node)?.taskId === caller)) return 'assigned';
  } else if (!holder && !sideChannel && note?.trim() && (decision === 'allow' || decision === 'deny') &&
    doc.leadTaskId === caller && leadMayReviewApproval(doc, asker)) return 'reclaim';
}

/** One team decision must not silently create a CLI-wide or session-wide rule. */
export function reviewOption<T extends { kind?: string; label: string }>(options: readonly T[], decision: 'allow' | 'deny'): T | undefined {
  const kind = decision === 'allow' ? 'allow_once' : 'reject_once';
  return options.find((o) => o.kind === kind) ?? options.find((o) =>
    !o.kind && (decision === 'allow' ? /^(allow|approve|accept|yes)( once)?$/i : /^(deny|reject|decline|no)( once)?$/i).test(o.label.trim()));
}

/** A delayed notification belongs only to the agent still handling the open request. */
export function currentReviewer(holder: string | undefined, recipient: string, expiresAt?: number): boolean {
  return holder === recipient && (expiresAt === undefined || expiresAt > Date.now());
}

export function teamMessage(from: string | undefined, text: string, zh: boolean, replyTo?: string): string {
  const sender = from ? (zh ? `【来自 ${from}】` : `[From ${from}] `) : '';
  const label = replyTo ? (zh ? `【答复 ${replyTo}】` : `[Answer ${replyTo}] `) : '';
  return sender + label + text;
}

/** Only heuristic questions can move between runtimes. Native approvals stay with their CLI. */
export interface TeamQuestion {
  id: string;
  taskId: string;
  holder: string;
  expiresAt: number;
}

export interface TeamDelivery {
  id: string;
  taskId: string;
  text: string;
  /** Recheck the lead and current policy when delivering a completed batch. */
  roundTeam?: string;
  goalRevision?: string;
  reply?: TeamQuestion;
  /** A question raised during a turn that finished while the app was away. */
  question?: TeamQuestion;
  /** Already delivered offline. Only the question state needs reconciling. */
  settled?: boolean;
}
