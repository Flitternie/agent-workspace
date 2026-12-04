import { useState } from 'react';
import type { UpdateState, WorkspaceSnapshot } from '../../shared/types';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { Icon } from './bits';

const working = (snapshot: WorkspaceSnapshot) => snapshot.tasks.filter((x) => x.status === 'running' || x.status === 'starting').length;

/**
 * Restarting into the downloaded version. With agents at work, the first click says they will be
 * stopped and the second one restarts (their sessions can be continued afterwards).
 */
function RestartButton({ snapshot, update, className, testId }: { snapshot: WorkspaceSnapshot; update: UpdateState; className: string; testId: string }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const busy = working(snapshot);
  const restart = () => {
    if (busy && !confirming) return setConfirming(true);
    call('update:install', {}).catch((e) => setError(errorText(e)));
  };
  return (
    <>
      <button className={className} onClick={restart} onBlur={() => setConfirming(false)} data-testid={testId}>
        <Icon name="refresh" size={13} />
        <span className="truncate">
          {confirming
            ? busy === 1
              ? t('1 agent is working. Restart anyway?')
              : t('{n} agents are working. Restart anyway?', { n: busy })
            : update.status === 'installing'
              ? t('Restarting…')
              : t('Restart to update to {version}', { version: update.latest ?? '' })}
        </span>
      </button>
      {error ? <div className="error-text small">{error}</div> : null}
    </>
  );
}

/** Above Settings in the sidebar: a new version, downloading or ready to restart into. Nothing otherwise. */
export function UpdateNotice({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const u = snapshot.update;
  if (!u) return null;
  if (u.status === 'ready' || u.status === 'installing') return <RestartButton snapshot={snapshot} update={u} className="sidebar-update" testId="update-restart" />;
  if (u.status === 'downloading')
    return (
      <div className="sidebar-update quiet" data-testid="update-downloading">
        <span className="truncate">{t('Downloading {version}… {percent}%', { version: u.latest ?? '', percent: Math.round((u.progress ?? 0) * 100) })}</span>
      </div>
    );
  if (u.status === 'available' && u.manual && u.url)
    return (
      <a className="sidebar-update" href={u.url} target="_blank" rel="noreferrer" data-testid="update-download">
        <Icon name="external" size={13} />
        <span className="truncate">{t('{version} is available', { version: u.latest ?? '' })}</span>
      </a>
    );
  return null;
}

/** Settings › Updates: this version, what the last look found, and a button to look again. */
export function UpdateSettings({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const u = snapshot.update;
  if (!u) return null;
  const status =
    u.status === 'checking'
      ? t('Checking…')
      : u.status === 'current'
        ? t('Agent Workspace is up to date.')
        : u.status === 'downloading'
          ? t('Downloading {version}… {percent}%', { version: u.latest ?? '', percent: Math.round((u.progress ?? 0) * 100) })
          : u.status === 'ready' || u.status === 'installing'
            ? t('{version} is downloaded and ready.', { version: u.latest ?? '' })
            : u.status === 'available'
              ? t('{version} is available.', { version: u.latest ?? '' })
              : u.status === 'error'
                ? (u.error ?? '')
                : '';
  return (
    <div className="update-settings">
      <div className="settings-row-inline">
        <span className="small">
          {t('Version {version}', { version: u.current })}
          {status ? <span className={u.status === 'error' ? ' error-text' : ' muted'}> · {status}</span> : null}
        </span>
        <div className="row">
          {u.status === 'ready' || u.status === 'installing' ? (
            <>
              {u.status === 'ready' ? (
                <button className="btn btn-sm" onClick={() => void call('update:check', {}).catch(() => {})} data-testid="update-check">
                  {t('Check for updates')}
                </button>
              ) : null}
              <RestartButton snapshot={snapshot} update={u} className="btn btn-sm btn-primary" testId="update-restart-settings" />
            </>
          ) : u.status === 'available' && u.url ? (
            <a className="btn btn-sm" href={u.url} target="_blank" rel="noreferrer">
              {t('Download')}
            </a>
          ) : (
            <button className="btn btn-sm" disabled={u.status === 'checking' || u.status === 'downloading'} onClick={() => void call('update:check', {}).catch(() => {})} data-testid="update-check">
              {t('Check for updates')}
            </button>
          )}
        </div>
      </div>
      {u.status === 'ready' && u.error ? <div className="error-text small">{u.error}</div> : null}
      {u.url && u.latest && u.status !== 'current' ? (
        <a className="link small" href={u.url} target="_blank" rel="noreferrer">
          {t('What’s new in {version}', { version: u.latest })}
        </a>
      ) : null}
    </div>
  );
}
