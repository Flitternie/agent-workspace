// The relay's front door. A computer registers once with an invite code and gets a token; each computer has
// a room (HostRoom) that its phones pair with and that forwards their messages. Everything the computer and
// its phones say to each other is end-to-end encrypted: the relay sees rooms, devices and sizes, never content.
//
//   POST /v1/register             {invite, name}            → {hostId, token}         (a computer, once)
//   GET  /v1/hosts/:id/ws          Upgrade, "amw-host", token  → the computer's link
//   POST /v1/hosts/:id/pair        {secret, name}            → {deviceId, token}       (a phone, once, from the QR)
//   GET  /v1/hosts/:id/ws?device=  Upgrade, "amw", token       → a phone's link
//   GET  /v1/hosts/:id/ws?server=  Upgrade, "amw-server", token → the runtime on one of the computer's SSH hosts
//   GET  /v1/vapid                                            → {publicKey}             (for push subscriptions)
import { HostRoom } from './room';
import { b64url, randomId, sha256 } from './util';

export { HostRoom };

export interface Env {
  DB: D1Database;
  /** The phone page's files (served on its own host name). */
  ASSETS?: Fetcher;
  ROOMS: DurableObjectNamespace;
  /** Web Push (VAPID) key pair, as JWK JSON (secrets). */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_JWK?: string;
  VAPID_SUBJECT?: string;
  /** Where the phone page is, for CORS. */
  PHONE_ORIGIN?: string;
}

const json = (body: unknown, status = 200, origin = '*') =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': origin, 'cache-control': 'no-store' } });

/** The token a link carries: as a WebSocket subprotocol ("amw", token) since browsers cannot set headers there. */
function linkToken(req: Request): { protocol?: string; token?: string } {
  const offered = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((s) => s.trim());
  const protocol = offered.find((p) => p === 'amw' || p === 'amw-host' || p === 'amw-server');
  return { protocol, token: offered.find((p) => p !== protocol && p.length >= 20) };
}

/** A registered computer whose invite still holds. */
async function liveHost(env: Env, hostId: string): Promise<{ token_hash: string } | null> {
  return env.DB.prepare(
    `SELECT h.token_hash FROM hosts h JOIN invites i ON i.code = h.invite
     WHERE h.id = ?1 AND h.revoked = 0 AND i.revoked = 0 AND (i.expires_at IS NULL OR i.expires_at > ?2)`,
  )
    .bind(hostId, Date.now())
    .first<{ token_hash: string }>();
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    // The phone page has a host name of its own: its files, nothing of the relay.
    if (env.ASSETS && url.hostname.startsWith('m.')) return env.ASSETS.fetch(req);
    const origin = env.PHONE_ORIGIN ?? '*';
    if (req.method === 'OPTIONS')
      return new Response(null, { headers: { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });

    if (url.pathname === '/v1/vapid' && req.method === 'GET') return json({ publicKey: env.VAPID_PUBLIC_KEY ?? null }, 200, origin);

    if (url.pathname === '/v1/register' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { invite?: string; name?: string };
      const invite = String(body.invite ?? '').trim();
      if (!/^[A-Za-z0-9-]{6,64}$/.test(invite)) return json({ error: 'That invite code is not valid.' }, 403);
      const row = await env.DB.prepare(`SELECT max_hosts, expires_at, revoked FROM invites WHERE code = ?1`).bind(invite).first<{ max_hosts: number; expires_at: number | null; revoked: number }>();
      if (!row || row.revoked || (row.expires_at && row.expires_at < Date.now())) return json({ error: 'That invite code is not valid.' }, 403);
      const used = await env.DB.prepare(`SELECT COUNT(*) AS n FROM hosts WHERE invite = ?1 AND revoked = 0`).bind(invite).first<{ n: number }>();
      if ((used?.n ?? 0) >= row.max_hosts) return json({ error: 'This invite code is already used on as many computers as it allows.' }, 403);
      const hostId = randomId(16);
      const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
      await env.DB.prepare(`INSERT INTO hosts (id, invite, name, token_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`)
        .bind(hostId, invite, String(body.name ?? '').slice(0, 100), await sha256(token), Date.now())
        .run();
      return json({ hostId, token });
    }

    const m = url.pathname.match(/^\/v1\/hosts\/([a-f0-9]{32})\/(ws|pair)$/);
    if (!m) return json({ error: 'Not found.' }, 404, origin);
    const [, hostId, what] = m;
    const host = await liveHost(env, hostId);
    if (!host) return json({ error: 'This computer is not registered, or its invite was withdrawn.' }, 403, origin);
    const room = env.ROOMS.get(env.ROOMS.idFromName(hostId));

    if (what === 'pair') {
      if (req.method !== 'POST') return json({ error: 'Not found.' }, 404, origin);
      const r = await room.fetch('https://room/pair', { method: 'POST', body: await req.text() });
      return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': origin, 'cache-control': 'no-store' } });
    }

    if (req.headers.get('upgrade') !== 'websocket') return json({ error: 'Expected a WebSocket.' }, 426, origin);
    const { protocol, token } = linkToken(req);
    if (!protocol || !token) return json({ error: 'Not signed in.' }, 401, origin);
    const headers = new Headers(req.headers);
    if (protocol === 'amw-host') {
      if ((await sha256(token)) !== host.token_hash) return json({ error: 'Not signed in.' }, 401);
      headers.set('x-amw-role', 'host');
    } else if (protocol === 'amw-server') {
      // The computer's runtime on one of its SSH hosts (answers for the agents there while the computer is away).
      const sid = url.searchParams.get('server') ?? '';
      if (!/^[a-f0-9]{16}$/.test(sid)) return json({ error: 'Not signed in.' }, 401);
      headers.set('x-amw-role', 'server');
      headers.set('x-amw-server', sid);
      headers.set('x-amw-token-hash', await sha256(token));
    } else {
      const device = url.searchParams.get('device') ?? '';
      if (!/^[a-f0-9]{16}$/.test(device)) return json({ error: 'Not signed in.' }, 401, origin);
      headers.set('x-amw-role', 'device');
      headers.set('x-amw-device', device);
      headers.set('x-amw-token-hash', await sha256(token));
    }
    headers.set('x-amw-protocol', protocol);
    return room.fetch(new Request('https://room/ws', { headers }));
  },
} satisfies ExportedHandler<Env>;
