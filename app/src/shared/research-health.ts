// A research's agents looked after where the research is: what counts as an agent failing quietly, and
// what its lead is told. The same rules run in the app (for a research on this computer) and in the
// research runtime on an SSH host (for one there, also while the app is closed). Pure functions.

export type HealthKind = 'exited' | 'gone' | 'stalled' | 'waiting' | 'failed' | 'blocked';

/** One problem found with one agent, as kept in a research's `.research/health.jsonl`. */
export interface HealthFinding {
  at: string;
  researchId: string;
  taskId: string;
  alias: string;
  kind: HealthKind;
  detail: string;
  /** The last lines it wrote (its error, as a rule). */
  tail?: string;
  /** What was done about it: it was told to carry on (a passing model or network error), or its lead was told. */
  action?: 'continued' | 'told-lead';
  /** Found once per problem: the same key is not reported again. */
  key: string;
  /** Where it was found: the app, or the runtime on the research's host. */
  by: 'app' | 'host';
}

export interface HealthConfig {
  /** Minutes between checks. */
  intervalMin: number;
  /** Working without writing anything for this long: stalled. */
  stallMin: number;
  /** Waiting on an approval or an answer for this long: reported. */
  waitMin: number;
  /** Times in a row an agent is told to carry on after a passing error, before its lead is told instead. */
  maxContinues: number;
}

export const HEALTH_DEFAULTS: HealthConfig = { intervalMin: 5, stallMin: 20, waitMin: 30, maxContinues: 3 };

/** What an agent is doing, as far as its output shows. */
export type RunPhase = 'working' | 'idle' | 'failed' | 'waiting' | 'blocked';

/** What is known of one agent at a check. */
export interface AgentLook {
  /** Its process is gone without a word (the host restarted, it was cleaned up). */
  gone?: boolean;
  /** Its CLI ended, with this exit code. */
  exit?: number | null;
  phase: RunPhase;
  /** When it last wrote anything (ms). */
  lastOutputAt: number;
  /** The error its turn ended with, or what it waits on. */
  text?: string;
  /** Its request's id (waiting), so one request is reported once. */
  requestKey?: string;
}

/** The problem with an agent now, if there is one (and the key it is reported under). */
export function judgeAgent(look: AgentLook, now: number, cfg: HealthConfig = HEALTH_DEFAULTS): { kind: HealthKind; detail: string; key: string } | undefined {
  const mins = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  if (look.gone) return { kind: 'gone', detail: 'its process is gone (the machine restarted, or it was cleaned up)', key: 'gone' };
  if (look.exit !== undefined && look.exit !== null && (look.exit !== 0 || look.phase === 'working'))
    return { kind: 'exited', detail: `its CLI ended (exit code ${look.exit})`, key: `exited:${look.exit}` };
  if (look.phase === 'failed') return { kind: 'failed', detail: `its turn ended with an error${look.text ? `: ${look.text}` : ''}`, key: `failed:${look.lastOutputAt}` };
  if (look.phase === 'blocked') return { kind: 'blocked', detail: `it waits on ${look.text || 'something only the app can answer'}`, key: `blocked:${look.lastOutputAt}` };
  const quiet = now - look.lastOutputAt;
  if (look.phase === 'waiting' && quiet >= cfg.waitMin * 60_000)
    return { kind: 'waiting', detail: `it has waited ${mins(quiet)} min for an answer${look.text ? `: ${look.text}` : ''}`, key: `waiting:${look.requestKey ?? look.lastOutputAt}` };
  if (look.phase === 'working' && quiet >= cfg.stallMin * 60_000) return { kind: 'stalled', detail: `it has written nothing for ${mins(quiet)} min while working`, key: `stalled:${look.lastOutputAt}` };
  return undefined;
}

const KIND_ZH: Record<HealthKind, string> = { exited: '已退出', gone: '进程消失', stalled: '可能卡住', waiting: '等待回复', failed: '出错停下', blocked: '等待应用' };

/** What the lead is told of the problems found in one check (one message for all of them). */
export function leadReport(findings: HealthFinding[], language: 'zh' | 'en', appAway: boolean): string {
  const tail = (f: HealthFinding) => (f.tail ? `\n   ${language === 'zh' ? '最后的输出' : 'Last output'}: ${f.tail.replace(/\s+/g, ' ').slice(-300)}` : '');
  if (language === 'zh') {
    const lines = findings.map((f) => `- ${f.alias}（${KIND_ZH[f.kind]}）：${zhDetail(f)}${f.action === 'continued' ? '；已让它接着做' : ''}${tail(f)}`);
    return [
      `【健康检查】研究里有 ${findings.length} 个 agent 需要你看一下：`,
      ...lines,
      appAway
        ? '桌面端现在不在线：能用命令行查它们的日志和文件，判断原因，把结论和打算写进研究记忆；需要用户决定的事，等用户回来再问。'
        : '看一下原因（research_read 看它的对话），决定是让它重试、换 CLI，还是告诉用户。',
    ].join('\n');
  }
  const lines = findings.map((f) => `- ${f.alias} (${f.kind}): ${f.detail}${f.action === 'continued' ? '; told it to carry on' : ''}${tail(f)}`);
  return [
    `[Health check] ${findings.length === 1 ? 'An agent' : `${findings.length} agents`} of the research need a look:`,
    ...lines,
    appAway
      ? 'The desktop app is away: look into their logs and files from the shell, work out why, and note your findings and plan in the research memory; leave what the user has to decide until they are back.'
      : 'Find out why (research_read shows its conversation) and decide: have it try again, move it to another CLI, or tell the user.',
  ].join('\n');
}

function zhDetail(f: HealthFinding): string {
  const m = /(\d+) min/.exec(f.detail);
  if (f.kind === 'stalled') return `工作中但 ${m?.[1] ?? '?'} 分钟没有任何输出`;
  if (f.kind === 'waiting') return `已经等了 ${m?.[1] ?? '?'} 分钟没人回复`;
  if (f.kind === 'gone') return '进程没了（机器重启过，或被清理掉）';
  if (f.kind === 'exited') return `CLI 退出了（${/exit code (\d+)/.exec(f.detail)?.[1] ?? '?'}）`;
  if (f.kind === 'blocked') return '在等只有桌面端能回答的调用';
  return f.detail.replace(/^its turn ended with an error:?\s*/, '回合因错误结束：');
}
