# Coding CLI acceptance checks

Record the exact CLI, CLI version, platform and transport. Run against a temporary home, project and model endpoint. Protect normal sessions, credentials and billing. A successful handshake verifies only initialization.

## Current evidence

Local macOS checks used DeepSeek Harness 0.2.2-rc.1 and Pi 1.12.0. A loopback model endpoint generated deterministic tool calls. The CLIs and the workspace bridges were real. Coordinator probes used fixture tools. In a second check each CLI was the only available provider in a temporary workspace. Both started a team lead and read the test team goal and monitor list through the actual workspace tools. These checks did not run an experiment or contact a paid model.

| Check | DeepSeek Harness | Pi |
| --- | --- | --- |
| Connection | Native `dsh acp` | Native `pi --mode rpc` with an app-scoped extension. No pi-acp installation required |
| Authentication | Manual configuration, availability reports installation | Checks available models with `--list-models`. A configured model does not prove the credential is valid |
| Prompt, streamed text, same session after restart | Verified | Verified |
| Import and fork | Resume by id only. No history replay or fork | Session discovery and replay verified. Fork uses a text copy |
| Model and reasoning | Listed one model and changed effort from high to off | Switched between two local models. Effort levels come from the selected model |
| File approvals | Observed a denied write and an allowed write. The CLI starts read-only. A write without an escalation request may fail until DSH retries with a permission request | Observed denied and approved writes. The first approval for Git covered a second invocation in the same session |
| Coordinator | Called list_workspace_agents and list_projects | Called the same tools with only read enabled among built-in tools |
| Team and monitor | Started a lead and called research_overview and monitor_list | Started a lead and called the same tools |
| Workspace skills | Library location provided in instructions | Passed via --skill. Check the command menu with a real library |
| SSH and offline takeover | Absolute Python launcher and resume path implemented. Live host pending | Detached transport with a local shell and fixture CLI tested. Live host pending |
| Phone history | Native log reader unavailable | Fixture test covers the latest branch, excluding tools and reasoning |
| Native memory sync, quota display, deleting original sessions, nested agent tracking | Unavailable | Unavailable |

## Checklist for each new CLI

- [ ] Check missing executable, installed version, signed-out state, sign-in and token expiry. Never log credentials.
- [ ] Start, stream, interrupt, resume and import. Check replay for duplicates, failed resume and branch selection.
- [ ] Switch models and effort levels. Verify usage, images, file mentions, skills and slash commands.
- [ ] Deny a real edit and verify the file is unchanged. Allow an edit and verify its diff. Test scope across repeated commands, reconnect, different folders and different agents.
- [ ] Check the coordinator and a read-only team lead cannot edit. Check worker tools, escalation, monitor lifecycle and delegation through the lead.
- [ ] Test SSH disconnect and reconnect, offline takeover, history from a phone and a stopped CLI.
- [ ] Test forks, side questions, session deletion, native memory sharing, quota and sub-agents. Hide unsupported actions and record gaps.
- [ ] Run typecheck, build, unit tests and an interactive check on each supported platform. Record skipped checks separately.

Run the focused suite from `app` with `npx vitest run tests/unit/acp.test.ts tests/unit/pi-rpc.test.ts tests/unit/session-history.test.ts tests/unit/acp-auth.test.ts tests/unit/acp-workspace.test.ts tests/unit/preferred-provider.test.ts`.
