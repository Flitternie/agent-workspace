// Remote access: what a phone sees and may do (remote-bridge), its sealed messages (remote-protocol), and
// notifications encrypted for one phone (web-push).
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { remoteChat, remoteState, remoteStatus, runRemote, type RemoteWorkspace } from '../../src/main/remote-bridge';
import { encryptPush } from '../../src/main/web-push';
import { importKey, newKey, open, pairingUrl, parsePairing, seal } from '../../src/shared/remote-protocol';
import type { TranscriptItem, WorkspaceSnapshot } from '../../src/shared/types';

const item = (id: string, role: TranscriptItem['role'], text: string, extra: Partial<TranscriptItem> = {}): TranscriptItem => ({ id, taskId: 't1', role, text, createdAt: '2026-12-05T10:00:00Z', ...extra });

function fakeWorkspace(): RemoteWorkspace & { calls: string[] } {
  const calls: string[] = [];
  const snap = {
    projects: [
      { projectId: 'p1', name: 'shop', rootPath: '/r' },
      { projectId: 'p2', name: 'old', rootPath: '/o', archived: true },
    ],
    tasks: [
      { taskId: 't1', alias: 'Alice', name: 'Orders', title: 'Orders', projectId: 'p1', provider: 'claude', status: 'running', updatedAt: '2026-12-05T10:00:00Z', summary: '' },
      { taskId: 't2', alias: 'Bob', name: '', title: '', projectId: 'p1', provider: 'codex', status: 'waiting_for_user', updatedAt: '2026-12-05T10:00:00Z', summary: '', unread: true },
      { taskId: 't3', alias: 'Cy', name: '', title: '', projectId: 'p1', provider: 'codex', status: 'idle', updatedAt: '2026-12-05T10:00:00Z', summary: '', setAside: true },
      { taskId: 't4', alias: 'Di', name: '', title: '', projectId: 'p2', provider: 'codex', status: 'idle', updatedAt: '2026-12-05T10:00:00Z', summary: '' },
    ],
    attention: [
      { id: 'a1', taskId: 't2', kind: 'approval', state: 'open', headline: 'Run npm test', details: '', options: [{ id: 'yes', label: 'Allow', kind: 'allow_once' }], createdAt: '2026-12-05T10:00:00Z' },
      { id: 'a2', taskId: 't1', kind: 'question', state: 'open', headline: 'Delegated', details: '', delegatedTo: 't9', createdAt: '2026-12-05T10:00:00Z' },
      { id: 'a3', taskId: 't1', kind: 'question', state: 'resolved', headline: 'Old', details: '', createdAt: '2026-12-05T10:00:00Z' },
    ],
    research: [{ id: 'r1', projectId: 'p1', title: 'Pricing', taskIds: ['t1'] }],
    capabilities: [
      { provider: 'claude', available: true, createSession: true },
      { provider: 'mock', available: true, createSession: true },
      { provider: 'codex', available: false, createSession: true },
    ],
    main: { taskId: 'c1', alias: 'Coordinator' },
  } as unknown as WorkspaceSnapshot;
  return {
    calls,
    snapshot: () => snap,
    transcript: () => [item('u1', 'user', 'Fix orders'), item('tool', 'tool', 'ran npm test'), item('th', 'thinking' as TranscriptItem['role'], 'hmm'), item('n1', 'user', 'From the lead', { via: 'agent' }), item('a1', 'assistant', 'Done: orders fixed.'), item('s1', 'assistant', 'still typing', { streaming: true })],
    researchGet: () => ({ leadTaskId: 't1', nodes: [] }) as never,
    send: async (taskId, text) => (calls.push(`send ${taskId} ${text}`), { ok: true }),
    respondAttention: async (id, decision) => void calls.push(`respond ${id} ${decision}`),
    interrupt: async (taskId) => void calls.push(`stop ${taskId}`),
    markViewed: (taskId) => void calls.push(`viewed ${taskId}`),
    dispatch: async (text, target) => (calls.push(`dispatch ${target.kind} ${text}`), null),
  };
}

describe('what a phone sees', () => {
  it('progress and what waits on the user, without agents set aside, archived projects or delegated requests', () => {
    const ws = fakeWorkspace();
    const s = remoteState(ws, 'mac', '0.24.0', () => 'Done: orders fixed.');
    expect(s.tasks.map((x) => x.alias)).toEqual(['Alice', 'Bob']);
    expect(s.projects.map((p) => p.name)).toEqual(['shop']);
    expect(s.tasks[0]).toMatchObject({ status: 'working', team: { id: 'r1', role: 'lead' }, last: 'Done: orders fixed.' });
    expect(s.tasks[1]).toMatchObject({ status: 'waiting', unread: true });
    expect(s.attention.map((a) => a.id)).toEqual(['a1']);
    expect(s.providers.map((p) => p.id)).toEqual(['claude']);
    expect(s.coordinator).toEqual({ taskId: 'c1', alias: 'Coordinator' });
    expect(remoteStatus('starting')).toBe('working');
  });

  it('a conversation as what was said: no tool calls, thoughts or half-written replies; other agents’ messages as notes', () => {
    expect(remoteChat(fakeWorkspace().transcript('t1')).map((i) => `${i.role}:${i.text}`)).toEqual(['user:Fix orders', 'note:From the lead', 'assistant:Done: orders fixed.']);
  });
});

