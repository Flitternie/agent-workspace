// Remote access (beta): this computer's link to the relay, and the phones paired with it. The computer
// registers once with an invite code; each phone pairs from a QR code that carries its own key. Everything
// said to a phone is sealed with that key (shared/remote-protocol), so the relay only forwards ciphertext.
// What a phone may see and do is in remote-bridge.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { remoteChat, remoteState, runRemote, type RemoteWorkspace } from './remote-bridge';
import { encryptPush, type PushSubscriptionKeys } from './web-push';
import { finishNotice, type PhoneNotice } from './phone-notice';
import { importKey, newKey, open, pairingUrl, PHONE_URL, RELAY_URL, REMOTE_PROTOCOL, seal, type RemoteCall, type RemoteReply } from '../shared/remote-protocol';
import type { AttentionItem, Task, TranscriptItem, WorkspaceSnapshot } from '../shared/types';

interface PairedPhone {
  name: string;
  key: string;
  pairedAt: number;
  push?: PushSubscriptionKeys;
}

interface Saved {
  relay: string;
  hostId?: string;
  token?: string;
  enabled: boolean;
  phones: Record<string, PairedPhone>;
  /** Pairing codes shown and not yet used: by the code's hash, the key that goes with it. */
  pending: Record<string, { key: string; until: number }>;
  /** Each SSH host's runtime as a server of this computer's room (it answers phones while the computer is away). */
  servers?: Record<string, { id: string; token: string }>;
}

export interface RemoteStatus {
  registered: boolean;
  enabled: boolean;
  connected: boolean;
  /** Why it is not connected, when it tried and failed. */
  problem?: string;
  phones: Array<{ id: string; name: string; pairedAt: number; online: boolean; push: boolean }>;
}

