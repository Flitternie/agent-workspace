// Monitors: something the user wants kept an eye on (a batch job's progress, a GPU, a disk, a queue),
// read by running a command now and then. The command can be anything (a shell line, a script, curl):
// the app only runs it, on this computer or the agent's host, and reads what it prints.
//
// What a command prints (stdout), from the simplest up:
//   12345                       a number
//   12345/50000                 progress (done/total)
//   any other text              shown as text (its last lines)
//   {"value": 71, "max": 80, "unit": "GB", "label": "Memory", "status": "warn"}
//   {"items": [{"label": "GPU 0", "value": 71, "max": 80, "unit": "GB"}, …], "text": "…"}
//   [{"label": …, "value": …}, …]   the same as {"items": […]}
// `total` is taken for `max`, `done` or `count` for `value`; `status` is ok | warn | error | done.

export type MonitorStatus = 'ok' | 'warn' | 'error' | 'done';

export interface Monitor {
  id: string;
  title: string;
  /** Run with the login shell, in `cwd`, on `host` (unset: this computer). */
  command: string;
  host?: string;
  cwd?: string;
  /** How often it runs (seconds). */
  intervalSec: number;
  /** The agent it belongs to (shown with it, run where it works). */
  taskId?: string;
  /** Also shown in the sidebar (with its agent's name), among the monitors pinned there. */
  pinned?: boolean;
  /** Also shown on its agent's card in the Overview. */
  onCard?: boolean;
  createdBy: 'user' | 'agent';
  /** A fresh request per command revision. Only the assigned team lead may decide it. */
  teamReview?: { request: string; lead: string; researchId: string; expiresAt: number };
  /** Scheduled execution is gated by user consent or the team monitor policy. */
  approved: boolean;
  paused?: boolean;
  /** No change in its main value for this long (minutes) is flagged as stalled (0: never). */
  stallMin?: number;
  /** An agent's monitor: its alerts (done, stalled, failing, warn/error) are also sent to the agent. */
  wake?: boolean;
  createdAt: string;
}

export function awaitingTeamLead(m: Monitor): boolean {
  return !m.approved && !!m.teamReview && m.teamReview.expiresAt > Date.now();
}

export interface MonitorRow {
  label?: string;
  value: number | string;
  max?: number;
  unit?: string;
  status?: MonitorStatus;
}

export interface MonitorView {
  rows: MonitorRow[];
  text?: string;
  status?: MonitorStatus;
}

export type MonitorAlert = 'done' | 'stalled' | 'failing' | 'warn' | 'error';

export interface MonitorReading {
  /** When it last ran. */
  at: string;
  ok: boolean;
  error?: string;
  view?: MonitorView;
  /** The main value over time (ms, value), the latest few hundred. */
  history: Array<[number, number]>;
  /** When the main value last changed. */
  changedAt?: number;
  /** Failed runs in a row. */
  failures: number;
  /** Its machine could not be reached at the last try (not counted as a failure; tried again later). */
  offline?: boolean;
  alert?: MonitorAlert;
}

const STATUSES: MonitorStatus[] = ['ok', 'warn', 'error', 'done'];
const status = (s: unknown): MonitorStatus | undefined => (STATUSES.includes(s as MonitorStatus) ? (s as MonitorStatus) : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
const str = (v: unknown, max = 120): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : undefined);

function row(o: unknown): MonitorRow | null {
  if (typeof o === 'number') return { value: o };
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  const raw = r.value ?? r.done ?? r.count ?? r.used;
  const value = num(raw) ?? str(raw, 200);
  if (value === undefined) return null;
  const max = num(r.max ?? r.total ?? r.limit);
  return {
    value,
    ...(str(r.label ?? r.name) ? { label: str(r.label ?? r.name) } : {}),
    ...(max !== undefined && max > 0 ? { max } : {}),
    ...(str(r.unit, 16) ? { unit: str(r.unit, 16) } : {}),
    ...(status(r.status) ? { status: status(r.status) } : {}),
  };
}

const MAX_ROWS = 32;
const MAX_TEXT_LINES = 12;
const tail = (s: string) => s.replace(/\s+$/, '').split('\n').slice(-MAX_TEXT_LINES).join('\n').slice(-4000);

