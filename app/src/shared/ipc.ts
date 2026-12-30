import { z } from 'zod';
import { maxChatUploadBytes, maxChatUploadCount } from './chat-uploads';
import { CODING_PROVIDERS, type AgentProvider, type CodingProvider } from './types';
import { ACP_IDS, type AcpProvider } from './acp-agents';
import { BUILTIN_THEMES, MAX_THEME_BYTES, THEME_SHELLS } from './themes';

const floatingWindowSchema = z.object({
  autoShow: z.boolean().optional(),
  hideWhenMainFocused: z.boolean().optional(),
  compact: z.boolean().optional(),
  activeOnly: z.boolean().optional(),
  maxItems: z.number().int().min(2).max(6).optional(),
  opacity: z.number().min(0.4).max(1).optional(),
  x: z.number().int().min(-20000).max(20000).optional(),
  y: z.number().int().min(-20000).max(20000).optional(),
  width: z.number().int().min(140).max(520).optional(),
  height: z.number().int().min(32).max(600).optional(),
});

const notificationsSchema = z.object({
  enabled: z.boolean().optional(),
  muteWhenMainFocused: z.boolean().optional(),
  notifyOnAttention: z.boolean().optional(),
  notifyOnFinish: z.boolean().optional(),
  mutedTasks: z.array(z.string().min(1).max(200)).max(500).optional(),
  mutedResearch: z.array(z.string().min(1).max(200)).max(200).optional(),
  permissionPrompted: z.boolean().optional(),
});

const appearanceSchema = z.object({
  theme: z.enum(BUILTIN_THEMES),
  shell: z.enum(THEME_SHELLS).optional(),
  customCss: z
    .object({
      name: z.string().min(1).max(200),
      file: z.string().min(1).max(200).optional(),
      kind: z.enum(['css', 'pack']).optional(),
      enabled: z.boolean(),
      rev: z.number().int().min(0),
    })
    .nullable()
    .optional(),
  trustedPacks: z.array(z.string().min(1).max(120)).max(200).optional(),
});

// Every renderer -> main call goes through one of these named channels. The main
// process validates the payload with the schema before acting on it; the preload
// refuses any channel not listed here. There is deliberately no generic exec.

const id = z.string().min(1).max(200);
/** An SSH alias from ~/.ssh/config (same rule as util/ssh HOST_RE). */
const host = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/);
const text = z.string().max(100_000);
/** A stored image (main/attachments.ts names them by their content). */
/** Any provider an agent can be created on (the ACP CLIs included). */
const acpProvider = z.enum(ACP_IDS as [AcpProvider, ...AcpProvider[]]);
const agentProvider = z.enum(['mock', ...CODING_PROVIDERS] as [AgentProvider, ...AgentProvider[]]);
const imageRef = z.object({ id: z.string().regex(/^[0-9a-f]{24}\.(png|jpg|gif|webp)$/), mediaType: z.string().max(50), name: z.string().max(200).optional() });

