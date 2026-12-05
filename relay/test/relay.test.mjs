// The relay end to end on `wrangler dev --local` (its own database): a computer registers with an invite,
// a phone pairs from the code it opened, messages go both ways untouched, the phone sees the computer
// go offline and its cached state, and a removed phone is shut out.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

const dir = fileURLToPath(new URL('..', import.meta.url));
const wrangler = join(dir, 'node_modules', '.bin', 'wrangler');
const persist = mkdtempSync(join(tmpdir(), 'amw-relay-'));
const port = 8700 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${port}`;
let dev;

const d1 = (args) => execFileSync(wrangler, ['d1', 'execute', 'agent-workspace-relay', '--local', '--persist-to', persist, ...args], { cwd: dir, stdio: 'pipe' });
const sha = (s) => createHash('sha256').update(s).digest('hex');

before(async () => {
  d1(['--file', 'schema.sql']);
  d1(['--command', `INSERT INTO invites (code, note, max_hosts, created_at) VALUES ('TEST-CODE-0001', 't', 1, ${Date.now()})`]);
  dev = spawn(wrangler, ['dev', '--local', '--port', String(port), '--persist-to', persist, '--ip', '127.0.0.1'], { cwd: dir, stdio: 'pipe' });
  for (let i = 0; i < 120; i++) {
    const up = await fetch(`${base}/v1/vapid`).then((r) => r.ok).catch(() => false);
    if (up) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start');
});
after(() => dev?.kill());

/** A WebSocket and the messages it has received, to wait on. */
function link(url, protocols) {
  const ws = new WebSocket(url, protocols);
  const got = [];
  ws.addEventListener('message', (e) => got.push(JSON.parse(e.data)));
  const opened = new Promise((ok, fail) => {
    ws.addEventListener('open', ok);
    ws.addEventListener('error', fail);
  });
  const waitFor = async (pred, what = 'a message') => {
    for (let i = 0; i < 100; i++) {
      const m = got.find(pred);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timed out waiting for ${what}: ${JSON.stringify(got)}`);
  };
  return { ws, got, opened, waitFor };
}