export interface RemoteAccessOptions {
  file: string;
  workspace: RemoteWorkspace & {
    onChange(cb: () => void): () => void;
    onTranscript(cb: (taskId: string, item: TranscriptItem | null) => void): () => void;
    /** SSH hosts with agents, their runtimes looking after all of them, and remote access's settings there. */
    remoteAgentHosts?(): string[];
    setRemoteHosts?(on: boolean): Promise<void>;
    writeRemoteConfig?(host: string, config: unknown | null): Promise<void>;
    /** Agents draft their own phone notifications (notify_phone) while a paired phone has them on. */
    setPhoneNotices?(on: boolean): void;
    phoneNotice?(taskId: string): PhoneNotice | undefined;
  };
  host: string;
  version: string;
  relay?: string;
  phoneUrl?: string;
  /** Keeps the saved tokens and keys unreadable to other apps (Electron safeStorage), when available. */
  protect?: { encrypt(text: string): Buffer; decrypt(data: Buffer): string };
  onStatus?: () => void;
  log?: (...args: unknown[]) => void;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class RemoteAccess {
  private saved: Saved;
  private ws: WebSocket | null = null;
  private connected = false;
  private problem?: string;
  private online = new Set<string>();
  private keys = new Map<string, CryptoKey>();
  /** The conversation each phone has open (sent again as it changes). */
  private watching = new Map<string, string>();
  private retry = 0;
  private timer?: NodeJS.Timeout;
  private stateTimer?: NodeJS.Timeout;
  private cacheTimer?: NodeJS.Timeout;
  private chatTimers = new Map<string, NodeJS.Timeout>();
  /** Latest reply per agent, by its last update (so a state does not read every conversation each time). */
  private lastReply = new Map<string, { at: string; text?: string }>();
  /** What has been pushed already: open requests, and agents seen working (to tell when they finish). */
  private pushed = new Set<string>();
  private wasWorking = new Set<string>();
  /** When each working agent's turn was first seen (a draft from an earlier turn is not used). */
  private workingSince = new Map<string, number>();
  private unsubscribe: Array<() => void> = [];
  private stopped = false;
  private serverWaits = new Map<string, (s: { id: string; token: string }) => void>();
  private serversTimer?: NodeJS.Timeout;
  private hostsSeen = '';

  constructor(private opts: RemoteAccessOptions) {
    this.saved = this.load();
    this.unsubscribe.push(
      opts.workspace.onChange(() => this.changed()),
      opts.workspace.onTranscript((taskId) => this.chatChanged(taskId)),
    );
    this.seedNotified(opts.workspace.snapshot());
    this.syncPhoneNotices();
    if (this.saved.enabled && this.saved.hostId) this.connect();
  }

  // ---------------------------------------------------------------- saved state

  private load(): Saved {
    const blank: Saved = { relay: this.opts.relay ?? RELAY_URL, enabled: false, phones: {}, pending: {} };
    if (!existsSync(this.opts.file)) return blank;
    try {
      const raw = readFileSync(this.opts.file);
      const text = this.opts.protect && raw[0] !== 0x7b ? this.opts.protect.decrypt(raw) : raw.toString('utf8');
      return { ...blank, ...(JSON.parse(text) as Saved), ...(this.opts.relay ? { relay: this.opts.relay } : {}) };
    } catch (e) {
      this.opts.log?.('remote access: could not read its file', e);
      return blank;
    }
  }

  /** Agents get notify_phone only while some paired phone has notifications on (from their next start). */
  private syncPhoneNotices(): void {
    this.opts.workspace.setPhoneNotices?.(this.saved.enabled && Object.values(this.saved.phones).some((p) => !!p.push));
  }

  private save(): void {
    this.syncPhoneNotices();
    const text = JSON.stringify(this.saved);
    writeFileSync(this.opts.file, this.opts.protect ? this.opts.protect.encrypt(text) : text, { mode: 0o600 });
    try {
      chmodSync(this.opts.file, 0o600);
    } catch {
      /* not on this system */
    }
    this.opts.onStatus?.();
  }

  status(): RemoteStatus {
    return {
      registered: !!this.saved.hostId,
      enabled: this.saved.enabled,
      connected: this.connected,
      ...(this.problem && !this.connected ? { problem: this.problem } : {}),
      phones: Object.entries(this.saved.phones).map(([id, p]) => ({ id, name: p.name, pairedAt: p.pairedAt, online: this.online.has(id), push: !!p.push })),
    };
  }

  // ---------------------------------------------------------------- what the settings page does

  /** Registers this computer with an invite code, and turns remote access on. */
  async register(invite: string): Promise<void> {
    const r = await fetch(`${this.saved.relay}/v1/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite: invite.trim(), name: this.opts.host }) });
    const body = (await r.json().catch(() => ({}))) as { hostId?: string; token?: string; error?: string };
    if (!r.ok || !body.hostId || !body.token) throw new Error(body.error ?? `The relay answered ${r.status}.`);
    this.saved = { ...this.saved, hostId: body.hostId, token: body.token, enabled: true, phones: {}, pending: {} };
    this.save();
    this.connect();
  }

  setEnabled(on: boolean): void {
    if (!this.saved.hostId) throw new Error('Enter an invite code first.');
    this.saved.enabled = on;
    this.save();
    if (on) this.connect();
    else {
      this.disconnect();
      // Off: the hosts' runtimes stop answering phones too.
      for (const host of Object.keys(this.saved.servers ?? {})) void this.opts.workspace.writeRemoteConfig?.(host, null).catch(() => {});
      void this.opts.workspace.setRemoteHosts?.(false);
    }
  }

  /** A one-time code for a new phone (valid ten minutes), as the address its QR code opens. */
  pair(): { url: string; expiresAt: number } {
    if (!this.saved.hostId || !this.connected || !this.ws) throw new Error('Remote access is not connected.');
    const secret = randomBytes(18).toString('base64url');
    const key = newKey();
    const until = Date.now() + 10 * 60_000;
    const hash = sha256(secret);
    for (const [h, p] of Object.entries(this.saved.pending)) if (p.until < Date.now()) delete this.saved.pending[h];
    this.saved.pending[hash] = { key, until };
    this.save();
    this.ws.send(JSON.stringify({ t: 'pair-open', hash, ttl: until - Date.now() }));
    return { url: pairingUrl(this.saved.hostId, secret, key, this.opts.phoneUrl ?? PHONE_URL), expiresAt: until };
  }

  revoke(phoneId: string): void {
    delete this.saved.phones[phoneId];
    this.keys.delete(phoneId);
    this.watching.delete(phoneId);
    this.online.delete(phoneId);
    this.save();
    this.ws?.send(JSON.stringify({ t: 'revoke', device: phoneId }));
    this.syncServers();
  }

  /** Leaves remote access: this computer's registration and its phones are forgotten here. */
  forget(): void {
    for (const id of Object.keys(this.saved.phones)) this.ws?.send(JSON.stringify({ t: 'revoke', device: id }));
    for (const [host, srv] of Object.entries(this.saved.servers ?? {})) {
      this.ws?.send(JSON.stringify({ t: 'server-remove', id: srv.id }));
      void this.opts.workspace.writeRemoteConfig?.(host, null).catch(() => {});
    }
    void this.opts.workspace.setRemoteHosts?.(false);
    this.disconnect();
    this.saved = { relay: this.saved.relay, enabled: false, phones: {}, pending: {} };
    this.keys.clear();
    this.save();
  }

  /** The latest state and conversations left for phones (the app is quitting: they show it while it is away). */
  async flush(): Promise<void> {
    clearTimeout(this.cacheTimer);
    await this.cache().catch(() => {});
  }

  stop(): void {
    this.stopped = true;
    for (const u of this.unsubscribe) u();
    this.disconnect();
  }

  // ---------------------------------------------------------------- the link

  private connect(): void {
    if (this.stopped || this.ws || !this.saved.hostId || !this.saved.token) return;
    clearTimeout(this.timer);
    const url = `${this.saved.relay.replace(/^http/, 'ws')}/v1/hosts/${this.saved.hostId}/ws`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, ['amw-host', this.saved.token]);
    } catch (e) {
      this.problem = (e as Error).message;
      return this.again();
    }
    this.ws = ws;
    ws.addEventListener('open', () => {
      this.connected = true;
      this.retry = 0;
      this.problem = undefined;
      this.opts.onStatus?.();
      this.syncServers();
      // Something to show phones while this computer is away, from the start.
      clearTimeout(this.cacheTimer);
      this.cacheTimer = setTimeout(() => void this.cache(), 3000);
    });
    ws.addEventListener('message', (e) => void this.fromRelay(String(e.data)).catch((err) => this.opts.log?.('remote access: message', err)));
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this.connected) this.problem ??= 'Could not reach the relay (or this computer’s invite was withdrawn).';
      this.connected = false;
      this.online.clear();
      this.opts.onStatus?.();
      if (this.saved.enabled) this.again();
    });
    ws.addEventListener('error', () => {
      /* followed by close */
    });
  }

  private again(): void {
    if (this.stopped || !this.saved.enabled) return;
    const ms = Math.min(60_000, 1000 * 2 ** Math.min(this.retry++, 6));
    this.timer = setTimeout(() => this.connect(), ms);
  }

  private disconnect(): void {
    clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    this.online.clear();
    ws?.close();
    this.opts.onStatus?.();
  }

  private async keyOf(phoneId: string): Promise<CryptoKey | undefined> {
    const known = this.keys.get(phoneId);
    if (known) return known;
    const p = this.saved.phones[phoneId];
    if (!p) return undefined;
    const key = await importKey(p.key);
    this.keys.set(phoneId, key);
    return key;
  }

  private async sendTo(phoneId: string, msg: RemoteReply): Promise<void> {
    const key = await this.keyOf(phoneId);
    if (!key || !this.ws) return;
    this.ws.send(JSON.stringify({ t: 'to', device: phoneId, data: await seal(key, 'to-phone', msg) }));
  }

  private async fromRelay(raw: string): Promise<void> {
    const m = JSON.parse(raw) as Record<string, unknown>;
    const device = typeof m.device === 'string' ? m.device : '';
    switch (m.t) {
      case 'devices':
        this.online = new Set(((m.list as Array<{ id: string; online: boolean }>) ?? []).filter((d) => d.online && this.saved.phones[d.id]).map((d) => d.id));
        // Phones the relay no longer has (removed elsewhere) are forgotten here too.
        for (const id of Object.keys(this.saved.phones)) if (!((m.list as Array<{ id: string }>) ?? []).some((d) => d.id === id)) delete this.saved.phones[id];
        this.save();
        return;
      case 'paired': {
        const pending = this.saved.pending[String(m.pairing)];
        if (!pending) return;
        delete this.saved.pending[String(m.pairing)];
        this.saved.phones[device] = { name: String(m.name ?? 'Phone').slice(0, 80), key: pending.key, pairedAt: Date.now() };
        this.save();
        this.syncServers();
        return;
      }
      case 'joined':
        if (!this.saved.phones[device]) return;
        this.online.add(device);
        this.opts.onStatus?.();
        return void this.sendTo(device, { ev: 'state', state: this.state() });
      case 'left':
        this.online.delete(device);
        this.watching.delete(device);
        this.opts.onStatus?.();
        return;
      case 'server-added': {
        const wait = this.serverWaits.get(String(m.ref));
        this.serverWaits.delete(String(m.ref));
        wait?.({ id: String(m.id), token: String(m.token) });
        return;
      }
      case 'push-failed':
        // Gone or expired at the push service: forget it (the phone subscribes again when opened).
        if ([404, 410].includes(Number(m.status)) && this.saved.phones[device]) {
          delete this.saved.phones[device].push;
          this.save();
        }
        return;
      case 'from': {
        const key = await this.keyOf(device);
        if (!key || typeof m.data !== 'string') return;
        let call: RemoteCall;
        try {
          call = await open<RemoteCall>(key, 'to-computer', m.data);
        } catch {
          return; // not sealed with this phone's key
        }
        const reply = await this.answer(device, call).then(
          (result): RemoteReply => ({ re: call.id, ok: true, ...(result === undefined ? {} : { result }) }),
          (e): RemoteReply => ({ re: call.id, ok: false, error: (e as Error).message || String(e) }),
        );
        return this.sendTo(device, reply);
      }
    }
  }

  private known = (taskId: string) => this.opts.workspace.snapshot().tasks.some((t) => t.taskId === taskId) || this.opts.workspace.snapshot().main?.taskId === taskId;

  private async answer(device: string, call: RemoteCall): Promise<unknown> {
    const req = call.req;
    if (req.op === 'hello') return { protocol: REMOTE_PROTOCOL, host: this.opts.host, version: this.opts.version };
    if (req.op === 'state') return this.state();
    if (req.op === 'push') {
      const sub = req.subscription;
      if (sub && (typeof sub.endpoint !== 'string' || !sub.keys?.p256dh || !sub.keys?.auth)) throw new Error('Not a push subscription.');
      if (sub) this.saved.phones[device].push = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
      else delete this.saved.phones[device].push;
      this.save();
      this.syncServers();
      return null;
    }
    if (req.op === 'chat') this.watching.set(device, req.taskId);
    return runRemote(this.opts.workspace, req, this.known);
  }

  // ---------------------------------------------------------------- the hosts' runtimes

  /**
   * Every SSH host with agents gets its runtime set up as a server of this computer's room (registered once),
   * with the phones' keys: while this computer is away, phones reach the agents there through it. Debounced.
   */
  private syncServers(): void {
    const ws = this.opts.workspace;
    if (!ws.remoteAgentHosts || !ws.writeRemoteConfig || !ws.setRemoteHosts) return;
    clearTimeout(this.serversTimer);
    this.serversTimer = setTimeout(() => void this.doSyncServers().catch((e) => this.opts.log?.('remote access: servers', e)), 1500);
  }

  private async doSyncServers(): Promise<void> {
    const ws = this.opts.workspace;
    if (!this.connected || !this.ws || !this.saved.enabled || !this.saved.hostId) return;
    const hosts = ws.remoteAgentHosts!();
    this.hostsSeen = [...hosts].sort().join(',');
    await ws.setRemoteHosts!(true);
    const servers = (this.saved.servers ??= {});
    for (const host of hosts) {
      if (!servers[host]) {
        const added = await new Promise<{ id: string; token: string } | null>((resolve) => {
          this.serverWaits.set(host, resolve);
          this.ws?.send(JSON.stringify({ t: 'server-add', name: host, ref: host }));
          setTimeout(() => this.serverWaits.delete(host) && resolve(null), 15_000);
        });
        if (!added) continue;
        servers[host] = added;
        this.save();
      }
      const phones = Object.fromEntries(Object.entries(this.saved.phones).map(([id, p]) => [id, { key: p.key, ...(p.push ? { push: p.push } : {}) }]));
      await ws
        .writeRemoteConfig!(host, { relay: this.saved.relay, hostId: this.saved.hostId, serverId: servers[host].id, token: servers[host].token, host, version: this.opts.version, phones })
        .catch((e) => this.opts.log?.('remote access: could not set up', host, e));
    }
  }

  // ---------------------------------------------------------------- what phones are told

  private state() {
    const state = remoteState(this.opts.workspace, this.opts.host, this.opts.version, (taskId) => this.latestReply(taskId));
    // An agent on a host: the server a phone asks about it while this computer is away.
    for (const t of state.tasks) if (t.host && this.saved.servers?.[t.host]) t.server = this.saved.servers[t.host].id;
    return state;
  }

  private latestReply(taskId: string): string | undefined {
    const t = this.opts.workspace.snapshot().tasks.find((x) => x.taskId === taskId);
    const at = t?.updatedAt ?? '';
    const hit = this.lastReply.get(taskId);
    if (hit && hit.at === at) return hit.text;
    const items = this.opts.workspace.transcript(taskId);
    let text: string | undefined;
    for (let i = items.length - 1; i >= 0; i--)
      if (items[i].role === 'assistant' && items[i].text?.trim() && !items[i].streaming) {
        text = items[i].text;
        break;
      }
    this.lastReply.set(taskId, { at, text });
    return text;
  }

  private changed(): void {
    if (!this.saved.hostId) return;
    const hosts = (this.opts.workspace.remoteAgentHosts?.() ?? []).sort().join(',');
    if (hosts !== this.hostsSeen) this.syncServers();
    this.notify(this.opts.workspace.snapshot());
    if (!this.connected) return;
    clearTimeout(this.stateTimer);
    this.stateTimer = setTimeout(() => {
      if (!this.online.size) return;
      const state = this.state();
      for (const id of this.online) void this.sendTo(id, { ev: 'state', state });
    }, 800);
    // What a phone sees while this computer is offline: kept up to date, less often.
    clearTimeout(this.cacheTimer);
    this.cacheTimer = setTimeout(() => void this.cache(), 10_000);
  }

  private async cache(): Promise<void> {
    if (!this.ws || !this.connected) return;
    const state = this.state();
    // The conversations a phone may want while this computer is away: the most recently active ones, their latest.
    const recent = [...state.tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20);
    if (state.coordinator) recent.push({ id: state.coordinator.taskId } as (typeof recent)[number]);
    const chats = Object.fromEntries(recent.map((t) => [t.id, remoteChat(this.opts.workspace.transcript(t.id), 30).map((i) => (i.text.length > 3000 ? { ...i, text: `${i.text.slice(0, 2999)}…` } : i))]));
    for (const id of Object.keys(this.saved.phones)) {
      const key = await this.keyOf(id);
      if (key) this.ws?.send(JSON.stringify({ t: 'cache', device: id, data: await seal(key, 'to-phone', { ev: 'snapshot', state, chats } satisfies RemoteReply) }));
    }
  }

  private chatChanged(taskId: string): void {
    if (![...this.watching.values()].includes(taskId)) return;
    clearTimeout(this.chatTimers.get(taskId));
    this.chatTimers.set(
      taskId,
      setTimeout(() => {
        const items = remoteChat(this.opts.workspace.transcript(taskId));
        for (const [id, watched] of this.watching) if (watched === taskId && this.online.has(id)) void this.sendTo(id, { ev: 'chat', taskId, items });
      }, 600),
    );
  }

  // ---------------------------------------------------------------- notifications

  private seedNotified(snap: WorkspaceSnapshot): void {
    for (const a of snap.attention) if (a.state === 'open') this.pushed.add(a.id);
    for (const t of snap.tasks) if (t.status === 'running' || t.status === 'starting') this.wasWorking.add(t.taskId);
  }

  /** A request now waiting on the user, or an agent that finished or failed: pushed to phones that asked for it. */
  private notify(snap: WorkspaceSnapshot): void {
    const out: Array<{ title: string; body: string; taskId: string; tag: string }> = [];
    const alias = (taskId: string) => snap.tasks.find((t) => t.taskId === taskId)?.alias ?? snap.main?.alias ?? '';
    for (const a of snap.attention as AttentionItem[]) {
      if (a.state !== 'open' || a.delegatedTo || a.kind === 'completion' || this.pushed.has(a.id)) continue;
      this.pushed.add(a.id);
      out.push({ title: a.kind === 'approval' ? `${alias(a.taskId)} needs your approval` : `${alias(a.taskId)} has a question`, body: a.headline.slice(0, 180), taskId: a.taskId, tag: a.id });
    }
    for (const t of snap.tasks as Task[]) {
      const working = t.status === 'running' || t.status === 'starting';
      if (working) {
        if (!this.wasWorking.has(t.taskId)) this.workingSince.set(t.taskId, Date.now());
        this.wasWorking.add(t.taskId);
      } else if (this.wasWorking.delete(t.taskId) && (t.status === 'done' || t.status === 'failed' || t.status === 'idle')) {
        const since = this.workingSince.get(t.taskId) ?? 0;
        this.workingSince.delete(t.taskId);
        const notice = finishNotice({
          alias: t.alias,
          project: snap.projects.find((p) => p.projectId === t.projectId)?.name,
          failed: t.status === 'failed',
          drafted: this.opts.workspace.phoneNotice?.(t.taskId),
          since,
          reply: this.latestReply(t.taskId) ?? t.summary,
        });
        out.push({ ...notice, taskId: t.taskId, tag: `done-${t.taskId}` });
      }
    }
    if (!out.length || !this.ws || !this.connected) return;
    for (const [id, phone] of Object.entries(this.saved.phones)) {
      if (!phone.push) continue;
      for (const n of out) {
        try {
          const body = encryptPush(phone.push, JSON.stringify(n));
          // High for every notice: at normal urgency the phone's push service may hold a finished-turn notice until the phone is next used.
          this.ws.send(JSON.stringify({ t: 'push', device: id, endpoint: phone.push.endpoint, body: body.toString('base64url'), ttl: 3600, urgency: 'high' }));
        } catch (e) {
          this.opts.log?.('remote access: push', e);
        }
      }
    }
  }
}
