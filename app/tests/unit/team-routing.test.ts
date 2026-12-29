import { describe, expect, it } from 'vitest';
import { emptyResearch, type ResearchDoc } from '../../src/shared/research';
import { nextReviewer, reviewAuthority, reviewOption } from '../../src/shared/team-routing';

function team(): ResearchDoc {
  return {
    ...emptyResearch('Study', 'Lower loss'), leadTaskId: 'lead',
    nodes: [
      { id: 'a', taskId: 'aspect', title: 'Model', type: 'aspect', parent: null, status: 'running', createdAt: '' },
      { id: 'm', title: 'Sweep', type: 'method', parent: 'a', status: 'running', createdAt: '' },
      { id: 'e', taskId: 'worker', title: 'Trial', type: 'experiment', parent: 'm', status: 'running', createdAt: '' },
    ],
  };
}

describe('shared review policy', () => {
  it('routes up the tree without looping or falling back to an aspect for sensitive decisions', () => {
    const doc = team();
    const ready = () => true;
    expect(nextReviewer(doc, 'worker', ready)).toBe('aspect');
    expect(nextReviewer(doc, 'worker', ready, 'aspect')).toBe('lead');
    expect(nextReviewer(doc, 'worker', ready, 'lead')).toBeUndefined();
    expect(nextReviewer(doc, 'worker', id => id !== 'aspect')).toBe('lead');
    expect(nextReviewer(doc, 'worker', ready, undefined, true)).toBe('lead');
    expect(nextReviewer(doc, 'worker', id => id !== 'lead', undefined, true)).toBeUndefined();
    expect(nextReviewer(doc, 'lead', ready)).toBeUndefined();
  });

  it('rechecks node overrides after delegation and honors user-only routing', () => {
    const doc = team();
    doc.nodes[2].asks = 'lead';
    expect(nextReviewer(doc, 'worker', () => true)).toBe('lead');
    expect(reviewAuthority(doc, 'worker', 'aspect', 'aspect', 'allow')).toBeUndefined();
    expect(reviewAuthority(doc, 'worker', undefined, 'lead', 'allow', 'Authorized')).toBe('reclaim');
    doc.nodes[2].asks = 'user';
    expect(nextReviewer(doc, 'worker', () => true)).toBeUndefined();
    expect(reviewAuthority(doc, 'worker', 'lead', 'lead', 'allow')).toBeUndefined();
    expect(reviewAuthority(doc, 'worker', undefined, 'lead', 'allow', 'Authorized')).toBeUndefined();
  });

  it('does not turn one decision into a persistent grant or invent a missing option', () => {
    const always = { label: 'Allow', kind: 'allow_always' };
    const once = { label: 'Allow', kind: 'allow_once' };
    expect(reviewOption([always, once], 'allow')).toBe(once);
    expect(reviewOption([always], 'allow')).toBeUndefined();
    expect(reviewOption([once], 'deny')).toBeUndefined();
  });
});
