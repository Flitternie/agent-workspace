// Pi speaks newline-delimited RPC. This Node peer lives next to Pi (including on SSH)
// and exposes the same subset of ACP used by the desktop and the detached runtime.
// Only the app's extension is loaded. It never stores a grant or a bridge token.
const extension = String.raw`export default function workspace(pi) {
  pi.on('tool_call', async (event, ctx) => {
    if (tools.some((t) => t.name === event.toolName)) return;
    const request = { name: event.toolName, id: event.toolCallId, input: event.input };
    if (!(await ctx.ui.confirm('amw-permission', JSON.stringify(request))))
      return { block: true, reason: 'Permission denied by Agent Workspace' };
  });
  for (const t of tools)
    pi.registerTool({
      name: t.name,
      label: t.name,
      description: t.description,
      parameters: t.inputSchema,
      async execute(id, args, signal, update, ctx) {
        const result = await ctx.ui.input('amw-call', JSON.stringify({ name: t.name, arguments: args }));
        if (!result) throw new Error('Workspace tool cancelled');
        const response = JSON.parse(result);
        if (response.isError) throw new Error(response.content.map((c) => c.text).join('\n'));
        return { content: response.content, details: {} };
      },
    });
  pi.registerCommand('amw-check', { description: 'Agent Workspace bridge', handler: async () => {} });
}
`;

