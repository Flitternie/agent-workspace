// A CLI left working on an SSH host while the app was closed (util/detached.ts leaveRun). Its output keeps
// going to a file there; when the app is back it reads that output line by line, in the CLI's own protocol,
// to see whether the turn ended, what it is doing, and whether it waits on something only the user can
// answer. Answers are written to the run's input in the same protocol.
//
//   claude  stream-json (the Agent SDK's): {"type":"result"} ends a turn; a control_request can_use_tool
//           asks permission; any other control_request (an MCP call to tools the app served) waits on the app.
//   codex   app-server JSON-RPC: turn/completed ends a turn; item/*/requestApproval and MCP elicitations ask.
//   acp     Agent Client Protocol (OpenCode, Antigravity): a result with a stopReason ends the prompt;
//           session/request_permission asks.

import { isAcpProvider } from '../shared/acp-agents';
import { reviewOption } from '../shared/team-routing';
import type { AgentProvider, PermissionMode, ToolCallInfo } from '../shared/types';
import { elicitationApproval } from './providers/codex';
import { allowedProgram, autoAllow, isDestructiveCommand, programOption, toolCommand, type ToolAsked } from './providers/acp-approvals';

export type RunProtocol = 'claude' | 'codex' | 'acp';

export function protocolOf(provider: AgentProvider): RunProtocol | undefined {
  if (provider === 'claude') return 'claude';
  if (provider === 'codex') return 'codex';
  if (isAcpProvider(provider)) return 'acp';
  return undefined;
}

export interface AwayOption {
  id: string;
  label: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once';
}

/** Something the run waits on that the user can answer: an approval, with the line that answers each option. */
export interface AwayRequest {
  /** The request's id in its protocol (to answer it once). */
  key: string;
  headline: string;
  details: string;
  options: AwayOption[];
  highRisk?: boolean;
  /** What it would do (ACP): its kind and command, for the rules the app answers by itself (acp-approvals.ts). */
  tool?: ToolAsked;
  /** The line to write into the run's input for an option. */
  answer: (optionId: string) => string;
}

export function automaticRunApproval(request: AwayRequest, mode: PermissionMode, programs: Iterable<string>): AwayOption | undefined {
  if (request.highRisk || isDestructiveCommand(request.tool?.command ?? request.headline)) return;
  if (autoAllow(request.tool, mode, programs)) return reviewOption(request.options, 'allow');
}

/**
 * A call to the research tools that the app serves, as it appears in a run: what the research runtime on the
 * host needs to answer it there while the app is away.
 */
export type ToolCallInRun =
  /** A CLI asking to run one of the research tools (the call itself goes to their MCP server): allowed. */
  { via: 'permit'; answer: () => string };

export type AwayEvent =
  | { kind: 'done'; ok: boolean; text?: string }
  | { kind: 'request'; request: AwayRequest }
  /**
   * It waits on something only the app could answer (a tool the app served): the turn cannot go on away, unless
   * the research runtime there answers it (`call`; `key` names it in the run's `answered` file).
   */
  | { kind: 'blocked'; what: string; key?: string; call?: ToolCallInRun }
  /** What it is doing: a tool call (`tool`: its kind, for an icon), or else its own words as they come. */
  | { kind: 'activity'; text: string; tool?: string };

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const ALLOW_DENY: AwayOption[] = [
  { id: 'accept', label: 'Allow once', kind: 'allow_once' },
  { id: 'decline', label: 'Deny', kind: 'reject_once' },
];

/** A Claude Code tool's kind (as the app's tool rows have them): for an icon. */
function claudeToolKind(name: string): string {
  if (name === 'Bash' || name === 'BashOutput') return 'execute';
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) return 'edit';
  if (name === 'Read') return 'read';
  if (name === 'Grep' || name === 'Glob') return 'search';
  if (name === 'WebFetch' || name === 'WebSearch') return 'fetch';
  return 'other';
}

/** What one line of a left run's output means, if anything. */
export function readLine(protocol: RunProtocol, line: string): AwayEvent | undefined {
  let m: Rec;
  try {
    m = rec(JSON.parse(line));
  } catch {
    return undefined;
  }
  if (protocol === 'claude') return claudeLine(m);
  if (protocol === 'codex') return codexLine(m);
  return acpLine(m);
}

