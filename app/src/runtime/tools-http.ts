// The research tools over HTTP on this machine's loopback: what the agents here reach through their MCP
// server (the Python bridge each CLI starts natively): GET /tools?task=<id>, POST /call {task, name, arguments}.
// Its port and token are in tools.json (readable by this user only). While the app is linked (control.ts), each
// request is the app's to answer; otherwise the runtime answers it (host.ts).
import { chmodSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { HostResearch } from './host';
import type { DesktopLink } from './control';

const READ_ONLY_TOOLS = ['research_overview', 'research_read', 'research_approvals', 'research_members', 'research_usage', 'monitor_list'];

function matchesToolName(raw: string, tool: string): boolean {
  const n = raw.trim();
  return n === tool || n.endsWith(`_${tool}`) || n.endsWith(`__${tool}`) || n.endsWith(`/${tool}`) || n.endsWith(`.${tool}`) || n.endsWith(`:${tool}`);
}

function isReadOnlyTool(name: string, args: Record<string, unknown>): boolean {
  if (READ_ONLY_TOOLS.some((t) => matchesToolName(name, t))) return true;
  if (matchesToolName(name, 'research_notes') && (args.action === undefined || args.action === 'read')) return true;
  return false;
}

export async function serveTools(host: HostResearch, file: string, link?: DesktopLink): Promise<{ port: number; close: () => void }> {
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
      return void (async () => {
        if (link?.linked && (await link.ensureAlive())) {
          try {
            return reply(200, await link.request('tools', { task }, 10_000));
          } catch {
            /* fall back to host */
          }
        }
        return host.findTaskById(task) ? reply(200, host.list(task)) : reply(404, { error: 'unknown agent' });
      })();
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
        // Probe half-open SSH links before dispatching so a local disconnect falls back locally within seconds instead of hanging.
        if (link?.linked && (await link.ensureAlive())) {
          try {
            return reply(200, await link.request<{ text: string; isError?: boolean }>('call', { task, name, arguments: args ?? {} }));
          } catch (error) {
            if (/went away during/.test((error as Error).message) && !isReadOnlyTool(name, args ?? {})) {
              return reply(200, { text: 'The app went away during this call; call it again.', isError: true });
            }
          }
        }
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
  const tmp = `${file}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ port, token }), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  return { port, close: () => server.close() };
}
