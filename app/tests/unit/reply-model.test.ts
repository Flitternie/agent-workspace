import { describe, expect, it } from 'vitest';
import { ClaudeAdapter } from '../../src/main/providers/claude';
import { CodexAdapter } from '../../src/main/providers/codex';
import type { ProviderEvent } from '../../src/main/providers/types';
import { modelLabel } from '../../src/renderer/components/ReplyFooter';
import { gradeCheck, quickCheck } from '../../src/renderer/quick-check';

describe('reply model evidence', () => {
  it('distinguishes settings, missing evidence and provider claims', () => {
    expect(modelLabel()).toBe('Model not reported');
    expect(modelLabel({ source: 'selected', id: 'A' })).toContain('unverified');
    expect(modelLabel({ source: 'session', id: 'A' })).toContain('unverified');
    expect(modelLabel({ source: 'message', id: 'A' })).toContain('Reported');
    expect(modelLabel({ source: 'reroute', from: 'A', id: 'B' })).toContain('A → B');
  });

  it('keeps Claude reply metadata during history and live replay', () => {
    const events: ProviderEvent[] = [];
    const session = new ClaudeAdapter().createSession({ cwd: '.', title: 'test' }, (e) => events.push(e)) as unknown as {
      receive(item: unknown, history: boolean): void;
    };
    for (const history of [true, false]) {
      session.receive({ type: 'assistant', uuid: String(history), message: { model: 'alpha', content: [{ type: 'text', text: 'hi' }] } }, history);
    }
    const items = events.filter((e) => e.type === 'transcriptItem');
    expect(items).toHaveLength(2);
    for (const item of items) expect(item.replyModel).toEqual({ source: 'message', id: 'alpha' });
  });

  it('limits a Codex reroute to its own turn', () => {
    const events: ProviderEvent[] = [];
    const session = new CodexAdapter().createSession({ cwd: '.', title: 'test' }, (e) => events.push(e)) as unknown as {
      notification(method: string, params: unknown): void;
    };
    session.notification('model/rerouted', { turnId: 'a', fromModel: 'alpha', toModel: 'beta' });
    for (const turnId of ['a', 'b']) {
      session.notification('item/completed', { turnId, item: { type: 'agentMessage', id: turnId, text: 'hi' } });
    }
    const items = events.filter((e) => e.type === 'transcriptItem');
    expect(items).toHaveLength(2);
    expect(items[0].replyModel).toEqual({ source: 'reroute', from: 'alpha', id: 'beta' });
    expect(items[1].replyModel).toBeUndefined();
  });
});

describe('quick check', () => {
  it('computes known answers, including overlapping matches', () => {
    expect(quickCheck(123456).answers).toEqual([34, 7, 4, 42, 54]);
    expect(quickCheck(999999).answers).toEqual([22, 13, 8, 45, 30]);
    expect(quickCheck(100000).answers).toEqual([8, 12, 8, 36, 48]);
  });

  it('scores answers locally and ignores unrelated text', () => {
    const { prompt } = quickCheck(123456);
    expect(gradeCheck(prompt, 'CHECK [34,7,4,42,54]')?.score).toBe(5);
    expect(gradeCheck(prompt, 'CHECK [34, 7, 4, 41, 54]\n\nNotes')?.score).toBe(4);
    expect(gradeCheck(prompt + '!', 'CHECK [34,7,4,42,54]')).toBeUndefined();
    expect(gradeCheck(prompt, 'CHECK [1,2]')).toBeUndefined();
    expect(gradeCheck(prompt, 'CHECK [1,2,3,4,5]\nCHECK [1,2,3,4,5]')).toBeUndefined();
  });
});