function claudeLine(m: Rec): AwayEvent | undefined {
  const type = str(m.type);
  if (type === 'result') return { kind: 'done', ok: str(m.subtype) === 'success' && m.is_error !== true, text: str(m.result) || undefined };
  if (type === 'control_request') {
    const r = rec(m.request);
    const id = str(m.request_id);
    if (str(r.subtype) === 'can_use_tool') {
      const input = rec(r.input);
      const tool = str(r.tool_name);
      const what = str(input.command) || str(input.file_path) || str(input.url) || str(input.description);
      return {
        kind: 'request',
        request: {
          key: `claude:${id}`,
          headline: `${tool}${what ? `: ${clip(what, 120)}` : ''}`,
          details: clip(JSON.stringify(input, null, 2), 1500),
          options: ALLOW_DENY,
          answer: (opt) =>
            JSON.stringify({
              type: 'control_response',
              response: { subtype: 'success', request_id: id, response: opt === 'accept' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The user denied this.' } },
            }),
        },
      };
    }
    return { kind: 'blocked', what: str(r.subtype) === 'mcp_message' ? `a call to the tools the app provides (${str(r.server_name) || 'MCP'})` : `a ${str(r.subtype) || 'request'} for the app`, key: `claude:${id}` };
  }
  if (type === 'assistant') {
    for (const b of arr(rec(m.message).content).map(rec)) {
      if (b.type === 'tool_use') {
        const name = str(b.name);
        const input = rec(b.input);
        const what = str(input.command) || str(input.file_path) || str(input.pattern) || str(input.url) || str(input.query);
        return { kind: 'activity', text: `${name}${what ? `: ${clip(what, 100)}` : ''}`, tool: claudeToolKind(name) };
      }
      if (b.type === 'text' && str(b.text).trim()) return { kind: 'activity', text: clip(str(b.text).trim().replace(/\s+/g, ' '), 140) };
    }
  }
  return undefined;
}

function codexLine(m: Rec): AwayEvent | undefined {
  const method = str(m.method);
  const p = rec(m.params);
  const hasId = typeof m.id === 'string' || typeof m.id === 'number';
  if (!hasId && method === 'turn/completed') {
    const status = str(rec(p.turn).status);
    return { kind: 'done', ok: status !== 'failed' };
  }
  if (hasId && method) {
    const id = m.id as string | number;
    const reply = (result: unknown) => JSON.stringify({ id, result });
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      const command = str(p.command);
      return {
        kind: 'request',
        request: {
          key: `codex:${String(id)}`,
          headline: method.includes('command') ? `Run command: ${clip(command || '(command)', 120)}` : 'Apply file changes',
          details: [str(p.reason), str(p.cwd) && `in ${str(p.cwd)}`].filter(Boolean).join('\n'),
          options: [...ALLOW_DENY.slice(0, 1), { id: 'acceptForSession', label: 'Allow for this session', kind: 'allow_always' }, ALLOW_DENY[1]],
          answer: (opt) => reply({ decision: opt === 'accept' || opt === 'acceptForSession' ? opt : 'decline' }),
        },
      };
    }
    // A call to the research tools (their MCP server): the research runtime allows them, as the app does.
    if (method === 'mcpServer/elicitation/request' && str(p.serverName) === 'research')
      return { kind: 'blocked', what: 'a call to the research tools', key: `codex:${String(id)}`, call: { via: 'permit', answer: () => reply({ action: 'accept', content: {}, _meta: null }) } };
    if (method === 'mcpServer/elicitation/request') {
      const approval = elicitationApproval(p);
      if (approval)
        return {
          kind: 'request',
          request: {
            key: `codex:${String(id)}`,
            ...approval,
            answer: (opt) => reply(opt === 'accept' || opt === 'acceptForSession' ? { action: 'accept', content: {}, _meta: opt === 'acceptForSession' ? { persist: 'session' } : null } : { action: 'decline', content: null, _meta: null }),
          },
        };
    }
    return { kind: 'blocked', what: `a ${method} request`, key: `codex:${String(id)}` };
  }
  if (method === 'item/started') {
    const item = rec(p.item);
    const t = str(item.type);
    if (t === 'commandExecution') return { kind: 'activity', text: `Run: ${clip(str(item.command), 100)}`, tool: 'execute' };
    if (t === 'fileChange') return { kind: 'activity', text: 'Editing files', tool: 'edit' };
  }
  if (method === 'item/completed' && str(rec(p.item).type) === 'agentMessage') {
    const text = str(rec(p.item).text).trim();
    if (text) return { kind: 'activity', text: clip(text.replace(/\s+/g, ' '), 140) };
  }
  return undefined;
}

