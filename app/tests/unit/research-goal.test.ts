import { describe, expect, it } from 'vitest';
import { addNode, emptyResearch, mergeResearch, normalizeResearch } from '../../src/shared/research';
import { goalReminder, isFinishedExperimentTask, monitoring, type GoalPlan } from '../../src/shared/research-goal';
import type { Monitor } from '../../src/shared/monitors';

const plan: GoalPlan = {
  state: 'active', stage: 'baseline', acceptance: '90%', milestones: [], next: 'compare',
  limits: 'one hour', changed: 0, reminders: 0, revision: 'step1',
};
const team = { ...emptyResearch('Data', 'Raise accuracy'), leadTaskId: 'lead', plan };
const minute = 60_000;

describe('persistent team goal', () => {
  it('requires a registered active goal and waits for the most recent activity', () => {
    for (const state of ['paused', 'waiting', 'blocked', 'completed'] as const)
      expect(goalReminder({ ...team, plan: { ...plan, state } }, 60 * minute, 0, false)).toBeUndefined();
    expect(goalReminder({ ...team, plan: undefined }, 60 * minute, 0, false)).toBeUndefined();
    expect(goalReminder(team, 13 * minute, 4 * minute, false)).toBeUndefined();
    expect(goalReminder(team, 14 * minute, 4 * minute, true)?.round).toContain('未记录派发');
  });

  it('keeps the 10/30 minute backoff and two-reminder limit across reloads', () => {
    const first = goalReminder(team, 10 * minute, 0, false)!;
    const loaded = normalizeResearch(JSON.parse(JSON.stringify({ ...team, plan: first.plan })))!;
    expect(goalReminder(loaded, 39 * minute, 0, false)).toBeUndefined();
    const second = goalReminder(loaded, 40 * minute, 0, false)!;
    expect(goalReminder({ ...team, plan: second.plan }, 200 * minute, 0, false)).toBeUndefined();
    const paused = { ...team, plan: { ...plan, state: 'paused' as const, revision: 'pause' } };
    expect(mergeResearch(team, { ...team, plan: first.plan }, paused).plan).toEqual(paused.plan);
  });

  it('only waits for the named team monitor with active notifications', () => {
    const p = { ...plan, monitor: 'training' };
    const m = { id: 'a', title: 'training', taskId: 'worker', approved: true, wake: true } as Monitor;
    const waits = (patch: Partial<Monitor>) => monitoring(p, ['worker'], [{ ...m, ...patch }], new Map());
    expect(waits({})).toBe(true);
    for (const patch of [{ title: 'disk' }, { taskId: 'other' }, { paused: true }, { wake: false }, { approved: false }])
      expect(waits(patch)).toBe(false);
  });

  it('identifies exclusively finished experiment tasks without matching the lead, aspects, or running experiments', () => {
    let doc = emptyResearch('Data', 'Raise accuracy');
    doc = { ...doc, leadTaskId: 't-lead' };
    const aspect = addNode(doc, { type: 'aspect', parent: null, title: 'Data', status: 'running', taskId: 't-aspect' });
    doc = aspect.doc;
    const method = addNode(doc, { type: 'method', parent: aspect.node.id, title: 'Augment', status: 'running' });
    doc = method.doc;
    const doneExp = addNode(doc, { type: 'experiment', parent: method.node.id, title: 'v1', status: 'pass', taskId: 't-done' });
    doc = doneExp.doc;
    const runExp = addNode(doc, { type: 'experiment', parent: method.node.id, title: 'v2', status: 'running', taskId: 't-run' });
    doc = runExp.doc;
    expect(isFinishedExperimentTask(doc, 't-done')).toBe(true);
    expect(isFinishedExperimentTask(doc, 't-run')).toBe(false);
    expect(isFinishedExperimentTask(doc, 't-aspect')).toBe(false);
    expect(isFinishedExperimentTask(doc, 't-lead')).toBe(false);
  });
});
