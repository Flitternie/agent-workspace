import { z } from 'zod';
import type { Task } from '../shared/types';
import { awaitingTeamLead, mainRow, type Monitor, type MonitorReading } from '../shared/monitors';
import type { WorkspaceTool } from './main-agent';

/** What the monitor tools need from the workspace. */
export interface MonitorHost {
  monitorCreate(i: { title: string; command: string; host?: string; cwd?: string; intervalSec?: number; taskId?: string; stallMin?: number; wake?: boolean; by?: 'user' | 'agent'; caller?: string }): Monitor;
  monitorUpdate(id: string, patch: Partial<Monitor>, by?: 'user' | 'agent', caller?: string): Monitor;
  monitorDelete(id: string): void;
  snapshot(): { monitors?: Monitor[]; monitorReadings?: Record<string, MonitorReading> };
  findAgent?(name: string): Task | undefined;
}

const OUTPUT = [
  'The command runs with the login shell in the agent’s folder on its machine (a shell line, a script, curl: anything) and must finish within 20 s.',
  'What it prints is shown: a number ("12345"), progress ("12345/50000"), plain text (its last lines), or one JSON line:',
  '{"label":"Queries","value":12345,"max":50000,"unit":"q","status":"ok"} or {"items":[{"label":"GPU 0","value":71,"max":80,"unit":"GB"},…],"text":"…"}.',
  'status is ok | warn | error | done; a value reaching max counts as done.',
].join(' ');

function describe(m: Monitor, r?: MonitorReading): string {
  const main = mainRow(r?.view);
  const state = awaitingTeamLead(m) ? 'waiting for the team lead' : !m.approved ? 'waiting for the user to allow it' : m.paused ? 'paused' : r ? (r.ok ? 'running' : `failing: ${r.error ?? ''}`) : 'starting';
  const value = main ? ` — ${main.value}${main.max ? `/${main.max}` : ''}${main.unit ? ` ${main.unit}` : ''}` : '';
  return `- "${m.title}" every ${m.intervalSec}s (${state})${value}${r?.alert ? ` [${r.alert}]` : ''}\n  $ ${m.command}`;
}

/**
 * Monitors as tools. An agent's (`taskId`): its own monitors, shown with it, run in its folder on its machine.
 * The main agent's: its own (a machine's GPU, a disk) or any agent's. The user can pin any of them to the sidebar.
 */
export function monitorTools(host: MonitorHost, scope: { kind: 'agent' | 'main'; taskId: string }): WorkspaceTool[] {
  const forMain = scope.kind === 'main';
  /** Who calls (the user may have asked it for a monitor: then it runs without asking back). */
  const caller = scope.kind === 'main' ? 'main' : scope.taskId;
  const owner = (args: Record<string, unknown>): string => {
    if (!forMain || !args.agent) return scope.taskId;
    const t = host.findAgent?.(String(args.agent));
    if (!t) throw new Error(`No agent named "${String(args.agent)}".`);
    return t.taskId;
  };
  const mine = (taskId: string) => (host.snapshot().monitors ?? []).filter((m) => m.taskId === taskId);
  const target = forMain
    ? {
        agent: z.string().optional().describe('The agent it belongs to (shown with it, run in its folder on its machine). Leave out for your own (run on this computer, or on `host`).'),
        host: z.string().optional().describe('Your own: the SSH host to run it on (leave out for this computer).'),
      }
    : {};
  return [
    {
      name: 'monitor_watch',
      description: [
        forMain
          ? 'Keep an eye on something for the user: a long job’s progress, a GPU, a disk, a queue, a service. The app runs a command on a schedule and shows what it prints, live.'
          : 'Keep an eye on a long-running job you started (a batch over many items, a training run, a crawl): the app runs a command on a schedule and shows what it prints with you, live, after your turn ends. Use it only for work that runs on its own for many minutes, not for quick commands.',
        OUTPUT,
        'The same title replaces that monitor. Prefer lightweight read-only commands such as wc -l < results.jsonl, tail -n 1 progress.log, or nvidia-smi. Monitors start running automatically unless a command looks destructive.',
      ].join(' '),
      schema: z.object({
        title: z.string().describe('Short, what it watches ("Queries processed", "GPU memory").'),
        command: z.string().describe('The command whose output is shown (e.g. echo "$(wc -l < out.jsonl)/50000").'),
        interval_seconds: z.number().int().min(5).optional().describe('How often it runs (default 30).'),
        stall_minutes: z.number().int().min(0).optional().describe('Flag it as stalled when its value (with a max) stops changing this long (default 15; 0: never).'),
        ...(forMain ? {} : { wake_on_alert: z.boolean().optional().describe('Tell you when it finishes, stalls, keeps failing or reports warn/error, so you can look into it (default true).') }),
        ...target,
      }),
      run: async (a) => {
        const taskId = owner(a);
        const existing = mine(taskId).find((m) => m.title.toLowerCase() === String(a.title).trim().toLowerCase());
        const fields = {
          title: String(a.title),
          command: String(a.command),
          ...(a.interval_seconds !== undefined ? { intervalSec: Number(a.interval_seconds) } : {}),
          stallMin: a.stall_minutes !== undefined ? Number(a.stall_minutes) : 15,
          ...(forMain ? {} : { wake: a.wake_on_alert !== false }),
        };
        if (existing) {
          const m = host.monitorUpdate(existing.id, fields, 'agent', caller);
          if (awaitingTeamLead(m)) return `Updated "${m.title}". Waiting for the team lead to review the monitor.`;
          if (m.approved) return `Updated "${m.title}": it runs every ${m.intervalSec}s and shows live with the agent.`;
          return `Updated "${m.title}". The user is asked to allow the new command before it runs.`;
        }
        const m = host.monitorCreate({ ...fields, taskId, ...(forMain && taskId === scope.taskId && a.host ? { host: String(a.host) } : {}), by: 'agent', caller });
        if (awaitingTeamLead(m)) return `Saved "${m.title}". Waiting for the team lead to review the monitor.`;
        if (m.approved) return `Saved "${m.title}": it runs every ${m.intervalSec}s and shows live with the agent (the user can also show it in the sidebar or on the agent’s card). Check it with monitor_list after a run; fix the command if it fails.`;
        return `Saved "${m.title}". The user is asked to allow it; then it runs every ${m.intervalSec}s and shows live with the agent (the user can also show it in the sidebar or on the agent’s card).`;
      },
    },
    {
      name: 'monitor_list',
      description: forMain ? 'List your monitors, or one agent’s, with their latest values.' : 'List your monitors with their latest values.',
      schema: z.object({ ...(forMain ? { agent: target.agent } : {}) }),
      run: async (a) => {
        const s = host.snapshot();
        const list = mine(owner(a));
        return list.length ? list.map((m) => describe(m, s.monitorReadings?.[m.id])).join('\n') : 'No monitors.';
      },
    },
    {
      name: 'monitor_remove',
      description: 'Stop and remove a monitor (by its title), when what it watched is over.',
      schema: z.object({ title: z.string(), ...(forMain ? { agent: target.agent } : {}) }),
      run: async (a) => {
        const m = mine(owner(a)).find((x) => x.title.toLowerCase() === String(a.title).trim().toLowerCase());
        if (!m) return `No monitor titled "${String(a.title)}".`;
        host.monitorDelete(m.id);
        return `Removed "${m.title}".`;
      },
    },
  ];
}
