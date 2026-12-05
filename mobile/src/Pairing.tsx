// Pairing this phone: scan the computer's QR code right in the page (so the pairing lands in the Home Screen
// app, where notifications work), or paste its link. Opening the link in Safari works too.
import { useEffect, useRef, useState } from 'react';
import { isPairing, pairWith, standalone } from './link';
import { t } from './i18n';
import { Icon } from './ui';

export function PairingScreen({ revoked, error: firstError, onPaired }: { revoked?: boolean; error?: string; onPaired: () => void }) {
  const [scanning, setScanning] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(firstError ?? '');
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  const pair = (text: string) => {
    setBusy(true);
    setError('');
    pairWith(text)
      .then(onPaired)
      .catch((e) => setError((e as Error).message === 'not-a-pairing' ? t('That is not a pairing link.') : (e as Error).message))
      .finally(() => setBusy(false));
  };
  if (scanning)
    return (
      <Scanner
        onFound={(text) => {
          setScanning(false);
          pair(text);
        }}
        onCancel={() => setScanning(false)}
      />
    );
  return (
    <div className="pairing">
      <div className="pairing-hero">
        <div className="hero-icon">
          <Icon name="computer" size={30} stroke={1.6} />
        </div>
        <h1>{revoked ? t('This phone was removed on your computer.') : t('Connect to your computer')}</h1>
        <p className="muted">{t('Check on your agents, answer what waits on you, and start new tasks.')}</p>
      </div>
      <ol className="steps">
        {ios && !standalone() ? (
          <li>
            <span className="step-n">1</span>
            <span>
              {t('Add this page to your Home Screen')} <span className="muted">({t('Share')} <Icon name="share" size={14} /> › {t('Add to Home Screen')})</span>
              {t(', then open it from there.')}
            </span>
          </li>
        ) : null}
        <li>
          <span className="step-n">{ios && !standalone() ? 2 : 1}</span>
          <span>{t('On your computer: Settings › Remote machines › Phone access › Pair a phone.')}</span>
        </li>
        <li>
          <span className="step-n">{ios && !standalone() ? 3 : 2}</span>
          <span>{t('Scan the QR code it shows.')}</span>
        </li>
      </ol>
      <div className="pairing-actions">
        <button className="btn btn-primary btn-lg" disabled={busy} onClick={() => setScanning(true)}>
          <Icon name="scan" /> {busy ? t('Pairing…') : t('Scan QR code')}
        </button>
        {pasting ? (
          <div className="paste">
            <input className="field" value={link} onChange={(e) => setLink(e.target.value)} placeholder={t('Paste the pairing link')} autoFocus />
            <button className="btn btn-primary" disabled={busy || !isPairing(link)} onClick={() => pair(link)}>
              {t('Pair')}
            </button>
          </div>
        ) : (
          <button className="btn btn-ghost" onClick={() => setPasting(true)}>
            <Icon name="link" size={16} /> {t('Paste a pairing link instead')}
          </button>
        )}
      </div>
      {error ? <p className="error center">{error}</p> : null}
    </div>
  );
}

/** The camera, looking for a pairing QR code. */
function Scanner({ onFound, onCancel }: { onFound: (text: string) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const found = useRef(onFound);
  found.current = onFound;
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let done = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    // The decoder is loaded only for scanning.
    let jsQR: typeof import('jsqr').default | null = null;
    void import('jsqr').then((m) => (jsQR = m.default));
    const look = () => {
      const v = video.current;
      if (done || !v || !ctx) return;
      if (jsQR && v.readyState >= 2 && v.videoWidth) {
        // A smaller copy is enough to read a code on a screen, and quicker.
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const code = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
        if (code?.data && isPairing(code.data)) {
          done = true;
          return found.current(code.data);
        }
      }
      timer = window.setTimeout(look, 180);
    };
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then((s) => {
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play();
        }
        look();
      })
      .catch(() => setError(t('The camera is not available. Allow it in Settings, or paste the link instead.')));
    return () => {
      done = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);
  return (
    <div className="scanner">
      <video ref={video} playsInline muted />
      <div className="scan-frame" />
      <p className="scan-hint">{error || t('Point the camera at the QR code on your computer.')}</p>
      <button className="btn btn-light scan-cancel" onClick={onCancel}>
        <Icon name="x" size={16} /> {t('Cancel')}
      </button>
    </div>
  );
}
