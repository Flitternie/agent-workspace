import type { PinnedContext } from '../shared/types';

// Per-task pinned context: unlike long-lived Workspace Memory (short cross-task rules),
// pinned context holds a task's active plan, constraints, or selected conversation snippets
// so they survive long debugging detours and CLI context compaction.

export const MAX_PINS_PER_TASK = 20;
export const MAX_PIN_CHARS = 12_000;
export const MAX_TOTAL_PIN_CHARS = 32_000;

/** Extracts a clean scannable one-line title from pinned Markdown/text as an instant default/fallback. */
export function pinTitleFromBody(body: string): string {
  const cleanLine = (raw: string): string =>
    raw
      .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s+)+/, '')
      .replace(/^\s*(?:\*\*)?(?:User|Assistant|Plan)(?:\*\*)?\s*[:：]\s*(?:\*\*)?/i, '')
      .replace(/[*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/[:：]\s*$/, '')
      .trim();

  const lines = body.split('\n').filter((l) => l.trim().length > 0);
  // Prefer an explicit Markdown heading near the top if present.
  const heading = lines.slice(0, 4).find((l) => /^\s*#{1,6}\s+/.test(l));
  const candidate =
    (heading ? cleanLine(heading) : '') ||
    lines.map(cleanLine).find((l) => l.length > 0) ||
    'Pinned context';
  return candidate.length > 48 ? `${candidate.slice(0, 47)}…` : candidate;
}

/** Lightweight token estimate for both CJK and Latin text (for UI budget display). */
export function estimatePinTokens(text: string): number {
  const s = text.trim();
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x3040 && code <= 0x30ff)) cjk++;
  }
  const rest = s.length - cjk;
  return Math.max(1, Math.ceil(cjk * 1.2 + rest / 4));
}

/** Formats pinned context for `developerInstructions` on session start / resume (survives compaction). */
export function pinsInstructionsFor(pins: PinnedContext[] | undefined): string | undefined {
  if (!pins?.length) return undefined;
  return [
    '## Pinned context for this task (provided by Agent Workspace)',
    'The user pinned these plans/notes to stay active for this task across long debugging detours and context compaction. Keep following them unless the user explicitly overrides them.',
    ...pins.map((p) => `### ${p.title}\n${p.body.trim()}`),
  ].join('\n\n');
}

export interface PinsDelta {
  added: PinnedContext[];
  changed: PinnedContext[];
  removed: string[];
}

export type PinsSeenMap = Record<string, { at: string; title: string; body: string }>;

export function pinsSeenOf(pins: PinnedContext[]): PinsSeenMap {
  return Object.fromEntries(pins.map((p) => [p.id, { at: p.updatedAt, title: p.title, body: p.body }]));
}

export function pinsDelta(now: PinnedContext[], seen: PinsSeenMap): PinsDelta {
  const ids = new Set(now.map((p) => p.id));
  return {
    added: now.filter((p) => !seen[p.id]),
    changed: now.filter((p) => seen[p.id] && (seen[p.id].body !== p.body || seen[p.id].title !== p.title)),
    removed: Object.entries(seen)
      .filter(([id]) => !ids.has(id))
      .map(([, v]) => v.title),
  };
}

export const pinsDeltaSize = (d: PinsDelta) => d.added.length + d.changed.length + d.removed.length;

/** Incremental update sent ahead of the next user message when pins changed mid-session. */
export function pinsUpdateText(d: PinsDelta): string {
  const sections: string[] = [
    '## Pinned context update (provided by Agent Workspace)',
    'The user updated the pinned context for this task. Keep following these active items; no need to reply to this reminder.',
  ];
  for (const p of d.added) sections.push(`### [Pinned] ${p.title}\n${p.body.trim()}`);
  for (const p of d.changed) sections.push(`### [Updated] ${p.title}\n${p.body.trim()}`);
  for (const title of d.removed) sections.push(`- [Unpinned — no longer active] ${title}`);
  return `<pinned-context>\n${sections.join('\n\n')}\n</pinned-context>`;
}

/** Full re-anchor block sent once on the next message after context compaction. */
export function pinsReanchorText(pins: PinnedContext[]): string {
  const body = [
    '## Pinned context (re-anchored after context compaction)',
    'Context was recently compacted. Re-anchoring the user’s pinned plan/notes for this task so they remain active; continue following them without replying to this reminder.',
    ...pins.map((p) => `### ${p.title}\n${p.body.trim()}`),
  ].join('\n\n');
  return `<pinned-context>\n${body}\n</pinned-context>`;
}

/**
 * Fallback compaction heuristic for CLIs that do not emit an explicit compaction event:
 * a sudden >45% context drop from a substantial window (>= 25k tokens) indicates compaction.
 */
export function detectContextDrop(prevContext: number | undefined, nextContext: number | undefined): boolean {
  if (typeof prevContext !== 'number' || typeof nextContext !== 'number') return false;
  return prevContext >= 25_000 && nextContext > 0 && nextContext <= prevContext * 0.55;
}
