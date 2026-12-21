import { useState } from 'react';
import type { AwayBriefing, AwayBriefingItem } from '../../shared/types';
import { t } from '../i18n';
import { Icon } from './bits';

interface Props {
  briefing: AwayBriefing;
  onOpenTask: (taskId: string) => void;
  onOpenResearch: (researchId: string) => void;
  onDismiss: () => void;
}

function formatSince(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const mins = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  if (mins < 60) return t('{n} min ago', { n: mins });
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return t('{n} hr ago', { n: hrs });
  return t('{n} d ago', { n: Math.round(hrs / 24) });
}

function BriefingSection({
  title,
  items,
  tone,
  onOpenTask,
  onOpenResearch,
}: {
  title: string;
  items: AwayBriefingItem[];
  tone?: 'needs' | 'ok' | 'run' | 'muted';
  onOpenTask: (taskId: string) => void;
  onOpenResearch: (researchId: string) => void;
}) {
  if (!items.length) return null;
  return (
    <div className={`away-briefing-sec${tone ? ` tone-${tone}` : ''}`}>
      <div className="away-briefing-sec-title">
        <span>{title}</span>
        <span className="away-briefing-count">{items.length}</span>
      </div>
      <ul className="away-briefing-list">
        {items.slice(0, 12).map((item, idx) => {
          const clickable = !!(item.taskId || item.researchId);
          return (
            <li key={`${item.taskId ?? item.text}-${idx}`} className="away-briefing-item">
              {clickable ? (
                <button
                  type="button"
                  className="away-briefing-link"
                  onClick={() => (item.taskId ? onOpenTask(item.taskId) : item.researchId ? onOpenResearch(item.researchId) : undefined)}
                >
                  {item.alias ? <strong className="away-briefing-alias">{item.alias}</strong> : null}
                  <span className="away-briefing-text">{item.text}</span>
                </button>
              ) : (
                <div className="away-briefing-static">
                  {item.alias ? <strong className="away-briefing-alias">{item.alias}</strong> : null}
                  <span className="away-briefing-text">{item.text}</span>
                </div>
              )}
              {item.detail ? <div className="away-briefing-detail">{item.detail}</div> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function AwayBriefingBanner({ briefing, onOpenTask, onOpenResearch, onDismiss }: Props) {
  const [expanded, setExpanded] = useState(briefing.waiting.length > 0 || briefing.alerts.length > 0);
  const since = formatSince(briefing.since);
  const hosts = briefing.hosts.join(', ');

  return (
    <section className="away-briefing" data-testid="away-briefing" aria-label={t('While you were away')}>
      <div className="away-briefing-head">
        <div className="away-briefing-title-wrap">
          <span className="away-briefing-title">{t('While you were away')}</span>
          {hosts ? <span className="away-briefing-host">{hosts}</span> : null}
          {since ? <span className="away-briefing-since">{t('since {time}', { time: since })}</span> : null}
        </div>
        <div className="away-briefing-pills">
          {briefing.waiting.length ? <span className="away-pill tone-needs">{t('{n} waiting on you', { n: briefing.waiting.length })}</span> : null}
          {briefing.active.length ? <span className="away-pill tone-run">{t('{n} active', { n: briefing.active.length })}</span> : null}
          {briefing.completed.length ? <span className="away-pill tone-ok">{t('{n} completed', { n: briefing.completed.length })}</span> : null}
          {briefing.started.length ? <span className="away-pill">{t('{n} started', { n: briefing.started.length })}</span> : null}
          {briefing.approvals.length ? <span className="away-pill">{t('{n} team approvals', { n: briefing.approvals.length })}</span> : null}
          {briefing.alerts.length ? <span className="away-pill tone-needs">{t('{n} alerts', { n: briefing.alerts.length })}</span> : null}
        </div>
        <div className="away-briefing-actions">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setExpanded((v) => !v)} data-testid="away-briefing-toggle">
            {expanded ? t('Hide details') : t('Show details')}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onDismiss} title={t('Dismiss')} aria-label={t('Dismiss')} data-testid="away-briefing-dismiss">
            <Icon name="x" size={12} />
          </button>
        </div>
      </div>
      {expanded ? (
        <div className="away-briefing-body">
          <BriefingSection title={t('Waiting on you')} items={briefing.waiting} tone="needs" onOpenTask={onOpenTask} onOpenResearch={onOpenResearch} />
          <BriefingSection title={t('Still active on remote hosts')} items={briefing.active} tone="run" onOpenTask={onOpenTask} onOpenResearch={onOpenResearch} />
          <BriefingSection title={t('Completed while away')} items={briefing.completed} tone="ok" onOpenTask={onOpenTask} onOpenResearch={onOpenResearch} />
          <BriefingSection title={t('Started by team leads')} items={briefing.started} onOpenTask={onOpenTask} onOpenResearch={onOpenResearch} />
          <BriefingSection title={t('Handled by team approvals')} items={briefing.approvals} tone="muted" onOpenTask={onOpenTask} onOpenResearch={onOpenResearch} />
          <BriefingSection title={t('Health & monitor alerts')} items={briefing.alerts} tone="needs" onOpenTask={onOpenTask} onOpenResearch={onOpenResearch} />
        </div>
      ) : null}
    </section>
  );
}
