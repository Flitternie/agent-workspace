#!/usr/bin/env node
// Small RPC peer that loads the actual injected extension, without a model or network.
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const send = (event) => console.log(JSON.stringify(event));
const tools = new Map();
const handlers = new Map();
const commands = [];
const pending = new Map();
const ui = {
  confirm: (title, message) => ask({ method: 'confirm', title, message }),
  input: (title, placeholder) => ask({ method: 'input', title, placeholder }),
};
function ask(request) {
  const id = randomUUID();
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ type: 'extension_ui_request', id, ...request });
  });
}
const model = { id: 'fixture', provider: 'test', name: 'Fixture', reasoning: true };
const builtins = process.argv[process.argv.indexOf('--tools') + 1].split(',');
if (!process.env.FAKE_PI_SKIP_EXTENSION) {
  const ext = await import(pathToFileURL(process.argv[process.argv.indexOf('-e') + 1]).href);
  ext.default({
    registerCommand: (name) => commands.push({ name, source: 'extension' }),
    registerTool: (tool) => tools.set(tool.name, tool),
    on: (name, handle) => handlers.set(name, handle),
  });
}
async function prompt(name) {
  const toolCallId = randomUUID();
  const request = { toolName: name, input: name === 'bash' ? { command: 'git --version' } : { path: 'file.txt', content: 'proposed' }, toolCallId };
  const result = await handlers.get('tool_call')(request, { ui });
  let delta = result?.block ? 'blocked' : 'allowed';
  if (tools.has(name) && !result?.block) {
    const response = await tools.get(name).execute(toolCallId, {}, undefined, undefined, { ui });
    delta = response.content[0].text;
  }
  if (name === 'read') delta = builtins.join(',');
  send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } });
  send({ type: 'agent_settled' });
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const { type, id, message, value, confirmed } = JSON.parse(line);
  if (type === 'extension_ui_response') {
    pending.get(id)?.(value ?? confirmed);
    pending.delete(id);
    return;
  }
  const data = {
    get_commands: { commands },
    get_available_models: { models: [model] },
    get_state: { model, sessionId: 'pi-fixture', thinkingLevel: 'low' },
    get_available_thinking_levels: { levels: ['low', 'high'] },
  }[type];
  send({ type: 'response', id, success: true, data });
  if (type === 'prompt') void prompt(message.trim().split('\n').at(-1));
});