/** A research tree as the page saves it (shared/research.ts). */
const short = z.string().max(2000);
const researchMetric = z.object({ name: z.string().max(200), higherIsBetter: z.boolean(), baseline: z.number().optional(), digits: z.number().int().min(0).max(8).optional(), noise: z.number().min(0).optional() });
const researchNode = z.object({
  id,
  type: z.enum(['aspect', 'method', 'experiment']),
  parent: id.nullable(),
  title: z.string().min(1).max(300),
  status: z.enum(['idea', 'running', 'pass', 'fail', 'unclear', 'error']),
  taskId: id.optional(),
  metric: researchMetric.optional(),
  metrics: z.array(researchMetric).max(20).optional(),
  combos: z.boolean().optional(),
  design: text.optional(),
  takeaway: z.string().max(300).optional(),
  source: short.optional(),
  links: z.array(z.object({ from: id, kind: z.enum(['combine', 'mutate', 'borrow']), note: short.optional() })).max(20).optional(),
  config: text.optional(),
  value: z.number().optional(),
  runs: z.array(z.number()).max(200).optional(),
  values: z.record(z.string().max(200), z.number()).optional(),
  results: z.array(z.object({ metric: z.string().min(1).max(200), dataset: z.string().max(200).optional(), value: z.number() })).max(2000).optional(),
  resultAt: z.string().max(40).optional(),
  findings: z.array(z.object({ id, text: text, by: z.string().max(200).optional(), at: z.string().max(40) })).max(200).optional(),
  provider: agentProvider.optional(),
  asks: z.enum(['tree', 'lead', 'user']).optional(),
  session: z.object({ provider: agentProvider, id: short, host: short.optional(), cwd: z.string().max(4096), name: short.optional(), title: short.optional() }).optional(),
  provenance: z
    .object({ commit: short.optional(), branch: short.optional(), dirty: z.boolean().optional(), cwd: z.string().max(2000).optional(), host: short.optional(), command: z.string().max(2000).optional(), log: z.string().max(2000).optional(), at: z.string().max(40) })
    .optional(),
  archived: z.boolean().optional(),
  retiredAt: z.string().max(40).optional(),
  createdAt: z.string().max(40),
});
const researchDoc = z.object({
  version: z.literal(1),
  title: z.string().min(1).max(300),
  goal: text,
  leadTaskId: id.optional(),
  leadSession: z.object({ provider: agentProvider, id: short, host: short.optional(), cwd: z.string().max(4096), name: short.optional(), title: short.optional() }).optional(),
  color: z.number().int().min(0).max(31).optional(),
  policy: z.object({ mode: z.enum(['auto', 'direction', 'review', 'collaborative']).optional(), autoNotes: z.boolean().optional(), summaryEvery: z.number().min(0).max(100_000).optional(), provider: agentProvider.optional(), approvals: z.enum(['tree', 'lead', 'user']).optional(), extraDirs: z.array(z.string().max(500)).max(10).optional() }).optional(),
  endMetric: researchMetric.optional(),
  nodes: z.array(researchNode).max(5000),
  evidence: z.array(z.object({ id, kind: z.enum(['e2e', 'ablation']), title: z.string().max(300), value: z.number(), delta: z.number(), aspect: id.optional(), at: z.string().max(40) })).max(1000),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
});

