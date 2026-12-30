import { z } from 'zod';
import type { ResearchDoc } from './research';
import type { Monitor, MonitorReading } from './monitors';

const line = z.string().trim().min(1).max(2000);
export const goalFields = {
  state: z.enum(['active', 'waiting', 'paused', 'blocked', 'completed']),
  acceptance: line,
  stage: line,
  milestones: z.array(line).max(32),
  next: line,
  limits: line.describe('Stop conditions and existing user restrictions, including budget. Never grants permissions.'),
  monitor: z.string().trim().min(1).max(300).optional().describe('Exact title of the team progress monitor for this step, if any.'),
};
export const goalSchema = z.object({
  ...goalFields,
  revision: z.string().min(1),
  changed: z.number().finite(),
  reminders: z.number().int().min(0).max(2),
  reminded: z.number().finite().optional(),
  dispatch: z.object({ kind: z.enum(['experiment', 'assignment', 'queued']), ref: z.string(), at: z.number() }).optional(),
});
export type GoalPlan = z.infer<typeof goalSchema>;

export function goalText(plan: GoalPlan): string {
  return JSON.stringify(plan);
}

export function canReview(doc: ResearchDoc): boolean {
  return !doc.plan || doc.plan.state === 'active';
}

const FINISHED_EXPERIMENT_STATUS = new Set(['pass', 'fail', 'unclear', 'error']);

/**
 * Whether `taskId` belongs exclusively to already-finished experiment node(s).
 * Completed experiment CLIs naturally exit or get closed while idle, so they must not
 * mask a genuinely idle team during long-term goal check-ins (while the lead, aspects,
 * and running experiments still require confirmed idle state).
 */
export function isFinishedExperimentTask(doc: ResearchDoc, taskId: string): boolean {
  if (taskId === doc.leadTaskId) return false;
  const owned = doc.nodes.filter((n) => n.taskId === taskId && !n.retiredAt);
  return owned.length > 0 && owned.every((n) => n.type === 'experiment' && FINISHED_EXPERIMENT_STATUS.has(n.status));
}

// A named monitor must actually exist and be capable of waking the team.
// An unrelated permanent monitor (disk usage, GPU etc.) must not mask a stall.
export function monitoring(plan: GoalPlan, ids: string[], monitors: Monitor[], readings: Map<string, MonitorReading>): boolean {
  return !!plan.monitor && monitors.some(m => m.title === plan.monitor && !!m.taskId && ids.includes(m.taskId)
    && m.approved && m.wake && !m.paused && !readings.get(m.id)?.alert);
}

// Only called with confirmed idle agents. Rewording a plan never earns a fresh allowance.
export function goalReminder(doc: ResearchDoc, now: number, lastActivity: number, zh: boolean) {
  const p = doc.plan;
  if (!p || !doc.leadTaskId || !doc.goal.trim() || !canReview(doc) || p.reminders >= 2) return;
  const since = Math.max(lastActivity, p.changed, p.reminded ?? 0, p.dispatch?.at ?? 0);
  if (!Number.isFinite(since) || now - since < (p.reminders ? 30 : 10) * 60_000) return;
  const evidence = p.dispatch ? p.dispatch.kind + ' ' + p.dispatch.ref : zh ? '未记录派发' : 'no recorded dispatch';
  const round = zh
    ? '【长期目标复核】团队已空闲。下一步：' + p.next + '（' + evidence + '）。用 research_overview 核实实际进展及限制，勿重复派发。仅在已有授权内推进，否则用 research_goal 记录阻碍并停止。'
    : '[Goal review] Team idle. Next: ' + p.next + ' (' + evidence + '). Verify progress and limits with research_overview. Avoid duplicate work. Proceed only within existing authority, otherwise record the blocker with research_goal and stop.';
  return { plan: { ...p, reminders: p.reminders + 1, reminded: now }, round };
}
