// This phone's link to its computer: pairing from the QR code's address, the relay connection, and every
// message sealed with this phone's own key (the relay forwards them without being able to read them).
import { importKey, open, parsePairing, RELAY_URL, REMOTE_PROTOCOL, seal, type RemoteCall, type RemoteChatItem, type RemoteReply, type RemoteRequest, type RemoteState } from '../../app/src/shared/remote-protocol';

interface Pairing {
  relay: string;
  hostId: string;
  deviceId: string;
  token: string;
  key: string;
}

const STORE = 'amw.phone.pairing';

export function savedPairing(): Pairing | null {
  try {
    const p = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Pairing | null;
    return p?.hostId && p.deviceId && p.token && p.key ? p : null;
  } catch {
    return null;
  }
}

export function forgetPairing(): void {
  localStorage.removeItem(STORE);
}

/** Pairs this phone from the address the QR code opened (once: the code is then spent). */
export async function pairFromAddress(): Promise<Pairing | null> {
  if (!parsePairing(location.hash)) return null;
  const hash = location.hash;
  // The code is spent either way: off the address, out of the history.
  history.replaceState(null, '', location.pathname + location.search);
  return pairWith(hash);
}

/** Whether a scanned or pasted text is a pairing address. */
export const isPairing = (text: string) => !!parsePairing(text);

/** Pairs this phone from a pairing address (scanned in the page, pasted, or opened). */
export async function pairWith(text: string): Promise<Pairing> {
  const found = parsePairing(text);
  if (!found) throw new Error('not-a-pairing');
  let relay = RELAY_URL;
  try {
    relay = new URL(text).searchParams.get('relay') || new URLSearchParams(location.search).get('relay') || RELAY_URL;
  } catch {
    relay = new URLSearchParams(location.search).get('relay') || RELAY_URL;
  }
  const ua = navigator.userAgent;
  const name = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : 'Phone';
  const r = await fetch(`${relay}/v1/hosts/${found.hostId}/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: found.secret, name }) });
  const body = (await r.json().catch(() => ({}))) as { deviceId?: string; token?: string; error?: string };
  if (!r.ok || !body.deviceId || !body.token) throw new Error(body.error ?? `The relay answered ${r.status}.`);
  const pairing: Pairing = { relay, hostId: found.hostId, deviceId: body.deviceId, token: body.token, key: found.key };
  localStorage.setItem(STORE, JSON.stringify(pairing));
  return pairing;
}

/** Opened from the Home Screen (where notifications work, and the pairing is kept for good). */
export const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

export type LinkStatus = 'connecting' | 'online' | 'computer-offline' | 'revoked' | 'offline';

export interface ServerInfo {
  id: string;
  name: string;
  online: boolean;
}

export interface LinkEvents {
  status(s: LinkStatus): void;
  /** The computer's SSH hosts that answer for their agents while the computer is away. */
  servers?(list: ServerInfo[]): void;
  state(s: RemoteState, cachedAt?: number): void;
  chat(taskId: string, items: RemoteChatItem[]): void;
  /** The latest of the busiest conversations, as the computer left them (shown while it is away). */
  chats?(chats: Record<string, RemoteChatItem[]>): void;
}

export class Link {
  private ws: WebSocket | null = null;
  private key: Promise<CryptoKey>;
  private next = 1;
  private waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  private retry = 0;
  private closed = false;

  constructor(
    private pairing: Pairing,
    private on: LinkEvents,
  ) {
    this.key = importKey(pairing.key);
    this.connect();
    // Back to the page (unlocked, switched to): reconnect at once rather than wait out a backoff.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !this.ws) this.connect();
    });
  }

  private connect(): void {
    if (this.closed || this.ws) return;
    this.on.status('connecting');
    const url = `${this.pairing.relay.replace(/^http/, 'ws')}/v1/hosts/${this.pairing.hostId}/ws?device=${this.pairing.deviceId}`;
    const ws = new WebSocket(url, ['amw', this.pairing.token]);
    this.ws = ws;
    ws.onopen = () => (this.retry = 0);
    ws.onmessage = (e) => void this.received(String(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      for (const w of this.waiting.values()) w.fail(new Error('Disconnected.'));
      this.waiting.clear();
      if (this.closed) return;
      this.on.status('offline');
      const ms = Math.min(30_000, 1000 * 2 ** Math.min(this.retry++, 5));
      setTimeout(() => this.connect(), ms);
    };
  }

  private async received(raw: string): Promise<void> {
    const m = JSON.parse(raw) as { t: string; online?: boolean; data?: string; at?: number; servers?: ServerInfo[]; list?: ServerInfo[] };
    if (m.servers) this.on.servers?.(m.servers);
    if (m.t === 'servers' && m.list) return this.on.servers?.(m.list);
    if (m.t === 'revoked') {
      this.closed = true;
      forgetPairing();
      return this.on.status('revoked');
    }
    if (m.t === 'host') {
      this.on.status(m.online ? 'online' : 'computer-offline');
      if (m.online) {
        void this.call({ op: 'hello', protocol: REMOTE_PROTOCOL }).catch(() => {});
        void this.call({ op: 'state' }).then((s) => this.on.state(s as RemoteState)).catch(() => {});
      }
      return;
    }
    if ((m.t === 'msg' || m.t === 'cache') && m.data) {
      let reply: RemoteReply;
      try {
        reply = await open<RemoteReply>(await this.key, 'to-phone', m.data);
      } catch {
        return;
      }
      if ('re' in reply) {
        const w = this.waiting.get(reply.re);
        this.waiting.delete(reply.re);
        if (reply.ok) w?.ok(reply.result);
        else w?.fail(new Error(reply.error));
      } else if (reply.ev === 'state') this.on.state(reply.state, m.t === 'cache' ? m.at : undefined);
      else if (reply.ev === 'snapshot') {
        this.on.state(reply.state, m.t === 'cache' ? m.at : undefined);
        this.on.chats?.(reply.chats);
      }
      else if (reply.ev === 'chat') this.on.chat(reply.taskId, reply.items);
    }
  }

  /** Asks the computer, or (`to`) one of its servers while it is away. */
  async call(req: RemoteRequest, to?: string): Promise<unknown> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) throw new Error('Not connected.');
    const id = this.next++;
    const msg: RemoteCall = { id, req };
    const data = await seal(await this.key, 'to-computer', msg);
    return new Promise((ok, fail) => {
      this.waiting.set(id, { ok, fail });
      this.ws!.send(JSON.stringify({ t: 'msg', data, ...(to ? { to } : {}) }));
      setTimeout(() => {
        if (this.waiting.delete(id)) fail(new Error('The computer did not answer.'));
      }, 30_000);
    });
  }

  close(): void {
    this.closed = true;
    this.ws?.close();
  }
}

/** Turns on notifications for this phone: a push subscription (with the relay's key) handed to the computer. */
export async function enablePush(link: Link, relay: string): Promise<void> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('push-unsupported');
  const reg = await navigator.serviceWorker.register('/sw.js');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('push-denied');
  const { publicKey } = (await (await fetch(`${relay}/v1/vapid`)).json()) as { publicKey: string | null };
  if (!publicKey) throw new Error('push-unsupported');
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((publicKey.length + 3) % 4)), (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await link.call({ op: 'push', subscription: { endpoint: json.endpoint, keys: json.keys } });
}