export const ipcSchemas = {
  // A research by its id (shared/research.ts researchId: a project's, or "<project>::<folder>").
  'research:get': z.object({ researchId: id }),
  'research:refresh': z.object({ projectId: id }),
  'research:save': z.object({ researchId: id, doc: researchDoc }),
  'research:notes': z.object({ researchId: id }),
  'research:approvals': z.object({ researchId: id }),
  'research:cleanupCandidates': z.object({ researchId: id }),
  'research:retire': z.object({
    researchId: id,
    nodeIds: z.array(id).min(1).max(500),
    forceWorktree: z.boolean().optional(),
    archiveNodes: z.boolean().optional(),
    deleteNodes: z.boolean().optional(),
  }),
  'research:message': z
    .object({ researchId: id, nodeIds: z.array(id).max(200), text, images: z.array(imageRef).max(10).optional() })
    .refine((v) => v.text.trim() || v.images?.length, { message: 'Nothing to send.' }),
  'research:dissolve': z.object({ researchId: id }),
  'research:moveAgents': z.object({ researchId: id }),
  'research:folders': z.object({ projectId: id }),
  'research:import': z.object({ projectId: id, dir: z.string().max(500).optional() }),
  'research:setProvider': z.object({ researchId: id, nodeId: id.optional(), provider: agentProvider.nullable() }),
  'research:switchAgent': z.object({ researchId: id, taskId: id, provider: agentProvider }),
  'research:fromTasks': z.object({ projectId: id, taskIds: z.array(id).min(1).max(50), title: z.string().max(300).optional(), dir: z.string().max(200).optional() }),
  'research:addTasks': z.object({ researchId: id, taskIds: z.array(id).min(1).max(50) }),
  'research:html': z.object({ html: z.string().min(1).max(500_000) }),
  'research:view': z.object({ researchId: id, key: id, text: z.string().min(1).max(100_000) }),
  'research:create': z.object({ projectId: id, dir: z.string().max(200).optional(), title: z.string().min(1).max(300), goal: text, sample: z.boolean() }),
  'workspace:snapshot': z.object({}),
  'briefing:dismiss': z.object({}),
  'update:check': z.object({}),
  'update:install': z.object({}),
  'transcript:get': z.object({ taskId: id }),
  'project:pickDirectory': z.object({}),
  'project:add': z.object({ rootPath: z.string().min(1).max(4096), name: z.string().max(200).optional(), host: host.optional(), create: z.boolean().optional() }),
  'project:rename': z.object({ projectId: id, name: z.string().min(1).max(200) }),
  'project:archive': z.object({ projectId: id, on: z.boolean() }),
  'ssh:hosts': z.object({}),
  'ssh:setEnabled': z.object({ host, enabled: z.boolean() }),
  'ssh:check': z.object({ host, quiet: z.boolean().optional() }),
  'net:online': z.object({}),
  'ssh:install': z.object({ host, provider: z.enum(['claude', 'codex']) }),
  'ssh:login': z.object({ host, provider: z.enum(['claude', 'codex']) }),
  'ssh:loginCode': z.object({ host, provider: z.enum(['claude', 'codex']), code: z.string().min(4).max(2000) }),
  'ssh:loginCancel': z.object({ host, provider: z.enum(['claude', 'codex']) }),
  'ssh:connect': z.object({ host }),
  'acp:login': z.object({ provider: acpProvider, host: host.optional(), mode: z.literal('code').optional() }),
  'acp:loginCode': z.object({ provider: acpProvider, host: host.optional(), code: z.string().min(4).max(2000) }),
  'acp:loginWait': z.object({ provider: acpProvider, host: host.optional() }),
  'acp:loginCancel': z.object({ provider: acpProvider, host: host.optional() }),
  'ssh:terminal': z.object({ host }),
  'task:create': z.object({
    projectId: id,
    provider: agentProvider,
    /** Optional: without one (and no instruction), the first message the user sends describes the task. */
    title: z.string().max(500).optional(),
    name: z.string().max(100).optional(),
    instruction: text.optional(),
    isolate: z.boolean(),
    mockScript: z.string().max(50).optional(),
  }),
  'task:send': z
    .object({ taskId: id, text, via: z.enum(['text', 'card']), interrupt: z.boolean().optional(), images: z.array(imageRef).max(10).optional(), about: id.optional() })
    .refine((v) => v.text.trim() || v.images?.length, { message: 'Nothing to send.' }),
  /** An image pasted, dropped or picked in a message box (already converted and shrunk by the renderer). */
  'attachment:save': z.object({ bytes: z.instanceof(Uint8Array).refine((b) => b.length > 0 && b.length <= 4_000_000, 'The image is too large.'), name: z.string().max(500).optional() }),
  'task:interrupt': z.object({ taskId: id }),
  'task:cancelSteer': z.object({ taskId: id, itemId: z.string().min(1) }),
  'task:flushSteer': z.object({ taskId: id, itemId: z.string().min(1) }),
  'task:models': z.object({ taskId: id, fresh: z.boolean().optional() }),
  'task:setModel': z.object({ taskId: id, model: z.string().min(1).max(200).nullable() }),
  'task:setEffort': z.object({ taskId: id, effort: z.string().min(1).max(60).nullable() }),
  'task:shell': z.object({ taskId: id, command: text.min(1) }),
  'memory:linkPreview': z.object({ host: z.union([z.literal('local'), z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/)]) }),
  'memory:link': z.object({ host: z.union([z.literal('local'), z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/)]) }),
  'memory:unlink': z.object({ host: z.union([z.literal('local'), z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/)]) }),
  'memory:resolveShare': z.object({ host: z.union([z.literal('local'), z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/)]), kind: z.enum(['claude-md', 'claude-user', 'codex-md', 'opencode-md', 'gemini-md']), how: z.enum(['resume', 'adopt']) }),
  'memory:resolveConflict': z.object({ id, take: z.enum(['source', 'mine']) }),
  'memory:restoreNote': z.object({ id }),
  'memory:backups': z.object({ host: z.union([z.literal('local'), z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/)]).optional() }),
  'memory:backupContent': z.object({ id: z.string().regex(/^[\w-]+$/) }),
  'memory:restoreBackup': z.object({ id: z.string().regex(/^[\w-]+$/) }),
  'skills:list': z.object({}),
  'skills:scan': z.object({}),
  'skills:import': z.object({ key: z.string().min(1).max(4096) }),
  'skills:setEnabled': z.object({ name: z.string().min(1).max(64), enabled: z.boolean() }),
  'skills:remove': z.object({ name: z.string().min(1).max(64) }),
  'task:forkPoints': z.object({ taskId: id }),
  'task:fork': z.object({ taskId: id, upToMessageId: id.optional(), isolate: z.boolean(), instruction: text.optional(), provider: agentProvider.optional() }),
  'task:retry': z.object({ taskId: id }),
  'task:resume': z.object({ taskId: id }),
  'task:warm': z.object({ taskId: id }),
  'task:sync': z.object({ taskId: id }),
  'task:stop': z.object({ taskId: id }),
  'task:rename': z.object({ taskId: id, name: z.string().min(1).max(100) }),
  'task:renameAgent': z.object({ taskId: id, alias: z.string().min(1).max(100) }),
  'task:viewed': z.object({ taskId: id }),
  'task:setPermissionMode': z.object({ taskId: id, mode: z.enum(['auto', 'edits', 'ask']) }),
  'task:remove': z.object({ taskId: id, purge: z.boolean().optional() }),
  // A frame of the window that took long (stall-log.ts): what was on screen, kept in logs/stalls.jsonl.
  'diag:stall': z.object({ ms: z.number().min(0).max(600_000), blockingMs: z.number().min(0).max(600_000), view: z.string().max(40), zoom: z.number().min(0).max(10), width: z.number().int().min(0).max(20_000), height: z.number().int().min(0).max(20_000), nodes: z.number().int().min(0).max(10_000_000), working: z.number().int().min(0).max(10_000), scripts: z.array(z.string().max(200)).max(5) }),
  'task:removeInfo': z.object({ taskId: id }),
  'sessions:discover': z.object({ projectId: id, provider: z.enum(CODING_PROVIDERS as [CodingProvider, ...CodingProvider[]]) }),
  'sessions:discoverAll': z.object({}),
  'session:map': z.object({ taskId: z.string() }),
  'btw:list': z.object({ taskId: z.string() }),
  'btw:ask': z.object({ taskId: z.string(), question: z.string().min(1).max(20_000) }),
  'btw:clear': z.object({ taskId: z.string() }),
  'pin:add': z.object({ taskId: id, body: z.string().trim().min(1).max(12_000), title: z.string().max(120).optional(), sourceItemId: id.optional() }),
  'pin:update': z.object({ taskId: id, pinId: id, title: z.string().max(120).optional(), body: z.string().trim().min(1).max(12_000).optional() }),
  'pin:remove': z.object({ taskId: id, pinId: id }),
  /** Files in an agent's folder matching what is typed after @ in its message box. */
  'files:search': z.object({ taskId: id, query: z.string().max(500) }),
  /** Files dropped on an agent's message box (their paths on this computer): how to mention each. */
  /** Another agent dropped on an agent's message box: the file holding its conversation. */
  'files:agent': z.object({ taskId: id, otherTaskId: id }),
  'files:dropped': z.object({ taskId: id, paths: z.array(z.string().min(1).max(4096)).max(20) }),
  /** A file attached for an agent on an SSH host, copied there: from a file on this computer, or bytes (pasted). */
  'files:upload': z
    .object({
      taskId: id,
      name: z.string().min(1).max(255),
      path: z.string().min(1).max(4096).optional(),
      bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.length <= maxChatUploadBytes, 'The file is too large.').optional(),
    })
    .refine((v) => !!v.path !== !!v.bytes, { message: 'A file path or its bytes.' }),
  /** An uploaded file taken off a message before it was sent. */
  /** Remote access (beta): status, the invite code, on/off, a pairing QR, removing a phone, leaving. */
  'remote:status': z.object({}),
  'remote:register': z.object({ invite: z.string().min(6).max(64) }),
  'remote:setEnabled': z.object({ on: z.boolean() }),
  'remote:pair': z.object({}),
  'remote:revoke': z.object({ phoneId: z.string().regex(/^[a-f0-9]{16}$/) }),
  'remote:forget': z.object({}),
  'files:removeUpload': z.object({ taskId: id, path: z.string().min(1).max(4096) }),
  /** Files put in a folder of the agent's project from the file tree: which names are taken, then each copied. */
  'files:existing': z.object({ taskId: id, dir: z.string().min(1).max(4096), names: z.array(z.string().min(1).max(255)).max(maxChatUploadCount) }),
  'files:uploadTo': z
    .object({
      taskId: id,
      dir: z.string().min(1).max(4096),
      name: z.string().min(1).max(255),
      path: z.string().min(1).max(4096).optional(),
      bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.length <= maxChatUploadBytes, 'The file is too large.').optional(),
      replace: z.boolean(),
    })
    .refine((v) => !!v.path !== !!v.bytes, { message: 'A file path or its bytes.' }),
  'files:download': z.object({ taskId: id, path: z.string().min(1).max(4096), dir: z.boolean() }),
  'files:reveal': z.object({ taskId: id, path: z.string().min(1).max(4096) }),
  /** A file or folder of the agent's moved into another of its folders, or renamed (file tree). */
  'files:move': z.object({ taskId: id, from: z.string().min(1).max(4096), toDir: z.string().min(1).max(4096), name: z.string().min(1).max(255), onConflict: z.enum(['fail', 'replace', 'keep']) }),
  'files:mkdir': z.object({ taskId: id, dir: z.string().min(1).max(4096), name: z.string().min(1).max(255) }),
  /** Deleted from the file tree (Trash here; a trash folder on a host, which Undo restores from). */
  'files:delete': z.object({ taskId: id, path: z.string().min(1).max(4096) }),
  'files:restore': z.object({ taskId: id, trashed: z.string().min(1).max(4096), path: z.string().min(1).max(4096) }),
  'fs:listDirs': z.object({ dir: z.string().min(1).max(2000), host: z.string().max(200).optional() }),
  'sessions:discoverHost': z.object({ host }),
  'task:importSession': z.object({
    projectId: id.optional(),
    provider: z.enum(CODING_PROVIDERS as [CodingProvider, ...CodingProvider[]]),
    nativeSessionId: id,
    cwd: z.string().min(1).max(4096),
    host: host.optional(),
    title: z.string().min(1).max(500),
  }),
  'attention:respond': z.object({
    attentionId: id,
    decision: z.string().max(100).optional(),
    answers: z.record(z.string(), z.string().max(10_000)).optional(),
  }),
  'attention:dismiss': z.object({ attentionId: id }),
  // Opens the sign-in link the main process found (the renderer never passes a URL).
  'attention:openLink': z.object({ attentionId: id }),
  'voice:ensureMic': z.object({}),
  // One utterance; 16 kHz mono WAV caps at ~1 MB per 30 s.
  'voice:transcribe': z.object({ audio: z.instanceof(Uint8Array).refine((a) => a.byteLength <= 8_000_000, 'Audio clip too large'), mimeType: z.string().max(100) }),
  'route:decide': z.object({ utterance: text.min(1), focusedTaskId: id.nullable(), namedOnly: z.boolean().optional() }),
  'route:dispatch': z.object({
    utterance: text.min(1),
    focusedTaskId: id.nullable(),
    target: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('existing'), taskId: id }),
      z.object({ kind: z.literal('coordinator') }),
      z.object({
        kind: z.literal('create'),
        projectId: id,
        provider: agentProvider,
        title: z.string().min(1).max(500),
      }),
    ]),
    interrupt: z.boolean().optional(),
    /** Typed into the bar rather than spoken. */
    typed: z.boolean().optional(),
  }),
  // A file the agent wrote, for the preview column (main checks it lies inside the task's folders).
  'file:preview': z.object({ taskId: id, path: z.string().min(1).max(4096), allowOutside: z.boolean().optional(), allowSensitive: z.boolean().optional(), maxBytes: z.number().int().positive().max(16_000_000).optional() }),
  'git:changes': z.object({ taskId: id }),
  // Monitors: a command the user (or an agent, once allowed) has run on a schedule, and what it prints shown.
  'monitor:create': z.object({ title: z.string().min(1).max(200), command: z.string().min(1).max(8000), host: host.optional(), cwd: z.string().min(1).max(4096).optional(), intervalSec: z.number().int().min(5).max(86_400).optional(), taskId: id.optional(), stallMin: z.number().int().min(0).max(10_000).optional(), wake: z.boolean().optional() }),
  'monitor:update': z.object({
    id,
    patch: z.object({ title: z.string().min(1).max(200).optional(), command: z.string().min(1).max(8000).optional(), host: host.nullable().optional(), cwd: z.string().min(1).max(4096).nullable().optional(), intervalSec: z.number().int().min(5).max(86_400).optional(), paused: z.boolean().optional(), approved: z.boolean().optional(), stallMin: z.number().int().min(0).max(10_000).optional(), wake: z.boolean().optional(), pinned: z.boolean().optional(), onCard: z.boolean().optional() }),
  }),
  'monitor:delete': z.object({ id }),
  'monitor:ask': z.object({ taskId: id, text: z.string().min(1).max(2000) }),
  'monitor:reorder': z.object({ ids: z.array(id).max(500) }),
  'monitor:run': z.object({ id }),
  'monitor:try': z.object({ command: z.string().min(1).max(8000), host: host.optional(), cwd: z.string().min(1).max(4096).optional(), taskId: id.optional() }),
  'files:list': z.object({ taskId: id, dir: z.string().min(1).max(4096).optional() }),
  'git:diff': z.object({ taskId: id, path: z.string().min(1).max(4096) }),
  'file:open': z.object({ taskId: id, path: z.string().min(1).max(4096), allowOutside: z.boolean().optional() }),
  'file:stat': z.object({ taskId: id, path: z.string().min(1).max(4096), allowOutside: z.boolean().optional(), allowSensitive: z.boolean().optional() }),
  'task:setAside': z.object({ taskId: z.string(), on: z.boolean() }),
  'task:remoteControl': z.object({ taskId: z.string(), on: z.boolean() }),
  'task:remoteControlRevoke': z.object({ taskId: z.string(), clientId: z.string().min(1).max(200) }),
  'apps:installed': z.object({}),
  'apps:open': z.object({ appId: z.string().regex(/^[a-z-]{2,40}$/), taskId: id, path: z.string().min(1).max(4096).optional(), line: z.number().int().min(1).max(10_000_000).optional(), allowOutside: z.boolean().optional() }),
  'memory:add': z.object({
    scope: z.enum(['global', 'project', 'task']),
    scopeId: id,
    body: z.string().min(1).max(10_000),
    title: z.string().max(200).optional(),
    originTaskId: id.optional(),
    approvedForReuse: z.boolean(),
  }),
  'memory:distill': z.object({ taskId: id, itemId: id }),
  'label:short': z.object({ text: z.string().min(1).max(4000) }),
  'main:newChapter': z.object({}),
  'memory:update': z.object({
    id,
    title: z.string().max(200).optional(),
    body: z.string().min(1).max(10_000).optional(),
    approvedForReuse: z.boolean().optional(),
  }),
  'memory:delete': z.object({ id }),
  'memory:reach': z.object({ id }),
  'memory:tellNow': z.object({ id }),
  'memory:promote': z.object({ id, scope: z.enum(['project', 'global']) }),
  'memory:scanImports': z.object({}),
  'memory:import': z.object({ items: z.array(z.object({ key: z.string().min(1).max(5000), scope: z.enum(['global', 'project']), projectId: id.optional() })).min(1).max(1000) }),
  'memory:syncNow': z.object({}),
  'settings:update': z.object({ appearance: appearanceSchema.optional(), floatingWindow: floatingWindowSchema.optional(), notifications: notificationsSchema.optional(), onboarding: z.object({ started: z.boolean().optional(), dismissed: z.boolean().optional(), voiceSkipped: z.boolean().optional(), remoteSkipped: z.boolean().optional(), languageChosen: z.boolean().optional(), notificationsReady: z.boolean().optional(), notificationsSkipped: z.boolean().optional() }).optional(), overviewSlots: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(4), z.literal(6), z.literal(9)]).optional(), overviewPinned: z.array(id).max(200).optional(), overviewHidden: z.array(id).max(200).optional(), overviewOrder: z.array(id).max(200).optional(), hiddenProviders: z.record(z.string().min(1).max(120), z.array(z.enum(CODING_PROVIDERS as [CodingProvider, ...CodingProvider[]])).max(32)).optional(), alwaysConfirmVoice: z.boolean().optional(), autoListen: z.boolean().optional(), language: z.enum(['en', 'zh']).optional(), permissionMode: z.enum(['auto', 'edits', 'ask']).optional(), mainAgent: z.enum(['off', ...CODING_PROVIDERS] as ['off', ...CodingProvider[]]).optional(), defaultProvider: z.enum(['auto', ...CODING_PROVIDERS] as ['auto', ...CodingProvider[]]).optional(), sttModel: z.string().regex(/^[\w.:-]{1,80}$/).optional(), routerModel: z.string().regex(/^[\w.:-]{1,80}$/).optional(), voicePauseMs: z.number().int().min(800).max(8000).optional(), micMode: z.enum(['open', 'toggle', 'hold', 'both']).optional(), micShortcut: z.string().regex(/^((Meta|Control|Alt|Shift)\+){0,4}(Space|[A-Z0-9]|F([1-9]|1[0-9])|Up|Down|Left|Right)$/).optional(), mainChapters: z.enum(['auto', 'off']).optional(), memorySync: z.boolean().optional(), openTurns: z.number().int().min(0).max(5).optional(), toolsOpen: z.enum(['folded', 'failed', 'all']).optional(), idleAfterDays: z.number().int().min(0).max(30).optional(), mainCallsPerTurn: z.number().int().min(5).max(100).optional(), mainForksPerTurn: z.number().int().min(1).max(5).optional(), commandTimeoutMin: z.number().int().min(1).max(120).optional(), keepAwake: z.boolean().optional() }),
  'floating:toggle': z.object({ open: z.boolean().optional() }),
  'floating:state': z.object({}),
  'floating:resize': z.object({ width: z.number().int().min(120).max(520), height: z.number().int().min(28).max(600) }),
  'floating:widthDrag': z.object({ phase: z.enum(['start', 'move', 'end', 'cancel']), edge: z.enum(['left', 'right']), dx: z.number().min(-2000).max(2000).optional() }),
  'floating:moveDrag': z.object({ phase: z.enum(['start', 'move', 'end', 'settle', 'cancel']), dx: z.number().min(-10000).max(10000).optional(), dy: z.number().min(-10000).max(10000).optional() }),
  'floating:hover': z.object({ hovered: z.boolean() }),
  'floating:focusMain': z.object({ taskId: id.optional(), researchId: id.optional(), approvals: z.boolean().optional() }),
  'notifications:test': z.object({ silent: z.boolean().optional() }),
  'notifications:openSystemSettings': z.object({}),
  'notifications:status': z.object({}),
  'theme:get': z.object({}),
  'theme:set': z.object({ theme: z.enum(BUILTIN_THEMES) }),
  'theme:setShell': z.object({ shell: z.enum(THEME_SHELLS) }),
  'theme:import': z.object({ name: z.string().min(1).max(200), css: z.string().min(1).max(MAX_THEME_BYTES) }),
  'theme:selectCustom': z.object({ file: z.string().min(1).max(200) }),
  'theme:trustPack': z.object({ packId: z.string().min(1).max(120), trusted: z.boolean(), activate: z.boolean().optional() }),
  'theme:createStarter': z.object({}),
  'theme:createStarterPack': z.object({ packId: z.string().min(1).max(120).optional() }),
  'theme:vibeStart': z.object({
    provider: agentProvider,
    prompt: z.string().trim().min(1).max(4000),
    name: z.string().trim().max(80).optional(),
    kind: z.enum(['css', 'pack']).default('css'),
    existingFile: z.string().min(1).max(200).optional(),
    images: z.array(imageRef).max(4).optional(),
  }),
  'theme:setCustomEnabled': z.object({ enabled: z.boolean() }),
  'theme:removeCustom': z.object({ file: z.string().min(1).max(200).optional() }),
  'theme:openFile': z.object({ file: z.string().min(1).max(200).optional(), target: z.enum(['auto', 'css', 'script']).optional() }),
  'theme:openDir': z.object({}),
  'theme:reset': z.object({}),
  'capabilities:refresh': z.object({ localOnly: z.boolean().optional() }),
  'provider:login': z.object({ provider: z.enum(['claude', 'codex']), method: z.enum(['claudeai', 'console', 'chatgpt', 'device']).optional() }),
  'provider:loginWait': z.object({ provider: z.enum(['claude', 'codex']), host: host.optional() }),
  'provider:loginCancel': z.object({ provider: z.enum(['claude', 'codex']) }),
  'provider:loginApiKey': z.object({ key: z.string().min(8).max(400) }),
  'provider:logout': z.object({ provider: z.enum(['claude', 'codex']), host: host.optional() }),
  'provider:refreshAccount': z.object({ provider: z.enum(CODING_PROVIDERS as [CodingProvider, ...CodingProvider[]]), host: host.optional() }),
  'apps:detect': z.object({}),
  'models:list': z.object({}),
  'openai:setKey': z.object({ key: z.string().min(20).max(400).regex(/^\S+$/) }),
  'openai:clearKey': z.object({}),
  'openai:retryKey': z.object({}),
  'stt:download': z.object({ id }),
  'stt:cancel': z.object({ id }),
  'stt:delete': z.object({ id }),
  'demo:seed': z.object({}),
} as const;

export type IpcChannel = keyof typeof ipcSchemas;
export type IpcInput<C extends IpcChannel> = z.input<(typeof ipcSchemas)[C]>;
export const IPC_CHANNELS = Object.keys(ipcSchemas) as IpcChannel[];

export const EVENT_WORKSPACE = 'event:workspace';
export const EVENT_TRANSCRIPT = 'event:transcript';
export const EVENT_THEME = 'event:theme';
export const EVENT_APP_ACTION = 'event:app-action';

export type AppActionEvent =
  | { action: 'open-settings'; section?: string }
  | { action: 'reset-theme' }
  | { action: 'focus-task'; taskId: string }
  | { action: 'focus-research'; researchId: string; approvals?: boolean }
  | { action: 'focus-overview' }
  | { action: 'floating-state'; open: boolean };