test('register, pair, relay both ways, offline cache, revoke', async () => {
  // A wrong invite is refused; the right one registers once (this one allows a single computer).
  assert.equal((await fetch(`${base}/v1/register`, { method: 'POST', body: JSON.stringify({ invite: 'NOPE-NOPE-NOPE' }) })).status, 403);
  const reg = await (await fetch(`${base}/v1/register`, { method: 'POST', body: JSON.stringify({ invite: 'TEST-CODE-0001', name: 'mac' }) })).json();
  assert.match(reg.hostId, /^[a-f0-9]{32}$/);
  assert.equal((await fetch(`${base}/v1/register`, { method: 'POST', body: JSON.stringify({ invite: 'TEST-CODE-0001' }) })).status, 403);

  // The computer links (a wrong token is refused) and opens a pairing code.
  const wsBase = base.replace('http', 'ws');
  const bad = link(`${wsBase}/v1/hosts/${reg.hostId}/ws`, ['amw-host', 'x'.repeat(43)]);
  await assert.rejects(bad.opened);
  const host = link(`${wsBase}/v1/hosts/${reg.hostId}/ws`, ['amw-host', reg.token]);
  await host.opened;
  await host.waitFor((m) => m.t === 'devices', 'the device list');
  const secret = randomBytes(18).toString('base64url');
  host.ws.send(JSON.stringify({ t: 'pair-open', hash: sha(secret), ttl: 60_000 }));
  await new Promise((r) => setTimeout(r, 200));

  // The phone pairs (once: the code is then spent) and links.
  const pair = await (await fetch(`${base}/v1/hosts/${reg.hostId}/pair`, { method: 'POST', body: JSON.stringify({ secret, name: 'iPhone' }) })).json();
  assert.match(pair.deviceId, /^[a-f0-9]{16}$/);
  assert.equal((await fetch(`${base}/v1/hosts/${reg.hostId}/pair`, { method: 'POST', body: JSON.stringify({ secret }) })).status, 403);
  await host.waitFor((m) => m.t === 'paired' && m.device === pair.deviceId, 'paired');
  const phone = link(`${wsBase}/v1/hosts/${reg.hostId}/ws?device=${pair.deviceId}`, ['amw', pair.token]);
  await phone.opened;
  await phone.waitFor((m) => m.t === 'host' && m.online === true, 'host online');
  await host.waitFor((m) => m.t === 'joined' && m.device === pair.deviceId, 'joined');

  // Opaque messages both ways, as they were sent.
  phone.ws.send(JSON.stringify({ t: 'msg', data: 'ciphertext-from-phone' }));
  assert.equal((await host.waitFor((m) => m.t === 'from')).data, 'ciphertext-from-phone');
  host.ws.send(JSON.stringify({ t: 'to', device: pair.deviceId, data: 'ciphertext-from-mac' }));
  assert.equal((await phone.waitFor((m) => m.t === 'msg')).data, 'ciphertext-from-mac');

  // A server of the computer's (its runtime on an SSH host): added by the computer, linked with its own token.
  host.ws.send(JSON.stringify({ t: 'server-add', name: 'gpu-01' }));
  const added = await host.waitFor((m) => m.t === 'server-added', 'server-added');
  const badServer = link(`${wsBase}/v1/hosts/${reg.hostId}/ws?server=${added.id}`, ['amw-server', 'y'.repeat(43)]);
  await assert.rejects(badServer.opened);
  const srv = link(`${wsBase}/v1/hosts/${reg.hostId}/ws?server=${added.id}`, ['amw-server', added.token]);
  await srv.opened;
  await phone.waitFor((m) => m.t === 'servers' && m.list.some((x) => x.id === added.id && x.online), 'server online');
  // The phone talks to the server directly, and hears back from it.
  phone.ws.send(JSON.stringify({ t: 'msg', data: 'to-the-server', to: added.id }));
  assert.equal((await srv.waitFor((m) => m.t === 'from')).data, 'to-the-server');
  srv.ws.send(JSON.stringify({ t: 'to', device: pair.deviceId, data: 'from-the-server' }));
  const fromServer = await phone.waitFor((m) => m.t === 'msg' && m.from === added.id, 'a message from the server');
  assert.equal(fromServer.data, 'from-the-server');

  // The computer leaves a state for the phone and goes offline: the phone is told, and sees it on its next visit.
  host.ws.send(JSON.stringify({ t: 'cache', device: pair.deviceId, data: 'cached-state' }));
  await new Promise((r) => setTimeout(r, 200));
  host.ws.close();
  const offline = await phone.waitFor((m) => m.t === 'host' && m.online === false, 'host offline');
  assert.ok(offline);
  // While the computer is away the server still answers.
  phone.ws.send(JSON.stringify({ t: 'msg', data: 'still-there?', to: added.id }));
  await srv.waitFor((m) => m.t === 'from' && m.data === 'still-there?', 'the server, with the computer away');
  srv.ws.close();
  phone.ws.close();
  const again = link(`${wsBase}/v1/hosts/${reg.hostId}/ws?device=${pair.deviceId}`, ['amw', pair.token]);
  await again.opened;
  assert.equal((await again.waitFor((m) => m.t === 'cache', 'the cache')).data, 'cached-state');

  // Removed on the computer: the phone is told and cannot link again.
  const host2 = link(`${wsBase}/v1/hosts/${reg.hostId}/ws`, ['amw-host', reg.token]);
  await host2.opened;
  host2.ws.send(JSON.stringify({ t: 'revoke', device: pair.deviceId }));
  await again.waitFor((m) => m.t === 'revoked', 'revoked');
  const shut = link(`${wsBase}/v1/hosts/${reg.hostId}/ws?device=${pair.deviceId}`, ['amw', pair.token]);
  await assert.rejects(shut.opened);
  host2.ws.close();

  // An invite withdrawn signs its computer out.
  d1(['--command', `UPDATE invites SET revoked = 1 WHERE code = 'TEST-CODE-0001'`]);
  const out = link(`${wsBase}/v1/hosts/${reg.hostId}/ws`, ['amw-host', reg.token]);
  await assert.rejects(out.opened);
});