function acpLine(m: Rec): AwayEvent | undefined {
  const method = str(m.method);
  const hasId = typeof m.id === 'string' || typeof m.id === 'number';
  const result = rec(m.result);
  if (hasId && !method && typeof result.stopReason === 'string') return { kind: 'done', ok: result.stopReason !== 'refusal' };
  if (hasId && method === 'session/request_permission') {
    const p = rec(m.params);
    const id = m.id as string | number;
    // A call to the research tools the app served (as the CLI names them: research_record, mcp_research_research_record):
    // it needs the app, which allows its own tools without asking.
    const named = [str(rec(p.toolCall).title), str(rec(p.toolCall).name)].map((n) => n.trim());
    const options = arr(p.options)
      .map(rec)
      .map((o) => ({ id: str(o.optionId), label: str(o.name) || str(o.optionId), kind: (str(o.kind).startsWith('reject') ? 'reject_once' : str(o.kind) === 'allow_always' ? 'allow_always' : 'allow_once') as AwayOption['kind'] }))
      .filter((o) => o.id);
    if (named.some((n) => /(?:^|[\s_./:])(mcp_+research_+)?(research|monitor)_[a-z_]+$/i.test(n))) {
      const allow = options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.kind === 'allow_always');
      return {
        kind: 'blocked',
        what: 'a call to the tools the app provides (research)',
        key: `acp:${String(id)}`,
        ...(allow ? { call: { via: 'permit' as const, answer: () => JSON.stringify({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId: allow.id } } }) } } : {}),
      };
    }
    const tool = rec(p.toolCall);
    const kind = str(tool.kind);
    const asked: ToolAsked = { kind, ...(kind === 'execute' ? { command: toolCommand({ title: str(tool.title), rawInput: tool.rawInput }) } : {}) };
    const offered = options.length ? options : ALLOW_DENY;
    const allowId = (offered.find((o) => o.kind === 'allow_once') ?? offered.find((o) => o.kind === 'allow_always'))?.id;
    const program = allowId ? programOption(asked, offered.some((o) => o.kind === 'allow_always')) : undefined;
    return {
      kind: 'request',
      request: {
        key: `acp:${String(id)}`,
        headline: clip(str(tool.title) || 'Allow this?', 140),
        details: '',
        options: program ? [...offered, program] : offered,
        tool: asked,
        // "Allow this program for this session" is the agent's allow (the app keeps the program).
        answer: (opt) => {
          const pick = allowedProgram(opt) ? allowId : opt;
          return JSON.stringify({ jsonrpc: '2.0', id, result: { outcome: pick && options.some((o) => o.id === pick) ? { outcome: 'selected', optionId: pick } : { outcome: 'cancelled' } } });
        },
      },
    };
  }
  if (hasId && method) return { kind: 'blocked', what: `a ${method} request`, key: `acp:${String(m.id)}` };
  if (method === 'session/update') {
    const u = rec(rec(m.params).update);
    const kind = str(u.sessionUpdate);
    if (kind === 'tool_call') return { kind: 'activity', text: clip(str(u.title) || 'Using a tool', 120), tool: str(u.kind) || 'other' };
    if (kind === 'agent_message_chunk') {
      const text = str(rec(u.content).text).trim();
      if (text) return { kind: 'activity', text: clip(text.replace(/\s+/g, ' '), 140) };
    }
  }
  return undefined;
}

/**
 * Reads a run's new output: the events it holds, in order, and what is left of an unfinished last line
 * (kept for the next read).
 */
export function readOutput(protocol: RunProtocol, carry: string, output: string): { events: AwayEvent[]; carry: string } {
  const text = carry + output;
  const lines = text.split('\n');
  const rest = lines.pop() ?? '';
  const events = lines.map((l) => (l.trim() ? readLine(protocol, l) : undefined)).filter((e): e is AwayEvent => !!e);
  return { events, carry: rest };
}

/** Incremental transcript updates parsed from a detached run's output while it is still running. */
export type AwayTranscriptEvent =
  | { kind: 'assistant_text'; text: string; append?: boolean }
  | { kind: 'user_text'; text: string }
  | { kind: 'tool_start'; callId?: string; name: string; label: string; toolKind: ToolCallInfo['kind']; command?: string }
  | { kind: 'tool_end'; callId?: string; status: 'completed' | 'failed'; output?: string };

function asToolKind(k: string): ToolCallInfo['kind'] {
  if (k === 'read' || k === 'edit' || k === 'delete' || k === 'move' || k === 'search' || k === 'execute' || k === 'think' || k === 'fetch') return k;
  return 'other';
}

