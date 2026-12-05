import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { timeAgo } from '../state';
import { Icon } from './bits';
import { ConfirmDialog } from './Dialogs';

type Status = NonNullable<Awaited<ReturnType<typeof call<'remote:status'>>>>;

/**
 * Settings › Remote machines › Phone access (beta): an invite code once, then a QR code per phone. A phone
 * sees progress and what waits on you, answers it, and starts new tasks; messages are end-to-end encrypted.
 */
export function PhoneAccess() {
  const [status, setStatus] = useState<Status | null>(null);
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [qr, setQr] = useState<{ url: string; image: string; expiresAt: number } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const refresh = () => void call('remote:status', {}).then(setStatus).catch(() => {});
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => clearInterval(timer);
  }, []);
  // A phone just paired: the QR code has done its work.
  const phones = status?.phones.length ?? 0;
  const [seen, setSeen] = useState(phones);
  useEffect(() => {
    if (phones > seen) setQr(null);
    setSeen(phones);
  }, [phones]);
  const run = (f: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    void f()
      .then(refresh)
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  const showQr = () =>
    run(async () => {
      const p = await call('remote:pair', {});
      const image = await QRCode.toDataURL(p.url, { margin: 1, errorCorrectionLevel: 'M', width: 280, color: { dark: '#000000', light: '#ffffff' } });
      setQr({ url: p.url, image, expiresAt: p.expiresAt });
    });
  if (!status) return null;

  if (!status.registered)
    return (
      <div className="phone-access" data-testid="phone-access">
        <p className="muted small">{t('Check on your agents from your phone, answer what waits on you, and start new tasks. Messages are end-to-end encrypted. In beta: you need an invite code.')}</p>
        <div className="settings-inline">
          <input className="input" value={invite} onChange={(e) => setInvite(e.target.value.toUpperCase())} placeholder={t('Invite code')} aria-label={t('Invite code')} data-testid="phone-invite" />
          <button className="btn btn-primary" disabled={busy || invite.trim().length < 6} onClick={() => run(() => call('remote:register', { invite: invite.trim() }))} data-testid="phone-register">
            {t('Turn on')}
          </button>
        </div>
        {error ? <p className="small error-text" role="alert">{error}</p> : null}
      </div>
    );

  return (
    <div className="phone-access" data-testid="phone-access">
      <div className="settings-row">
        <div className="settings-row-main">
          <strong>{t('Phone access')}</strong>
          <span className={`badge badge-${status.connected ? 'ready' : status.enabled ? 'checking' : 'missing'}`} data-testid="phone-status">
            {status.connected ? t('Connected') : status.enabled ? t('Connecting…') : t('Off')}
          </span>
          <input type="checkbox" role="switch" className="switch" checked={status.enabled} onChange={(e) => run(() => call('remote:setEnabled', { on: e.target.checked }))} aria-label={t('Phone access')} />
        </div>
        {status.problem ? <div className="small muted">{status.problem}</div> : null}
      </div>
      {status.phones.map((p) => (
        <div key={p.id} className="settings-row" data-testid="phone-device">
          <div className="settings-row-main">
            <Icon name="phone" size={14} />
            <strong>{p.name}</strong>
            <span className="muted small">
              {p.online ? t('Open now') : t('Paired {time}', { time: timeAgo(new Date(p.pairedAt).toISOString()) })}
              {p.push ? ` · ${t('Notifications on')}` : ''}
            </span>
            <button className="btn btn-sm" onClick={() => run(() => call('remote:revoke', { phoneId: p.id }))} data-testid="phone-revoke">
              {t('Remove')}
            </button>
          </div>
        </div>
      ))}
      {qr ? (
        <div className="phone-qr" data-testid="phone-qr">
          <img src={qr.image} alt={t('Pairing QR code')} width={200} height={200} />
          <p className="small muted">{t('Scan with your phone’s camera. The code works once, for ten minutes.')}</p>
          <button className="btn btn-sm" onClick={() => void navigator.clipboard.writeText(qr.url)}>
            {t('Copy link')}
          </button>
        </div>
      ) : (
        <div className="settings-inline">
          <button className="btn" disabled={busy || !status.connected} onClick={showQr} data-testid="phone-pair">
            {t('Pair a phone')}
          </button>
          <button className="btn btn-sm muted" onClick={() => setLeaving(true)}>
            {t('Leave the beta on this computer')}
          </button>
        </div>
      )}
      {error ? <p className="small error-text" role="alert">{error}</p> : null}
      {leaving ? (
        <ConfirmDialog
          title={t('Leave phone access?')}
          message={t('Paired phones are removed; you need an invite code to turn it on again.')}
          confirmLabel={t('Leave')}
          danger
          onConfirm={() => run(() => call('remote:forget', {}))}
          onClose={() => setLeaving(false)}
        />
      ) : null}
    </div>
  );
}
