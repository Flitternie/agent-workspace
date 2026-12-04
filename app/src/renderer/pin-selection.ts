import type { TranscriptItem } from '../shared/types';

export type PinRole = 'user' | 'assistant' | 'plan';

export interface PinChunk {
  id?: string;
  role: PinRole;
  text: string;
}

export interface ExtractedSelection {
  text: string;
  sourceItemId?: string;
  count: number;
}

const PINNABLE_SELECTOR = '.msg.user, .msg.assistant, .msg.plan-proposal';

function roleLabel(role: PinRole): string {
  if (role === 'user') return 'User';
  if (role === 'plan') return 'Plan';
  return 'Assistant';
}

function roleFromEl(el: Element): PinRole {
  const attr = el.getAttribute('data-role');
  if (attr === 'user' || el.classList.contains('user')) return 'user';
  if (attr === 'plan' || el.classList.contains('plan-proposal')) return 'plan';
  return 'assistant';
}

/**
 * Formats one or more conversation excerpts into clean Markdown for Pinned Context.
 * Single-message selections stay verbatim; multi-message selections are labeled by speaker
 * so the model preserves who stated each constraint or plan step.
 */
export function formatPinnedMessages(chunks: PinChunk[]): string {
  const clean = chunks
    .map((c) => ({ ...c, text: c.text.trim() }))
    .filter((c) => c.text.length > 0);
  if (!clean.length) return '';
  if (clean.length === 1) return clean[0].text;
  return clean
    .map((c) => {
      const label = roleLabel(c.role);
      return c.text.includes('\n') ? `**${label}:**\n${c.text}` : `**${label}:** ${c.text}`;
    })
    .join('\n\n');
}

/** Formats selected transcript items in chronological conversation order. */
export function formatTranscriptItemsForPin(items: TranscriptItem[], selectedIds: ReadonlySet<string>): string {
  const chunks: PinChunk[] = [];
  for (const item of items) {
    if (!selectedIds.has(item.id)) continue;
    if (item.role !== 'user' && item.role !== 'assistant' && item.role !== 'plan') continue;
    const text = item.text.trim();
    if (!text) continue;
    chunks.push({ id: item.id, role: item.role, text });
  }
  return formatPinnedMessages(chunks);
}

/** Appends a new snippet to an existing pinned note with a clean Markdown divider. */
export function appendPinBody(existingBody: string, addition: string): string {
  const base = existingBody.trim();
  const extra = addition.trim();
  if (!base) return extra;
  if (!extra) return base;
  return `${base}\n\n---\n\n${extra}`;
}

/**
 * Extracts selected text from one or more pinnable messages inside the transcript container,
 * stripping UI chrome (speaker headers, buttons, images) so cross-message drags produce
 * clean, structured context snippets.
 */
export function extractTranscriptSelection(range: Range, host: HTMLElement): ExtractedSelection | null {
  if (range.collapsed || !host.contains(range.commonAncestorContainer)) return null;
  const nodes = Array.from(host.querySelectorAll(PINNABLE_SELECTOR));
  const chunks: PinChunk[] = [];
  for (const el of nodes) {
    if (!range.intersectsNode(el)) continue;
    const content = el.querySelector('.md') ?? el;
    if (!range.intersectsNode(content)) continue;
    const sub = document.createRange();
    sub.selectNodeContents(content);
    try {
      if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) {
        sub.setStart(range.startContainer, range.startOffset);
      }
      if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) {
        sub.setEnd(range.endContainer, range.endOffset);
      }
    } catch {
      continue;
    }
    const text = sub.toString().trim();
    if (!text) continue;
    chunks.push({
      id: el.getAttribute('data-item-id') ?? undefined,
      role: roleFromEl(el),
      text,
    });
  }
  if (!chunks.length) return null;
  const formatted = formatPinnedMessages(chunks);
  if (!formatted) return null;
  return {
    text: formatted,
    sourceItemId: chunks[0].id,
    count: chunks.length,
  };
}