describe('what a phone may do', () => {
  it('sends, answers, stops, starts new tasks; nothing else, and only for agents it knows', async () => {
    const ws = fakeWorkspace();
    const known = (id: string) => ['t1', 't2'].includes(id);
    await runRemote(ws, { op: 'send', taskId: 't1', text: 'go on' }, known);
    await runRemote(ws, { op: 'respond', attentionId: 'a1', decision: 'yes' }, known);
    await runRemote(ws, { op: 'stop', taskId: 't1' }, known);
    await runRemote(ws, { op: 'newTask', text: 'Add refunds' }, known);
    await runRemote(ws, { op: 'newTask', text: 'Add refunds', projectId: 'p1', provider: 'claude' }, known);
    expect(ws.calls).toEqual(['send t1 go on', 'respond a1 yes', 'stop t1', 'dispatch coordinator Add refunds', 'dispatch create Add refunds']);
    await expect(runRemote(ws, { op: 'send', taskId: 'zz', text: 'x' }, known)).rejects.toThrow('No such agent');
    await expect(runRemote(ws, { op: 'respond', attentionId: 'a3' }, known)).rejects.toThrow('no longer waiting');
    await expect(runRemote(ws, { op: 'newTask', text: 'x', projectId: 'nope', provider: 'claude' }, known)).rejects.toThrow('No such project');
    await expect(runRemote(ws, { op: 'settings' } as never, known)).rejects.toThrow('Not available from a phone');
  });
});

describe('a new agent from a phone', () => {
  it('runs where the phone says: a known project, or a folder (browsed, without hidden ones) that becomes one', async () => {
    const ws = fakeWorkspace();
    const calls = ws.calls;
    ws.listDirs = async (dir, host) => (calls.push(`dirs ${host ?? 'local'} ${dir}`), { dir: '/home/me', names: ['.cache', 'repo', 'notes'] });
    ws.addProject = async (path, _name, host) => (calls.push(`add ${host ?? 'local'} ${path}`), { projectId: 'p9' }) as never;
    ws.createTask = async (input) => (calls.push(`create ${input.projectId} ${input.provider} ${input.isolate} ${input.instruction ?? ''}`.trim()), { taskId: 'tn' }) as never;
    const known = (id: string) => id === 't1';
    expect(await runRemote(ws, { op: 'dirs', machine: 'gpu-01', dir: '~' }, known)).toEqual({ dir: '/home/me', names: ['repo', 'notes'] });
    expect(await runRemote(ws, { op: 'newAgent', projectId: 'p1', provider: 'claude', isolate: true }, known)).toEqual({ taskId: 'tn' });
    await runRemote(ws, { op: 'newAgent', machine: 'local', path: '/r/', provider: 'codex', isolate: false, text: 'look around' }, known);
    await runRemote(ws, { op: 'newAgent', machine: 'gpu-01', path: '/home/me/repo', provider: 'claude', isolate: true }, known);
    expect(calls).toEqual(['dirs gpu-01 ~', 'create p1 claude true', 'create p1 codex false look around', 'add gpu-01 /home/me/repo', 'create p9 claude true']);
    await expect(runRemote(ws, { op: 'newAgent', projectId: 'nope', provider: 'claude', isolate: true }, known)).rejects.toThrow('No such project');
    await expect(runRemote(ws, { op: 'newAgent', machine: 'local', provider: 'claude', isolate: true }, known)).rejects.toThrow('Pick a folder');
  });
});

describe('sealed messages', () => {
  it('open only with the phone’s key, and only in the direction they were sealed for', async () => {
    const raw = newKey();
    const key = await importKey(raw);
    const data = await seal(key, 'to-phone', { hello: 'there' });
    expect(await open(key, 'to-phone', data)).toEqual({ hello: 'there' });
    await expect(open(key, 'to-computer', data)).rejects.toThrow();
    await expect(open(await importKey(newKey()), 'to-phone', data)).rejects.toThrow();
    // The pairing address carries the room, the one-time code and the key in its #fragment.
    const url = pairingUrl('a'.repeat(32), 'secret-secret-secret', raw, 'https://m.example');
    expect(url.startsWith('https://m.example/#p=')).toBe(true);
    expect(parsePairing(new URL(url).hash)).toEqual({ hostId: 'a'.repeat(32), secret: 'secret-secret-secret', key: raw });
  });
});

describe('notifications', () => {
  it('are encrypted for the phone’s keys (RFC 8291) and decrypt there', () => {
    const ua = createECDH('prime256v1');
    const uaPublic = ua.generateKeys();
    const auth = randomBytes(16);
    const body = encryptPush({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: uaPublic.toString('base64url'), auth: auth.toString('base64url') } }, JSON.stringify({ title: 'Bob needs your approval' }));
    // What the phone's browser does with it.
    const salt = body.subarray(0, 16);
    const idlen = body.readUInt8(20);
    const asPublic = body.subarray(21, 21 + idlen);
    const shared = ua.computeSecret(asPublic);
    const ikm = Buffer.from(hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
    const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const ct = body.subarray(21 + idlen);
    const d = createDecipheriv('aes-128-gcm', cek, nonce);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    expect(plain[plain.length - 1]).toBe(2);
    expect(JSON.parse(plain.subarray(0, -1).toString())).toEqual({ title: 'Bob needs your approval' });
    expect(vi).toBeTruthy();
  });
});