/** What a monitor's command printed, as rows to show. */
export function parseMonitorOutput(stdout: string): MonitorView {
  const out = stdout.trim();
  if (!out) return { rows: [], text: '' };
  // The last JSON line wins (a script may print other things first).
  const lines = out.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!/^[[{]/.test(line)) continue;
    const json = tryJson(i === 0 ? out : line) ?? tryJson(line);
    if (json === undefined) continue;
    if (Array.isArray(json)) return { rows: json.map(row).filter((r): r is MonitorRow => !!r).slice(0, MAX_ROWS) };
    if (json && typeof json === 'object') {
      const o = json as Record<string, unknown>;
      const rows = Array.isArray(o.items) ? o.items.map(row).filter((r): r is MonitorRow => !!r).slice(0, MAX_ROWS) : [row(o)].filter((r): r is MonitorRow => !!r);
      const text = typeof o.text === 'string' ? tail(o.text) : Array.isArray(o.lines) ? tail(o.lines.map(String).join('\n')) : undefined;
      // A single value's status is its row's; a list's is the whole reading's.
      const whole = Array.isArray(o.items) ? status(o.status) : undefined;
      return { rows, ...(text !== undefined ? { text } : {}), ...(whole ? { status: whole } : {}) };
    }
  }
  const last = lines[lines.length - 1].trim();
  const frac = /^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(last);
  if (frac && Number(frac[2]) > 0) return { rows: [{ value: Number(frac[1]), max: Number(frac[2]) }] };
  if (/^-?\d+(?:\.\d+)?$/.test(last)) return { rows: [{ value: Number(last) }] };
  return { rows: [], text: tail(out) };
}

function tryJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** The value a monitor is followed by (its first numeric row): kept over time, for rate and stalls. */
export function mainRow(view?: MonitorView): (MonitorRow & { value: number }) | undefined {
  return view?.rows.find((r): r is MonitorRow & { value: number } => typeof r.value === 'number');
}

/** Change per minute of the main value over the last `windowMs` (undefined without enough to tell). */
export function ratePerMin(history: Array<[number, number]>, windowMs = 10 * 60_000): number | undefined {
  if (history.length < 2) return undefined;
  const last = history[history.length - 1];
  const first = history.find(([t]) => t >= last[0] - windowMs) ?? history[0];
  if (first === last || last[0] - first[0] < 5_000) return undefined;
  return ((last[1] - first[1]) / (last[0] - first[0])) * 60_000;
}

/** Milliseconds until the main value reaches its max at the current rate. */
export function etaMs(view: MonitorView | undefined, history: Array<[number, number]>): number | undefined {
  const r = mainRow(view);
  const rate = ratePerMin(history);
  if (!r?.max || !rate || rate <= 0 || r.value >= r.max) return undefined;
  return ((r.max - r.value) / rate) * 60_000;
}

/** Whether it reached its end: the script says so, or the main value reached its max. */
export function isDone(view?: MonitorView): boolean {
  if (view?.status === 'done' || (view?.rows.length === 1 && view.rows[0].status === 'done')) return true;
  const r = mainRow(view);
  return !!r?.max && r.value >= r.max;
}

/** What to flag about a reading, the most pressing first. */
export function alertFor(m: Monitor, r: Pick<MonitorReading, 'ok' | 'view' | 'changedAt' | 'failures'>, now: number): MonitorAlert | undefined {
  if (!r.ok && r.failures >= 3) return 'failing';
  const v = r.view;
  if (isDone(v)) return 'done';
  const statuses = [v?.status, ...(v?.rows.map((x) => x.status) ?? [])];
  if (statuses.includes('error')) return 'error';
  const main = mainRow(v);
  // Stalled: a job with an end in sight (a max) whose count stopped moving.
  if (main?.max && m.stallMin && r.changedAt !== undefined && now - r.changedAt >= m.stallMin * 60_000) return 'stalled';
  if (statuses.includes('warn')) return 'warn';
  return undefined;
}

/** Ready-made commands to start from (a user can edit them before saving). */
export const MONITOR_TEMPLATES: Array<{ id: string; title: string; command: string; intervalSec: number; hint: string }> = [
  {
    id: 'gpu',
    title: 'GPU memory',
    hint: 'nvidia-smi, one row per GPU',
    intervalSec: 15,
    command:
      `nvidia-smi --query-gpu=index,memory.used,memory.total,utilization.gpu --format=csv,noheader,nounits | awk -F', *' 'BEGIN{printf "{\\"items\\":["} {if(NR>1)printf ","; printf "{\\"label\\":\\"GPU %s · %s%%\\",\\"value\\":%.1f,\\"max\\":%.1f,\\"unit\\":\\"GB\\"}",$1,$4,$2/1024,$3/1024} END{print "]}"}'`,
  },
  {
    id: 'lines',
    title: 'Lines written',
    hint: 'a file’s line count against a total',
    intervalSec: 30,
    command: 'echo "$(wc -l < output.jsonl)/50000"',
  },
  {
    id: 'disk',
    title: 'Disk space',
    hint: 'the folder’s disk, used of total',
    intervalSec: 120,
    command: `df -Pk . | awk 'NR==2{printf "{\\"label\\":\\"%s\\",\\"value\\":%.1f,\\"max\\":%.1f,\\"unit\\":\\"GB\\"}\\n",$6,$3/1048576,$2/1048576}'`,
  },
  {
    id: 'log',
    title: 'Log tail',
    hint: 'the last lines of a log',
    intervalSec: 15,
    command: 'tail -n 8 run.log',
  },
  {
    id: 'process',
    title: 'Process running',
    hint: 'whether a process is still up',
    intervalSec: 30,
    command: `pgrep -f "python train.py" >/dev/null && echo '{"value":"running","status":"ok"}' || echo '{"value":"stopped","status":"error"}'`,
  },
];
