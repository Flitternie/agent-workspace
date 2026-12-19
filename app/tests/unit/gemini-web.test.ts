import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { askGeminiWeb, geminiLabels } from '../../src/main/gemini-web';
import { ipcSchemas } from '../../src/shared/ipc';
import type { GeminiWebModel } from '../../src/shared/types';
import { Workspace } from '../../src/main/workspace';
import { MockAdapter } from '../../src/main/providers/mock';

let ws: Workspace;
afterEach(async () => { await ws?.shutdown(); });

async function start(bridge?: (prompt: string, model: GeminiWebModel) => Promise<string>) {
  const dataDir = mkdtempSync(join(tmpdir(), 'amw-web-'));
  const mock = new MockAdapter(join(dataDir, 'mock'), 5);
  const sessions = vi.spyOn(mock, 'createSession');
  ws = new Workspace({ dataDir, adapters: { mock }, geminiWeb: bridge });
  const project = await ws.addProject(mkdtempSync(join(tmpdir(), 'amw-project-')), 'sample');
  const task = await ws.createTask({ projectId: project.projectId, provider: 'mock', title: 'review', name: 'sample', isolate: false });
  await ws.send(task.taskId, 'Ask Gemini Web', 'text');
  const tool = sessions.mock.calls[0][0].extraTools!.find((t) => t.name === 'request_gemini_web')!;
  return { tool, task };
}

it('can return a manually pasted answer without a bridge', async () => {
  const { task, tool } = await start();
  await tool.run({ prompt: 'Exact question' });
  const item = ws.snapshot().attention.find((a) => a.geminiWeb)!;
  expect(item.geminiWeb?.manual).toBe(true);
  const send = vi.spyOn(ws, 'send').mockResolvedValue({ ok: true, taskId: task.taskId });
  await expect(ws.reviewGeminiWeb({ attentionId: item.id, action: 'ask', model: 'Carbon' })).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  await ws.reviewGeminiWeb({ attentionId: item.id, action: 'paste', answer: 'Pasted text' });
  expect(send).toHaveBeenCalledWith(task.taskId, expect.stringContaining('Answer: Pasted text'), 'agent', { keepAsks: true });
});

it('rejects unsupported models and blank or oversized pastes at the desktop boundary', () => {
  const schema = ipcSchemas['attention:geminiWeb'];
  expect(schema.safeParse({ attentionId: 'a', action: 'ask', model: 'unknown' }).success).toBe(false);
  for (const answer of ['  ', 'x'.repeat(100001)]) {
    expect(schema.safeParse({ attentionId: 'a', action: 'paste', answer }).success).toBe(false);
  }
});

it('needs separate user actions to send and return, and keeps replies out of permissions', async () => {
  const bridge = vi.fn(async () => 'Answer\n\n---\nChat URL: test\nModel: Carbon\nActive Mode: Neon');
  const { task, tool } = await start(bridge);
  await expect(tool.run({ prompt: ' ' })).rejects.toThrow();
  await tool.run({ prompt: 'Question' });
  const item = ws.snapshot().attention.find((a) => a.geminiWeb)!;
  await expect(ws.reviewGeminiWeb({ attentionId: item.id, action: 'paste', answer: 'spoofed' })).rejects.toThrow();
  expect(bridge).not.toHaveBeenCalled();
  await expect(tool.run({ prompt: 'Another' })).rejects.toThrow();
  expect(await ws.answerFromMain(item.id, { answer: 'Yes' })).toContain('Only the user');
  await expect(ws.reviewGeminiWeb({ attentionId: item.id, action: 'return' })).rejects.toThrow();
  const send = vi.spyOn(ws, 'send').mockResolvedValue({ ok: true, taskId: task.taskId });
  await ws.reviewGeminiWeb({ attentionId: item.id, action: 'ask', model: 'Neon' });
  expect(bridge).toHaveBeenCalledWith('Question', 'Neon');
  expect(send).not.toHaveBeenCalled();
  expect(ws.snapshot().attention.find((a) => a.id === item.id)?.geminiWeb?.labels).toBe('Carbon · Neon');
  await expect(ws.reviewGeminiWeb({ attentionId: item.id, action: 'ask', model: 'Neon' })).rejects.toThrow();
  await ws.reviewGeminiWeb({ attentionId: item.id, action: 'return' });
  expect(send).toHaveBeenCalledWith(task.taskId, expect.stringContaining('Answer: Answer'), 'agent', { keepAsks: true });
  await expect(ws.reviewGeminiWeb({ attentionId: item.id, action: 'return' })).rejects.toThrow();
});

it('does not auto-retry failures or send a dismissed reply', async () => {
  const bridge = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('answer');
  const { tool } = await start(bridge);
  await tool.run({ prompt: 'Question' });
  const item = ws.snapshot().attention.find((a) => a.geminiWeb)!;
  await ws.reviewGeminiWeb({ attentionId: item.id, action: 'ask', model: 'Neon' });
  expect(bridge).toHaveBeenCalledTimes(1);
  expect(ws.snapshot().attention.find((a) => a.id === item.id)?.geminiWeb?.error).toBe('offline');
  const pending = ws.reviewGeminiWeb({ attentionId: item.id, action: 'ask', model: 'Neon' });
  ws.dismissAttention(item.id);
  await pending;
  await expect(ws.reviewGeminiWeb({ attentionId: item.id, action: 'return' })).rejects.toThrow();
  expect(geminiLabels('Model: Carbon')).toBe('');
});

it('calls only gemini_ask on a local stdio MCP server with a fresh tab', async () => {
  const script = join(mkdtempSync(join(tmpdir(), 'amw-stdio-')), 'server.cjs');
  writeFileSync(script, `
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      if (id == null) return;
      const result = method === 'initialize'
        ? {protocolVersion: params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'fake',version:'1'}}
        : {content:[{type:'text', text:JSON.stringify({method,params})}]};
      console.log(JSON.stringify({jsonrpc:'2.0', id, result}));
    });`);
  expect(JSON.parse(await askGeminiWeb(script, 'test', 'Carbon'))).toMatchObject({
    method: 'tools/call', params: { name: 'gemini_ask', arguments: { prompt: 'test', model: 'Carbon', newChat: true, openNewTab: true, focusTab: false } },
  });
});
