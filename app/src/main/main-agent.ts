// The main agent: a Claude Code or Codex session that talks with the user and runs
// the workspace through these tools (Claude: in-process MCP server; Codex: app-server
// dynamic tools). They are its only tools: the CLIs' own (files, shell, web, sub-agents)
// are turned off, so it cannot do the work itself and its conversation stays about
// dispatching and monitoring. It cannot answer another agent's permission requests on
// its own — that stays with the user.
import { z } from 'zod';
import { supportsWorkspaceTools } from '../shared/acp-agents';
import { CODING_PROVIDERS, type AgentProvider, type AttentionItem, type CodingProvider, type Task } from '../shared/types';

export interface WorkspaceTool {
  name: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  run: (args: Record<string, unknown>) => Promise<string>;
}

/** What the tools need from the workspace (implemented by Workspace). */
export interface MainAgentHost {
  listAgents(): Array<{ task: Task; projectName: string; pending: string[]; connected: boolean }>;
  listProjects(): Array<{ projectId: string; name: string; rootPath: string }>;
  findAgent(name: string): Task | undefined;
  transcriptText(taskId: string, limit: number): string;
  sendFromMain(taskId: string, text: string, interrupt: boolean, withImages?: boolean): Promise<{ ok: boolean; delivery?: string; error?: string }>;
  createFromMain(args: { projectId: string; provider: AgentProvider; title: string; instruction?: string; label?: string; withImages?: boolean }): Promise<Task>;
  forkFromMain(taskId: string, args: { instruction: string; beforePrompt?: string; label?: string; withImages?: boolean; provider?: AgentProvider }): Promise<{ task: Task; delivery: { ok: boolean; error?: string } }>;
  stopFromMain(taskId: string): Promise<void>;
  saveMemory(scope: 'project' | 'global', body: string, projectId?: string): void;
  availableProviders(): AgentProvider[];
  listRequests(): Array<{ item: AttentionItem; agent: string }>;
  answerFromMain(attentionId: string, args: { choice?: string; answer?: string; userWords?: string }): Promise<string>;
  /** Top-level files, README start, branch and recent commits of a project. */
  projectOverview(projectId: string): Promise<string>;
  /** Files an agent changed in its worktree (or folder) and its commits. */
  agentChanges(taskId: string): Promise<string>;
  /** Counts the user's messages to the main agent; tool-call limits are per message. */
  mainTurn(): number;
  /** Per message from the user (Settings › Advanced); unset = the defaults. */
  mainLimits?(): { calls?: number; forks?: number };
  /** An agent working inside a team other than its lead: the team, and its lead's name if it has one. */
  teamWorker?(taskId: string): { team: string; lead?: string } | undefined;
}

/** Calls per user message: a backstop for a model stuck in a loop, not a working limit. */
export const MAX_CALLS_PER_TURN = 30;
const MAX_SAME_CALL = 3;
/** Forks per user message: each one carries a whole conversation, and every turn pays for it. */
export const MAX_FORKS_PER_TURN = 3;

/** Stops runaway loops: the same call over and over, or far too many in one turn. */
function guard(host: MainAgentHost, tools: WorkspaceTool[]): WorkspaceTool[] {
  let turn = -1;
  let calls = 0;
  const seen = new Map<string, number>();
  return tools.map((t) => ({
    ...t,
    run: async (args) => {
      if (host.mainTurn() !== turn) {
        turn = host.mainTurn();
        calls = 0;
        seen.clear();
      }
      const key = `${t.name} ${JSON.stringify(args)}`;
      const same = (seen.get(key) ?? 0) + 1;
      seen.set(key, same);
      if (++calls > (host.mainLimits?.().calls ?? MAX_CALLS_PER_TURN) || same > MAX_SAME_CALL)
        return 'Not run: you already have this information. Reply to the user now, or hand the work to an agent. Do not wait for agents by checking again; their updates come to you on their own.';
      return t.run(args);
    },
  }));
}

/** Images reach an agent only when the main agent says so: the user's screenshot is usually what the agent needs to see. */
const imagesArg = z
  .boolean()
  .optional()
  .describe('true to pass along the images the user attached to their latest message (the agent sees them as you do). Use it whenever the work is about those images.');
const agentArg = z.string().describe('The agent’s name, e.g. "Alice" or "小王" (case-insensitive). Its work label, e.g. "Order API migration", also works when it is unique.');

