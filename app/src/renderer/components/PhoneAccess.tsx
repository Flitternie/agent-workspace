import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { call, errorText } from '../api';
import { t } from '../i18n';
import { timeAgo } from '../state';
import { Icon } from './bits';
import { ConfirmDialog } from './Dialogs';

type Status = NonNullable<Awaited<ReturnType<typeof call<'remote:status'>>>>;

/**
 * Settings › Remote machines › Phone access (beta): an invite code once, then a QR code per phone. A phone sees
 * progress and what waits on you, answers it, and starts new tasks; messages are end-to-end encrypted. One card,
 * like a remote machine's: its state and switch, the paired phones, and pairing another.
 */
export function PhoneAccess() {
  const [status, setStatus] = useState<Status | null>(null);
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [qr, setQr] = useState<{ url: string; image: string; expiresAt: number } | null>(null);
  const [copied, setCopied] = useState(false);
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
      const image = await QRCode.toDataURL(p.url, { margin: 1, errorCorrectionLevel: 'M', width: 360, color: { dark: '#000000', light: '#ffffff' } });
      setQr({ url: p.url, image, expiresAt: p.expiresAt });
    });
  if (!status) return null;
  const state = status.connected ? 'ready' : status.enabled ? 'checking' : 'missing';

  return (
    <div className="settings-row phone-card" data-testid="phone-access">
      <div className="settings-row-main">
        <span className="phone-icon" aria-hidden>
          <Icon name="phone" size={15} />
        </span>
        <strong>{t('Phone access')}</strong>
        {status.registered ? (
          <>
            <span className={`badge badge-${state}`} data-testid="phone-status">
              {status.connected ? <Icon name="check" size={12} /> : null}
              {status.connected ? t('Connected') : status.enabled ? t('Connecting…') : t('Off')}
            </span>
            <input type="checkbox" role="switch" className="switch" checked={status.enabled} onChange={(e) => run(() => call('remote:setEnabled', { on: e.target.checked }))} aria-label={t('Phone access')} />
          </>
        ) : null}
      </div>
      <p className="muted small phone-lede">{t('Check on your agents from your phone, answer what waits on you, and start new tasks. Messages are end-to-end encrypted. In beta: you need an invite code.')}</p>
      {status.problem ? <p className="small error-text">{status.problem}</p> : null}

      {!status.registered ? (
        <div className="phone-invite">
          <input className="input mono" value={invite} onChange={(e) => setInvite(e.target.value.toUpperCase())} placeholder="XXXX-XXXX-XXXX" aria-label={t('Invite code')} data-testid="phone-invite" />
          <button className="btn btn-primary" disabled={busy || invite.trim().length < 6} onClick={() => run(() => call('remote:register', { invite: invite.trim() }))} data-testid="phone-register">
            {t('Turn on')}
          </button>
        </div>
      ) : (
        <>
          {status.phones.length ? (
            <ul className="phone-devices">
              {status.phones.map((p) => (
                <li key={p.id} data-testid="phone-device">
                  <span className={`phone-dot${p.online ? ' on' : ''}`} aria-hidden />
                  <span className="phone-name">{p.name}</span>
                  <span className="muted small">
                    {p.online ? t('Open now') : t('Paired {time}', { time: timeAgo(new Date(p.pairedAt).toISOString()) })}
                    {p.push ? ` · ${t('Notifications on')}` : ''}
                  </span>
                  <button className="btn btn-sm btn-ghost" onClick={() => run(() => call('remote:revoke', { phoneId: p.id }))} data-testid="phone-revoke">
                    {t('Remove')}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {qr ? (
            <div className="phone-qr" data-testid="phone-qr">
              <img src={qr.image} alt={t('Pairing QR code')} width={180} height={180} />
              <div className="phone-qr-text">
                <strong>{t('Scan with your phone')}</strong>
                <ol className="small muted">
                  <li>{t('Open the camera, or “Scan QR code” on the phone page added to your Home Screen.')}</li>
                  <li>{t('The code works once, for ten minutes.')}</li>
                </ol>
                <div className="phone-qr-actions">
                  <button
                    className="btn btn-sm"
                    onClick={() =>
                      void navigator.clipboard.writeText(qr.url).then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      })
                    }
                  >
                    <Icon name={copied ? 'check' : 'copy'} size={13} /> {copied ? t('Copied') : t('Copy link')}
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => setQr(null)}>
                    {t('Done')}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="phone-actions">
              <button className="btn btn-sm btn-primary" disabled={busy || !status.connected} onClick={showQr} data-testid="phone-pair">
                <Icon name="plus" size={13} /> {status.phones.length ? t('Pair another phone') : t('Pair a phone')}
              </button>
              <button className="link small muted phone-leave" onClick={() => setLeaving(true)}>
                {t('Leave the beta on this computer')}
              </button>
            </div>
          )}
        </>
      )}
      {error ? (
        <p className="small error-text" role="alert">
          {error}
        </p>
      ) : null}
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
