import { randomUUID } from 'node:crypto';
import { awaitingTeamLead, MONITOR_TEMPLATES, type Monitor } from '../shared/monitors';
import { asksTo, leadMayReviewApproval, type PendingResearchApproval, type ResearchDoc } from '../shared/research';
import type { Task } from '../shared/types';
import { userDecides } from './attention';
import { isDestructiveCommand } from './providers/acp-approvals';

// A repeating shell command needs tighter bounds than a one-off tool call. Never infer permission
// to schedule scripts, network requests, output redirects or arbitrary substitutions.
export function progressCommand(command: string): boolean {
  if (MONITOR_TEMPLATES.some((template) => template.command === command)) return true;
  const file = String.raw`(?:\./)?(?:[\w][\w.-]*/)*[\w][\w.-]*`;
  const count = String.raw`wc +-[lc] +(?:< *)?${file}`;
  return new RegExp('^' + count + '$').test(command)
    || new RegExp('^echo "\\$\\(' + count + '\\)/[0-9]+"$').test(command)
    || new RegExp('^(?:head|tail) +(?:-n +|-)[0-9]{1,3} +' + file + '$').test(command)
    || /^echo +\d+(?:\/\d+)?$/.test(command)
    || /^(?:df -h \.|nvidia-smi(?: --query-gpu=[a-z.,_]+ --format=csv(?:,noheader)?(?:,nounits)?)?)$/.test(command);
}

export function teamMonitorEligible(m: Monitor, owner: Task, doc: ResearchDoc, host = owner.host): boolean {
  if (m.taskId !== owner.taskId || !owner.cwd || m.cwd !== owner.cwd || m.host !== host) return false;
  const node = doc.nodes.find((n) => n.taskId === owner.taskId);
  if ((!node && doc.leadTaskId !== owner.taskId) || asksTo(doc, node) === 'user') return false;
  return !userDecides(m.command) && !isDestructiveCommand(m.command) && progressCommand(m.command);
}

export function planTeamMonitor(m: Monitor, owner: Task, doc: ResearchDoc, researchId: string, lead: Task | undefined, host = owner.host): void {
  if (m.approved || !teamMonitorEligible(m, owner, doc, host)) return;
  if (doc.leadTaskId === owner.taskId) {
    m.approved = true;
  } else if (lead && lead.taskId === doc.leadTaskId && lead.status !== 'failed' && leadMayReviewApproval(doc, owner.taskId)) {
    m.teamReview = { request: 'mon:' + m.id + ':' + randomUUID(), lead: lead.taskId, researchId, expiresAt: Date.now() + 30 * 60_000 };
  }
}

export function monitorRequest(m: Monitor, alias: string, zh: boolean): string {
  const request = m.teamReview!.request;
  return zh
    ? `【监控审批】${alias} 申请每 ${m.intervalSec} 秒在 ${m.cwd} 运行 ${JSON.stringify(m.command)}。仅在团队授权范围内批准。使用 research_approve（request: "${request}"，decision: allow / deny / ask_user）。`
    : `[Monitor approval] ${alias} requests ${JSON.stringify(m.command)} in ${m.cwd} every ${m.intervalSec}s. Approve only within delegated scope. Use research_approve (request: "${request}", decision: allow / deny / ask_user).`;
}

export function pendingMonitor(m: Monitor, alias: string): PendingResearchApproval {
  return { id: m.teamReview!.request, alias, headline: 'Monitor: ' + m.title, details: m.command + ' (' + m.intervalSec + 's, ' + m.cwd + ')', delegatedTo: m.teamReview!.lead, leadCanReview: true };
}

export function canReviewMonitor(m: Monitor, owner: Task, doc: ResearchDoc, researchId: string,
  reviewer: string | undefined, askOnly: boolean, host = owner.host): boolean {
  return !askOnly && !!reviewer && awaitingTeamLead(m) && m.teamReview?.researchId === researchId &&
    m.teamReview.lead === reviewer && doc.leadTaskId === reviewer && leadMayReviewApproval(doc, owner.taskId) &&
    teamMonitorEligible(m, owner, doc, host);
}