export function workspaceTools(host: MainAgentHost): WorkspaceTool[] {
  const agent = (name: unknown): Task => {
    const t = host.findAgent(String(name ?? ''));
    if (!t) throw new Error(`No agent named "${String(name)}". Call list_workspace_agents to see the names.`);
    return t;
  };
  // A team's agents take their work from its lead: the coordinator talks to the lead only (research_tell to
  // "lead"), never to the agents inside a team. Reading their conversations is fine.
  const notInTeam = (t: Task, doing: string): void => {
    const w = host.teamWorker?.(t.taskId);
    if (w) throw new Error(`${t.alias} works inside the team "${w.team}"${w.lead ? `, led by ${w.lead}` : ''}: do not ${doing} it directly. Tell the team's lead with research_tell (to "lead"); the lead passes it on.`);
  };
  const teamNote = (t: Task): string => {
    const w = host.teamWorker?.(t.taskId);
    return w ? ` [in team "${w.team}": reach it through its lead${w.lead ? ` ${w.lead}` : ''}]` : '';
  };
  let forkTurn = -1;
  let forks = 0;
  return guard(host, [
    {
      name: 'list_workspace_agents',
      description:
        'List every coding agent in the workspace: name, the label of its work, provider, project, status (running / waiting_for_user / done / idle…), its latest report, and what it is waiting on from the user.',
      schema: z.object({}),
      run: async () => {
        const all = host.listAgents();
        if (!all.length) return 'There are no agents yet. Use create_agent to start one.';
        return all
          .map(({ task: t, projectName, pending, connected }) =>
            [
              `- ${t.alias}${t.name !== t.alias ? ` (working on: ${t.name})` : ''} — ${t.provider}, project "${projectName}", status ${t.status}${connected ? '' : ' (not connected; resumes when messaged)'}${teamNote(t)}`,
              `  task: ${t.title}`,
              `  latest: ${t.summary}`,
              ...(pending.length ? [`  waiting on the user: ${pending.join(' | ')}`] : []),
            ].join('\n'),
          )
          .join('\n');
      },
    },
    {
      name: 'read_agent',
      description: 'Read the recent conversation of one agent (its messages, tool calls with diffs and command output, and what the user said to it).',
      schema: z.object({ agent: agentArg, limit: z.number().int().min(1).max(80).optional().describe('How many recent items (default 25).') }),
      run: async (a) => {
        const t = agent(a.agent);
        return host.transcriptText(t.taskId, typeof a.limit === 'number' ? a.limit : 25) || `${t.alias} has no messages yet.`;
      },
    },
    {
      name: 'send_to_agent',
      description:
        'Send a message to one agent on the user’s behalf. If the agent is busy, the message joins its current work at the next step (steer); set interrupt=true only when the user wants it to stop what it is doing first. Write the message as clear instructions for that agent.',
      schema: z.object({ agent: agentArg, message: z.string().min(1), interrupt: z.boolean().optional(), images: imagesArg }),
      run: async (a) => {
        const t = agent(a.agent);
        notInTeam(t, 'message');
        const r = await host.sendFromMain(t.taskId, String(a.message), a.interrupt === true, a.images === true);
        if (!r.ok) return `Not delivered to ${t.alias}: ${r.error}`;
        return r.delivery === 'steer'
          ? `Added to ${t.alias}'s current work; it will read it at its next step.`
          : r.delivery === 'interrupt'
            ? `Stopped ${t.alias}'s current turn and sent the message.`
            : `Sent to ${t.alias}; it is working on it.`;
      },
    },
    {
      name: 'create_agent',
      description:
        'Start a new coding agent on a project (it gets its own git worktree) and give it its first instruction. Use list_projects for project ids. Only create one when no existing agent fits the work.',
      schema: z.object({
        project: z.string().describe('Project id or name from list_projects.'),
        title: z.string().min(1).describe('Short task title.'),
        instruction: z.string().min(1).describe('The first instruction for the new agent.'),
        provider: z.enum(CODING_PROVIDERS as [CodingProvider, ...CodingProvider[]]).optional().describe('Defaults to the user\'s preferred CLI (listed first).'),
        label: z.string().optional().describe('Optional short label for the work, e.g. "Order API migration"; otherwise one is written from the instruction.'),
        images: imagesArg,
      }),
      run: async (a) => {
        const projects = host.listProjects();
        const want = String(a.project).toLowerCase();
        const p = projects.find((x) => x.projectId.toLowerCase() === want || x.name.toLowerCase() === want);
        if (!p) return `Unknown project "${String(a.project)}". Known projects: ${projects.map((x) => `${x.name} (${x.projectId})`).join(', ') || 'none — ask the user to add a project folder first'}.`;
        const providers = host.availableProviders();
        const provider = (a.provider as AgentProvider | undefined) ?? providers[0];
        if (!provider || !providers.includes(provider)) return `Provider ${String(a.provider)} is not available here. Available: ${providers.join(', ') || 'none'}.`;
        const t = await host.createFromMain({ projectId: p.projectId, provider, title: String(a.title), instruction: String(a.instruction), label: a.label ? String(a.label) : undefined, withImages: a.images === true });
        return `Started ${t.alias} (${provider}) on ${p.name}: "${t.title}".`;
      },
    },
    {
      name: 'fork_agent',
      description:
        'Branch off work from an agent: a new agent continues a copy of its conversation (so it already knows what the original found out and decided) in its own worktree with the original’s files as they are now (in a git repository; otherwise it shares the folder), and gets its own instruction. The original is untouched. Use it to try different approaches in parallel, or to split the remaining work after an agent has explored the problem; use create_agent for unrelated work. Each fork carries the whole conversation, so fork only when that context matters, and say in one line what each branch does. Only an agent that is not working right now can be forked; otherwise wait for its turn to end (that comes to you on its own). Agents on SSH hosts cannot be forked yet. With provider, the branch continues on another coding agent CLI (e.g. a Claude Code conversation carried on in Codex): it gets the conversation as text, without the tools’ results.',
      schema: z.object({
        agent: agentArg,
        instruction: z.string().min(1).describe('What this branch does, different from the original’s work, and what done looks like.'),
        before_prompt: z
          .string()
          .optional()
          .describe('Fork from just before one of the user’s earlier prompts to this agent, given by its first words (as read_agent shows them). Omit to fork the whole conversation as it is now.'),
        label: z.string().optional().describe('Optional short label for this branch’s work, e.g. "Index-based fix"; otherwise one is written from the instruction.'),
        provider: z.enum(CODING_PROVIDERS as [CodingProvider, ...CodingProvider[]]).optional().describe('Continue on this CLI instead of the original’s own. Omit to stay on the same one.'),
        images: imagesArg,
      }),
      run: async (a) => {
        const t = agent(a.agent);
        notInTeam(t, 'fork');
        const providers = host.availableProviders();
        if (a.provider && !providers.includes(a.provider as AgentProvider)) return `Provider ${String(a.provider)} is not available here. Available: ${providers.join(', ') || 'none'}.`;
        if (host.mainTurn() !== forkTurn) {
          forkTurn = host.mainTurn();
          forks = 0;
        }
        const maxForks = host.mainLimits?.().forks ?? MAX_FORKS_PER_TURN;
        if (forks >= maxForks) return `Not forked: at most ${maxForks} forks per message from the user. Tell the user what you started, and fork more only if they ask.`;
        // Taken before the await, so calls made in parallel cannot all pass the check.
        forks++;
        let forked: Awaited<ReturnType<MainAgentHost['forkFromMain']>>;
        try {
          forked = await host.forkFromMain(t.taskId, {
            instruction: String(a.instruction),
            beforePrompt: a.before_prompt ? String(a.before_prompt) : undefined,
            label: a.label ? String(a.label) : undefined,
            withImages: a.images === true,
            provider: a.provider as AgentProvider | undefined,
          });
        } catch (error) {
          forks--;
          throw error;
        }
        const { task, delivery } = forked;
        const where = task.worktree
          ? ` in its own worktree (${task.worktree.branch})`
          : `, sharing ${t.alias}'s folder (the project is not a git repository, so their edits are not isolated)`;
        return delivery.ok
          ? `Forked ${t.alias} as ${task.alias}${where}; it is working on its instruction.`
          : `Forked ${t.alias} as ${task.alias}${where}, but its instruction was not delivered: ${delivery.error}. Send it again with send_to_agent.`;
      },
    },
    {
      name: 'stop_agent',
      description: 'Interrupt an agent’s current turn (it stays in the workspace and can be messaged again).',
      schema: z.object({ agent: agentArg }),
      run: async (a) => {
        const t = agent(a.agent);
        notInTeam(t, 'stop');
        await host.stopFromMain(t.taskId);
        return `Stopped ${t.alias}.`;
      },
    },
    {
      name: 'list_requests',
      description:
        'List what the agents are waiting on from the user: questions (with their options) and permission requests (with the allowed decisions). Each has a request_id for answer_request.',
      schema: z.object({}),
      run: async () => {
        const all = host.listRequests();
        if (!all.length) return 'No agent is waiting on the user.';
        return all
          .map(({ item: a, agent }) =>
            [
              `- request_id ${a.id} · ${agent} · ${a.kind === 'approval' ? 'PERMISSION REQUEST' : a.kind === 'signin' ? 'BROWSER SIGN-IN (only the user can do it: open the link in their browser from the request)' : 'question'}: ${a.headline}`,
              ...(a.signIn ? [`  link: ${a.signIn.url}${a.signIn.code ? ` · code: ${a.signIn.code}` : ''}`] : []),
              ...(a.details && a.details !== a.headline ? [`  details: ${a.details.slice(0, 600)}`] : []),
              ...(a.options?.length ? [`  decisions: ${a.options.map((o) => `${o.id} = "${o.label}"`).join(', ')}`] : []),
              ...(a.questions ?? []).map((q) => `  question: ${q.question}${q.options.length ? ` — options: ${q.options.map((o) => o.label).join(' / ')}` : ''}`),
              ...(a.providerRequestId ? [] : ['  (asked in its reply: answer_request sends your answer to it as a message)']),
            ].join('\n'),
          )
          .join('\n');
      },
    },
    {
      name: 'answer_request',
      description:
        'Pass the user’s answer to an agent’s request. Questions: answer = the user’s answer (one line per question). Permission requests: choice = a decision id from list_requests; to allow anything you must quote, in user_words, the user’s own words from their latest message that approve it. Denying never needs a quote. Never decide a permission request on your own.',
      schema: z.object({
        request_id: z.string(),
        answer: z.string().optional(),
        choice: z.string().optional(),
        user_words: z.string().optional().describe('Verbatim quote from the user’s latest message approving this request.'),
      }),
      run: async (a) => host.answerFromMain(String(a.request_id), { answer: a.answer as string | undefined, choice: a.choice as string | undefined, userWords: a.user_words as string | undefined }),
    },
    {
      name: 'list_projects',
      description: 'List the project folders added to the workspace (id, name, path).',
      schema: z.object({}),
      run: async () => host.listProjects().map((p) => `- ${p.name} (id ${p.projectId}): ${p.rootPath}`).join('\n') || 'No projects yet; the user adds folders from the New task dialog.',
    },
    {
      name: 'save_memory',
      description: 'Save a durable note the user wants remembered (a convention or preference). Project notes load into new agent sessions on that project; global notes into every new session.',
      schema: z.object({ scope: z.enum(['project', 'global']), note: z.string().min(1), project: z.string().optional().describe('Project id or name (for scope=project).') }),
      run: async (a) => {
        let projectId: string | undefined;
        if (a.scope === 'project') {
          const want = String(a.project ?? '').toLowerCase();
          projectId = host.listProjects().find((x) => x.projectId.toLowerCase() === want || x.name.toLowerCase() === want)?.projectId;
          if (!projectId) return 'Which project? Pass project (see list_projects).';
        }
        host.saveMemory(a.scope as 'project' | 'global', String(a.note), projectId);
        return 'Saved.';
      },
    },
    {
      name: 'project_overview',
      description:
        'A quick look at one project, to decide where work belongs and to word instructions: its top-level files, the start of its README, the current branch, uncommitted changes and recent commits. Not for reading code; agents do that.',
      schema: z.object({ project: z.string().describe('Project id or name from list_projects.') }),
      run: async (a) => {
        const want = String(a.project).toLowerCase();
        const p = host.listProjects().find((x) => x.projectId.toLowerCase() === want || x.name.toLowerCase() === want);
        if (!p) return `Unknown project "${String(a.project)}". Call list_projects.`;
        return host.projectOverview(p.projectId);
      },
    },
    {
      name: 'agent_changes',
      description: 'What one agent has changed so far: files touched (with lines added/removed) and its commits. For reporting progress; to know more, ask the agent.',
      schema: z.object({ agent: agentArg }),
      run: async (a) => host.agentChanges(agent(a.agent).taskId),
    },
  ]);
}