export const PI_RPC = String.raw`
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const extension = ${JSON.stringify(extension)};
const sessions = new Map(),
  closes = new Set(),
  approvals = new Map(),
  children = new Set();
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
let seq = 0;
function peer(cmd, args, cwd, env, onEvent, onExit) {
  const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
  children.add(child);
  const calls = new Map();
  const write = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');
  const end = (error) => {
    if (!children.delete(child)) return;
    for (const call of calls.values()) call.reject(error);
    calls.clear();
    onExit?.(error);
  };
  child.on('error', end);
  child.stdin.on('error', (error) => {
    child.kill();
    end(error);
  });
  child.on('exit', (code) => end(new Error(path.basename(cmd) + ' exited: ' + code)));
  createInterface({ input: child.stdout }).on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const req = calls.get(msg.id);
    if (req && (msg.type === 'response' || 'result' in msg || 'error' in msg)) {
      calls.delete(msg.id);
      if (msg.error || msg.success === false) req.reject(new Error(msg.error?.message || msg.error || 'RPC failed'));
      else req.resolve(msg.result ?? msg.data ?? {});
    } else if (onEvent) onEvent(msg);
  });
  return {
    write,
    stop: () => child.kill(),
    call: (obj) =>
      new Promise((resolve, reject) => {
        if (!children.has(child)) return reject(new Error('RPC disconnected'));
        const id = String(++seq);
        calls.set(id, { resolve, reject });
        write({ ...obj, id });
      }),
  };
}
// Read bounded headers for discovery. Let Pi replay only the active branch on resume.
function history(cwd, wanted) {
  const root =
    process.env.PI_CODING_AGENT_SESSION_DIR ||
    path.join(process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent'), 'sessions');
  const out = [];
  if (!fs.existsSync(root)) return out;
  for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, dir.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl') || (wanted && !entry.name.endsWith('_' + wanted + '.jsonl')))
        continue;
      const file = path.join(root, dir.name, entry.name);
      let fd;
      try {
        fd = fs.openSync(file, 'r');
        const head = Buffer.alloc(16384);
        const [first, ...lines] = head.toString('utf8', 0, fs.readSync(fd, head)).split('\n');
        const h = JSON.parse(first);
        if (h.type !== 'session' || !h.id || (cwd && h.cwd !== cwd) || (wanted && h.id !== wanted)) continue;
        const user = lines.find((l) => l.includes('"role":"user"'));
        let title;
        try {
          const c = JSON.parse(user).message.content;
          title = (typeof c === 'string' ? c : c.find((x) => x.type === 'text')?.text)?.slice(0, 120);
        } catch {}
        out.push({ file, sessionId: h.id, cwd: h.cwd, title, updatedAt: fs.fstatSync(fd).mtime.toISOString() });
        if (wanted) return out;
      } catch {
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
// Keep original paths and commands so the existing classifier and session grants apply.
const kinds = { read: 'read', bash: 'execute', edit: 'edit', write: 'edit' };
function tool(id, name, input) {
  return {
    toolCallId: id,
    name,
    title: name,
    kind: kinds[name] || 'other',
    rawInput: input,
    locations: input?.path ? [{ path: input.path }] : [],
  };
}
async function open(p) {
  const file = p.sessionId && history(p.cwd, p.sessionId)[0]?.file;
  if (p.sessionId && !file) throw new Error('Pi session not found for this folder');
  if (p.sessionId && sessions.has(p.sessionId)) throw new Error('Session already open');
  // Each Pi process gets its own extension. Tool schemas go in the file, credentials stay in the MCP child.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amw-pi-'));
  const ext = path.join(dir, 'bridge.mjs');
  let pi,
    mcp,
    id,
    turn,
    closed = false;
  const close = (reason = new Error('Pi disconnected')) => {
    if (closed) return;
    closed = true;
    turn?.reject(reason);
    sessions.delete(id);
    closes.delete(close);
    for (const [key, a] of approvals) if (a.id === id) approvals.delete(key);
    pi?.stop();
    mcp?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  closes.add(close);
  const update = (u) => send({ method: 'session/update', params: { sessionId: id, update: u } });
  const chunk = (sessionUpdate, text) => {
    if (text) update({ sessionUpdate, content: { type: 'text', text } });
  };
  try {
    const server = p.mcpServers?.[0];
    let tools = [];
    if (server) {
      mcp = peer(server.command, server.args, p.cwd, {
        ...process.env,
        ...Object.fromEntries(server.env.map((e) => [e.name, e.value])),
      });
      const call = (method, params) => mcp.call({ jsonrpc: '2.0', method, params });
      await call('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'workspace', version: '1' },
      });
      tools = (await call('tools/list', {})).tools;
    }
    fs.writeFileSync(ext, 'const tools=' + JSON.stringify(tools) + ';\n' + extension, { mode: 0o600 });
    const builtin = p.readOnly ? ['read'] : ['read', 'bash', 'edit', 'write'];
    const args = [
      '--mode',
      'rpc',
      '--no-themes',
      '--no-extensions',
      '--no-mcp',
      '--no-approve',
      '-e',
      ext,
      '--tools',
      builtin.concat(tools.map((t) => t.name)).join(','),
    ];
    if (file) args.push('--session', file);
    if (p.skillsRoot && fs.existsSync(p.skillsRoot)) args.push('--skill', p.skillsRoot);
    const env = { ...process.env, PI_SKIP_VERSION_CHECK: '1' };
    delete env.AMW_MCP_URL;
    delete env.AMW_MCP_TOKEN;
    delete env.ELECTRON_RUN_AS_NODE;
    function event(e) {
      // RPC UI requests travel on Pi's private pipe. Only the injected extension can make bridge calls.
      if (e.type === 'extension_ui_request') {
        const answer = (data) => pi.write({ type: 'extension_ui_response', id: e.id, ...data });
        try {
          if (e.method === 'confirm' && e.title === 'amw-permission' && turn && !turn.cancelled) {
            const t = JSON.parse(e.message);
            if (!builtin.includes(t.name)) return answer({ confirmed: false });
            const key = ++seq;
            approvals.set(key, { id, answer });
            return send({
              id: key,
              method: 'session/request_permission',
              params: {
                sessionId: id,
                toolCall: tool(t.id, t.name, t.input),
                options: [
                  { optionId: 'allow', kind: 'allow_once', name: 'Allow once' },
                  { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
                ],
              },
            });
          }
          if (e.method === 'input' && e.title === 'amw-call' && turn && !turn.cancelled) {
            const params = JSON.parse(e.placeholder);
            if (tools.some((t) => t.name === params.name)) {
              mcp.call({ jsonrpc: '2.0', method: 'tools/call', params }).then(
                (result) => answer({ value: JSON.stringify(result) }),
                () => answer({ cancelled: true }),
              );
              return;
            }
          }
        } catch {}
        if (['confirm', 'select', 'editor', 'input'].includes(e.method)) answer({ cancelled: true });
      }
      if (!turn) return;
      const delta = e.assistantMessageEvent;
      if (delta?.type === 'text_delta') chunk('agent_message_chunk', delta.delta);
      if (delta?.type === 'thinking_delta') chunk('agent_thought_chunk', delta.delta);
      if (e.type === 'tool_execution_start')
        update({ sessionUpdate: 'tool_call', ...tool(e.toolCallId, e.toolName, e.args), status: 'in_progress' });
      if (e.type === 'tool_execution_end')
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId: e.toolCallId,
          status: e.isError ? 'failed' : 'completed',
          rawOutput: e.result,
          content: (e.result?.content || []).filter((c) => c.type === 'text').map((content) => ({ type: 'content', content })),
        });
      if (e.type === 'message_end' && e.message?.role === 'assistant') {
        turn.error = e.message.errorMessage;
        const u = e.message.usage;
        if (u)
          update({ sessionUpdate: 'usage_update', used: u.input + u.output + u.cacheRead + u.cacheWrite, size: turn.context });
      }
      if (e.type === 'agent_settled') {
        const current = turn;
        turn = undefined;
        if (current.error && !current.cancelled) current.reject(new Error(current.error));
        else current.resolve({ stopReason: current.cancelled ? 'cancelled' : 'end_turn' });
      }
    }
    let executable = process.argv[1] || 'pi';
    if (process.platform === 'win32' && /\.cmd$/i.test(executable)) {
      // Run npm's Pi entry directly, without passing user paths to cmd.exe.
      args.unshift(
        path.join(path.dirname(executable), 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js'),
      );
      executable = process.execPath;
      env.ELECTRON_RUN_AS_NODE = '1';
    }
    pi = peer(executable, args, p.cwd, env, event, (error) => {
      const active = id && sessions.has(id);
      close(error);
      if (active && !sessions.size) shutdown();
    });
    const rpc = (type, data) => pi.call({ type, ...data });
    const commands = (await rpc('get_commands')).commands;
    // The extension registers this marker last. Never send a prompt if loading failed.
    if (!commands.some((c) => c.name === 'amw-check' && c.source === 'extension')) throw new Error('Pi workspace approval extension failed to load');
    const models = (await rpc('get_available_models')).models;
    if (p.model) {
      const model = models.find((m) => m.provider + '/' + m.id === p.model);
      if (!model) throw new Error('Unavailable Pi model: ' + p.model);
      await rpc('set_model', { provider: model.provider, modelId: model.id });
    }
    let state = await rpc('get_state');
    let levels = (await rpc('get_available_thinking_levels')).levels;
    id = state.sessionId;
    if (!id || (p.sessionId && p.sessionId !== id)) throw new Error('Pi did not resume the requested session');
    if (!state.model) throw new Error('Configure Pi with /login before starting a conversation.');
    update({
      sessionUpdate: 'available_commands_update',
      availableCommands: commands.filter((c) => c.name !== 'amw-check').map(({ name, description }) => ({ name, description })),
    });
    function config() {
      const options = [
        {
          id: 'model',
          name: 'Model',
          type: 'select',
          category: 'model',
          currentValue: state.model.provider + '/' + state.model.id,
          options: models.map((m) => ({ value: m.provider + '/' + m.id, name: m.provider + '/' + m.name })),
        },
      ];
      if (state.model.reasoning)
        options.push({
          id: 'thought_level',
          name: 'Thinking',
          type: 'select',
          category: 'thought_level',
          currentValue: state.thinkingLevel,
          options: levels.map((value) => ({ value, name: value })),
        });
      return { sessionId: id, configOptions: options };
    }
    if (file) {
      for (const m of (await rpc('get_messages')).messages) {
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        const text =
          typeof m.content === 'string'
            ? m.content
            : m.content
                .filter((c) => c.type === 'text')
                .map((c) => c.text)
                .join('');
        chunk(m.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', text);
      }
    }
    sessions.set(id, async (method, params) => {
      if (method === 'session/close') {
        close();
        return {};
      }
      if (method === 'session/cancel') {
        if (turn) turn.cancelled = true;
        for (const [key, a] of approvals)
          if (a.id === id) {
            approvals.delete(key);
            a.answer({ confirmed: false });
          }
        return rpc('abort');
      }
      if (method === 'session/set_config_option') {
        if (params.configId === 'model') {
          const model = models.find((m) => m.provider + '/' + m.id === params.value);
          if (!model) throw new Error('Unknown Pi model');
          await rpc('set_model', { provider: model.provider, modelId: model.id });
        } else await rpc('set_thinking_level', { level: params.value });
        state = await rpc('get_state');
        levels = (await rpc('get_available_thinking_levels')).levels;
        return config();
      }
      if (method !== 'session/prompt' || turn) throw new Error('Unexpected or concurrent request: ' + method);
      const message = params.prompt
        .map((b) => (b.type === 'text' ? b.text : b.type === 'resource_link' ? b.uri : ''))
        .filter(Boolean)
        .join('\n');
      const images = params.prompt.filter((b) => b.type === 'image');
      return new Promise((resolve, reject) => {
        turn = { resolve, reject, context: state.model.contextWindow };
        rpc('prompt', { message, images })
          .then((result) => {
            if (result.disposition === 'handled' && turn?.resolve === resolve) {
              turn = undefined;
              resolve({ stopReason: 'end_turn' });
            }
          })
          .catch((error) => {
            if (turn?.reject === reject) {
              turn = undefined;
              reject(error);
            }
          });
      });
    });
    return config();
  } catch (error) {
    close(error);
    throw error;
  }
}
async function handle({ method, params: p }) {
  if (method === 'initialize')
    return {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true },
        sessionCapabilities: { list: {}, close: {} },
      },
    };
  if (method === 'session/list') {
    const rows = history(p.cwd);
    const start = Number(p.cursor) || 0;
    return {
      sessions: rows.slice(start, start + 100).map(({ file, ...s }) => s),
      nextCursor: start + 100 < rows.length ? String(start + 100) : undefined,
    };
  }
  if (method === 'session/new' || method === 'session/load') return open(p);
  const session = sessions.get(p.sessionId);
  if (!session) throw new Error('Pi session disconnected');
  return session(method, p);
}
createInterface({ input: process.stdin })
  .on('line', (line) => {
    const m = JSON.parse(line);
    if (!m.method) {
      const pending = approvals.get(m.id);
      approvals.delete(m.id);
      const o = m.result?.outcome;
      pending?.answer({ confirmed: o?.outcome === 'selected' && o.optionId === 'allow' });
      return;
    }
    handle(m).then(
      (result) => {
        if (m.id != null) send({ id: m.id, result });
      },
      (e) => {
        if (m.id != null) send({ id: m.id, error: { code: -32603, message: e.message } });
      },
    );
  })
  .on('close', shutdown);
function shutdown() {
  for (const close of closes) close();
  for (const child of children) child.kill();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
`;
