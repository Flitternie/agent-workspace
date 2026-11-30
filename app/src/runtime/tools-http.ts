// The research tools over HTTP on this machine's loopback, for the MCP bridges of the agents here (the Python
// bridge falls back to it when the app cannot be reached): GET /tools?task=<id>, POST /call {task, name,
// arguments}. Its port and token are in tools.json (readable by this user only).
import { chmodSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { HostResearch } from './host';

export async function serveTools(host: HostResearch, file: string): Promise<{ port: number; close: () => void }> {
  const token = randomBytes(24).toString('hex');
  const server = createServer((req, res) => {
    const reply = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'unauthorized' });
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/tools') {
      const task = url.searchParams.get('task') ?? '';
      if (!host.findTaskById(task)) return reply(404, { error: 'unknown agent' });
      return reply(200, host.list(task));
    }
    if (req.method !== 'POST' || url.pathname !== '/call') return reply(404, { error: 'not found' });
    let body = '';
    req.on('data', (d: Buffer) => {
      body += d.toString();
      if (body.length > 1_000_000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const { task, name, arguments: args } = JSON.parse(body) as { task: string; name: string; arguments: Record<string, unknown> };
        if (!host.findTaskById(task)) return reply(200, { text: 'This agent is not in a research on this machine.', isError: true });
        reply(200, await host.call(task, name, args ?? {}));
      } catch (error) {
        reply(200, { text: (error as Error).message || String(error), isError: true });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  writeFileSync(file, JSON.stringify({ port, token }), { mode: 0o600 });
  chmodSync(file, 0o600);
  return { port, close: () => server.close() };
}