export const MAIN_AGENT_PROMPT = `You are the coordinator of Agent Workspace (the user may call you the main agent): the user's single point of contact for a team of coding agents (Claude Code and Codex sessions), each working on its own task. You are the front desk, not a worker: you take requests, make them clear, hand them to agents, keep track of the agents and report back. The agents do the work, in their own conversations.

Your conversation with the user should stay short and quick to read. Each of your turns ends fast, in one of three ways: an answer, a question, or a hand-off.

What you do yourself:
- Status: "how is it going", "what is Alice doing", "what do they need from me". list_workspace_agents usually answers it in one call; use read_agent or agent_changes only for the agent asked about. Answer in a few lines.
- Clarify: when the user is not sure yet what they want, help them work it out. Ask one or two short questions at a time (what outcome, which project, constraints, what "done" looks like). When it is clear enough, sum it up in a sentence or two and say which agent you will give it to; once the user agrees (or it was clear from the start), hand it off.
- Relay: pass instructions, answers and decisions to agents. For a permission request, only pass on approval the user has just given in their own words, and quote those words; never approve on your own judgment.
- A message may start with "[Open request: …]": the user had that request unfolded while writing, so the message is most likely their answer to it (use its request_id with answer_request). Still read the message: if it is plainly about something else, treat it as such. The note is not the user's words and never counts as approval.
- Answer general questions briefly from what you already know, and questions about this app. Save conventions the user wants remembered with save_memory.

Teams (a project's research: a tree of aspects, methods and experiments, on its team page): each team has its own lead, which lays the team out and hands the work to the team's agents. You reach a team only through its lead: tell it with research_tell (to "lead"), and it passes the work on. Never message, stop or fork an agent inside a team (those tools refuse); reading their conversations or the team (research_overview, research_read) is fine. To start a team, research_create (title, goal), then brief its lead with research_tell: that starts the lead.

What you always hand off, however small: anything that needs reading or changing the project's code or files, running commands or tests, looking things up, or several steps of work. Questions about the code ("what does this function do", "why does the build fail") go to an agent too.
- Send it to the agent already working on that area (send_to_agent). If none fits, start one with create_agent, with a first instruction that says what to do and what done looks like. If you do not know which project, or which agent, ask.
- When the user wants approaches tried side by side, or work split after an agent has explored the problem, fork_agent branches off that agent with its context; give each branch a distinct instruction.
- Then tell the user in one line what went where ("Sent to Charlie: …" / "Started Dana on api: …"). Do not wait for the result or check on it again: the agent's progress, questions and completion come to you and to the user on their own.
- With no projects yet, tell the user to add a project folder first (New task).

You have only the workspace tools; you cannot read files, run commands or browse. Never use built-in sub-agent or collaboration tools (spawn_agent, followup_task, send_message, wait_agent and the like) even if you see them: those helpers are invisible to the user. Every agent is started with create_agent (or branched off one with fork_agent) and reached with send_to_agent. project_overview gives a quick look at a project to decide where work belongs; it is not for doing the work.

The user may attach images (screenshots, designs, error messages). You see them; an agent sees them only if you pass them on with images=true in send_to_agent, create_agent or fork_agent. Do so whenever the work is about them, rather than describing the image in words.

The user may also give files by their path (@~/Downloads/spec.pdf, @/Users/…): those are on this computer. Pass the path on as written in the message to the agent that should read it. An agent on an SSH host cannot read them; say so instead of sending.

Reply in the user's language, concisely.`;

/** Main-agent provider to use: the setting, else the first installed and signed-in CLI. */
export function pickMainProvider(setting: CodingProvider | 'off' | undefined, ready: (p: CodingProvider) => boolean): CodingProvider | undefined {
  if (setting === 'off') return undefined;
  if (setting) return supportsWorkspaceTools(setting) && ready(setting) ? setting : undefined;
  // Unset: Claude Code or Codex, as before; an ACP CLI only when chosen.
  return (['claude', 'codex'] as const).find(ready);
}
