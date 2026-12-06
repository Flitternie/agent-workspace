// One computer's room: its link and its phones' links (WebSocket hibernation, so an idle room costs nothing),
// the phones paired with it, the pairing codes it has opened, and the last state it left for each phone (shown
// while it is offline). Messages are opaque here: end-to-end encrypted between the computer and each phone.
//
// Computer → room:  {t:'to', device, data} | {t:'pair-open', hash, ttl} | {t:'revoke', device} | {t:'devices'}
//                   {t:'cache', device, data} | {t:'push', device, endpoint, body, ttl, urgency}
// Room → computer:  {t:'from', device, data} | {t:'joined', device, name} | {t:'left', device} | {t:'devices', list}
//                   {t:'paired', device, name, pairing} | {t:'push-failed', device, status}
//                   {t:'server-add', name} → {t:'server-added', id, name, token} | {t:'server-remove', id} | {t:'servers'}
// Server → room:    {t:'to', device, data} | {t:'push', ...}          (the runtime on one of the computer's SSH hosts)
// Room → server:    {t:'from', device, data}
// Phone → room:     {t:'msg', data, to?}                              (to: 'computer' (default) or a server's id)
// Room → phone:     {t:'msg', data, from?} | {t:'host', online, servers} | {t:'servers', list} | {t:'cache', data, at} | {t:'revoked'}
//
// While the computer is online the phone talks to it; while it is away, to each server for the agents there.
import type { Env } from './index';
import { b64url, fromB64url, randomId, sha256 } from './util';

interface Server {
  name: string;
  tokenHash: string;
  addedAt: number;
}

interface Device {
  tokenHash: string;
  name: string;
  pairedAt: number;
  lastSeen?: number;
}

/** Largest message forwarded (a state, a conversation page). */
const MAX_FRAME = 2_000_000;
/** Push services a computer may ask the room to deliver to (no requests elsewhere). */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

export class HostRoom implements DurableObject {
  constructor(
    private ctx: DurableObjectState,
    private env: Env,
  ) {}

  private async devices(): Promise<Record<string, Device>> {
    return (await this.ctx.storage.get<Record<string, Device>>('devices')) ?? {};
  }

  private async servers(): Promise<Record<string, Server>> {
    return (await this.ctx.storage.get<Record<string, Server>>('servers')) ?? {};
  }

  /** The computer's servers and which are linked (`closing`: a link on its way out, not counted). */
  private async serverList(closing?: WebSocket): Promise<Array<{ id: string; name: string; online: boolean }>> {
    return Object.entries(await this.servers()).map(([id, s]) => ({ id, name: s.name, online: this.ctx.getWebSockets(`server:${id}`).some((w) => w !== closing) }));
  }

  private async tellServers(closing?: WebSocket): Promise<void> {
    const list = await this.serverList(closing);
    for (const ws of this.ctx.getWebSockets('device')) this.send(ws, { t: 'servers', list });
    this.send(this.host(), { t: 'servers', list });
  }

  private host(): WebSocket | undefined {
    return this.ctx.getWebSockets('host')[0];
  }

  private send(ws: WebSocket | undefined, msg: unknown): void {
    try {
      ws?.send(JSON.stringify(msg));
    } catch {
      /* closed meanwhile */
    }
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/pair') return this.pair(req);
    const role = req.headers.get('x-amw-role');
    const protocol = req.headers.get('x-amw-protocol') ?? 'amw';
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    if (role === 'host') {
      // One link per computer: a new one replaces the old.
      for (const old of this.ctx.getWebSockets('host')) old.close(4000, 'Replaced by a new connection.');
      this.ctx.acceptWebSocket(server, ['host']);
      for (const ws of this.ctx.getWebSockets('device')) this.send(ws, { t: 'host', online: true });
      this.send(server, { t: 'devices', list: await this.deviceList() });
      this.send(server, { t: 'servers', list: await this.serverList() });
    } else if (role === 'server') {
      const id = req.headers.get('x-amw-server') ?? '';
      const known = (await this.servers())[id];
      if (!known || known.tokenHash !== req.headers.get('x-amw-token-hash')) return new Response('Not a server of this computer.', { status: 401 });
      for (const old of this.ctx.getWebSockets(`server:${id}`)) old.close(4000, 'Replaced by a new connection.');
      this.ctx.acceptWebSocket(server, ['server', `server:${id}`]);
      await this.tellServers();
    } else {
      const id = req.headers.get('x-amw-device') ?? '';
      const devices = await this.devices();
      const d = devices[id];
      if (!d || d.tokenHash !== req.headers.get('x-amw-token-hash')) return new Response('Not paired.', { status: 401 });
      d.lastSeen = Date.now();
      await this.ctx.storage.put('devices', devices);
      this.ctx.acceptWebSocket(server, ['device', `device:${id}`]);
      const online = !!this.host();
      this.send(server, { t: 'host', online, servers: await this.serverList() });
      if (!online) {
        const cached = await this.ctx.storage.get<{ data: string; at: number }>(`cache:${id}`);
        if (cached) this.send(server, { t: 'cache', ...cached });
      }
      this.send(this.host(), { t: 'joined', device: id, name: d.name });
    }
    return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': protocol } });
  }

