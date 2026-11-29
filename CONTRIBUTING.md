# Contributing to Agent Workspace

Thanks for wanting to help improve Agent Workspace. This guide covers workflow expectations, local setup, project conventions, verification, and pull requests.

## Before Opening a Pull Request

To save everyone's time and avoid redundant or conflicting work:

1. **Open an issue first**: Before writing code for a new feature, UX change, or non-trivial refactor, please open an issue to describe the problem and proposed approach so we can align on scope and design first. (Small typo fixes or obvious, isolated bug fixes are fine to open directly.)
2. **Check for existing coverage and duplicates**: Search the current app features, `README.md` / `app/README.md`, and open or recent issues and pull requests first. Make sure your change is not already covered by an existing feature, setting, or in-progress PR to avoid duplicate or redundant functionality.

## Development Setup

Requirements:

- Node.js 22+
- macOS (Apple Silicon tested) or Windows (x64, experimental)
- Optional: signed-in `claude` and/or `codex` CLIs for real-agent workflows; an OpenAI API key or a downloaded local speech model for voice

```bash
npm run setup        # installs dependencies into app/node_modules (caches stay in app/.cache)
npm run demo         # launches a separate demo workspace with mock agents (app/.data-demo)
npm start            # builds and runs the real workspace (app/.data)
cd app && npm run dev # Vite dev server + Electron for UI iteration
```

All app data, worktrees, downloaded models, and caches stay inside `app/`. Development runs never modify `~/.claude`, `~/.codex`, or global caches.

## Architecture & Invariants

Keep these boundaries intact when making changes:

- **Main / Preload / Renderer isolation**: Electron runs with `contextIsolation: true`, `sandbox: true`, and `nodeIntegration: false`. Every renderer → main call must be declared in `app/src/shared/ipc.ts` with a Zod schema and exposed through the allowlist in `app/src/preload/index.ts`.
- **Permissions are never bypassed**: Claude Code and Codex always run under their own sandbox/permission modes. The main agent may only forward a user's explicit, fresh approval from the latest message and must never auto-approve permanent `allow_always` rules.
- **File preview safety**: Local and SSH file previews stay inside the agent's workspace roots unless explicitly confirmed for that exact `(taskId, path)` target. Credential/key locations (`isPrivate`) are never previewed, HTML previews remain isolated under `amw-preview://`, and active content (`.html`, `.svg`, scripts) is never handed to `shell.openPath`.
- **Internationalization (EN / 中文)**: Every user-facing literal passed to `t()` / `tr()` in `app/src/renderer/` must have a matching entry (with identical `{placeholders}`) in `app/src/renderer/locales/zh.ts`. This is enforced by `app/tests/unit/i18n.test.ts`.
- **UI consistency**: Reuse existing panel containers, theme tokens, and drag-to-resize handles when adding sidebars or panels so layout and resize behavior stay consistent across the app.
- **Cross-platform paths & processes**: Avoid POSIX-only shell commands (`ls`, `sh -c`, negative-PID `process.kill(-pid)`) in local cross-platform code paths; prefer `node:fs` APIs and platform-aware process termination.

## Testing & Verification

Before opening a pull request, run the required checks from `app/`:

```bash
cd app
npm run typecheck    # strict TypeScript check (must pass with 0 errors)
npm test             # fast Vitest unit suite (runs on macOS & Windows in CI)
npm run build        # builds main, preload, and renderer bundles
```

Optional end-to-end and live checks:

```bash
cd app
npm run test:e2e                             # Electron E2E with mock agents
AMW_E2E_REAL=1 npm run test:e2e              # opt-in real Claude Code / Codex E2E
AMW_E2E_SSH_HOST=<alias> npm run test:e2e -- ssh-remote  # opt-in SSH host E2E
```

Notes for writing tests:

- Unit tests must pass on both macOS and Windows (CI runs both). Guard POSIX-only shell/symlink tests with `process.platform !== 'win32'` where needed, and always clean up temporary directories created under `os.tmpdir()`.
- Add regression unit tests when fixing security, routing, storage, or state bugs.

## Pull Request Guidelines

- **Link the issue**: Reference the issue discussed beforehand (e.g. `Closes #123`) and briefly confirm how the change complements rather than duplicates existing features.
- **Group related changes**: Combine closely related fixes or small improvements into a single focused PR rather than opening separate PRs for each tiny change.
- **Do not bump `app/package.json` version** in regular feature/fix PRs — bumping `version` on `main` triggers the automated Release workflow (`.github/workflows/release.yml`).
- **Keep diffs clean**: Do not commit `.data/`, `.data-demo/`, `.cache/`, `.models/`, `out/`, `release/`, or `test-results/` artifacts.
- **Describe verification**: Include what changed, why, and which checks (`typecheck`, `test`, `build`, E2E) were run in your PR description.
