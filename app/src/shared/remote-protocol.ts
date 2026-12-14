// Remote access (beta): what the computer and a paired phone say to each other through the relay, and how
// it is sealed. Each phone gets its own key at pairing (in the QR code's #fragment, which never reaches a
// server); every message is AES-256-GCM with a fresh nonce, bound to its direction, so the relay can neither
// read nor replay one the other way. Shared by the app's main process and the phone page (WebCrypto only).

export const REMOTE_PROTOCOL = 1;
/** The relay, and the phone page the QR code opens. */
export const RELAY_URL = 'https://relay.agentmaxxing.cc';
export const PHONE_URL = 'https://m.agentmaxxing.cc';

// ---- what a phone asks for, and what it is told

export type RemoteRequest =
  | { op: 'hello'; protocol: number }
  | { op: 'state' }
  | { op: 'chat'; taskId: string }
  | { op: 'send'; taskId: string; text: string }
  | { op: 'respond'; attentionId: string; decision?: string; answers?: Record<string, string> }
  | { op: 'stop'; taskId: string }
  | { op: 'viewed'; taskId: string }
  /** A new task: to the Coordinator, or a new agent in a project on a CLI. */
  | { op: 'newTask'; text: string; projectId?: string; provider?: string }
  /** The folders in a folder of a machine ('local' or an SSH host), to pick where a new agent works. */
  | { op: 'dirs'; machine: string; dir: string }
  /** A new agent: in a project, or in a folder of a machine (added as a project); its first message is optional. */
  | { op: 'newAgent'; projectId?: string; machine?: string; path?: string; provider: string; isolate: boolean; text?: string }
  /** Where to send this phone's notifications (a Web Push subscription), or none. */
  | { op: 'push'; subscription: PushSubscriptionJSONLike | null };

export interface PushSubscriptionJSONLike {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Phone → computer. */
export interface RemoteCall {
  id: number;
  req: RemoteRequest;
}

/** Computer → phone: an answer to a call, or something that changed. */
export type RemoteReply =
  | { re: number; ok: true; result?: unknown }
  | { re: number; ok: false; error: string }
  | { ev: 'state'; state: RemoteState }
  | { ev: 'chat'; taskId: string; items: RemoteChatItem[] }
  /** What a phone shows while the computer is away: the state, and the latest of the busiest conversations. */
  | { ev: 'snapshot'; state: RemoteState; chats: Record<string, RemoteChatItem[]> };

export type RemoteTaskStatus = 'working' | 'waiting' | 'done' | 'failed' | 'idle';

/** The workspace as a phone sees it: progress, what waits on the user, and where a new task can go. */
export interface RemoteState {
  at: string;
  host: string;
  version: string;
  projects: Array<{ id: string; name: string; host?: string }>;
  tasks: RemoteTask[];
  attention: RemoteAttention[];
  teams: Array<{ id: string; title: string; projectId: string; leadTaskId?: string }>;
  /** CLIs a new agent can start on. */
  providers: Array<{ id: string; name: string }>;
  /** Where a new agent can run: this computer and its SSH hosts, each with the CLIs ready there. */
  machines?: Array<{ id: string; name: string; online: boolean; clis: Array<{ id: string; name: string }> }>;
  coordinator?: { taskId: string; alias: string };
}

export interface RemoteTask {
  id: string;
  alias: string;
  title?: string;
  projectId: string;
  provider: string;
  status: RemoteTaskStatus;
  unread?: boolean;
  updatedAt: string;
  /** Its latest reply, shortened. */
  last?: string;
  /** While it works: what it is doing now (its latest tool call), and of what kind (for an icon). */
  activity?: { text: string; kind?: string };
  team?: { id: string; role: 'lead' | 'aspect' | 'experiment' | 'agent' };
  host?: string;
  /** Its host's runtime, as a server of the room: a phone asks it about this agent while the computer is away. */
  server?: string;
}

export interface RemoteAttention {
  id: string;
  taskId: string;
  kind: 'question' | 'approval' | 'completion' | 'error';
  headline: string;
  details?: string;
  options?: Array<{ id: string; label: string; kind?: string }>;
  questions?: Array<{ id: string; question: string; options: Array<{ id: string; label: string }>; multiSelect?: boolean; optional?: boolean }>;
  highRisk?: boolean;
  createdAt: string;
}

/** A conversation as a phone shows it: what was said, not the tools used on the way. */
export interface RemoteChatItem {
  id: string;
  role: 'user' | 'assistant' | 'note';
  text: string;
  at: string;
}

// ---- sealing

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** A new phone key (32 random bytes, b64url). */
export function newKey(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function importKey(raw: string): Promise<CryptoKey> {
  const bytes = fromB64url(raw);
  if (bytes.length !== 32) throw new Error('Not a remote access key.');
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Which way a message goes: part of what is sealed, so one cannot be sent back the other way. */
export type Direction = 'to-phone' | 'to-computer';

export async function seal(key: CryptoKey, direction: Direction, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`amw1:${direction}`) }, key, enc.encode(JSON.stringify(value))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return b64url(out);
}

export async function open<T>(key: CryptoKey, direction: Direction, data: string): Promise<T> {
  const bytes = fromB64url(data);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: enc.encode(`amw1:${direction}`) }, key, bytes.subarray(12));
  return JSON.parse(dec.decode(pt)) as T;
}

/** The phone page's address for a pairing: room, one-time code and key, all in the #fragment. */
export function pairingUrl(hostId: string, secret: string, key: string, phoneUrl = PHONE_URL): string {
  return `${phoneUrl}/#p=${hostId}.${secret}.${key}`;
}

export function parsePairing(hash: string): { hostId: string; secret: string; key: string } | null {
  const m = hash.match(/p=([a-f0-9]{32})\.([A-Za-z0-9_-]{16,})\.([A-Za-z0-9_-]{43})/);
  return m ? { hostId: m[1], secret: m[2], key: m[3] } : null;
}