  /** A phone redeems the one-time code from the computer's QR: it gets its own device id and token. */
  private async pair(req: Request): Promise<Response> {
    const body = (await req.json().catch(() => ({}))) as { secret?: string; name?: string };
    const secret = String(body.secret ?? '');
    const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (secret.length < 16) return reply({ error: 'That pairing code is not valid.' }, 403);
    const hash = await sha256(secret);
    const pairings = (await this.ctx.storage.get<Record<string, number>>('pairings')) ?? {};
    const expires = pairings[hash];
    delete pairings[hash];
    for (const [h, at] of Object.entries(pairings)) if (at < Date.now()) delete pairings[h];
    await this.ctx.storage.put('pairings', pairings);
    if (!expires || expires < Date.now()) return reply({ error: 'That pairing code has expired or was used already. Show a new one on your computer.' }, 403);
    const devices = await this.devices();
    if (Object.keys(devices).length >= 10) return reply({ error: 'This computer already has 10 phones paired; remove one first.' }, 403);
    const deviceId = randomId(8);
    const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const name = String(body.name ?? '').slice(0, 80) || 'Phone';
    devices[deviceId] = { tokenHash: await sha256(token), name, pairedAt: Date.now() };
    await this.ctx.storage.put('devices', devices);
    // Which pairing code it used: the computer knows which key it gave with it.
    this.send(this.host(), { t: 'paired', device: deviceId, name, pairing: hash });
    return reply({ deviceId, token });
  }

