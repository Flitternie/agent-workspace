// Remote access with the computer away: the relay on `wrangler dev --local`, the computer registering a server
// for one of its SSH hosts and leaving, the runtime there (RemoteServer, over a stand-in for the agents on that
// host) linking with its own token, and a phone asking it directly: progress, a conversation, a message, an
// approval, a stop; what needs the computer is refused.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, expect, it } from 'vitest';
import { RemoteServer } from '../../src/runtime/remote-server';
import type { HostResearch } from '../../src/runtime/host';
import { importKey, newKey, open, seal, type RemoteCall, type RemoteReply, type RemoteState } from '../../src/shared/remote-protocol';

const relayDir = resolve(__dirname, '../../..', 'relay');
const wrangler = join(relayDir, 'node_modules', '.bin', 'wrangler');
let relay: ChildProcess | undefined;
let server: RemoteServer | undefined;
afterAll(() => {
  server?.stop();
  relay?.kill();
});

it.skipIf(!existsSync(wrangler) || typeof WebSocket === 'undefined')('a phone reaches the agents on a host through its runtime while the computer is away', async () => {
  const persist = mkdtempSync(join(tmpdir(), 'amw-relay-srv-'));
  const port = 8990 + Math.floor(Math.random() * 9);
  const base = `http://127.0.0.1:${port}`;
  const d1 = (args: string[]) => execFileSync(wrangler, ['d1', 'execute', 'agent-workspace-relay', '--local', '--persist-to', persist, ...args], { cwd: relayDir, stdio: 'pipe' });
  d1(['--file', 'schema.sql']);
  d1(['--command', `INSERT INTO invites (code, note, max_hosts, created_at) VALUES ('SRVR-TEST-CODE', 't', 1, ${Date.now()})`]);
  relay = spawn(wrangler, ['dev', '--local', '--port', String(port), '--persist-to', persist, '--ip', '127.0.0.1'], { cwd: relayDir, stdio: 'pipe' });
  await expect.poll(() => fetch(`${base}/v1/vapid`).then((r) => r.ok).catch(() => false), { timeout: 60_000, interval: 500 }).toBe(true);
  const wsBase = base.replace('http', 'ws');

  // The computer: registers, opens a pairing code, adds a server for its host "gpu-01".
  const reg = await (await fetch(`${base}/v1/register`, { method: 'POST', body: JSON.stringify({ invite: 'SRVR-TEST-CODE', name: 'mac' }) })).json();
  const computer = new WebSocket(`${wsBase}/v1/hosts/${reg.hostId}/ws`, ['amw-host', reg.token]);
  const fromRelay: Array<Record<string, unknown>> = [];
  computer.addEventListener('message', (e) => fromRelay.push(JSON.parse(String(e.data))));
  await new Promise((ok, fail) => (computer.addEventListener('open', ok), computer.addEventListener('error', fail)));
  const secret = randomBytes(18).toString('base64url');
  const phoneKey = newKey();
  computer.send(JSON.stringify({ t: 'pair-open', hash: createHash('sha256').update(secret).digest('hex'), ttl: 60_000 }));
  computer.send(JSON.stringify({ t: 'server-add', name: 'gpu-01', ref: 'gpu-01' }));
  let added: Record<string, unknown> | undefined;
  await expect.poll(() => (added = fromRelay.find((m) => m.t === 'server-added')), { timeout: 10_000 }).toBeTruthy();

  // The phone pairs.
  const pr = await (await fetch(`${base}/v1/hosts/${reg.hostId}/pair`, { method: 'POST', body: JSON.stringify({ secret, name: 'phone' }) })).json();

  // The runtime on gpu-01: its remote.json (as the computer writes it), and the agents there.
  const paths = { base: mkdtempSync(join(tmpdir(), 'amw-rt-')), runs: mkdtempSync(join(tmpdir(), 'amw-runs-')) };
  writeFileSync(join(paths.base, 'remote.json'), JSON.stringify({ relay: base, hostId: reg.hostId, serverId: added!.id, token: added!.token, host: 'gpu-01', version: 'test', phones: { [pr.deviceId]: { key: phoneKey } } }));
  const done: string[] = [];
  const said = ['Loaded the data.', 'Training at epoch 3.'];
  const requests = [{ key: 'claude:r1', headline: 'Bash: rm -rf /tmp/cache', options: [{ id: 'accept', label: 'Allow once', kind: 'allow_once' }, { id: 'decline', label: 'Deny', kind: 'reject_once' }] }];
  const fakeHost = {
    agents: () => [
      { research: { id: 'plain:p1', plain: true, dir: '/w', projectId: 'p1', project: 'trace', agents: [] }, task: { taskId: 't1', alias: 'Ada', title: 'Train', provider: 'claude', projectId: 'p1', updatedAt: new Date().toISOString() }, runId: 'r', protocol: 'claude', sessionId: 's', lead: false },
    ],
    lookAt: () => ({ phase: requests.length ? 'waiting' : 'working', said, requests }),
    tell: (taskId: string, text: string) => (done.push(`tell ${taskId} ${text}`), 'sent'),
    answerRequest: (taskId: string, key: string, option: string) => {
      done.push(`answer ${taskId} ${key} ${option}`);
      requests.splice(0);
    },
    interrupt: (taskId: string) => void done.push(`stop ${taskId}`),
    researchGet: () => null,
    projectsHere: () => [{ id: 'p1', name: 'trace', dir: '/w' }],
    newPlain: (o: { projectId?: string; path?: string; provider: string }) => (done.push(`new ${o.projectId ?? o.path} ${o.provider}`), { taskId: 't-new' }),
  } as unknown as HostResearch;
  server = new RemoteServer(paths, fakeHost, () => false, () => {});
  server.tick();

  // The computer leaves; the phone links and sees the server online.
  computer.close();
  const phone = new WebSocket(`${wsBase}/v1/hosts/${reg.hostId}/ws?device=${pr.deviceId}`, ['amw', pr.token]);
  const got: Array<Record<string, unknown>> = [];
  const key = await importKey(phoneKey);
  const replies: RemoteReply[] = [];
  phone.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    got.push(m);
    if (m.t === 'msg') void open<RemoteReply>(key, 'to-phone', m.data).then((r) => replies.push(r));
  });
  await new Promise((ok, fail) => (phone.addEventListener('open', ok), phone.addEventListener('error', fail)));
  await expect.poll(() => got.some((m) => (m.t === 'host' || m.t === 'servers') && ((m.servers ?? m.list) as Array<{ online: boolean }> | undefined)?.some((x) => x.online)), { timeout: 15_000 }).toBe(true);
  let next = 1;
  const ask = async (req: RemoteCall['req']) => {
    const id = next++;
    phone.send(JSON.stringify({ t: 'msg', data: await seal(key, 'to-computer', { id, req } satisfies RemoteCall), to: added!.id }));
    let r: RemoteReply | undefined;
    await expect.poll(() => (r = replies.find((x) => 're' in x && x.re === id)), { timeout: 10_000 }).toBeTruthy();
    if (!r || !('re' in r) || !r.ok) throw new Error(r && 're' in r && !r.ok ? r.error : 'no reply');
    return r.result;
  };

  // Progress and what waits, from the host itself.
  const state = (await ask({ op: 'state' })) as RemoteState;
  expect(state.tasks).toEqual([expect.objectContaining({ id: 't1', alias: 'Ada', status: 'waiting', last: 'Training at epoch 3.' })]);
  expect(state.attention.map((a) => a.id)).toEqual(['srv:t1:claude:r1']);
  // A conversation, a message, an approval, a stop.
  expect(((await ask({ op: 'chat', taskId: 't1' })) as Array<{ text: string }>).map((i) => i.text)).toEqual(['Loaded the data.', 'Training at epoch 3.']);
  await ask({ op: 'send', taskId: 't1', text: 'Save a checkpoint.' });
  expect(((await ask({ op: 'chat', taskId: 't1' })) as Array<{ role: string; text: string }>).at(-1)).toMatchObject({ role: 'user', text: 'Save a checkpoint.' });
  await ask({ op: 'respond', attentionId: 'srv:t1:claude:r1', decision: 'accept' });
  await ask({ op: 'stop', taskId: 't1' });
  expect(done).toEqual(['tell t1 Save a checkpoint.', 'answer t1 claude:r1 accept', 'stop t1']);
  // What needs the computer waits for it; an agent elsewhere is not this server's.
  await expect(ask({ op: 'newTask', text: 'x' })).rejects.toThrow('computer is back');
  // A new agent here: the machine and its CLIs, a folder, then the agent.
  expect(state.machines?.[0]).toMatchObject({ id: 'gpu-01', online: true });
  const clis = state.machines![0].clis;
  expect((await ask({ op: 'dirs', machine: 'gpu-01', dir: relayDir })) as { names: string[] }).toMatchObject({ dir: relayDir, names: expect.arrayContaining(['src']) });
  if (clis.length) {
    expect(await ask({ op: 'newAgent', projectId: 'p1', provider: clis[0].id, isolate: false })).toEqual({ taskId: 't-new' });
    expect(done.at(-1)).toBe(`new p1 ${clis[0].id}`);
  }
  await expect(ask({ op: 'newAgent', projectId: 'p1', provider: 'not-a-cli', isolate: false })).rejects.toThrow('not installed');
  await expect(ask({ op: 'send', taskId: 'nope', text: 'x' })).rejects.toThrow('not on this machine');
  phone.close();
}, 120_000);
