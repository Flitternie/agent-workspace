# Changelog

Entries from v0.16.2 on are written by release-please from the Conventional Commit titles of merged pull requests (see CONTRIBUTING.md). Earlier releases: [GitHub releases](https://github.com/Flitternie/agent-workspace/releases).

## [0.25.0](https://github.com/Flitternie/agent-workspace/compare/v0.25.5...v0.25.0) (2026-12-21)


### Features

* **acp:** align ACP auto-mode with Claude Code via worktree git sandbox, allow_always memory, and task-intent classifier ([#184](https://github.com/Flitternie/agent-workspace/issues/184)) ([6692801](https://github.com/Flitternie/agent-workspace/commit/6692801747c273c3163d6438ef21c427ef6eb928))
* **agent-view:** files, previews and changes in a tabbed side column, remote included ([#141](https://github.com/Flitternie/agent-workspace/issues/141)) ([83f2f95](https://github.com/Flitternie/agent-workspace/commit/83f2f9536e112e1f63aa4f8b6634ad837c761d96))
* **agent-view:** fork from a message, and from any point on SSH hosts ([#122](https://github.com/Flitternie/agent-workspace/issues/122)) ([cbf841a](https://github.com/Flitternie/agent-workspace/commit/cbf841ad852442727b85d9d129df4e57116156ab))
* **agent-view:** render equations in replies, offline ([#114](https://github.com/Flitternie/agent-workspace/issues/114)) ([63055dd](https://github.com/Flitternie/agent-workspace/commit/63055dd5907c0f0d14f6c105742c25b57cdcacf2))
* carry tool results when forking onto another CLI ([#98](https://github.com/Flitternie/agent-workspace/issues/98)) ([ed2c71a](https://github.com/Flitternie/agent-workspace/commit/ed2c71afdcd9eb63f41779a595ec57905028efe2))
* **composer:** attach files as cards; files for agents on SSH hosts are uploaded there ([#165](https://github.com/Flitternie/agent-workspace/issues/165)) ([1a6e38c](https://github.com/Flitternie/agent-workspace/commit/1a6e38cb937eb68d039cc708b345c07a9823ff9a))
* **composer:** refer an agent to another agent's conversation ([#101](https://github.com/Flitternie/agent-workspace/issues/101)) ([041e6f4](https://github.com/Flitternie/agent-workspace/commit/041e6f444702436fe54766135c5d6e2d30ab70ea))
* **composer:** unified "/" command & skill menu across CLIs with result feedback ([#152](https://github.com/Flitternie/agent-workspace/issues/152)) ([49772ab](https://github.com/Flitternie/agent-workspace/commit/49772ab8dd92605022b4ce1c50107d81117fa13e))
* **context:** add per-task Pinned Context with automatic compaction re-anchor ([#154](https://github.com/Flitternie/agent-workspace/issues/154)) ([9f14d9b](https://github.com/Flitternie/agent-workspace/commit/9f14d9b6cf9d66d85e7a2120e70ae1cfd182eeba))
* Coordinator and team lead named apart; teams reached via their lead; new agents' CLI ([#163](https://github.com/Flitternie/agent-workspace/issues/163)) ([cff7a91](https://github.com/Flitternie/agent-workspace/commit/cff7a9147562b8e6155d1e9cf5e668d0a5624edc))
* **files:** file tree uploads, downloads from SSH hosts, move, rename, new folders and delete ([#166](https://github.com/Flitternie/agent-workspace/issues/166)) ([0ecfb66](https://github.com/Flitternie/agent-workspace/commit/0ecfb669994dc9afdedb4c1a10c2c025e7700aa7))
* fork conversations on SSH hosts onto another CLI, with worktrees on SSH hosts ([#103](https://github.com/Flitternie/agent-workspace/issues/103)) ([85ffa9d](https://github.com/Flitternie/agent-workspace/commit/85ffa9d69d7d49514944637c27ec60e6faaab1ac))
* **model:** add stepped pill thinking-effort slider in ModelPicker ([#158](https://github.com/Flitternie/agent-workspace/issues/158)) ([a69f9bb](https://github.com/Flitternie/agent-workspace/commit/a69f9bb976c4127352c4ab49e6f1ec227a85048d))
* **monitors:** watch any command's output live, with each agent ([#156](https://github.com/Flitternie/agent-workspace/issues/156)) ([d5a66a3](https://github.com/Flitternie/agent-workspace/commit/d5a66a3b73bdb4634ad3fc2711ce9dfe095f24a7))
* one dropdown and menu look across skins; header info shown once ([#148](https://github.com/Flitternie/agent-workspace/issues/148)) ([96d7365](https://github.com/Flitternie/agent-workspace/commit/96d736517d181e2a2ccc7033757fafb83f81e66f))
* **remote:** phone access (beta) with SSH agents reachable while the computer is away ([#169](https://github.com/Flitternie/agent-workspace/issues/169)) ([5e90b54](https://github.com/Flitternie/agent-workspace/commit/5e90b545fa56642962e6774d2aa3d4b69306c967))
* **research:** files and previews in the research page's side column ([#142](https://github.com/Flitternie/agent-workspace/issues/142)) ([bf49315](https://github.com/Flitternie/agent-workspace/commit/bf493158b43b15e8cf6be5457538cbd6e4d511b8))
* **research:** look after a research and serve its tools on its own machine ([#137](https://github.com/Flitternie/agent-workspace/issues/137)) ([58c6dcf](https://github.com/Flitternie/agent-workspace/commit/58c6dcf35b47501bd27526a392d965c626581fb8))
* **research:** research pages where a project's agents run its research as a tree ([#104](https://github.com/Flitternie/agent-workspace/issues/104)) ([9c44a4f](https://github.com/Flitternie/agent-workspace/commit/9c44a4f275a83f9259b8f61695f40210b3163bb5))
* **research:** route questions up the research tree; fewer Antigravity approvals ([#131](https://github.com/Flitternie/agent-workspace/issues/131)) ([18a7ac6](https://github.com/Flitternie/agent-workspace/commit/18a7ac66ea366bc1b0d558b3bb7d8a213ecccc36))
* **research:** speak into the research page's box ([#108](https://github.com/Flitternie/agent-workspace/issues/108)) ([c67d9ae](https://github.com/Flitternie/agent-workspace/commit/c67d9aef7a9a9d7cf03030565fb60b08e769af73))
* **runtime:** full offline SSH research continuity, host monitors, live catch-up, and away briefing ([#188](https://github.com/Flitternie/agent-workspace/issues/188)) ([69692da](https://github.com/Flitternie/agent-workspace/commit/69692da7d3fa6a82212f4aa8c0e6d0dfdceef380))
* **settings,updater:** 8-tab paged Settings & skip older downloaded updates ([#160](https://github.com/Flitternie/agent-workspace/issues/160)) ([6a833da](https://github.com/Flitternie/agent-workspace/commit/6a833daedcbdbdfed1f7bda71e21543b3b9a0887))
* show browser sign-ins a command waits on as a request with an Open button ([#90](https://github.com/Flitternie/agent-workspace/issues/90)) ([5c19907](https://github.com/Flitternie/agent-workspace/commit/5c19907d76476b99378ba7728cf2da7b42a4ec9f))
* **sidebar:** archive single conversations into the Archived section ([#113](https://github.com/Flitternie/agent-workspace/issues/113)) ([bea0616](https://github.com/Flitternie/agent-workspace/commit/bea0616d57d9fa332fea74426800c3ce752e44e8))
* **sidebar:** delete an agent with its worktree and saved conversation ([#126](https://github.com/Flitternie/agent-workspace/issues/126)) ([0d37c05](https://github.com/Flitternie/agent-workspace/commit/0d37c0519c6d1f090f7a25fcffbfcb6fc2d6615f))
* smarter ACP auto-permissions, side-channel team approvals log, and long-running member cleanup & archiving ([#181](https://github.com/Flitternie/agent-workspace/issues/181)) ([c41f1dc](https://github.com/Flitternie/agent-workspace/commit/c41f1dca251d8111b7bffa098dbcc348ef5abc0b))
* **ssh:** keep agents on SSH hosts working while the app is closed ([#124](https://github.com/Flitternie/agent-workspace/issues/124)) ([75c3001](https://github.com/Flitternie/agent-workspace/commit/75c300110320f953518ffe67615a02f5bbca57fe))
* **team:** call research a team, in the README and the app ([#140](https://github.com/Flitternie/agent-workspace/issues/140)) ([8e1850b](https://github.com/Flitternie/agent-workspace/commit/8e1850be6c316b32bfa33da819fe7dab62b89de9))
* **themes:** add Vibe create and edit studio for live hot-reloaded skins ([#153](https://github.com/Flitternie/agent-workspace/issues/153)) ([ea3f269](https://github.com/Flitternie/agent-workspace/commit/ea3f26915e1124db6c5ddd59be784425a1ee3b7b))
* **themes:** headless skin SDK, built-in skins, and hot-pluggable skin packs ([#143](https://github.com/Flitternie/agent-workspace/issues/143)) ([1cca93f](https://github.com/Flitternie/agent-workspace/commit/1cca93f44c710288cd635cfcf4b93ba13f875ab6))
* update the app from inside it ([#105](https://github.com/Flitternie/agent-workspace/issues/105)) ([47c8f31](https://github.com/Flitternie/agent-workspace/commit/47c8f31d05e7284ca82fa3ac5b0b6e44fc12cf0a))
* **workspace:** project-level archiving & withdrawable mid-turn steers ([#155](https://github.com/Flitternie/agent-workspace/issues/155)) ([31c7dac](https://github.com/Flitternie/agent-workspace/commit/31c7dac62cfadb1077f3f5b962e011ecbeddfcb3))


### Bug Fixes

* **acp:** fold companion Other fields and respect optional question fields ([#175](https://github.com/Flitternie/agent-workspace/issues/175)) ([9b59b2d](https://github.com/Flitternie/agent-workspace/commit/9b59b2d5e0e5b7c58e0be7f007cda8f89cd7b76b))
* **acp:** stream Antigravity subagent steps and results from transcript logs ([#177](https://github.com/Flitternie/agent-workspace/issues/177)) ([bed5d8e](https://github.com/Flitternie/agent-workspace/commit/bed5d8e288164ec86125698c1ea9b2c74b1259ae))
* **agent-view:** keep following the end of the conversation while the agent works ([#100](https://github.com/Flitternie/agent-workspace/issues/100)) ([242b132](https://github.com/Flitternie/agent-workspace/commit/242b132e0601163bb4ff1a0d45c144990f14017a))
* **agent-view:** list a written file once in its tool row ([#99](https://github.com/Flitternie/agent-workspace/issues/99)) ([7a68386](https://github.com/Flitternie/agent-workspace/commit/7a68386cd0c83ac11f499504c9a1acdce710e3f0))
* **antigravity:** delete a conversation where sqlite has no FTS5 ([#129](https://github.com/Flitternie/agent-workspace/issues/129)) ([82d42cc](https://github.com/Flitternie/agent-workspace/commit/82d42cc0c343d91cd7f4b071df50a0f52e2c77c9))
* **antigravity:** fewer approvals and history on the phone while away ([#172](https://github.com/Flitternie/agent-workspace/issues/172)) ([83ed46d](https://github.com/Flitternie/agent-workspace/commit/83ed46d2e386412cd16078a91835fa0b3a1e9a51))
* **antigravity:** resolve symlinked project folders so Auto stops asking ([#110](https://github.com/Flitternie/agent-workspace/issues/110)) ([9913281](https://github.com/Flitternie/agent-workspace/commit/9913281c17d50ce6c0332366d83c963280fe0908))
* **attention:** stop questions nobody needs to answer from piling up ([#127](https://github.com/Flitternie/agent-workspace/issues/127)) ([df93029](https://github.com/Flitternie/agent-workspace/commit/df930293184e55e866b379dea00e8c01611f2283))
* harden security boundaries, fix runtime bugs and add PR CI ([#133](https://github.com/Flitternie/agent-workspace/issues/133)) ([70e6b12](https://github.com/Flitternie/agent-workspace/commit/70e6b120a54e739c56535ee5f5fb60ab2425850f))
* **preview:** worktree previews, dark code highlighting, and unified control tokens ([#149](https://github.com/Flitternie/agent-workspace/issues/149)) ([a318a27](https://github.com/Flitternie/agent-workspace/commit/a318a2715e15278f06ec82093c95697f24156b41))
* **research:** fix stale Codex side-approval fork, tail-clip memory, inject latest user instructions, and match space-prefixed MCP tools ([#192](https://github.com/Flitternie/agent-workspace/issues/192)) ([419c270](https://github.com/Flitternie/agent-workspace/commit/419c270837d29b355acc3f9f12a615ef6b2644db))
* **research:** give agents on an SSH host their research tools after a restart ([#121](https://github.com/Flitternie/agent-workspace/issues/121)) ([e23e749](https://github.com/Flitternie/agent-workspace/commit/e23e7498df597d12fda1945db8ab6b185d356f06))
* **research:** keep a research's agents on its page in every app ([#116](https://github.com/Flitternie/agent-workspace/issues/116)) ([4d8f10b](https://github.com/Flitternie/agent-workspace/commit/4d8f10b3cded7a90073654310e950602b43ada6d))
* **settings:** read the saved OpenAI key without blocking the app ([#115](https://github.com/Flitternie/agent-workspace/issues/115)) ([6f66c9b](https://github.com/Flitternie/agent-workspace/commit/6f66c9b052e7fd709b115627bcc1785bccbf7047))
* **ssh:** give Claude Code agents on SSH hosts the Artifact tool ([#136](https://github.com/Flitternie/agent-workspace/issues/136)) ([d532ab6](https://github.com/Flitternie/agent-workspace/commit/d532ab63eb0178f12ffc90ab99c38ffa6616954b))
* **ui:** finished agents rise to the top; tool row actions stay on one line ([#151](https://github.com/Flitternie/agent-workspace/issues/151)) ([4b7601b](https://github.com/Flitternie/agent-workspace/commit/4b7601be39545b3aca877b4b9aafd31158001407))


### Performance

* **agent-view:** fetch each conversation's transcript once ([#119](https://github.com/Flitternie/agent-workspace/issues/119)) ([37a5806](https://github.com/Flitternie/agent-workspace/commit/37a58063b949ee08cf745c301587943463a53711))
* use less power with a large workspace ([#171](https://github.com/Flitternie/agent-workspace/issues/171)) ([f31ee03](https://github.com/Flitternie/agent-workspace/commit/f31ee032cddd93e438d7093c274d15d92f96383b))
* **window:** stay responsive on resize, zoom and display moves, and note long frames ([#139](https://github.com/Flitternie/agent-workspace/issues/139)) ([9786cc7](https://github.com/Flitternie/agent-workspace/commit/9786cc792beba34fa997be879acbbfb4faa9cc8f))


### Miscellaneous

* release 0.20.3 ([9191ba9](https://github.com/Flitternie/agent-workspace/commit/9191ba9f0438fed68ee0939cded0f2cfa3190337))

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