  private async deviceList(): Promise<Array<{ id: string; name: string; pairedAt: number; lastSeen?: number; online: boolean }>> {
    const devices = await this.devices();
    return Object.entries(devices).map(([id, d]) => ({ id, name: d.name, pairedAt: d.pairedAt, lastSeen: d.lastSeen, online: this.ctx.getWebSockets(`device:${id}`).length > 0 }));
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > MAX_FRAME) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const tags = this.ctx.getTags(ws);
    if (tags.includes('host')) return this.fromHost(msg);
    const serverId = tags.find((t) => t.startsWith('server:'))?.slice(7);
    if (serverId) return this.fromServer(serverId, msg);
    const id = tags.find((t) => t.startsWith('device:'))?.slice(7);
    if (!id || msg.t !== 'msg' || typeof msg.data !== 'string') return;
    if (typeof msg.to === 'string' && msg.to !== 'computer') {
      const target = this.ctx.getWebSockets(`server:${msg.to}`)[0];
      if (!target) return this.send(ws, { t: 'servers', list: await this.serverList() });
      return this.send(target, { t: 'from', device: id, data: msg.data });
    }
    const host = this.host();
    if (!host) return this.send(ws, { t: 'host', online: false, servers: await this.serverList() });
    this.send(host, { t: 'from', device: id, data: msg.data });
  }

  private async fromHost(msg: Record<string, unknown>): Promise<void> {
    const device = typeof msg.device === 'string' ? msg.device : '';
    switch (msg.t) {
      case 'to':
        if (typeof msg.data !== 'string') return;
        for (const ws of device === '*' ? this.ctx.getWebSockets('device') : this.ctx.getWebSockets(`device:${device}`)) this.send(ws, { t: 'msg', data: msg.data });
        return;
      case 'pair-open': {
        if (typeof msg.hash !== 'string' || !/^[a-f0-9]{64}$/.test(msg.hash)) return;
        const pairings = (await this.ctx.storage.get<Record<string, number>>('pairings')) ?? {};
        pairings[msg.hash] = Date.now() + Math.min(Number(msg.ttl) || 600_000, 3_600_000);
        await this.ctx.storage.put('pairings', pairings);
        return;
      }
      case 'revoke': {
        const devices = await this.devices();
        delete devices[device];
        await this.ctx.storage.put('devices', devices);
        await this.ctx.storage.delete(`cache:${device}`);
        for (const ws of this.ctx.getWebSockets(`device:${device}`)) {
          this.send(ws, { t: 'revoked' });
          ws.close(4001, 'Removed on the computer.');
        }
        this.send(this.host(), { t: 'devices', list: await this.deviceList() });
        return;
      }
      case 'devices':
        this.send(this.host(), { t: 'devices', list: await this.deviceList() });
        return;
      case 'server-add': {
        const servers = await this.servers();
        if (Object.keys(servers).length >= 20) return;
        const id = randomId(8);
        const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
        const name = String(msg.name ?? '').slice(0, 100) || 'server';
        servers[id] = { name, tokenHash: await sha256(token), addedAt: Date.now() };
        await this.ctx.storage.put('servers', servers);
        this.send(this.host(), { t: 'server-added', id, name, token, ref: msg.ref });
        await this.tellServers();
        return;
      }
      case 'server-remove': {
        const id = typeof msg.id === 'string' ? msg.id : '';
        const servers = await this.servers();
        delete servers[id];
        await this.ctx.storage.put('servers', servers);
        for (const ws of this.ctx.getWebSockets(`server:${id}`)) ws.close(4001, 'Removed on the computer.');
        await this.tellServers();
        return;
      }
      case 'servers':
        this.send(this.host(), { t: 'servers', list: await this.serverList() });
        return;
      case 'cache':
        if (typeof msg.data !== 'string' || !(device in (await this.devices()))) return;
        await this.ctx.storage.put(`cache:${device}`, { data: msg.data, at: Date.now() });
        return;
      case 'push':
        return this.push(device, msg);
    }
  }

  /** A server answers a phone (only phones paired with this computer), or pushes a notification to one. */
  private async fromServer(serverId: string, msg: Record<string, unknown>): Promise<void> {
    const device = typeof msg.device === 'string' ? msg.device : '';
    if (msg.t === 'to' && typeof msg.data === 'string') {
      for (const ws of device === '*' ? this.ctx.getWebSockets('device') : this.ctx.getWebSockets(`device:${device}`)) this.send(ws, { t: 'msg', data: msg.data, from: serverId });
    } else if (msg.t === 'push') return this.push(device, msg);
  }

  /** Delivers a Web Push the computer encrypted for a phone (RFC 8291): the room only signs it (VAPID) and posts it. */
  private async push(device: string, msg: Record<string, unknown>): Promise<void> {
    const endpoint = typeof msg.endpoint === 'string' ? msg.endpoint : '';
    const body = typeof msg.body === 'string' ? msg.body : '';
    let host: string;
    try {
      host = new URL(endpoint).hostname;
    } catch {
      return;
    }
    if (!endpoint.startsWith('https://') || !PUSH_HOSTS.some((re) => re.test(host)) || !body || !this.env.VAPID_PRIVATE_JWK || !this.env.VAPID_PUBLIC_KEY) return;
    const jwt = await vapidJwt(new URL(endpoint).origin, this.env.VAPID_SUBJECT ?? 'mailto:relay@agentmaxxing.cc', this.env.VAPID_PRIVATE_JWK);
    const r = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(Math.min(Number(msg.ttl) || 3600, 86_400)),
        urgency: msg.urgency === 'high' ? 'high' : 'normal',
        authorization: `vapid t=${jwt}, k=${this.env.VAPID_PUBLIC_KEY}`,
      },
      body: fromB64url(body),
    }).catch(() => null);
    if (!r || r.status >= 400) this.send(this.host(), { t: 'push-failed', device, status: r?.status ?? 0 });
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const tags = this.ctx.getTags(ws);
    if (tags.includes('host')) {
      // Another link may already have replaced it.
      if (!this.ctx.getWebSockets('host').some((w) => w !== ws)) for (const d of this.ctx.getWebSockets('device')) this.send(d, { t: 'host', online: false });
      return;
    }
    if (tags.includes('server')) return void (await this.tellServers(ws));
    const id = tags.find((t) => t.startsWith('device:'))?.slice(7);
    if (id) this.send(this.host(), { t: 'left', device: id });
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }
}

/** A VAPID JWT (RFC 8292) for one push service, signed with the relay's key. */
async function vapidJwt(audience: string, subject: string, privateJwk: string): Promise<string> {
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
  const key = await crypto.subtle.importKey('jwk', JSON.parse(privateJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${b64url(new Uint8Array(sig))}`;
}
