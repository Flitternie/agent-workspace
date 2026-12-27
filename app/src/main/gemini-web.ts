import { isAbsolute } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import type { GeminiWebModel } from '../shared/types';
import type { WorkspaceTool } from './main-agent';

const question = z.object({ prompt: z.string().trim().min(1).max(20_000) });

/** The agent can only draft a question. Only the desktop can release it. */
export function geminiTool(prepare: (prompt: string) => void): WorkspaceTool {
  return {
    name: 'request_gemini_web',
    description: 'When the user requests Gemini Web, prepare one standalone question for their review. Omit secrets and unrelated context. This does not send it. Wait for the user to return the answer.',
    schema: question,
    run: async (args) => {
      prepare(question.parse(args).prompt);
      return 'Waiting for desktop review. Nothing has been sent to Gemini. Do not poll or resubmit.';
    },
  };
}

/** Only the fixed gemini_ask tool is available. Neither the agent nor the renderer supplies the executable. */
export async function askGeminiWeb(script: string, prompt: string, model: GeminiWebModel): Promise<string> {
  if (!isAbsolute(script)) throw new Error('AMW_GEMINI_WEB_MCP must be an absolute path to mcp-stdio.js.');
  const client = new Client({ name: 'agent-workspace', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' }, stderr: 'ignore',
  });
  try {
    await client.connect(transport);
    const result = await client.callTool({
      name: 'gemini_ask',
      arguments: { prompt, model, newChat: true, openNewTab: true, focusTab: false, timeoutSeconds: 300 },
    }, undefined, { timeout: 315_000 });
    if (!Array.isArray(result.content)) throw new Error('Missing Gemini Web response.');
    const text = result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
    if (result.isError) throw new Error(text.slice(0, 500) || 'Gemini Web failed.');
    if (!text || text.length > 100_000) throw new Error('Empty or oversized Gemini Web response. Check the browser tab.');
    return text;
  } finally {
    await client.close();
  }
}

/** The bridge appends a tab report. Treat these fields as UI labels, never as model attestation. */
export function geminiLabels(answer: string): string {
  const footer = answer.split(/\r?\n---\r?\nChat URL: /).at(-1);
  if (!footer || footer === answer) return '';
  return [...footer.matchAll(/^(Model|Active Mode|Model Note): (.+)$/gm)].map((m) => m[2].trim()).join(' · ');
}
