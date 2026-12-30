# Changelog

Entries from v0.16.2 on are written by release-please from the Conventional Commit titles of merged pull requests (see CONTRIBUTING.md). Earlier releases: [GitHub releases](https://github.com/Flitternie/agent-workspace/releases).

## [0.26.2](https://github.com/Flitternie/agent-workspace/compare/v0.26.1...v0.26.2) (2026-12-30)

### Bug Fixes

- **Team escalations, long-term goal check-ins, and lead HUD visibility.** Escalated team approvals and questions (via `ask_user`, reviewer timeout, or unassigned offline handoff) now trigger desktop notification banners, main-agent notes, and archived-project restoration; desktop and offline long-term goal check-ins no longer stall when an earlier completed experiment CLI has exited or disconnected; and unpinned team members' user-facing escalations now bubble onto the team lead's row in the floating status HUD. ([#225](https://github.com/Flitternie/agent-workspace/pull/225))
- **Open team lead conversation directly from notifications and floating HUD.** Clicking a team's finished-turn notification banner or floating status row now opens the team lead's conversation page (or the specific escalated member's chat) directly instead of the team tree page. ([#225](https://github.com/Flitternie/agent-workspace/pull/225))

### Performance

- **Eliminated main-window typing input lag.** Switched unsent draft subscriptions to per-task listeners with `300ms` debounced `localStorage` persistence (flushing immediately on send/hide/unload), fixed `MentionHighlight` triggering synchronous `getComputedStyle` reflows on every keystroke, added an O(1) `@`-mention fast path, and isolated Overview tile inputs into `memo(TileComposer)` so typing never re-renders the entire `AgentCard`. ([#225](https://github.com/Flitternie/agent-workspace/pull/225))

## [0.26.1](https://github.com/Flitternie/agent-workspace/compare/v0.26.0...v0.26.1) (2026-12-30)

### Features

- **Long-term team goal tracking and lead follow-ups.** Research teams now track long-term goals and automatically prompt the team lead after completed worker batches or periods of inactivity so multi-stage runs keep moving. ([#220](https://github.com/Flitternie/agent-workspace/pull/220))
- **In-place floating HUD settings & configurable item cap (2–6).** Opening settings inside the floating status window now swaps the card body in place at the same size, auto-closes when clicking outside, previews live translucency only while sliding opacity, and lets you configure the maximum visible agent count (`2–6`). ([#223](https://github.com/Flitternie/agent-workspace/pull/223))

### Bug Fixes

- **Floating status HUD dragging, click behavior, performance, and macOS 26 rounded borders.** Fixed unintended hover-dragging, restored single-click agent rows and double-click titlebar/pill jump without macOS panel focus bleed, ensured reliable foreground auto-hide, throttled and deduplicated live snapshot updates to eliminate stutter, and inset the floating card inside a transparent shadow stage so macOS 26 (Tahoe) never clips the rounded corners or border. ([#222](https://github.com/Flitternie/agent-workspace/pull/222), [#223](https://github.com/Flitternie/agent-workspace/pull/223))
- **Automatic recovery for unreachable SSH hosts and remote agents.** Remote SSH hosts that drop after updates, restarts, or network interruptions now reconnect automatically with backoff, warm-reconnect remote agents cleanly, and replace misleading `offline` badges with accurate connection states. ([#221](https://github.com/Flitternie/agent-workspace/pull/221))
- **Immediate mobile Web Push for finished turns.** Desktop and offline host runtimes now send finished-turn phone notifications with `urgency: 'high'` so iOS/Android push services deliver replies promptly instead of holding them until unlock. ([#218](https://github.com/Flitternie/agent-workspace/pull/218))
- **Delegated team questions and approvals sync.** Synchronized delegated questions and approval states cleanly across desktop and offline team runs. ([#219](https://github.com/Flitternie/agent-workspace/pull/219))

## [0.26.0](https://github.com/Flitternie/agent-workspace/compare/v0.25.11...v0.26.0) (2026-12-29)

### Features

- **DeepSeek Harness (DSH) and native Pi coding agents.** Connect DeepSeek Harness via `dsh acp` (starting in a read-only sandbox with workspace permission escalation) and Pi via native RPC with an isolated app-scoped extension for per-tool approvals, session grants, workspace skills, coordinator/team tools, and session history discovery/replay. ([#211](https://github.com/Flitternie/agent-workspace/pull/211))
- **Skinnable always-on-top floating status window (HUD).** Monitor active, waiting, failed, and unread-done agents in a compact non-activating floating card (mirroring Overview pins and custom order, with team leads only unless a member is pinned). Supports edge/notch magnetic snapping, collapsible status pill, hover clarity, horizontal width resizing, quick approvals, CSS theme/skin pack customization, and an option to auto-hide when the main window is in front. ([#215](https://github.com/Flitternie/agent-workspace/pull/215))
- **Native macOS & Windows system notification banners with per-conversation/team mute.** Automatic 2-line system banners (task/team status + project summary) when an agent finishes a turn, needs approval/reply, or fails—clicking a banner brings the app forward and opens the matching conversation or team. Includes General settings switches (master toggle, foreground mute, attention/finish toggles, test banner, and one-click OS notification settings), per-conversation and per-team right-click muting, Windows `AppUserModelId` support, and a new Onboarding Step 6 to authorize notifications on first launch. ([#215](https://github.com/Flitternie/agent-workspace/pull/215))

### Performance

- **Smoother window resizing, display switching, and multi-agent streaming.** Eliminated per-pixel resize re-renders with rAF-coalesced `ResizeObserver`s, discrete column/layout states, direct `--sidebar-w` CSS variable dragging, safe CSS containment, and `React.memo(Sidebar)` / `React.memo(AgentCard)`. Moved scheduled disk persistence in `JsonStore` to async writes with generation-guarded atomic swaps and a separate 800ms transcript debounce, isolated transcripts per `taskId` via `useSyncExternalStore` with an `O(1)` tail fast-path so streaming tokens never re-render `<App />`, eliminated idle `VoiceDock` timers and 150ms DOM polling, and deduplicated hot-path work in `Workspace.snapshot()`. ([#216](https://github.com/Flitternie/agent-workspace/pull/216))

### Bug Fixes

- **Session forks and Codex recovery after account changes.** Unblocked full session forks and improved Codex session reconnection and recovery after switching accounts, distinguishing connecting vs. connected tasks in snapshots. ([#214](https://github.com/Flitternie/agent-workspace/pull/214))

## [0.25.11](https://github.com/Flitternie/agent-workspace/compare/v0.25.10...v0.25.11) (2026-12-28)

### Features

- **Create new folders directly when starting an agent or team (local & SSH).** The macOS folder picker now includes the native New Folder button; typing any non-existent path in the project chooser (local or over SSH) offers **Create & use folder** with one-click subfolder shortcuts, and the New Team folder field offers an explicit **Create folder** option instead of "No folder matches." ([#212](https://github.com/Flitternie/agent-workspace/pull/212))
- **Agents draft their own phone notifications.** When a paired phone has notifications enabled, agents receive a no-approval `notify_phone` tool to write clear lock-screen summaries of what finished and what needs your decision; fallbacks strip Markdown to plain text and include the project name in the title. ([#209](https://github.com/Flitternie/agent-workspace/pull/209))

### Bug Fixes

- **Routine team monitor approvals and team sidebar icons.** Team leads can start bounded progress monitors and review member monitor checks online and offline (while keeping user-only policies, arbitrary scripts, and out-of-scope requests with the user), with single-request binding and 30-minute expiry. Sidebar team marks now stay visible even when a theme hides individual agent avatars. ([#210](https://github.com/Flitternie/agent-workspace/pull/210))

## [0.25.10](https://github.com/Flitternie/agent-workspace/compare/v0.25.9...v0.25.10) (2026-12-27)

### Bug Fixes

- **Remote teams stay visible.** If a server is unreachable, the sidebar keeps the last known teams and offers a retry. Team members stay out of the standalone project list while the connection recovers.
- **Session approvals survive reconnects.** Resuming the same Antigravity conversation restores approved program and folder scopes. Matching requests already in the queue also use those grants.
- **Continue on another CLI.** When you continue the same conversation in the same working directory, the approval reviewer can use your previous instructions and scoped grants. New tasks, isolated worktrees and rewound conversations start independently.

## [0.25.9](https://github.com/Flitternie/agent-workspace/compare/v0.25.8...v0.25.9) (2026-12-25)

### Features

- **In-app account switching & sign-out (local & SSH remote).** Switch accounts, sign out, copy the manual CLI login command, or trigger an immediate session reconnect directly inside **Settings → Coding agents** (Claude Code, Codex, OpenCode, Antigravity) and **Settings → Remote machines**, plus a quick **Switch account** button on quota/auth failure cards. ([#207](https://github.com/Flitternie/agent-workspace/pull/207))
- **Automatic credential recovery & turn resume after account switches.** Detects token-refresh / account-switch failures (`access token could not be refreshed`, expired login), clears stale usage limits, recycles idle local subprocesses, restarts the remote `codex app-server daemon`, and automatically reconnects and resumes turns paused by plan limits or auth invalidation—both on in-app account switch and when credentials change in an external terminal. ([#207](https://github.com/Flitternie/agent-workspace/pull/207))

### Bug Fixes

- **Team approvals respect delegated authority.** A team lead can inspect and decide pending requests covered by the user's explicit authorization, even if they were previously escalated to the user. Delegated scopes and limits remain effective until changed or revoked; requests outside those limits still require the user. ([#205](https://github.com/Flitternie/agent-workspace/pull/205))
- **Project folders stay where you choose them.** Paths beginning with `~/` resolve correctly. Editing a folder clears the previous selection and preserves the draft instead of silently falling back; confirm a Tab-completed folder with Enter or click a folder to select it. ([#205](https://github.com/Flitternie/agent-workspace/pull/205))
- **Codex conversations reconnect before sending.** Messages wait for connections that are still starting, and disconnected cached sessions reconnect to the original conversation before accepting the next message. ([#205](https://github.com/Flitternie/agent-workspace/pull/205))
- **Clearer Overview cards.** Shared-folder warnings no longer crowd the cards, archived agents and read-only team leads are excluded from writable-folder warnings, and pinned and unpinned icons have distinct appearances. ([#205](https://github.com/Flitternie/agent-workspace/pull/205))

## [0.25.8](https://github.com/Flitternie/agent-workspace/compare/v0.25.7...v0.25.8) (2026-12-24)


### Bug Fixes

* **sidebar,usage:** filter manually hidden local and remote CLIs out of sidebar Limits, sidebar signed-out warnings, `research_usage`, and remote host auto-rechecks
* **ui:** align `.pinned-monitors` with the composer when the right-side session map is shown (preventing overlap), shorten the Chinese token cache-hit chip to `{n} tok · {p}%` (and `{n} · {p}%` in compact mode), and prevent `.focus-meta` from clipping tokens by eliding trailing folder/branch labels and wrapping on narrow panes

## [0.25.7](https://github.com/Flitternie/agent-workspace/compare/v0.25.6...v0.25.7) (2026-12-24)


### Features

* **overview,settings:** right-click **Remove from Overview** on Overview cards (strictly Overview visibility, never deleting or archiving) with one-click restore, and manual hide/restore for expired or signed-out local and SSH remote CLIs across Settings and agent pickers


### Bug Fixes

* **runtime,codex,ssh:** keep remote research & approval MCP tools attached and auto-recovering across local disconnects and reconnects — fast half-open SSH `DesktopLink` detection (10s ping heartbeat + 4s pre-call probe with seamless failover to host tools), non-blocking concurrent Python MCP bridge with atomic `tools.json` + retry, bounded-backoff runtime relink & wake-up refresh before resuming remote sessions, Codex daemon `follow()` MCP preservation + pre-turn/post-resume `mcpServerStatus/list` self-healing, single-flight `CodexDaemon.connection()` to eliminate proxy leaks, and keeping remote runtime alive for Codex-only teams

## [0.25.6](https://github.com/Flitternie/agent-workspace/compare/v0.25.5...v0.25.6) (2026-12-23)


### Features

* **overview,research:** customizable Overview blocks (pinning, drag-and-drop reordering, and hiding unpinned team members from Overview & Away Briefing), unified team pending approvals queue with one-click Approve all, and lead self-governance MCP tools (`research_members`, enhanced `research_retire` with aspect/subtree/zombie/`stop_running` support, and lossless tree reorganization via `research_update(parent)`) ([#197](https://github.com/Flitternie/agent-workspace/pull/197)) ([fc64da1](https://github.com/Flitternie/agent-workspace/commit/fc64da1))


### Bug Fixes

* **research:** keep team permission approvals out of main conversation history online (no main-chat fallback when side-channel review fails, Tier-0 auto-allow for multi-line pure read-only shell scripts), offline (Codex daemon Tier-0 auto-allow and ephemeral read-only `thread/fork` side-channel approvals), and in chat UI (collapse legacy delegated approval turns with a direct link to Approvals) ([#199](https://github.com/Flitternie/agent-workspace/pull/199)) ([1b9ede1](https://github.com/Flitternie/agent-workspace/commit/1b9ede1))

## [0.25.5](https://github.com/Flitternie/agent-workspace/compare/v0.25.4...v0.25.5) (2026-12-22)


### Bug Fixes

* **research:** fix stale Codex side-approval fork, tail-clip team memory, inject latest user instructions, guard against unilateral denials on external or re-authorized actions, and auto-allow space-prefixed internal MCP tools ([#192](https://github.com/Flitternie/agent-workspace/pull/192)) ([419c270](https://github.com/Flitternie/agent-workspace/commit/419c270837d29b355acc3f9f12a615ef6b2644db))

## [0.25.4](https://github.com/Flitternie/agent-workspace/compare/v0.25.3...v0.25.4) (2026-12-21)


### Features

* **runtime:** full offline SSH research continuity, host monitors, live catch-up, away briefing, and leak-free side-channel team approvals ([#188](https://github.com/Flitternie/agent-workspace/pull/188)) ([69692da](https://github.com/Flitternie/agent-workspace/commit/69692da7d3fa6a82212f4aa8c0e6d0dfdceef380))

## [0.25.3](https://github.com/Flitternie/agent-workspace/compare/v0.25.2...v0.25.3) (2026-12-21)


### Features

* **acp:** align ACP auto-mode with Claude Code via worktree git sandbox, allow_always memory, and task-intent classifier ([#184](https://github.com/Flitternie/agent-workspace/pull/184)) ([6692801](https://github.com/Flitternie/agent-workspace/commit/6692801747c273c3163d6438ef21c427ef6eb928))

## [0.25.2](https://github.com/Flitternie/agent-workspace/compare/v0.25.1...v0.25.2) (2026-12-21)


### Features

* smarter ACP auto-permissions, side-channel team approvals log, and long-running member cleanup & archiving ([#181](https://github.com/Flitternie/agent-workspace/pull/181)) ([c41f1dc](https://github.com/Flitternie/agent-workspace/commit/c41f1dca251d8111b7bffa098dbcc348ef5abc0b))

## [0.25.1](https://github.com/Flitternie/agent-workspace/compare/v0.25.0...v0.25.1) (2026-12-15)


### Bug Fixes

* **acp:** fold companion Other fields and respect optional question fields ([#175](https://github.com/Flitternie/agent-workspace/issues/175)) ([9b59b2d](https://github.com/Flitternie/agent-workspace/commit/9b59b2d5e0e5b7c58e0be7f007cda8f89cd7b76b))
* **acp:** stream Antigravity subagent steps and results from transcript logs ([#177](https://github.com/Flitternie/agent-workspace/issues/177)) ([bed5d8e](https://github.com/Flitternie/agent-workspace/commit/bed5d8e288164ec86125698c1ea9b2c74b1259ae))
* **antigravity:** fewer approvals and history on the phone while away ([#172](https://github.com/Flitternie/agent-workspace/issues/172)) ([83ed46d](https://github.com/Flitternie/agent-workspace/commit/83ed46d2e386412cd16078a91835fa0b3a1e9a51))


### Performance

* use less power with a large workspace ([#171](https://github.com/Flitternie/agent-workspace/issues/171)) ([f31ee03](https://github.com/Flitternie/agent-workspace/commit/f31ee032cddd93e438d7093c274d15d92f96383b))

## [0.25.0](https://github.com/Flitternie/agent-workspace/compare/v0.24.0...v0.25.0) (2026-12-06)

### Features
- **Phone access (beta).** Check on your agents from your phone, answer what waits on you, and start new agents. Turn it on in Settings › Remote machines › Phone access with an invite code, then scan a QR code with each phone; it stays paired. Messages are end-to-end encrypted. ([#169](https://github.com/Flitternie/agent-workspace/pull/169))
  - **Progress at a glance.** Every agent and team with its status and what it is doing right now; a team shows its lead, with the rest a tap away.
  - **Decisions and replies.** Answer questions and approve requests from the phone, read conversations with Markdown and maths, and send messages. Notifications tell you when something waits on you or an agent finishes.
  - **New agents.** Pick the machine, the folder and the CLI, and say what to do once the agent is open.
  - **SSH agents while the computer is away.** With your computer closed or offline, agents on your SSH machines keep answering the phone: their progress, their history, messages, approvals, and new agents there. The app takes them over when it is back.
  - **Add it to your Home Screen.** The phone page works as an app, with light and dark modes, pull to refresh and a badge for what waits.

### Improvements
- **Cleaner mid-turn message actions.** A message you sent while an agent is working shows Send now and Withdraw as small icons beside Keep as memory, so taking it back is one tap and nothing shifts when you hover. ([#167](https://github.com/Flitternie/agent-workspace/pull/167))

## [0.24.0](https://github.com/Flitternie/agent-workspace/compare/v0.23.0...v0.24.0) (2026-12-05)

### Features
- **Attach files to a message.** The paperclip button (or paste, or drop) adds any file. Images go with the message as before; other files show as cards above the text, each removable, and the agent reads them where it runs. For an agent on an SSH host, the file is copied there first, into one folder every agent there can read without asking. ([#165](https://github.com/Flitternie/agent-workspace/pull/165), building on [#162](https://github.com/Flitternie/agent-workspace/pull/162) by @sangyx)
- **Work with files in the file tree.** Right-click a file or folder, or drag:
  - **Upload into a folder.** Drop files from Finder on a folder, or choose *Upload files here…*. A name already there asks you to replace it or keep both.
  - **Download from SSH hosts.** Download a file, or a folder as a .zip.
  - **Move, rename, new folder, delete.** Drag a row onto another folder to move it; rename in place (F2). Moves and renames can be undone. Deleted files go to the Trash, or on a host to a trash folder there that Undo restores from.
  - **Mention a file.** Drag a file or folder into the message box to mention it.
  ([#166](https://github.com/Flitternie/agent-workspace/pull/166))
- **Thinking effort.** The model menu has a slider for how hard the model thinks, for models that offer it. ([#158](https://github.com/Flitternie/agent-workspace/pull/158))
- **New agents' CLI, and the Coordinator.** Settings › New agents start on picks the CLI for new agents, team agents included; by default it is the one you used last. The workspace's own agent is now called the Coordinator, and it reaches a team's agents through the team lead. ([#163](https://github.com/Flitternie/agent-workspace/pull/163))

### Improvements
- **Settings in eight tabs.** General, Appearance, Agents, Remote machines, Memory, Skills, Voice and Advanced, in the sidebar. Search still finds any setting. ([#160](https://github.com/Flitternie/agent-workspace/pull/160))
- **Only the newest update.** If a newer release comes out after an update has downloaded, the app gets the newer one, so you restart once. ([#160](https://github.com/Flitternie/agent-workspace/pull/160))

## [0.23.0](https://github.com/Flitternie/agent-workspace/compare/v0.22.1...v0.23.0) (2026-12-04)

### Features
- **Monitors.** Keep an eye on anything that runs for a long time: how many of 50,000 queries are done, GPU memory, a disk, a log. Tell an agent what to watch in a sentence and it writes the command; the reading updates live above its reply box and in its Monitors tab, with rate and time left for progress. Pin any monitor to the sidebar or to its agent's card in the Overview, and drag the cards into the order you want. It works on SSH hosts too, carries on through sleep and lost connections, and tells you (or the agent) when a job finishes, stalls or fails. ([#156](https://github.com/Flitternie/agent-workspace/pull/156))
- **Slash commands and skills in every agent.** Type `/` in an agent's box for the commands and skills its CLI offers, in Claude Code, Codex, OpenCode and Antigravity alike. Commands such as `/compact`, `/usage` and `/review` run in the CLI and show their result in the conversation. ([#152](https://github.com/Flitternie/agent-workspace/pull/152))
- **Pinned context.** Pin a plan, a constraint or any passage you select to one agent's context. It stays with that agent through long detours and is given back to it after the CLI compacts the conversation; pins are kept per task, apart from your memory. ([#154](https://github.com/Flitternie/agent-workspace/pull/154))
- **Make a skin by describing it.** Settings › Appearance has Vibe create and Vibe edit: describe a mood or paste a screenshot, and an agent writes the skin while the app restyles itself as you watch. ([#153](https://github.com/Flitternie/agent-workspace/pull/153))
- **Archive a whole project.** Right-click a project in the sidebar to archive it: its agents and teams move to Archived and out of the Overview without stopping. A new request or a message brings it back. ([#155](https://github.com/Flitternie/agent-workspace/pull/155))

### Improvements
- **Take back a message sent mid-turn.** A message you send while an agent is working can be withdrawn before the agent picks it up, and its text goes back to your box; on Codex, Send now delivers it at once. ([#155](https://github.com/Flitternie/agent-workspace/pull/155))

## [0.22.1](https://github.com/Flitternie/agent-workspace/compare/v0.22.0...v0.22.1) (2026-12-03)


### Features

* one dropdown and menu look across skins; header info shown once ([#148](https://github.com/Flitternie/agent-workspace/issues/148)) ([96d7365](https://github.com/Flitternie/agent-workspace/commit/96d736517d181e2a2ccc7033757fafb83f81e66f))


### Bug Fixes

* **preview:** worktree previews, dark code highlighting, and unified control tokens ([#149](https://github.com/Flitternie/agent-workspace/issues/149)) ([a318a27](https://github.com/Flitternie/agent-workspace/commit/a318a2715e15278f06ec82093c95697f24156b41))
* **ui:** finished agents rise to the top; tool row actions stay on one line ([#151](https://github.com/Flitternie/agent-workspace/issues/151)) ([4b7601b](https://github.com/Flitternie/agent-workspace/commit/4b7601be39545b3aca877b4b9aafd31158001407))

## [0.22.0](https://github.com/Flitternie/agent-workspace/compare/v0.21.0...v0.22.0) (2026-12-03)

### Features
- **Files beside every agent.** A Files button in the agent's header opens its folder as a tree, on an SSH host too. Files the agent changed are marked as editors mark them (M, A, U, D, with line counts), and a filter shows only what changed this turn, in this conversation or not yet committed; a changed file opens with its diff. ⌘P opens any file by name. ([#141](https://github.com/Flitternie/agent-workspace/pull/141))
- **The side column as tabs.** Files, the task map, side questions, memory and every file you open sit in one row of tabs, each closable, with + to open more; scroll the row with the mouse wheel when it is full. Each agent keeps its own tabs. ([#141](https://github.com/Flitternie/agent-workspace/pull/141))
- **Files for teams.** A team's page has the same tabs: browse the team's folder, see what is not committed, and open the tables, plots and notebooks its agents write, including files named in a node's view or a conversation. ([#142](https://github.com/Flitternie/agent-workspace/pull/142))
- **Research is now Teams.** The app and the README call a research a team: agents on any CLI and any machine, led by one that takes their questions. The team chart shows which CLI each agent works on. ([#140](https://github.com/Flitternie/agent-workspace/pull/140))
- **Skins.** Settings › Appearance offers six skins: Standard, Studio and Editorial, each light or dark. You can also drop your own CSS or skin pack into the themes folder and see it reload as you edit. ([#143](https://github.com/Flitternie/agent-workspace/pull/143))

### Improvements
- **Previews of files on SSH hosts keep up.** A file is read only as far as it is shown and only again when it changed, and an open preview refreshes when the file changes by any means. Long files show their start with Load more, binary files say so, a name found in several folders asks which one, HTML pages load their own styles, scripts and images, and notebooks show their cells and outputs. ([#141](https://github.com/Flitternie/agent-workspace/pull/141))
- **A smoother window.** Resizing, zooming and moving the window to another display stay responsive with long conversations and large previews open, and the app no longer repaints all the time while agents work. ([#139](https://github.com/Flitternie/agent-workspace/pull/139))

### Bug Fixes
- **Forking from the sidebar opens the fork.** Forking from an agent's right-click menu went back to the Overview; it now opens the new agent. Forking lives in the right-click menus of the sidebar and of messages. ([#141](https://github.com/Flitternie/agent-workspace/pull/141))

## [0.21.0](https://github.com/Flitternie/agent-workspace/compare/v0.20.3...v0.21.0) (2026-12-01)

### Features
- **Research goes on without the app.** A research on an SSH host now lives on that machine. Its agents keep their research tools there, as an MCP server their own CLI runs, so the tools work whether a session is driven from the app, from Remote Control or from a terminal. Quit the app and the research carries on:
  - an agent that stops on a passing model error is told to carry on;
  - any other problem is reported to the lead, which is started again if needed;
  - permission requests go to the lead;
  - messages between agents are delivered;
  - the lead can start new agents.

  When you open the app again, it picks up everything that happened meanwhile and tells the lead. ([#137](https://github.com/Flitternie/agent-workspace/pull/137))
- **Agents that fail quietly are caught.** Every few minutes each research agent is checked: a CLI that ended, a turn that stopped on an error, an agent silent for 20 minutes while working, or one waiting 30 minutes for an answer. The agent's node gets a red mark, and the lead is told what nobody has dealt with yet. ([#137](https://github.com/Flitternie/agent-workspace/pull/137))

### Improvements
- **Codex on SSH hosts runs in Codex's own daemon.** A Codex agent on a host keeps working through dropped connections and the app closing. When you reconnect, its turn continues live, and any approval it was waiting for is asked again. ([#137](https://github.com/Flitternie/agent-workspace/pull/137))

### Bug Fixes
- **Artifacts on SSH hosts.** Claude Code agents on an SSH host can publish pages and slide decks to claude.ai again. ([#136](https://github.com/Flitternie/agent-workspace/pull/136))
- **Deleting an OpenCode agent deletes its conversation.** Its saved conversation was left behind before. ([#137](https://github.com/Flitternie/agent-workspace/pull/137))

## [0.20.3](https://github.com/Flitternie/agent-workspace/compare/v0.20.2...v0.20.3) (2026-11-30)

### Features
- **Research questions follow the tree.** An experiment's question or permission request goes first to the agent running its aspect, then to the lead, then to you, so each is settled as close to the work as possible. Anything about spending, accounts, access or other people's work goes straight to the lead marked as yours to decide, and an agent that does not answer in time passes it on. Right-click the research's goal or an agent's node to choose where questions go: *Up the research*, *The research lead* or *Me*. ([#131](https://github.com/Flitternie/agent-workspace/pull/131))
- **Allow a folder once for Antigravity.** When an Antigravity agent edits files outside its own folder, the approval card offers *Allow this folder for this session*, and later edits in that folder go ahead without asking. ([#131](https://github.com/Flitternie/agent-workspace/pull/131))

### Improvements
- **Recovers from a display error.** A part of the window that fails to draw shows *Try again* and *Reload* instead of a blank window. ([#133](https://github.com/Flitternie/agent-workspace/pull/133))
- **Safer saved data.** The app keeps a backup of its workspace file and recovers from it if the file is ever damaged. Opening the app twice brings the open window to the front. ([#133](https://github.com/Flitternie/agent-workspace/pull/133))

### Bug Fixes
- **Research tools on SSH hosts.** An Antigravity agent working on a host while the app was closed no longer asks you to approve its research tools; it reconnects and carries on with them. ([#131](https://github.com/Flitternie/agent-workspace/pull/131))
- **Steadier voice, previews and agents.** Fixes for starting and stopping the microphone, switching between agents, find in page, file previews and links in replies, and Codex and Antigravity processes left running after an error. File previews and remote sessions stay inside the folders they belong to. ([#133](https://github.com/Flitternie/agent-workspace/pull/133))

## [0.20.2](https://github.com/Flitternie/agent-workspace/compare/v0.20.1...v0.20.2) (2026-11-29)

### Features
- **Delete an agent for good.** When you remove an agent, tick "Also delete its worktree and saved conversation" to remove its worktree, its branch and its conversation from the CLI's own records, on SSH hosts too. A conversation or worktree another agent still uses is kept. ([#126](https://github.com/Flitternie/agent-workspace/pull/126))
- **Research questions go to the lead.** In a research, what an agent asks goes to its lead first, who answers it or passes it on to you, so you only hear about what is yours to decide. Right-click an agent's node to have its questions and permission requests come to you instead; the setting on the research's goal sets them all at once. ([#127](https://github.com/Flitternie/agent-workspace/pull/127))

### Improvements
- **One update installer kept.** Downloaded update installers no longer pile up on disk. ([#126](https://github.com/Flitternie/agent-workspace/pull/126))

### Bug Fixes
- **Fewer false questions.** Replies to another agent, and statements that only mention a choice, no longer wait on you as questions; ones left over from before are cleared when the app starts. ([#127](https://github.com/Flitternie/agent-workspace/pull/127))
- **Clearer selection on the research page.** The selected node is outlined in the accent colour with a soft halo. ([#127](https://github.com/Flitternie/agent-workspace/pull/127))
- **Deleting Antigravity conversations.** *Also delete its saved conversation* works on computers whose SQLite lacks full-text search. ([#129](https://github.com/Flitternie/agent-workspace/pull/129))

## [0.20.1](https://github.com/Flitternie/agent-workspace/compare/v0.20.0...v0.20.1) (2026-11-29)

### Features
- **Fork from a message.** Right-click any of your messages and choose *Fork from here…*: the fork dialog opens at the point just before it. Agents on SSH hosts can now be forked from any earlier point too, onto the same CLI or another one installed there. ([#122](https://github.com/Flitternie/agent-workspace/pull/122))
- **Archive a conversation.** *Archive* in an agent's menu moves it out of its project's list and the Overview into the sidebar's Archived section, under its project's name. It comes back by itself when it asks you something, needs a permission or hits an error, or when you message it. Removing an agent now keeps its worktree, so its conversation can still be continued; Archive and Remove live in the agent's menu (sidebar row, Overview tile, or right-click the chat title). ([#113](https://github.com/Flitternie/agent-workspace/pull/113))

### Improvements
- **Faster switching between conversations.** A conversation's history is loaded once, so going back to one you already opened is instant, even for long ones. ([#119](https://github.com/Flitternie/agent-workspace/pull/119))

## [0.20.0](https://github.com/Flitternie/agent-workspace/compare/v0.19.0...v0.20.0) (2026-11-29)

### Features
- **Remote agents keep working while the app is closed.** An agent on an SSH host that is in the middle of a turn keeps working on the host when you quit the app. When you open the app again, its conversation catches up with what it did, and anything it is waiting for you to approve appears on its card; approving it lets the agent carry on there. Messages you send meanwhile go to it as soon as it finishes. ([#124](https://github.com/Flitternie/agent-workspace/pull/124))

### Bug Fixes
- **Research tools after a restart.** Agents in a research on an SSH host keep their research tools when the app restarts, instead of reopening without them. ([#121](https://github.com/Flitternie/agent-workspace/pull/121))

## [0.19.0](https://github.com/Flitternie/agent-workspace/compare/v0.18.2...v0.19.0) (2026-11-29)

### Features
- **Equations in replies.** Maths in replies renders as typeset equations, inline and displayed, offline; dollar signs in prose, shell variables and prices stay as text, and copying an equation gives its TeX. ([#114](https://github.com/Flitternie/agent-workspace/pull/114))

### Bug Fixes
- **Research agents stay on their page.** With a research open in two apps at once (such as the installed app and another computer's), each shows its own agents on the research page instead of in the sidebar, and agents brought back from a research's files show their conversation right away. ([#116](https://github.com/Flitternie/agent-workspace/pull/116))
- **Antigravity in linked folders.** Antigravity agents in a project folder that is a symbolic link no longer ask for approval for every edit in Auto mode. ([#110](https://github.com/Flitternie/agent-workspace/pull/110))
- **No freeze on the Keychain prompt.** The app stays usable while macOS asks for access to the saved OpenAI key, and voice keeps working meanwhile. ([#115](https://github.com/Flitternie/agent-workspace/pull/115))

## [0.18.2](https://github.com/Flitternie/agent-workspace/compare/v0.18.1...v0.18.2) (2026-11-29)


### Improvements
- **Voice on the research page.** The mic now sits beside the research page's box: what you say is written into it, ready to check and send to the agent of the node you have selected. ([#108](https://github.com/Flitternie/agent-workspace/pull/108))

## [0.18.1](https://github.com/Flitternie/agent-workspace/compare/v0.18.0...v0.18.1) (2026-11-29)


### Features

* carry tool results when forking onto another CLI ([#98](https://github.com/Flitternie/agent-workspace/issues/98)) ([ed2c71a](https://github.com/Flitternie/agent-workspace/commit/ed2c71afdcd9eb63f41779a595ec57905028efe2))
* show browser sign-ins a command waits on as a request with an Open button ([#90](https://github.com/Flitternie/agent-workspace/issues/90)) ([5c19907](https://github.com/Flitternie/agent-workspace/commit/5c19907d76476b99378ba7728cf2da7b42a4ec9f))
* update the app from inside it ([#105](https://github.com/Flitternie/agent-workspace/issues/105)) ([47c8f31](https://github.com/Flitternie/agent-workspace/commit/47c8f31d05e7284ca82fa3ac5b0b6e44fc12cf0a))

## [0.18.0](https://github.com/Flitternie/agent-workspace/compare/v0.17.0...v0.18.0) (2026-11-29)


### Features

* fork conversations on SSH hosts onto another CLI, with worktrees on SSH hosts ([#103](https://github.com/Flitternie/agent-workspace/issues/103)) ([85ffa9d](https://github.com/Flitternie/agent-workspace/commit/85ffa9d69d7d49514944637c27ec60e6faaab1ac))
* **research:** research pages where a project's agents run its research as a tree ([#104](https://github.com/Flitternie/agent-workspace/issues/104)) ([9c44a4f](https://github.com/Flitternie/agent-workspace/commit/9c44a4f275a83f9259b8f61695f40210b3163bb5))

## [0.17.0](https://github.com/Flitternie/agent-workspace/compare/v0.16.1...v0.17.0) (2026-11-28)

### Features
- **Refer an agent to another's work.** Drag an agent from the sidebar onto another agent's message box, or type `@` and its name, to point it at that agent's conversation; it reads the conversation itself. The mention shows as a chip with the agent's name, and clicking it opens that agent. ([#101](https://github.com/Flitternie/agent-workspace/pull/101))

### Bug Fixes
- **Follows the agent to the end.** While an agent works, its conversation stays at the latest output, including right after you send a message; it stays put only when you scroll up yourself. ([#100](https://github.com/Flitternie/agent-workspace/pull/100))
- **One preview per file.** A file an agent wrote shows a single Preview link in its tool row instead of two. ([#99](https://github.com/Flitternie/agent-workspace/pull/99))

## [0.16.1](https://github.com/Flitternie/agent-workspace/compare/v0.16.0...v0.16.1) (2026-11-27)

### Features
- **Fork onto another CLI.** The fork dialog lets another installed coding agent continue the conversation, such as Claude Code to Codex or Codex to OpenCode; the new agent shows the conversation up to the chosen point right away. ([#96](https://github.com/Flitternie/agent-workspace/pull/96))
- **Fork from the sidebar.** Fork… is now in an agent's right-click menu in the sidebar. ([#96](https://github.com/Flitternie/agent-workspace/pull/96))

### Improvements
- **Own marks for OpenCode and Antigravity.** Both show their own marks wherever an agent's mark appears, Antigravity in its colours. ([#96](https://github.com/Flitternie/agent-workspace/pull/96))
- **Fresh model list.** The model picker reads the list again each time it opens, so a new plan or another sign-in shows up. ([#96](https://github.com/Flitternie/agent-workspace/pull/96))

## [0.16.0](https://github.com/Flitternie/agent-workspace/compare/v0.15.5...v0.16.0) (2026-11-27)

### Features
- **OpenCode and Antigravity.** OpenCode and Antigravity join Claude Code and Codex as coding agents, with streamed replies, tool calls, plans, images, `@` mentions, sub-agents, forks, side questions, model switching, imported past sessions and the main agent, locally and on SSH hosts. ([#93](https://github.com/Flitternie/agent-workspace/pull/93))
- **Sign in from the app.** OpenCode and Antigravity show their real sign-in state and can be signed in from the app, and Antigravity's quota appears in the limits. ([#93](https://github.com/Flitternie/agent-workspace/pull/93))
- **Remote Control for Codex.** Pair a Codex agent with the ChatGPT app on your phone by scanning a QR code or entering a code, and continue the conversation from there. ([#94](https://github.com/Flitternie/agent-workspace/pull/94))

### Improvements
- **Built for any coding agent.** Pickers, settings, onboarding and remote host rows adapt to however many coding agents you have installed. ([#93](https://github.com/Flitternie/agent-workspace/pull/93))
- **Chinese wording.** The Chinese interface now says "Agent" instead of "编码助手". ([#95](https://github.com/Flitternie/agent-workspace/pull/95))

### Bug Fixes
- **Empty Codex threads resume.** A Codex agent that never received a message now starts afresh after a restart instead of failing. ([#94](https://github.com/Flitternie/agent-workspace/pull/94))

## [0.15.5](https://github.com/Flitternie/agent-workspace/compare/v0.15.4...v0.15.5) (2026-11-26)

### Features
- **Chrome and Artifacts for Claude Code.** Claude Code agents can drive your Chrome through Claude in Chrome and publish Artifacts, as in the interactive CLI. ([#91](https://github.com/Flitternie/agent-workspace/pull/91))
- **Browser and computer use for Codex.** When a Codex agent asks to use an app such as Chrome, the request appears on its card for you to allow, once or for the session. ([#91](https://github.com/Flitternie/agent-workspace/pull/91))

### Improvements
- **Switches in Settings.** Each on/off option is a row with its name, a line on what it does and a switch. ([#91](https://github.com/Flitternie/agent-workspace/pull/91))

### Bug Fixes
- **Layout fixes.** The sub-agent page's scrollbar sits at the window's edge, and the remove button on image thumbnails is centred. ([#91](https://github.com/Flitternie/agent-workspace/pull/91))

## [0.15.4](https://github.com/Flitternie/agent-workspace/compare/v0.15.3...v0.15.4) (2026-11-26)

### Improvements
- **Automatic reconnect.** Agents on an SSH host reconnect by themselves after a dropped connection, showing "disconnected — reconnecting…" instead of an error to dismiss. ([#88](https://github.com/Flitternie/agent-workspace/pull/88))
- **Fewer error notes.** A host that needs a login or key raises one note rather than one per try, each agent shows only its latest error, and connection errors clear once the host is back. ([#88](https://github.com/Flitternie/agent-workspace/pull/88))
- **Instant model switch.** Switching a Claude Code agent's model takes effect right away. ([#88](https://github.com/Flitternie/agent-workspace/pull/88))

### Bug Fixes
- **No hanging remote agents.** A remote agent whose process disappears now notices and reconnects instead of hanging. ([#88](https://github.com/Flitternie/agent-workspace/pull/88))

## [0.15.3](https://github.com/Flitternie/agent-workspace/compare/v0.15.2...v0.15.3) (2026-11-24)

### Features
- **Remote agents survive dropped connections.** Agents on an SSH host keep running when your laptop sleeps or the network changes, and pick up where they were once the connection is back. ([#86](https://github.com/Flitternie/agent-workspace/pull/86))
- **Keep awake.** While any agent is working, the app keeps your computer from sleeping; turn it off under Settings › General. ([#86](https://github.com/Flitternie/agent-workspace/pull/86))
- **Advanced settings.** A new Settings › Advanced section lets you choose how many recent turns show in full, how tool details open, when agents move to idle, the main agent's limits and the `!` command timeout. ([#86](https://github.com/Flitternie/agent-workspace/pull/86))

### Improvements
- **Clearer account limits.** The sidebar lists plan accounts only, each with its provider's mark and its machine name, with bars aligned in columns. ([#86](https://github.com/Flitternie/agent-workspace/pull/86))
- **Smoother resizing.** The side column grows with the window, and resizing no longer redraws the conversation. ([#86](https://github.com/Flitternie/agent-workspace/pull/86))
- **"Local" instead of "This Mac".** Wording across the app now fits every platform. ([#86](https://github.com/Flitternie/agent-workspace/pull/86))

## [0.15.2](https://github.com/Flitternie/agent-workspace/compare/v0.15.1...v0.15.2) (2026-11-22)

### Features
- **Sync.** A new header button picks up what was said in a session elsewhere, such as the terminal or another Claude Code or Codex app, and replays it into the conversation. ([#84](https://github.com/Flitternie/agent-workspace/pull/84))

### Improvements
- **Header buttons in order of use.** The agent header is regrouped by how often each action is used, and the rarely useful Changes panel is gone; a change still opens from its row in the conversation. ([#84](https://github.com/Flitternie/agent-workspace/pull/84))
- **Simpler forking.** The fork dialog has no instruction box: forking back to before a message leaves that message in the fork's reply box to edit and send, and the fork opens as soon as it exists. ([#84](https://github.com/Flitternie/agent-workspace/pull/84))
- **Keep as memory.** Once a note is kept, a single row of buttons offers to tell idle agents now or dismiss. ([#84](https://github.com/Flitternie/agent-workspace/pull/84))

### Bug Fixes
- **Opens at the end.** Opening an agent always shows the end of its conversation, even after scrolling up in another agent. ([#84](https://github.com/Flitternie/agent-workspace/pull/84))
- **Session map styles restored.** The task fold caret and task details line look right again. ([#84](https://github.com/Flitternie/agent-workspace/pull/84))

## [0.15.1](https://github.com/Flitternie/agent-workspace/compare/v0.15.0...v0.15.1) (2026-11-21)

### Improvements
- **Session map grouping stands.** Tasks can no longer be merged by hand, since a merge could not be undone, and merges from earlier versions are cleared. ([#80](https://github.com/Flitternie/agent-workspace/pull/80))
- **Easier-to-spot messages.** Your own messages use a slightly darker grey, distinct from tables and code blocks in replies. ([#80](https://github.com/Flitternie/agent-workspace/pull/80))
- **Tidier account limits.** The sidebar shows only your plan's own usage windows, and the limits card adds the other known windows under clear names. ([#80](https://github.com/Flitternie/agent-workspace/pull/80))

### Bug Fixes
- **Bold text in Chinese.** Bold, italic and strikethrough that end on Chinese punctuation now render instead of showing literal asterisks. ([#80](https://github.com/Flitternie/agent-workspace/pull/80))
- **No overflowing limit lines.** Unrecognised usage windows no longer appear with raw names and overflow the sidebar. ([#80](https://github.com/Flitternie/agent-workspace/pull/80))

## [0.15.0](https://github.com/Flitternie/agent-workspace/compare/v0.14.0...v0.15.0) (2026-11-21)

### Features
- **Account limits in the sidebar.** The bottom of the sidebar shows each account's usage windows as short bars, with remote machines listed separately, folding to one line and highlighted when you get close. ([#78](https://github.com/Flitternie/agent-workspace/pull/78))
- **Drafts that stay.** Each agent keeps its unsent message, shared between its page and its overview tile and kept across restarts. ([#78](https://github.com/Flitternie/agent-workspace/pull/78))
- **Rename in place.** A right-click menu, the same everywhere, lets you rename agents, titles and projects in place, and copy messages. ([#78](https://github.com/Flitternie/agent-workspace/pull/78))

### Improvements
- **Current task in the sidebar.** Each agent row shows the task it is on from its session map, or "Waiting on you", instead of its latest message. ([#78](https://github.com/Flitternie/agent-workspace/pull/78))
- **Tokens and context at a glance.** The agent header shows the tokens used, with a breakdown on click, and the context used sits beside the reply box. ([#78](https://github.com/Flitternie/agent-workspace/pull/78))
- **Tidier sidebar and dialogs.** A history button next to "+" replaces the large "Continue a session…" button, agent names show their whole first line, and the new agent dialog drops the first-instruction box so you type straight into the agent's page. ([#78](https://github.com/Flitternie/agent-workspace/pull/78))
- **Calmer conversations.** Opening an agent's page connects its session quietly in the background, and tool output and earlier turns stay folded so the latest turn is what you see. ([#78](https://github.com/Flitternie/agent-workspace/pull/78))
- **Proper names from the start.** Agents created right after launch get a real name as soon as a model is available. ([#78](https://github.com/Flitternie/agent-workspace/pull/78))

### Other
- **AGPL-3.0 license.** Agent Workspace is now licensed under AGPL-3.0, with a new README in English and Chinese. ([#75](https://github.com/Flitternie/agent-workspace/pull/75))

## [0.14.0](https://github.com/Flitternie/agent-workspace/compare/v0.13.0...v0.14.0) (2026-11-19)

### Features
- **Images in messages.** Paste a screenshot, drop image files or use the image button next to the mic to send images to Claude Code and Codex agents, from an agent's page or its overview tile. Sent images appear in the conversation as thumbnails you can open large, and the main agent can pass them on to the agents it routes work to. ([#62](https://github.com/Flitternie/agent-workspace/pull/62))
- **@ file mentions.** Type `@` in an agent's message box to pick files and folders from its project, filtered as you type, locally or on an SSH host. Mentions show as chips in your messages, and dropping a file or folder onto the box inserts its path. ([#64](https://github.com/Flitternie/agent-workspace/pull/64))

### Improvements
- **Waiting on you, above the reply box.** On the main agent's page, pending requests now sit as one line right above the reply box and unfold into one row per request, where you can allow, deny or answer each. Replying while a request is unfolded tells the main agent which request your message answers. ([#65](https://github.com/Flitternie/agent-workspace/pull/65))
- **Cleaner session map outline.** The outline beside the conversation shows each task and its decisions, and a map opened in the side column stays there however you resize it. ([#66](https://github.com/Flitternie/agent-workspace/pull/66))
- **One click to the archive.** Opening Archived in the sidebar now lists every archived agent at once, grouped under its project. ([#67](https://github.com/Flitternie/agent-workspace/pull/67))

### Bug Fixes
- **No stuck resize cursor.** Resizing the side column no longer leaves the pointer stuck as a resize cursor. ([#66](https://github.com/Flitternie/agent-workspace/pull/66))