/** Extracts live transcript entries from one JSON line of a detached run's stdout (for live catch-up before the turn ends). */
export function readTranscriptEvents(protocol: RunProtocol, line: string): AwayTranscriptEvent[] {
  let m: Rec;
  try {
    m = rec(JSON.parse(line));
  } catch {
    return [];
  }
  const out: AwayTranscriptEvent[] = [];
  if (protocol === 'claude') {
    const type = str(m.type);
    if (type === 'assistant') {
      for (const b of arr(rec(m.message).content).map(rec)) {
        if (b.type === 'text' && str(b.text).trim()) out.push({ kind: 'assistant_text', text: str(b.text) });
        else if (b.type === 'tool_use') {
          const name = str(b.name) || 'tool';
          const input = rec(b.input);
          const cmd = str(input.command);
          const what = cmd || str(input.file_path) || str(input.pattern) || str(input.url) || str(input.query);
          out.push({
            kind: 'tool_start',
            ...(str(b.id) ? { callId: str(b.id) } : {}),
            name,
            label: `${name}${what ? `: ${clip(what, 120)}` : ''}`,
            toolKind: asToolKind(claudeToolKind(name)),
            ...(cmd ? { command: cmd } : {}),
          });
        }
      }
    } else if (type === 'user') {
      const content = rec(m.message).content;
      if (typeof content === 'string' && content.trim()) {
        out.push({ kind: 'user_text', text: content.trim() });
      } else {
        for (const b of arr(content).map(rec)) {
          if (b.type === 'tool_result' && str(b.tool_use_id)) {
            const raw = typeof b.content === 'string' ? b.content : arr(b.content).map((x) => str(rec(x).text)).filter(Boolean).join('\n');
            out.push({ kind: 'tool_end', callId: str(b.tool_use_id), status: b.is_error === true ? 'failed' : 'completed', ...(raw ? { output: clip(raw, 2000) } : {}) });
          } else if (b.type === 'text' && str(b.text).trim()) {
            out.push({ kind: 'user_text', text: str(b.text).trim() });
          }
        }
      }
    }
    return out;
  }
  if (protocol === 'codex') {
    const method = str(m.method);
    const item = rec(rec(m.params).item);
    const t = str(item.type);
    const id = str(item.id) || undefined;
    if (method === 'item/started') {
      if (t === 'commandExecution') {
        const cmd = str(item.command);
        out.push({ kind: 'tool_start', ...(id ? { callId: id } : {}), name: 'Bash', label: `Run: ${clip(cmd || '(command)', 120)}`, toolKind: 'execute', ...(cmd ? { command: cmd } : {}) });
      } else if (t === 'fileChange') {
        out.push({ kind: 'tool_start', ...(id ? { callId: id } : {}), name: 'Edit', label: 'Editing files', toolKind: 'edit' });
      }
    } else if (method === 'item/completed') {
      if (t === 'agentMessage' && str(item.text).trim()) out.push({ kind: 'assistant_text', text: str(item.text) });
      else if (t === 'commandExecution' || t === 'fileChange') {
        const failed = str(item.status) === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0);
        const output = str(item.aggregatedOutput) || str(item.output);
        out.push({ kind: 'tool_end', ...(id ? { callId: id } : {}), status: failed ? 'failed' : 'completed', ...(output ? { output: clip(output, 2000) } : {}) });
      }
    }
    return out;
  }
  // ACP (Antigravity, OpenCode, …)
  if (str(m.method) === 'session/update') {
    const u = rec(rec(m.params).update);
    const kind = str(u.sessionUpdate);
    if (kind === 'agent_message_chunk') {
      const text = str(rec(u.content).text);
      if (text) out.push({ kind: 'assistant_text', text, append: true });
    } else if (kind === 'tool_call') {
      const callId = str(u.toolCallId) || undefined;
      const toolKind = asToolKind(str(u.kind));
      const cmd = toolKind === 'execute' ? toolCommand({ title: str(u.title), rawInput: u.rawInput }) : undefined;
      out.push({ kind: 'tool_start', ...(callId ? { callId } : {}), name: str(u.name) || str(u.title) || 'tool', label: clip(str(u.title) || 'Using a tool', 120), toolKind, ...(cmd ? { command: cmd } : {}) });
    } else if (kind === 'tool_call_update') {
      const callId = str(u.toolCallId) || undefined;
      const status = str(u.status);
      if (status === 'completed' || status === 'failed') {
        out.push({ kind: 'tool_end', ...(callId ? { callId } : {}), status });
      }
    }
  }
  return out;
}
