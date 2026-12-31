import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { RemoteAccess } from './remote-access';
import { createHash, randomUUID } from 'node:crypto';
import { app, BrowserWindow, dialog, safeStorage, ipcMain, Menu, net, Notification, powerMonitor, powerSaveBlocker, protocol, screen, session, shell, systemPreferences, type MenuItemConstructorOptions } from 'electron';
import { EVENT_APP_ACTION, EVENT_THEME, EVENT_TRANSCRIPT, EVENT_WORKSPACE, ipcSchemas, type AppActionEvent, type IpcChannel } from '../shared/ipc';
import { parseThemeSwatch, type BuiltinThemeId, type ThemePayload, type ThemeShellId } from '../shared/themes';
import { openableKind } from '../shared/preview';
import type { AgentProvider, CodingProvider, ImageRef, PermissionMode, Settings, TranscriptItem, WorkspaceSnapshot } from '../shared/types';
import { KeyStore } from './keystore';
import { checkOpenAiKey, envOpenAiKey, loadOpenAiKey, OpenAiClient } from './openai';
import { ClaudeAdapter } from './providers/claude';
import { CodexAdapter } from './providers/codex';
import { AcpAdapter } from './providers/acp';
import { AcpLogins } from './providers/acp-login';
import { ACP_AGENTS } from '../shared/acp-agents';
import { MockAdapter } from './providers/mock';
import { LocalStt } from './stt/local';
import {
  pointerInFloatingPanel,
  anchorFloatingResize,
  buildFloatingModel,
  FLOATING_DEFAULT_WIDTH,
  FLOATING_MAX_WIDTH,
  FLOATING_MIN_WIDTH,
  FLOATING_STAGE_H,
  FLOATING_STAGE_PAD_TOP,
  FLOATING_STAGE_PAD_X,
  FLOATING_STAGE_W,
  floatingCardToWinRect,
  floatingWinToCardRect,
  resizeFloatingWidthFromEdge,
  shouldFloatingBeVisible,
  shouldHideFloatingWhenMainFocused,
  shouldSendSystemNotification,
  snapFloatingBounds,
  type FloatingRect,
} from '../shared/floating';
import { Workspace } from './workspace';
import { ThemeService } from './themes';
import { buildVibeSkinPrompt } from './vibe-skin';
import { Updater } from './updater';
import type { ResearchDoc } from '../shared/research';
import { documentToHtml } from './documents';
import { bundleIcon, installedApps, launch, launchCommand } from './open-in-app';
import { cancelHostLogin, cancelLogin, desktopApps, installOnHost, loginWithApiKey, logoutCli, sendHostLoginCode, startHostLogin, startLogin, waitLogin, type LoginMethod } from './login';

// All app state lives in one app-owned directory (default: <app>/.data) so the
// prototype never touches other apps' or the user's global configuration.
const appRoot = app.getAppPath();
// `npm run demo` (AMW_MODE=demo) is a separate entry with mock agents and its own
// data dir, so the real workspace never fills up with demo tasks.
const demoMode = process.env.AMW_MODE === 'demo';
// Packaged builds live in a read-only bundle: their data goes to the OS app-data folder
// (macOS: ~/Library/Application Support/Agent Workspace). From source it stays in app/.
const userBase = app.isPackaged ? join(app.getPath('appData'), 'Agent Workspace') : appRoot;
// A test build can carry its own data folder (electron-builder `-c.extraMetadata.amwDataDir=…`), so it
// never touches the real workspace however macOS starts it (translocated apps drop their environment).
const builtDataDir = (() => {
  try {
    return (JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as { amwDataDir?: string }).amwDataDir;
  } catch {
    return undefined;
  }
})();
const dataDir = process.env.AMW_DATA_DIR ?? builtDataDir ?? join(userBase, app.isPackaged ? (demoMode ? 'Demo' : 'Workspace') : demoMode ? '.data-demo' : '.data');
mkdirSync(dataDir, { recursive: true });
app.setPath('userData', join(dataDir, 'electron'));
app.setName('Agent Workspace');
// Windows 10/11 requires the process AppUserModelID to match the NSIS installer's appId so native Toast banners display reliably.
if (process.platform === 'win32') app.setAppUserModelId('com.flitternie.agentworkspace');
// One process per dataDir so two windows never overwrite workspace.json concurrently.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
const allowTestEnv = !app.isPackaged || !!builtDataDir;

const appIcons = new Map<string, string>();
/** An app's icon as a data URL (Electron reads it from the bundle), cached. */
async function appIcon(path: string): Promise<string | undefined> {
  if (appIcons.has(path)) return appIcons.get(path);
  try {
    // The bundle's own icon; Electron's file icon (often a blank document for an .app) only as a fallback.
    const own = await bundleIcon(path, join(app.getPath('userData'), 'app-icons'));
    const fallback = own ? undefined : await app.getFileIcon(path, { size: 'normal' });
    const url = own ?? (fallback && !fallback.isEmpty() ? fallback.toDataURL() : undefined);
    if (url) appIcons.set(path, url);
    return url;
  } catch {
    return undefined;
  }
}

const log = (...args: unknown[]) => {
  if (process.env.AMW_DEBUG) console.log('[amw]', ...args);
};

// OpenAI key: environment > saved in Settings (encrypted, read once the app is ready) > openai.key file.
const keyStore = new KeyStore(dataDir);
const key = loadOpenAiKey(appRoot);
// On-device speech models are shared by the real and demo entries and kept inside the app folder.
let notifyModels = () => {};
const localStt = new LocalStt(process.env.AMW_MODELS_DIR ?? join(userBase, app.isPackaged ? 'Models' : '.models'), () => notifyModels());
const openai = key ? new OpenAiClient(key) : undefined;
// OpenCode, Antigravity…: one shared ACP adapter per registry entry (tests about Claude Code and Codex alone turn them off).
const acpAdapters: Record<string, AcpAdapter> = process.env.AMW_ACP_OFF === '1' ? {} : Object.fromEntries(ACP_AGENTS.map((spec) => [spec.id, new AcpAdapter(spec)]));
const acpOf = (provider: string): AcpAdapter => {
  const a = acpAdapters[provider];
  if (!a) throw new Error(`${provider} is not a coding agent reached through ACP.`);
  return a;
};
const workspace = new Workspace({
  dataDir,
  // Tests send deleted files to a folder of their own (AMW_TEST_TRASH), not the user's Trash.
  trashItem: async (path) => {
    const testTrash = allowTestEnv ? process.env.AMW_TEST_TRASH : undefined;
    if (!testTrash) return shell.trashItem(path);
    const { mkdirSync, renameSync } = await import('node:fs');
    mkdirSync(testTrash, { recursive: true });
    renameSync(path, join(testTrash, `${Date.now()}-${path.split(/[\\/]/).pop()}`));
  },
  adapters: {
    claude: new ClaudeAdapter(),
    codex: new CodexAdapter(),
    mock: new MockAdapter(join(dataDir, 'mock-sessions')),
    ...acpAdapters,
  },
  openai,
  localStt,
  log,
  demo: demoMode,
  // A monitor's alert, as a system notification (clicking it brings the app forward).
  onMonitorAlert: (m, alert, reading) => {
    const zh = workspace.settings().language === 'zh';
    const said: Record<string, [string, string]> = {
      done: ['finished', '已完成'],
      stalled: [`no change for ${m.stallMin} min`, `${m.stallMin} 分钟没有变化`],
      failing: ['keeps failing', '连续运行失败'],
      warn: ['warning', '警告'],
      error: ['error', '出错'],
    };
    showSystemNotification({
      title: `${m.title} · ${said[alert][zh ? 1 : 0]}`,
      body: reading.error ?? reading.view?.text?.split('\n').pop() ?? '',
      silent: alert === 'warn',
      onClick: () => bringMainToFront(),
    });
  },
  // Automatic turn-finish notification banner (aligned with phone push; respects per-conversation & team mutes).
  onFinishNotify: (info) => {
    const zh = workspace.settings().language === 'zh';
    const suffix =
      info.kind === 'research'
        ? info.failed
          ? zh
            ? '出错停止'
            : 'stopped with an error'
          : zh
            ? '本轮已完成'
            : 'finished its turn'
        : info.failed
          ? zh
            ? '出错停止'
            : 'stopped with an error'
          : zh
            ? '已完成'
            : 'finished';
    showSystemNotification({
      title: `${info.title} · ${suffix}`,
      subtitle: info.subtitle,
      body: info.body.replace(/\s+/g, ' ').trim().slice(0, 200),
      silent: false,
      onClick: () =>
        bringMainToFront(
          info.taskId
            ? { action: 'focus-task', taskId: info.taskId }
            : info.kind === 'research'
              ? { action: 'focus-research', researchId: info.id }
              : { action: 'focus-task', taskId: info.id },
        ),
    });
  },
  // An agent needs approval, asks a question, needs browser sign-in, or failed.
  onAttentionNotify: (info) => {
    const zh = workspace.settings().language === 'zh';
    const suffix =
      info.kind === 'approval'
        ? info.highRisk
          ? zh
            ? '高风险待审批'
            : 'high-risk approval'
          : zh
            ? '等待审批'
            : 'needs approval'
        : info.kind === 'signin'
          ? zh
            ? '需要登录'
            : 'sign-in needed'
          : info.kind === 'error'
            ? zh
              ? '运行出错'
              : 'error'
            : zh
              ? '等待回复'
              : 'needs reply';
    showSystemNotification({
      title: `${info.title} · ${suffix}`,
      subtitle: info.subtitle,
      body: (info.headline || info.body).replace(/\s+/g, ' ').trim().slice(0, 200),
      silent: false,
      onClick: () => bringMainToFront({ action: 'focus-task', taskId: info.taskId }),
    });
  },
  hiddenSessionDirs: [join(appRoot, '.cache')],
  // Tests: the background model answers from a file (never a real CLI), e.g. a session map grouping.
  ...(process.env.AMW_BACKGROUND_ANSWER ? { backgroundModel: async () => readFileSync(process.env.AMW_BACKGROUND_ANSWER!, 'utf8') } : {}),
});
notifyModels = () => workspace.notifyChanged();
// Signing in to an ACP CLI, its own way (providers/acp-login.ts); on success, recycle stale sessions & resume paused turns.
const acpLogins = new AcpLogins((provider, host, ok) => {
  if (ok) void workspace.onAccountChanged(provider as CodingProvider, host).catch(() => {});
  else void (host ? workspace.checkHost(host, { quiet: true }) : workspace.refreshCapabilities({ localOnly: true })).catch(() => {});
});
const keySource = (): 'env' | 'file' | null => (envOpenAiKey() ? 'env' : key ? 'file' : null);
if (key) workspace.setOpenAi(openai, { source: keySource(), last4: key.slice(-4) });

/**
 * Applies the best available key: environment, then the one saved in Settings, then the key file.
 * Reading the saved key may wait for the OS keychain (and a person answering its prompt): it never
 * blocks the main thread, the key already in use keeps working meanwhile, a newer request
 * supersedes an older one, and a failure is shown with a retry (the saved key is kept).
 */
let keyRevision = 0;
async function useBestKey(): Promise<void> {
  if (process.env.AMW_NO_OPENAI === '1') return;
  const revision = ++keyRevision;
  const env = envOpenAiKey();
  if (env) {
    workspace.setOpenAi(new OpenAiClient(env), { source: 'env', last4: env.slice(-4) });
    return;
  }
  const current = () => ({ source: workspace.openAiInfo().source, last4: workspace.openAiInfo().last4 });
  if (keyStore.hasSaved()) workspace.setOpenAi(workspace.openAi(), { ...current(), loading: true });
  const apply = (saved: string | undefined) => {
    const file = saved ? undefined : loadOpenAiKey(appRoot);
    const selected = saved || file;
    workspace.setOpenAi(selected ? new OpenAiClient(selected) : undefined, selected ? { source: saved ? 'saved' : 'file', last4: selected.slice(-4) } : { source: null });
  };
  try {
    const saved = await keyStore.load((late) => { if (revision === keyRevision) apply(late); });
    if (revision === keyRevision) apply(saved);
  } catch (error) {
    if (revision === keyRevision) workspace.setOpenAi(workspace.openAi(), { ...current(), error: (error as Error).message });
  }
}

let win: BrowserWindow | null = null;
let floatingWin: BrowserWindow | null = null;
let floatingShown = false;
let floatingDismissedWhileAway = false;
let mainSnapshotPending = false;
let flushDeferredMainSnapshot = (): void => {};
let floatingHovered = false;
let floatingProgrammaticResize = false;
let floatingProgrammaticTimer: NodeJS.Timeout | undefined;
let floatingWidthDragStart: { bounds: FloatingRect; cursor: { x: number; y: number } } | null = null;
let floatingMoveDragStart: { bounds: FloatingRect; cursor: { x: number; y: number } } | null = null;
let floatingBoundsTimer: NodeJS.Timeout | undefined;
let floatingSnapTimer: NodeJS.Timeout | undefined;
let floatingSnapshotTimer: NodeJS.Timeout | undefined;
let floatingLastSig = '';
let floatingPendingSnap: WorkspaceSnapshot | null = null;
let floatingOpacityTimer: NodeJS.Timeout | undefined;
let floatingBlurTimer: NodeJS.Timeout | undefined;

function markFloatingProgrammatic(ms = 140): void {
  if (floatingProgrammaticTimer) clearTimeout(floatingProgrammaticTimer);
  floatingProgrammaticResize = true;
  floatingProgrammaticTimer = setTimeout(() => {
    floatingProgrammaticTimer = undefined;
    floatingProgrammaticResize = false;
  }, ms);
  floatingProgrammaticTimer.unref?.();
}

function clearFloatingProgrammatic(): void {
  if (floatingProgrammaticTimer) {
    clearTimeout(floatingProgrammaticTimer);
    floatingProgrammaticTimer = undefined;
  }
  floatingProgrammaticResize = false;
}

const isMainFocused = (): boolean =>
  !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && (win.isFocused() || BrowserWindow.getFocusedWindow() === win);
const isFloatingVisible = (): boolean => !!floatingWin && !floatingWin.isDestroyed() && (floatingShown || floatingWin.isVisible());
const isFloatingEnabled = (): boolean => !!workspace.settings().floatingWindow?.autoShow;
const hidesFloatingWhenMainFocused = (): boolean => shouldHideFloatingWhenMainFocused(workspace.settings());
const activeNotifications = new Set<Notification>();
let notificationBlocked = false;
let notificationLastError: string | undefined;

function bringMainToFront(action?: AppActionEvent): void {
  if (floatingBlurTimer) {
    clearTimeout(floatingBlurTimer);
    floatingBlurTimer = undefined;
  }
  floatingDismissedWhileAway = false;
  if (hidesFloatingWhenMainFocused()) hideFloatingWindow();
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    if (!win.isFocused()) {
      if (process.platform === 'darwin') app.focus({ steal: true });
      win.focus();
    }
    if (action) sendAppAction(action);
  }
}

function showSystemNotification(opts: {
  title: string;
  subtitle?: string;
  body: string;
  silent?: boolean;
  force?: boolean;
  onClick?: () => void;
}): Promise<{ ok: boolean; blocked?: boolean; error?: string }> {
  if (background || !Notification.isSupported()) {
    return Promise.resolve({ ok: false, error: 'Notifications are not supported on this system.' });
  }
  const settings = workspace.settings();
  if (!opts.force && !shouldSendSystemNotification(settings, isMainFocused())) {
    return Promise.resolve({ ok: false });
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (res: { ok: boolean; blocked?: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const cleanBody = opts.body.replace(/\s+/g, ' ').trim();
    const formattedBody = opts.subtitle ? (cleanBody ? `${opts.subtitle} — ${cleanBody}` : opts.subtitle) : cleanBody;
    const n = new Notification({
      title: opts.title,
      body: formattedBody,
      silent: !!opts.silent,
    });
    // Keep strong references until dismissed/clicked so V8 GC never drops click handlers on Windows/macOS.
    activeNotifications.add(n);
    const release = () => activeNotifications.delete(n);
    n.once('show', () => {
      notificationBlocked = false;
      notificationLastError = undefined;
      if (!app.isPackaged) console.log('[notify] show:', opts.title);
      done({ ok: true });
    });
    n.once('close', release);
    n.once('failed', (_e, error) => {
      release();
      notificationBlocked = true;
      notificationLastError = error || 'Notification blocked by system settings.';
      console.warn('[notify] failed:', opts.title, notificationLastError);
      done({ ok: false, blocked: true, error: notificationLastError });
    });
    n.once('click', () => {
      release();
      opts.onClick?.();
    });
    const timer = setTimeout(() => done({ ok: !notificationBlocked, blocked: notificationBlocked, error: notificationLastError }), 1200);
    timer.unref?.();
    n.show();
  });
}

async function sendTestNotification(opts?: { silent?: boolean; initialPrompt?: boolean }): Promise<{ ok: boolean; blocked?: boolean; error?: string }> {
  const settings = workspace.settings();
  const zh = settings.language === 'zh';
  if (!settings.notifications?.permissionPrompted) {
    workspace.updateSettings({ notifications: { permissionPrompted: true } });
  }
  return showSystemNotification({
    title: opts?.initialPrompt
      ? zh
        ? 'Agent Workspace · 通知已就绪'
        : 'Agent Workspace · Notifications ready'
      : zh
        ? 'Agent Workspace · 测试通知'
        : 'Agent Workspace · Test notification',
    body: opts?.initialPrompt
      ? zh
        ? '后台有 Agent 完成任务或需要你审批时，会在这里弹出横幅提醒。'
        : 'You will see system banners here when an agent finishes a turn or needs your approval.'
      : zh
        ? '系统通知横幅工作正常，点击横幅可立即切回主窗口。'
        : 'System notification banners are working. Click a banner to jump back to the workspace.',
    silent: !!opts?.silent,
    force: true,
    onClick: () => bringMainToFront(),
  });
}

async function openSystemNotificationSettings(): Promise<{ ok: boolean }> {
  if (background) return { ok: false };
  try {
    if (process.platform === 'darwin') {
      await shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension');
      return { ok: true };
    }
    if (process.platform === 'win32') {
      await shell.openExternal('ms-settings:notifications');
      return { ok: true };
    }
  } catch {
    /* ignore */
  }
  return { ok: false };
}
const sendToWin = (channel: string, payload: unknown) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  // Workspace snapshots for floatingWin are deduplicated & throttled in syncFloatingForSnapshot/pushFloatingSnapshot
  // so rapid streaming updates never stall the floating panel even while visible.
  if (channel === EVENT_THEME && floatingWin && !floatingWin.isDestroyed()) {
    floatingWin.webContents.send(channel, payload);
  }
};
const sendAppAction = (action: AppActionEvent) => sendToWin(EVENT_APP_ACTION, action);
const notifyFloatingState = () => sendAppAction({ action: 'floating-state', open: isFloatingEnabled() });

function clampFloatingBounds(x: number | undefined, y: number | undefined, width: number, height: number): { x: number; y: number } {
  const displays = screen.getAllDisplays();
  if (typeof x === 'number' && typeof y === 'number') {
    const match = displays.find((d) => {
      const a = d.workArea;
      return x + width > a.x + 32 && x < a.x + a.width - 32 && y + height > a.y + 24 && y < a.y + a.height - 24;
    });
    if (match) {
      const a = match.workArea;
      return {
        x: Math.max(a.x, Math.min(a.x + a.width - width, Math.round(x))),
        y: Math.max(a.y, Math.min(a.y + a.height - height, Math.round(y))),
      };
    }
  }
  const a = screen.getPrimaryDisplay().workArea;
  // Stage inset already gives 12px right margin and 10px top margin for the visible card.
  return { x: Math.round(a.x + a.width - width), y: Math.round(a.y) };
}

function snapFloatingWinBounds(winRect: FloatingRect, display: FloatingRect): { x: number; y: number } {
  const card = floatingWinToCardRect(winRect);
  const snappedCard = snapFloatingBounds(card, display);
  const minX = display.x;
  const maxX = display.x + Math.max(0, display.width - winRect.width);
  const minY = display.y;
  const maxY = display.y + Math.max(0, display.height - winRect.height);
  return {
    x: Math.max(minX, Math.min(maxX, snappedCard.x - FLOATING_STAGE_PAD_X)),
    y: Math.max(minY, Math.min(maxY, snappedCard.y - FLOATING_STAGE_PAD_TOP)),
  };
}

function snapFloatingWindowToEdge(): void {
  if (!floatingWin || floatingWin.isDestroyed() || floatingProgrammaticResize) return;
  if (floatingBoundsTimer) {
    clearTimeout(floatingBoundsTimer);
    floatingBoundsTimer = undefined;
  }
  const cur = floatingWin.getBounds();
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const snapped = snapFloatingWinBounds(cur, display);
  if (snapped.x !== cur.x || snapped.y !== cur.y) {
    markFloatingProgrammatic(160);
    floatingWin.setBounds({ x: snapped.x, y: snapped.y, width: cur.width, height: cur.height }, false);
  }
  const card = floatingWinToCardRect(cur);
  const compact = !!workspace.settings().floatingWindow?.compact;
  workspace.updateSettings({
    floatingWindow: compact ? { x: snapped.x, y: snapped.y } : { x: snapped.x, y: snapped.y, width: card.width, height: card.height },
  });
}

function saveFloatingBounds(): void {
  if (!floatingWin || floatingWin.isDestroyed() || floatingProgrammaticResize) return;
  if (floatingBoundsTimer) clearTimeout(floatingBoundsTimer);
  if (floatingSnapTimer) clearTimeout(floatingSnapTimer);
  // On non-macOS (where 'moved' does not fire on mouseup), snap cleanly after drag settles.
  if (process.platform !== 'darwin') {
    floatingSnapTimer = setTimeout(() => {
      floatingSnapTimer = undefined;
      snapFloatingWindowToEdge();
    }, 240);
    return;
  }
  const b = floatingWin.getBounds();
  const card = floatingWinToCardRect(b);
  const compact = !!workspace.settings().floatingWindow?.compact;
  floatingBoundsTimer = setTimeout(() => {
    floatingBoundsTimer = undefined;
    workspace.updateSettings({
      floatingWindow: compact ? { x: b.x, y: b.y } : { x: b.x, y: b.y, width: card.width, height: card.height },
    });
  }, 350);
}

function floatingBaseOpacity(opacity?: number): number {
  return Math.min(1, Math.max(0.4, opacity ?? workspace.settings().floatingWindow?.opacity ?? 0.95));
}

function animateFloatingOpacity(target: number, _immediate = false): void {
  if (floatingOpacityTimer) {
    clearInterval(floatingOpacityTimer);
    floatingOpacityTimer = undefined;
  }
  if (!floatingWin || floatingWin.isDestroyed()) return;
  try {
    // Apply opacity in one shot instead of a 22ms interval loop, avoiding macOS vibrancy compositor stutter.
    if (Math.abs(target - floatingWin.getOpacity()) >= 0.005) {
      floatingWin.setOpacity(target);
    }
  } catch {
    /* ignore on unsupported platforms */
  }
}

function syncFloatingOpacity(opacity?: number, opts?: { immediate?: boolean }): void {
  const base = floatingBaseOpacity(opacity);
  const target = floatingHovered ? Math.max(base, 0.98) : base;
  animateFloatingOpacity(target, !!opts?.immediate);
}

function hideFloatingWindow(opts?: { keepBackground?: boolean; force?: boolean }): void {
  floatingHovered = false;
  floatingMoveDragStart = null;
  floatingWidthDragStart = null;
  floatingLastSig = '';
  floatingPendingSnap = null;
  if (floatingSnapshotTimer) {
    clearTimeout(floatingSnapshotTimer);
    floatingSnapshotTimer = undefined;
  }
  clearFloatingProgrammatic();
  if (floatingOpacityTimer) {
    clearInterval(floatingOpacityTimer);
    floatingOpacityTimer = undefined;
  }
  if (!floatingWin || floatingWin.isDestroyed()) {
    floatingShown = false;
    return;
  }
  // Skip redundant native orderOut: calls (otherwise syncFloatingForSnapshot hits AppKit every 30ms while hidden).
  if (!opts?.force && !floatingShown && !floatingWin.isVisible()) return;
  floatingShown = false;
  // On macOS, temporarily dropping focusable before hiding prevents AppKit from transferring key-window
  // focus from the panel onto the background main window when clicking ×.
  const dropFocusFirst = process.platform === 'darwin' && opts?.keepBackground && floatingWin.isFocused() && !isMainFocused();
  if (dropFocusFirst) {
    try {
      floatingWin.setFocusable(false);
    } catch {
      /* ignore */
    }
  }
  floatingWin.hide();
  if (dropFocusFirst) {
    const target = floatingWin;
    setTimeout(() => {
      if (target && !target.isDestroyed()) {
        try {
          target.setFocusable(true);
        } catch {
          /* ignore */
        }
      }
    }, 60).unref?.();
  }
}

function floatingModelOf(snap: WorkspaceSnapshot) {
  const activeOnly = snap.settings.floatingWindow?.activeOnly !== false;
  return buildFloatingModel(snap, Date.now(), { activeOnly });
}

function floatingSignature(snap: WorkspaceSnapshot, model = floatingModelOf(snap)): string {
  const pref = snap.settings.floatingWindow;
  const rows = model.rows
    .map((r) => `${r.id}:${r.dotStatus}:${r.name}:${r.subtitle}:${r.pendingCount ?? 0}:${r.runningSubtasks ?? 0}:${r.approval?.attentionId ?? ''}`)
    .join('|');
  return `${snap.settings.language ?? ''}|${pref?.compact ? 1 : 0}|${pref?.activeOnly === false ? 0 : 1}|${pref?.maxItems ?? ''}|${pref?.opacity ?? ''}|${pref?.width ?? ''}|${model.summary.waiting},${model.summary.running},${model.summary.failed},${model.summary.doneUnread}|${rows}`;
}

function pushFloatingSnapshot(
  snap: WorkspaceSnapshot,
  opts?: { immediate?: boolean; force?: boolean; model?: ReturnType<typeof buildFloatingModel> },
): void {
  if (!floatingWin || floatingWin.isDestroyed() || !floatingWin.isVisible()) return;
  const sig = floatingSignature(snap, opts?.model);
  if (!opts?.force && sig === floatingLastSig) return;
  if (opts?.immediate || opts?.force) {
    if (floatingSnapshotTimer) {
      clearTimeout(floatingSnapshotTimer);
      floatingSnapshotTimer = undefined;
    }
    floatingPendingSnap = null;
    floatingLastSig = sig;
    floatingWin.webContents.send(EVENT_WORKSPACE, snap);
    return;
  }
  floatingPendingSnap = snap;
  if (floatingSnapshotTimer) return;
  floatingSnapshotTimer = setTimeout(() => {
    floatingSnapshotTimer = undefined;
    const next = floatingPendingSnap;
    floatingPendingSnap = null;
    if (!next || !floatingWin || floatingWin.isDestroyed() || !floatingWin.isVisible()) return;
    const nextSig = floatingSignature(next);
    if (nextSig === floatingLastSig) return;
    floatingLastSig = nextSig;
    floatingWin.webContents.send(EVENT_WORKSPACE, next);
  }, 250);
  floatingSnapshotTimer.unref?.();
}

function hasFloatingItems(snap = workspace.snapshot()): boolean {
  return floatingModelOf(snap).rows.length > 0;
}

function syncFloatingForSnapshot(snap = workspace.snapshot(), opts?: { immediate?: boolean }): void {
  // Fast-path before running buildFloatingModel on every 30ms workspace update.
  if (!snap.settings.floatingWindow?.autoShow) {
    hideFloatingWindow();
    return;
  }
  const mainFocused = isMainFocused();
  if (shouldHideFloatingWhenMainFocused(snap.settings) && (mainFocused || floatingDismissedWhileAway)) {
    hideFloatingWindow();
    return;
  }
  const model = floatingModelOf(snap);
  const wantVisible = shouldFloatingBeVisible(snap.settings, {
    mainFocused,
    dismissedWhileAway: floatingDismissedWhileAway,
    hasItems: model.rows.length > 0,
  });
  if (!wantVisible) {
    hideFloatingWindow();
  } else if (!isFloatingVisible()) {
    showFloatingWindow({ inactive: true });
  } else {
    pushFloatingSnapshot(snap, { immediate: opts?.immediate, model });
  }
}

function showFloatingWindow(opts?: { inactive?: boolean }): void {
  if (background) return;
  const snap = workspace.snapshot();
  const model = floatingModelOf(snap);
  if (!shouldFloatingBeVisible(snap.settings, { mainFocused: isMainFocused(), dismissedWhileAway: false, hasItems: model.rows.length > 0 })) return;
  if (floatingWin && !floatingWin.isDestroyed()) {
    syncFloatingOpacity();
    if (!floatingShown || !floatingWin.isVisible()) {
      floatingShown = true;
      if (opts?.inactive) floatingWin.showInactive();
      else floatingWin.show();
    }
    pushFloatingSnapshot(snap, { immediate: true, force: true, model });
    return;
  }
  const pref = snap.settings.floatingWindow ?? {};
  const compact = !!pref.compact;
  const isMac = process.platform === 'darwin';
  const cardW = compact ? 168 : Math.min(FLOATING_MAX_WIDTH, Math.max(FLOATING_MIN_WIDTH, pref.width ?? FLOATING_DEFAULT_WIDTH));
  const cardH = compact ? 28 : Math.min(320, Math.max(80, pref.height ?? 176));
  const width = cardW + FLOATING_STAGE_W;
  const height = cardH + FLOATING_STAGE_H;
  const pos = clampFloatingBounds(pref.x, pref.y, width, height);
  floatingWin = new BrowserWindow({
    width,
    height,
    x: pos.x,
    y: pos.y,
    minWidth: 120 + FLOATING_STAGE_W,
    minHeight: 28 + FLOATING_STAGE_H,
    maxWidth: FLOATING_MAX_WIDTH + FLOATING_STAGE_W,
    maxHeight: 480 + FLOATING_STAGE_H,
    frame: false,
    // On macOS, `type: 'panel'` creates a NonactivatingPanel that stays independent of the main window
    // ONLY when focusable is true (with focusable: false, AppKit promotes the main window on click).
    // On Windows/Linux, focusable: false uses WS_EX_NOACTIVATE cleanly.
    ...(isMac
      ? {
          focusable: true,
          type: 'panel',
          acceptFirstMouse: true,
          transparent: true,
          roundedCorners: false,
        }
      : {
          focusable: false,
          transparent: true,
        }),
    backgroundColor: '#00000000',
    // CSS draws the drop shadow inside the transparent stage so macOS never caches stale shadows
    // or mismatches card/pill contours.
    hasShadow: false,
    alwaysOnTop: true,
    movable: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    title: 'Agent Workspace — Mini Overview',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  floatingWin.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') floatingWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  syncFloatingOpacity(pref.opacity);
  floatingWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void openLink(url);
    return { action: 'deny' };
  });
  floatingWin.webContents.on('will-navigate', (e) => e.preventDefault());
  floatingWin.webContents.on('will-attach-webview', (e) => e.preventDefault());
  floatingWin.webContents.on('render-process-gone', (_e, details) => {
    log('floating render-process-gone:', details.reason, details.exitCode);
    noteStall({ where: 'floating-gone', reason: details.reason, exitCode: details.exitCode });
    floatingShown = false;
    if (floatingWin && !floatingWin.isDestroyed()) floatingWin.destroy();
    floatingWin = null;
  });
  floatingWin.once('ready-to-show', () => {
    if (!floatingWin || floatingWin.isDestroyed()) return;
    const snap = workspace.snapshot();
    if (!shouldFloatingBeVisible(snap.settings, { mainFocused: isMainFocused(), dismissedWhileAway: floatingDismissedWhileAway, hasItems: hasFloatingItems(snap) })) return;
    floatingShown = true;
    if (opts?.inactive) floatingWin.showInactive();
    else floatingWin.show();
  });
  floatingWin.on('show', () => {
    floatingShown = true;
    if (hidesFloatingWhenMainFocused() && isMainFocused()) hideFloatingWindow({ force: true });
  });
  floatingWin.on('hide', () => {
    floatingShown = false;
  });
  floatingWin.on('move', saveFloatingBounds);
  floatingWin.on('moved', snapFloatingWindowToEdge);
  floatingWin.on('resize', saveFloatingBounds);
  floatingWin.on('closed', () => {
    floatingShown = false;
    floatingWin = null;
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const macParam = isMac ? '&mac=1' : '';
  if (!app.isPackaged && devUrl && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(devUrl)) {
    const sep = devUrl.includes('?') ? '&' : '?';
    void floatingWin.loadURL(`${devUrl}${sep}window=floating${macParam}`);
  } else {
    void floatingWin.loadFile(join(appRoot, 'out/renderer/index.html'), { query: isMac ? { window: 'floating', mac: '1' } : { window: 'floating' } });
  }
}

function toggleFloatingWindow(open?: boolean): boolean {
  // Explicit hide from inside the floating card (× button):
  // - When auto-hide-on-focus is on, dismiss for this away-session without erasing the user's preference.
  // - When always-visible (hideWhenMainFocused === false), turn the floating switch off so × closes cleanly.
  if (open === false && isFloatingVisible()) {
    if (hidesFloatingWhenMainFocused()) {
      floatingDismissedWhileAway = !isMainFocused();
      hideFloatingWindow({ keepBackground: true });
      return isFloatingEnabled();
    }
    floatingDismissedWhileAway = false;
    workspace.updateSettings({ floatingWindow: { autoShow: false } });
    hideFloatingWindow({ keepBackground: true });
    notifyFloatingState();
    return false;
  }
  const next = open ?? !isFloatingEnabled();
  floatingDismissedWhileAway = false;
  workspace.updateSettings({ floatingWindow: { autoShow: next } });
  syncFloatingForSnapshot();
  notifyFloatingState();
  return next;
}

function resizeFloatingWindow(width: number, height: number): void {
  if (!floatingWin || floatingWin.isDestroyed() || !floatingWin.isVisible() || floatingMoveDragStart || floatingWidthDragStart) return;
  if (hidesFloatingWhenMainFocused() && isMainFocused()) {
    hideFloatingWindow();
    return;
  }
  const cur = floatingWin.getBounds();
  const display = screen.getDisplayMatching(cur).workArea;
  const w = Math.min(FLOATING_MAX_WIDTH, Math.max(120, Math.round(width))) + FLOATING_STAGE_W;
  const h = Math.min(520, Math.max(28, Math.round(height))) + FLOATING_STAGE_H;
  const next = anchorFloatingResize(cur, w, h, display);
  if (next.x === cur.x && next.y === cur.y && next.width === cur.width && next.height === cur.height) return;
  markFloatingProgrammatic(120);
  floatingWin.setResizable(true);
  floatingWin.setBounds(next, false);
  floatingWin.setResizable(false);
}

function dragFloatingWidth(phase: 'start' | 'move' | 'end' | 'cancel', edge: 'left' | 'right', dx?: number): { width: number } | null {
  if (!floatingWin || floatingWin.isDestroyed()) return null;
  if (phase === 'cancel') {
    floatingWidthDragStart = null;
    clearFloatingProgrammatic();
    return null;
  }
  if (phase === 'start') {
    floatingWidthDragStart = { bounds: floatingWin.getBounds(), cursor: screen.getCursorScreenPoint() };
    markFloatingProgrammatic(30_000);
    return { width: floatingWinToCardRect(floatingWidthDragStart.bounds).width };
  }
  const drag = floatingWidthDragStart ?? { bounds: floatingWin.getBounds(), cursor: screen.getCursorScreenPoint() };
  const curCursor = screen.getCursorScreenPoint();
  const deltaX = typeof dx === 'number' ? dx : curCursor.x - drag.cursor.x;
  const display = screen.getDisplayMatching(drag.bounds).workArea;
  const cardWorkArea: FloatingRect = {
    x: display.x + FLOATING_STAGE_PAD_X,
    y: display.y + FLOATING_STAGE_PAD_TOP,
    width: Math.max(FLOATING_MIN_WIDTH, display.width - FLOATING_STAGE_W),
    height: Math.max(28, display.height - FLOATING_STAGE_H),
  };
  const nextCard = resizeFloatingWidthFromEdge(floatingWinToCardRect(drag.bounds), edge, deltaX, cardWorkArea);
  const next = floatingCardToWinRect(nextCard);
  markFloatingProgrammatic(phase === 'end' ? 160 : 30_000);
  floatingWin.setResizable(true);
  floatingWin.setBounds(next, false);
  floatingWin.setResizable(false);
  if (phase === 'end') {
    floatingWidthDragStart = null;
    workspace.updateSettings({ floatingWindow: { x: next.x, y: next.y, width: nextCard.width } });
  }
  return { width: nextCard.width };
}

function dragFloatingMove(phase: 'start' | 'move' | 'end' | 'settle' | 'cancel', dx?: number, dy?: number): void {
  if (!floatingWin || floatingWin.isDestroyed()) return;
  if (phase === 'cancel') {
    floatingMoveDragStart = null;
    clearFloatingProgrammatic();
    return;
  }
  if (phase === 'settle') {
    // Settle in place without jumping to the current cursor (used when a pointerup was missed outside the panel).
    const hadDrag = !!floatingMoveDragStart;
    floatingMoveDragStart = null;
    if (!hadDrag) {
      clearFloatingProgrammatic();
      return;
    }
    const cur = floatingWin.getBounds();
    const display = screen.getDisplayMatching(cur).workArea;
    const snapped = snapFloatingWinBounds(cur, display);
    markFloatingProgrammatic(160);
    if (snapped.x !== cur.x || snapped.y !== cur.y) {
      floatingWin.setBounds({ x: snapped.x, y: snapped.y, width: cur.width, height: cur.height }, false);
    }
    const card = floatingWinToCardRect(cur);
    const compact = !!workspace.settings().floatingWindow?.compact;
    workspace.updateSettings({
      floatingWindow: compact ? { x: snapped.x, y: snapped.y } : { x: snapped.x, y: snapped.y, width: card.width, height: card.height },
    });
    return;
  }
  if (phase === 'start') {
    floatingMoveDragStart = { bounds: floatingWin.getBounds(), cursor: screen.getCursorScreenPoint() };
    markFloatingProgrammatic(30_000);
    return;
  }
  const drag = floatingMoveDragStart ?? { bounds: floatingWin.getBounds(), cursor: screen.getCursorScreenPoint() };
  const curCursor = screen.getCursorScreenPoint();
  const useCursor = typeof dx !== 'number' || typeof dy !== 'number';
  const deltaX = useCursor ? curCursor.x - drag.cursor.x : dx;
  const deltaY = useCursor ? curCursor.y - drag.cursor.y : dy;
  const rawX = Math.round(drag.bounds.x + deltaX);
  const rawY = Math.round(drag.bounds.y + deltaY);
  if (phase === 'move') {
    markFloatingProgrammatic(2_000);
    // Pure origin translation avoids reallocating macOS vibrancy backing stores on every drag frame.
    floatingWin.setPosition(rawX, rawY, false);
    return;
  }
  floatingMoveDragStart = null;
  const candidate: FloatingRect = { x: rawX, y: rawY, width: drag.bounds.width, height: drag.bounds.height };
  const display = (useCursor ? screen.getDisplayNearestPoint(curCursor) : screen.getDisplayMatching(candidate)).workArea;
  const snapped = snapFloatingWinBounds(candidate, display);
  markFloatingProgrammatic(160);
  floatingWin.setBounds({ x: snapped.x, y: snapped.y, width: drag.bounds.width, height: drag.bounds.height }, false);
  const card = floatingWinToCardRect(drag.bounds);
  const compact = !!workspace.settings().floatingWindow?.compact;
  workspace.updateSettings({
    floatingWindow: compact ? { x: snapped.x, y: snapped.y } : { x: snapped.x, y: snapped.y, width: card.width, height: card.height },
  });
}

const BUILTIN_WINDOW_BG: Record<BuiltinThemeId, string> = {
  standard: '#f4f5f7',
  'standard-dark': '#111317',
  studio: '#f3f3f4',
  'studio-dark': '#111113',
  editorial: '#f3f1ea',
  'editorial-dark': '#181714',
};

/** Syncs native BrowserWindow background color & macOS vibrancy from the active skin's declarative config. */
function syncWindowTheme(payload: ThemePayload): void {
  if (!win || win.isDestroyed()) return;
  const activeCustom = !!payload.customCss?.enabled && !!payload.css;
  const swatch = activeCustom ? parseThemeSwatch(payload.css) : undefined;
  const fallback = payload.skin?.scheme === 'dark' ? '#111317' : '#f4f5f7';
  const bg = swatch?.sidebar?.startsWith('#') ? swatch.sidebar : (BUILTIN_WINDOW_BG[payload.theme] ?? fallback);
  const vibrant = process.platform === 'darwin' && payload.skin?.vibrancy === 'sidebar';
  try {
    if (process.platform === 'darwin') {
      win.setVibrancy(vibrant ? 'sidebar' : null);
    }
    win.setBackgroundColor(vibrant ? '#00000000' : bg);
  } catch {
    /* ignore on unsupported window states */
  }
}

// Lightweight single-file themes + live hot-reload (custom skins live on disk, never in workspace.json).
const themeService = new ThemeService(
  dataDir,
  () => workspace.settings().appearance,
  (appearance) => workspace.updateSettings({ appearance }),
  (payload) => {
    syncWindowTheme(payload);
    sendToWin(EVENT_THEME, payload);
  },
);

// Updating from inside the app: packaged builds (and tests, against a local release feed and a stated version).
const updateApi = allowTestEnv ? process.env.AMW_UPDATE_API : undefined;
const updater =
  app.isPackaged || updateApi
    ? new Updater({
        version: (allowTestEnv ? process.env.AMW_UPDATE_VERSION : undefined) ?? app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        exe: (allowTestEnv ? process.env.AMW_UPDATE_EXE : undefined) ?? app.getPath('exe'),
        mounts: () => (process.platform === 'darwin' ? execFileSync('/sbin/mount', { encoding: 'utf8' }) : ''),
        pid: process.pid,
        dir: join(dataDir, 'updates'),
        fetch: (url, init) => net.fetch(String(url), init),
        api: updateApi,
        onChange: (state) => workspace.setUpdate(state),
        quit: () => app.quit(),
        log,
        // The new version opens on the same data folder when it is not the default one (tests, test builds).
        env: {
          ...(allowTestEnv ? Object.fromEntries(['AMW_UPDATE_API', 'AMW_NO_OPENAI', 'AMW_NO_AUTOLISTEN', 'AMW_MAIN_AGENT'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))) : {}),
          ...(process.env.AMW_DATA_DIR || builtDataDir ? { AMW_DATA_DIR: dataDir } : {}),
        },
        dryRun: allowTestEnv && process.env.AMW_UPDATE_DRY_RUN === '1',
      })
    : undefined;
if (updater) workspace.setUpdate(updater.snapshot);

function ensureDemoRepo(): string {
  const dir = join(dataDir, 'demo-repo');
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'README.md'), '# demo-shop\n\nA tiny demo repository for Agent Workspace.\n');
    writeFileSync(join(dir, 'src', 'orders.ts'), 'export function listOrders() {\n  return [];\n}\n');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=demo@local', '-c', 'user.name=demo', 'commit', '-qm', 'init'], { cwd: dir });
  }
  return dir;
}

// HTML previews load from amw-preview:// rather than iframe srcdoc: a srcdoc frame inherits
// the app's CSP (script-src 'self'), so "Allow scripts" could never work. This scheme serves
// only documents the preview just read, under a CSP of their own: nothing loads from the
// network or disk, inline scripts run only when the iframe's sandbox allows them, and the
// sandbox never grants same-origin, so a page cannot reach the app.
const PREVIEW_SCHEME = 'amw-preview';
const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; script-src 'unsafe-inline'";
// Documents (Word, via textutil) get no scripts at all; PDFs open in Chromium's own viewer.
const DOCUMENT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
const previewDocs = new Map<string, { body: string | Uint8Array; type: string; csp?: string }>();
// Images in messages load from amw-image://img/<id>: only stored images, by their content name.
const IMAGE_SCHEME = 'amw-image';
// Trusted programmable Skin Packs load their compiled JS via amw-skin://pack/<id>/<rev>.js (zero unsafe-eval).
const SKIN_SCHEME = 'amw-skin';
protocol.registerSchemesAsPrivileged([
  { scheme: PREVIEW_SCHEME, privileges: { standard: true, secure: true } },
  { scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true } },
  { scheme: SKIN_SCHEME, privileges: { standard: true, secure: true } },
]);

function servePreviews(): void {
  protocol.handle(PREVIEW_SCHEME, (req) => {
    const doc = previewDocs.get(new URL(req.url).pathname.slice(1));
    if (doc === undefined) return new Response('Preview expired. Refresh it.', { status: 404 });
    return new Response(doc.body as BodyInit, { headers: { 'content-type': doc.type, ...(doc.csp ? { 'content-security-policy': doc.csp } : {}) } });
  });
  protocol.handle(SKIN_SCHEME, (req) => {
    const url = new URL(req.url);
    const match = url.pathname.match(/^\/([^/]+)\/(\d+)\.js$/);
    const active = themeService.current();
    if (!match || !active.customCss?.enabled || !active.packId || !active.script) {
      return new Response('Forbidden', { status: 403 });
    }
    const requestedPack = decodeURIComponent(match[1]);
    if (requestedPack !== active.packId) {
      return new Response('Forbidden', { status: 403 });
    }
    const rev = Number(match[2]);
    const body = `window.__amwRegisterSkin && window.__amwRegisterSkin(${JSON.stringify(active.packId)}, ${rev}, function(React, require, exports, module) {\n'use strict';\n${active.script}\n});\n`;
    return new Response(body, {
      headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' },
    });
  });
  protocol.handle(IMAGE_SCHEME, (req) => {
    const id = new URL(req.url).pathname.slice(1);
    const ref = workspace.attachments.has(id) ? workspace.attachments.read(id) : undefined;
    if (!ref) return new Response('Image not found.', { status: 404 });
    const type = id.endsWith('.png') ? 'image/png' : id.endsWith('.gif') ? 'image/gif' : id.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
    return new Response(new Uint8Array(ref), { headers: { 'content-type': type, 'cache-control': 'max-age=31536000, immutable' } });
  });
}

/** Keeps the latest few documents (one per refresh); older frames show "expired". `key`: the same document keeps its address. */
function addPreviewDoc(body: string | Uint8Array, type = 'text/html; charset=utf-8', csp: string | undefined = PREVIEW_CSP, key: string = randomUUID()): string {
  previewDocs.delete(key);
  previewDocs.set(key, { body, type, csp });
  for (const k of previewDocs.keys()) if (previewDocs.size > 40) previewDocs.delete(k);
  return `${PREVIEW_SCHEME}://doc/${key}`;
}

type Handler = (input: never) => unknown;
/**
 * Where the window's long frames (and the main process's own stalls) are noted, to find what makes the app freeze:
 * logs/stalls.jsonl, kept to its last ~500 KB. Only sizes and names (what was on screen), never content.
 */
const stallLog = join(dataDir, 'logs', 'stalls.jsonl');
function noteStall(entry: Record<string, unknown>): void {
  try {
    mkdirSync(join(dataDir, 'logs'), { recursive: true });
    if (existsSync(stallLog) && statSync(stallLog).size > 1_000_000) writeFileSync(stallLog, readFileSync(stallLog, 'utf8').slice(-500_000).replace(/^[^\n]*\n/, ''));
    appendFileSync(stallLog, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch {
    /* a log that cannot be written is no reason to fail */
  }
}
// The main process blocked (the window then cannot respond at all): its own timer late by more than a second.
let lastBeat = Date.now();
setInterval(() => {
  const late = Date.now() - lastBeat - 500;
  lastBeat = Date.now();
  if (late > 1000) noteStall({ where: 'main', ms: late });
}, 500).unref();

const handlers: { [C in IpcChannel]: Handler } = {
  'diag:stall': (i: Record<string, unknown>) => noteStall({ where: 'window', ...i }),
  'workspace:snapshot': () => workspace.snapshot(),
  'briefing:dismiss': () => workspace.dismissBriefing(),
  'update:check': () => updater?.check(),
  'remote:status': () => remote?.status() ?? null,
  'remote:register': (i: { invite: string }) => remote!.register(i.invite),
  'remote:setEnabled': (i: { on: boolean }) => remote!.setEnabled(i.on),
  'remote:pair': () => remote!.pair(),
  'remote:revoke': (i: { phoneId: string }) => remote!.revoke(i.phoneId),
  'remote:forget': () => remote!.forget(),
  'update:install': () => updater?.install(),
  'transcript:get': (i: { taskId: string }) => workspace.transcript(i.taskId),
  'project:pickDirectory': async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  },
  'project:rename': (i: { projectId: string; name: string }) => workspace.renameProject(i.projectId, i.name),
  'project:archive': (i: { projectId: string; on: boolean }) => workspace.archiveProject(i.projectId, i.on),
  'project:add': (i: { rootPath: string; name?: string; host?: string; create?: boolean }) =>
    workspace.addProject(i.rootPath, i.name, i.host, i.create ? { create: true } : undefined),
  'research:get': (i: { researchId: string }) => workspace.researchLoad(i.researchId),
  'research:refresh': (i: { projectId: string }) => workspace.researchRefresh(i.projectId),
  'research:save': (i: { researchId: string; doc: ResearchDoc }) => workspace.researchSave(i.researchId, i.doc),
  'research:notes': (i: { researchId: string }) => workspace.researchLoadNotes(i.researchId),
  'research:approvals': (i: { researchId: string }) => workspace.researchLoadApprovals(i.researchId),
  'research:cleanupCandidates': (i: { researchId: string }) => workspace.researchCleanupCandidates(i.researchId),
  'research:retire': (i: { researchId: string; nodeIds: string[]; forceWorktree?: boolean; archiveNodes?: boolean; deleteNodes?: boolean }) =>
    workspace.researchRetire(i.researchId, { nodeIds: i.nodeIds, forceWorktree: i.forceWorktree, archiveNodes: i.archiveNodes, deleteNodes: i.deleteNodes }),
  'research:message': (i: { researchId: string; nodeIds: string[]; text: string; images?: ImageRef[] }) => workspace.researchMessage(i.researchId, i.nodeIds, i.text, i.images),
  'research:dissolve': (i: { researchId: string }) => workspace.researchDissolve(i.researchId),
  'research:moveAgents': (i: { researchId: string }) => workspace.researchMoveAgents(i.researchId),
  'research:folders': (i: { projectId: string }) => workspace.researchFolders(i.projectId),
  'research:import': (i: { projectId: string; dir?: string }) => workspace.researchImport(i.projectId, i.dir),
  'research:setProvider': (i: { researchId: string; nodeId?: string; provider: AgentProvider | null }) => workspace.researchSetProvider(i.researchId, i.nodeId, i.provider),
  'research:switchAgent': (i: { researchId: string; taskId: string; provider: AgentProvider }) => workspace.researchSwitchAgent(i.researchId, i.taskId, i.provider).then((t) => ({ taskId: t.taskId, alias: t.alias })),
  'research:fromTasks': (i: { projectId: string; taskIds: string[]; title?: string; dir?: string }) => workspace.researchFromTasks(i.projectId, i.taskIds, i.title, i.dir),
  'research:addTasks': (i: { researchId: string; taskIds: string[] }) => workspace.researchAddTasks(i.researchId, i.taskIds),
  // A research view's HTML block: served like a preview (its own CSP; the iframe's sandbox has no same-origin), by its content.
  'research:html': (i: { html: string }) => addPreviewDoc(i.html, undefined, undefined, `v-${createHash('sha256').update(i.html).digest('hex').slice(0, 32)}`),
  'research:view': (i: { researchId: string; key: string; text: string }) => workspace.researchSetView(i.researchId, i.key, i.text),
  'research:create': (i: { projectId: string; dir?: string; title: string; goal: string; sample: boolean }) => workspace.researchCreate(i.projectId, i.title, i.goal, i.sample, i.dir),
  'ssh:hosts': () => workspace.sshHosts(),
  'ssh:setEnabled': (i: { host: string; enabled: boolean }) => workspace.setHostEnabled(i.host, i.enabled),
  'ssh:check': (i: { host: string; quiet?: boolean }) => workspace.checkHost(i.host, { quiet: i.quiet }),
  'net:online': () => workspace.reconnectNow(),
  // Installing and signing in on a host, when the user asks (they see the command first).
  'ssh:install': async (i: { host: string; provider: 'claude' | 'codex' }) => {
    const r = await installOnHost(i.host, i.provider);
    await workspace.checkHost(i.host, { quiet: true });
    return r;
  },
  'ssh:login': (i: { host: string; provider: 'claude' | 'codex' }) =>
    startHostLogin(i.host, i.provider, (ok) => {
      if (ok) void workspace.onAccountChanged(i.provider, i.host).catch(() => {});
      else void workspace.checkHost(i.host, { quiet: true }).catch(() => {});
    }),
  'ssh:loginCode': (i: { host: string; provider: 'claude' | 'codex'; code: string }) => sendHostLoginCode(i.host, i.provider, i.code),
  'ssh:loginCancel': (i: { host: string; provider: 'claude' | 'codex' }) => cancelHostLogin(i.host, i.provider),
  'ssh:connect': (i: { host: string }) => workspace.connectHost(i.host),
  // OpenCode, Antigravity…: here, or on an enabled host.
  'acp:login': (i: { provider: string; host?: string; mode?: 'code' }) => {
    if (i.host) workspace.requireHost(i.host);
    return acpLogins.start(acpOf(i.provider), i.host, i.mode);
  },
  'acp:loginCode': (i: { provider: string; host?: string; code: string }) => acpLogins.sendCode(acpOf(i.provider), i.host, i.code),
  'acp:loginWait': (i: { provider: string; host?: string }) => acpLogins.wait(acpOf(i.provider), i.host),
  'acp:loginCancel': (i: { provider: string; host?: string }) => acpLogins.cancel(acpOf(i.provider), i.host),
  'ssh:terminal': (i: { host: string }) => workspace.openHostTerminal(i.host),
  'task:create': (i: Parameters<Workspace['createTask']>[0]) => workspace.createTask(i),
  'task:send': (i: { taskId: string; text: string; via: 'text' | 'card'; interrupt?: boolean; images?: ImageRef[]; about?: string }) => workspace.send(i.taskId, i.text, i.via, { interrupt: i.interrupt, images: i.images, openRequest: i.about }),
  'attachment:save': (i: { bytes: Uint8Array; name?: string }) => workspace.attachments.save(i.bytes, i.name),
  'task:interrupt': (i: { taskId: string }) => workspace.interrupt(i.taskId),
  'task:cancelSteer': (i: { taskId: string; itemId: string }) => workspace.cancelSteer(i.taskId, i.itemId),
  'task:flushSteer': (i: { taskId: string; itemId: string }) => workspace.flushSteer(i.taskId, i.itemId),
  'task:models': (i: { taskId: string; fresh?: boolean }) => workspace.listModels(i.taskId, i.fresh),
  'task:setModel': (i: { taskId: string; model: string | null }) => workspace.setModel(i.taskId, i.model ?? undefined),
  'task:setEffort': (i: { taskId: string; effort: string | null }) => workspace.setEffort(i.taskId, i.effort ?? undefined),
  'task:shell': (i: { taskId: string; command: string }) => workspace.runShell(i.taskId, i.command),
  'memory:linkPreview': (i: { host: string }) => workspace.linkPreview(i.host),
  'memory:link': (i: { host: string }) => workspace.linkMachine(i.host),
  'memory:unlink': (i: { host: string }) => workspace.unlinkMachine(i.host),
  'memory:resolveShare': (i: { host: string; kind: 'claude-md' | 'claude-user' | 'codex-md' | 'opencode-md' | 'gemini-md'; how: 'resume' | 'adopt' }) => workspace.resolveShare(i.host, i.kind, i.how),
  'memory:resolveConflict': (i: { id: string; take: 'source' | 'mine' }) => workspace.resolveConflict(i.id, i.take),
  'memory:restoreNote': (i: { id: string }) => workspace.restoreNote(i.id),
  'memory:backups': (i: { host?: string }) => workspace.memoryBackups(i.host),
  'memory:backupContent': (i: { id: string }) => workspace.memoryBackupContent(i.id),
  'memory:restoreBackup': (i: { id: string }) => workspace.restoreMemoryBackup(i.id),
  'skills:list': () => workspace.skills.list(),
  'skills:scan': () => workspace.scanSkills(),
  'skills:import': (i: { key: string }) => workspace.importSkill(i.key),
  'skills:setEnabled': (i: { name: string; enabled: boolean }) => workspace.setSkillEnabled(i.name, i.enabled),
  'skills:remove': (i: { name: string }) => workspace.removeSkill(i.name),
  'task:forkPoints': (i: { taskId: string }) => workspace.forkPoints(i.taskId),
  'task:fork': (i: { taskId: string; upToMessageId?: string; isolate: boolean; instruction?: string; provider?: AgentProvider }) => workspace.forkTask(i.taskId, i),
  'task:retry': (i: { taskId: string }) => workspace.retry(i.taskId),
  'task:resume': (i: { taskId: string }) => workspace.resume(i.taskId),
  'task:warm': (i: { taskId: string }) => workspace.warm(i.taskId),
  'task:sync': (i: { taskId: string }) => workspace.sync(i.taskId),
  'task:setAside': (i: { taskId: string; on: boolean }) => workspace.setAside(i.taskId, i.on),
  'task:remoteControl': (i: { taskId: string; on: boolean }) => workspace.setRemoteControl(i.taskId, i.on),
  'task:remoteControlRevoke': (i: { taskId: string; clientId: string }) => workspace.revokeRemoteDevice(i.taskId, i.clientId),
  'task:stop': (i: { taskId: string }) => workspace.stop(i.taskId),
  'task:rename': (i: { taskId: string; name: string }) => workspace.rename(i.taskId, i.name),
  'task:renameAgent': (i: { taskId: string; alias: string }) => workspace.renameAgent(i.taskId, i.alias),
  'task:viewed': (i: { taskId: string }) => workspace.markViewed(i.taskId),
  'task:setPermissionMode': (i: { taskId: string; mode: PermissionMode }) => workspace.setPermissionMode(i.taskId, i.mode),
  'task:remove': (i: { taskId: string; purge?: boolean }) => workspace.remove(i.taskId, { purge: i.purge }),
  'task:removeInfo': (i: { taskId: string }) => workspace.removeInfo(i.taskId),
  'sessions:discover': (i: { projectId: string; provider: CodingProvider }) => workspace.discoverSessions(i.projectId, i.provider),
  'sessions:discoverAll': () => workspace.discoverAllSessions(),
  // Side questions ("btw"): never part of the agent's conversation.
  // The session map: an agent's turns grouped into tasks by a model (null: group by structure).
  'session:map': (i: { taskId: string }) => workspace.sessionMapGrouping(i.taskId),
  'btw:list': (i: { taskId: string }) => workspace.btwList(i.taskId),
  'btw:ask': (i: { taskId: string; question: string }) => workspace.askBtw(i.taskId, i.question),
  'btw:clear': (i: { taskId: string }) => workspace.clearBtw(i.taskId),
  'pin:add': (i: { taskId: string; body: string; title?: string; sourceItemId?: string }) => workspace.addPin(i.taskId, i.body, i.title, i.sourceItemId),
  'pin:update': (i: { taskId: string; pinId: string; title?: string; body?: string }) => workspace.updatePin(i.taskId, i.pinId, { title: i.title, body: i.body }),
  'pin:remove': (i: { taskId: string; pinId: string }) => workspace.removePin(i.taskId, i.pinId),
  // Typing a folder path in the project chooser: its subfolders, here or on a machine.
  'files:search': (i: { taskId: string; query: string }) => workspace.searchFiles(i.taskId, i.query),
  'files:agent': (i: { taskId: string; otherTaskId: string }) => workspace.agentReference(i.taskId, i.otherTaskId),
  'files:dropped': (i: { taskId: string; paths: string[] }) => workspace.droppedFiles(i.taskId, i.paths),
  'files:upload': (i: { taskId: string; name: string; path?: string; bytes?: Uint8Array }) => workspace.uploadFile(i.taskId, i),
  'files:removeUpload': (i: { taskId: string; path: string }) => workspace.removeUpload(i.taskId, i.path),
  'files:existing': (i: { taskId: string; dir: string; names: string[] }) => workspace.existingNames(i.taskId, i.dir, i.names),
  'files:uploadTo': (i: { taskId: string; dir: string; name: string; path?: string; bytes?: Uint8Array; replace: boolean }) => workspace.uploadToFolder(i.taskId, i.dir, i, i.replace),
  /** A file or folder of an agent on a host, saved where the user picks (a folder as .zip); false when they cancel. */
  'files:download': async (i: { taskId: string; path: string; dir: boolean }) => {
    const name = i.path.replace(/\/+$/, '').split('/').pop() || 'download';
    const r = await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath('downloads'), i.dir ? `${name}.zip` : name) });
    if (r.canceled || !r.filePath) return false;
    await workspace.downloadFromHost(i.taskId, i.path, i.dir, r.filePath);
    shell.showItemInFolder(r.filePath);
    return true;
  },
  'files:move': (i: { taskId: string; from: string; toDir: string; name: string; onConflict: 'fail' | 'replace' | 'keep' }) => workspace.moveEntry(i.taskId, i.from, i.toDir, i.name, i.onConflict),
  'files:mkdir': (i: { taskId: string; dir: string; name: string }) => workspace.makeFolder(i.taskId, i.dir, i.name),
  'files:delete': (i: { taskId: string; path: string }) => workspace.deleteEntry(i.taskId, i.path),
  'files:restore': (i: { taskId: string; trashed: string; path: string }) => workspace.restoreEntry(i.taskId, i.trashed, i.path),
  /** A file or folder of an agent on this computer, shown in Finder. */
  'files:reveal': (i: { taskId: string; path: string }) => shell.showItemInFolder(workspace.previewLocalPath(i.taskId, i.path)),
  'fs:listDirs': (i: { dir: string; host?: string }) => workspace.listDirs(i.dir, i.host),
  'sessions:discoverHost': (i: { host: string }) => workspace.discoverHostSessions(i.host),
  'task:importSession': (i: Parameters<Workspace['importSession']>[0]) => workspace.importSession(i),
  'attention:respond': (i: { attentionId: string; decision?: string; answers?: Record<string, string> }) =>
    workspace.respondAttention(i.attentionId, i.decision, i.answers),
  'attention:dismiss': (i: { attentionId: string }) => workspace.dismissAttention(i.attentionId),
  'attention:openLink': async (i: { attentionId: string }) => {
    const url = workspace.signInUrl(i.attentionId);
    await openLink(url);
  },
  'voice:ensureMic': async () => {
    if (process.platform !== 'darwin') return true;
    if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true;
    return systemPreferences.askForMediaAccess('microphone');
  },
  'voice:transcribe': async (i: { audio: Uint8Array; mimeType: string }) => ({ text: await workspace.transcribe(i.audio, i.mimeType) }),
  'stt:download': (i: { id: string }) => void localStt.download(i.id),
  'stt:cancel': (i: { id: string }) => localStt.cancel(i.id),
  'stt:delete': (i: { id: string }) => localStt.remove(i.id),
  'route:decide': (i: { utterance: string; focusedTaskId: string | null; namedOnly?: boolean }) => workspace.decideRoute(i.utterance, i.focusedTaskId, i.namedOnly),
  'route:dispatch': (i: { utterance: string; focusedTaskId: string | null; target: Parameters<Workspace['dispatch']>[1]; interrupt?: boolean; typed?: boolean }) =>
    workspace.dispatch(i.utterance, i.target, i.focusedTaskId, { interrupt: i.interrupt, typed: i.typed }),
  'file:preview': async (i: { taskId: string; path: string; allowOutside?: boolean; allowSensitive?: boolean; maxBytes?: number }) => {
    const p = await workspace.previewFile(i.taskId, i.path, { allowOutside: i.allowOutside, allowSensitive: i.allowSensitive, maxBytes: i.maxBytes });
    if (p.kind === 'html') return { ...p, frameUrl: addPreviewDoc(p.text ?? '') };
    const { data, ...rest } = p;
    if (p.kind === 'pdf') return { ...rest, frameUrl: addPreviewDoc(data ?? new Uint8Array(), 'application/pdf', undefined) };
    if (p.kind === 'document') return { ...rest, frameUrl: addPreviewDoc(await documentToHtml(data ?? new Uint8Array(), p.path), 'text/html; charset=utf-8', DOCUMENT_CSP) };
    return rest;
  },
  // A cheap look for the preview's live refresh: changed since it was read? (A host's file: one already previewed.)
  'file:stat': (i: { taskId: string; path: string; allowOutside?: boolean; allowSensitive?: boolean }) => workspace.statPreview(i.taskId, i.path, i.allowOutside, i.allowSensitive),
  'git:changes': (i: { taskId: string }) => workspace.gitChanges(i.taskId),
  'monitor:create': (i: Parameters<Workspace['monitorCreate']>[0]) => workspace.monitorCreate({ ...i, by: 'user' }),
  'monitor:update': (i: { id: string; patch: Record<string, unknown> }) => {
    // null clears a field (host, folder).
    const patch = Object.fromEntries(Object.entries(i.patch).map(([k, v]) => [k, v === null ? undefined : v]));
    return workspace.monitorUpdate(i.id, patch as Parameters<Workspace['monitorUpdate']>[1], 'user');
  },
  'monitor:delete': (i: { id: string }) => workspace.monitorDelete(i.id),
  'monitor:ask': (i: { taskId: string; text: string }) => workspace.monitorAsk(i),
  'monitor:reorder': (i: { ids: string[] }) => workspace.monitorReorder(i.ids),
  'monitor:run': (i: { id: string }) => workspace.monitorRunNow(i.id),
  'monitor:try': (i: { command: string; host?: string; cwd?: string; taskId?: string }) => workspace.monitorTry(i),
  'files:list': (i: { taskId: string; dir?: string }) => workspace.listDir(i.taskId, i.dir),
  'git:diff': (i: { taskId: string; path: string }) => workspace.gitDiff(i.taskId, i.path),
  // "Open with…": installed apps from a fixed catalog, with their icons (cached).
  'apps:installed': async () => {
    const apps = installedApps();
    return Promise.all(apps.map(async (a) => ({ id: a.id, name: a.name, kind: a.kind, lines: a.lines, icon: await appIcon(a.path) })));
  },
  // An agent's folder (no path) or one of its files, in that app; the file goes through the preview's checks.
  'apps:open': (i: { appId: string; taskId: string; path?: string; line?: number; allowOutside?: boolean }) => {
    const target = installedApps().find((a) => a.id === i.appId);
    if (!target) throw new Error('That app is not installed here.');
    const file = i.path ? workspace.previewLocalPath(i.taskId, i.path, i.allowOutside) : undefined;
    launch(launchCommand(target, file ?? workspace.agentFolder(i.taskId), { isFile: !!file, line: i.line }));
  },
  'file:open': async (i: { taskId: string; path: string; allowOutside?: boolean }) => {
    const file = workspace.previewLocalPath(i.taskId, i.path, i.allowOutside);
    // Only document types: openPath on a script or an app would run it.
    if (!openableKind(file)) throw new Error('Only documents (Markdown, HTML, images, text) can be opened from here.');
    const problem = await shell.openPath(file);
    if (problem) throw new Error(problem);
  },
  'memory:add': (i: { scope: 'global' | 'project' | 'task'; scopeId: string; body: string; title?: string; originTaskId?: string; approvedForReuse: boolean }) =>
    workspace.addMemory({ ...i, source: 'user' }),
  'memory:distill': (i: { taskId: string; itemId: string }) => workspace.distillMemory(i.taskId, i.itemId),
  'label:short': (i: { text: string }) => workspace.shortLabel(i.text),
  'main:newChapter': () => workspace.newMainChapter('manual'),
  'memory:update': (i: { id: string; body?: string; title?: string; approvedForReuse?: boolean }) => workspace.updateMemory(i.id, i),
  'memory:reach': (i: { id: string }) => workspace.memoryReach(i.id),
  'memory:tellNow': (i: { id: string }) => workspace.tellMemoryNow(i.id),
  'memory:delete': (i: { id: string }) => workspace.deleteMemory(i.id),
  'memory:promote': (i: { id: string; scope: 'project' | 'global' }) => workspace.promoteMemory(i.id, i.scope),
  'memory:scanImports': () => workspace.scanMemoryImports(),
  'memory:import': (i: { items: Parameters<Workspace['importMemory']>[0] }) => workspace.importMemory(i.items),
  'memory:syncNow': () => workspace.syncMemory(true),
  'settings:update': (i: Partial<Settings>) => {
    const prevNotifEnabled = workspace.settings().notifications?.enabled !== false;
    workspace.updateSettings(i);
    if (i.floatingWindow && typeof i.floatingWindow.opacity === 'number') {
      // Immediate preview while the user drags the opacity slider.
      animateFloatingOpacity(floatingBaseOpacity(i.floatingWindow.opacity), true);
    }
    if (i.floatingWindow?.autoShow === true || i.floatingWindow?.hideWhenMainFocused === false) {
      floatingDismissedWhileAway = false;
    }
    if (i.floatingWindow && ('autoShow' in i.floatingWindow || 'hideWhenMainFocused' in i.floatingWindow || 'activeOnly' in i.floatingWindow || 'maxItems' in i.floatingWindow || 'compact' in i.floatingWindow || 'opacity' in i.floatingWindow || 'width' in i.floatingWindow)) {
      syncFloatingForSnapshot(workspace.snapshot(), { immediate: true });
      if ('autoShow' in i.floatingWindow) notifyFloatingState();
    }
    // When the user turns system notifications on in Settings, proactively trigger OS permission / registration.
    if (!prevNotifEnabled && i.notifications?.enabled === true) {
      void sendTestNotification({ silent: true, initialPrompt: true });
    }
  },
  'floating:toggle': (i: { open?: boolean }) => ({ open: toggleFloatingWindow(i.open) }),
  'floating:state': () => ({ open: isFloatingEnabled() }),
  'floating:resize': (i: { width: number; height: number }) => resizeFloatingWindow(i.width, i.height),
  'floating:widthDrag': (i: { phase: 'start' | 'move' | 'end' | 'cancel'; edge: 'left' | 'right'; dx?: number }) => dragFloatingWidth(i.phase, i.edge, i.dx),
  'floating:moveDrag': (i: { phase: 'start' | 'move' | 'end' | 'settle' | 'cancel'; dx?: number; dy?: number }) => dragFloatingMove(i.phase, i.dx, i.dy),
  'floating:hover': (i: { hovered: boolean }) => {
    floatingHovered = i.hovered;
    syncFloatingOpacity();
  },
  'floating:focusMain': (i: { taskId?: string; researchId?: string; approvals?: boolean }) => {
    const resolvedLeadTaskId = !i.taskId && i.researchId && !i.approvals
      ? workspace.snapshot().research.find((r) => r.id === i.researchId)?.leadTaskId
      : undefined;
    const focusTaskId = i.taskId ?? resolvedLeadTaskId;
    const action: AppActionEvent = focusTaskId
      ? { action: 'focus-task', taskId: focusTaskId }
      : i.researchId
        ? { action: 'focus-research', researchId: i.researchId, ...(i.approvals ? { approvals: true } : {}) }
        : { action: 'focus-overview' };
    bringMainToFront(action);
  },
  'notifications:test': (i: { silent?: boolean }) => sendTestNotification({ silent: i.silent }),
  'notifications:openSystemSettings': () => openSystemNotificationSettings(),
  'notifications:status': () => ({ supported: Notification.isSupported(), blocked: notificationBlocked, error: notificationLastError }),
  'theme:get': () => themeService.current(),
  'theme:set': (i: { theme: BuiltinThemeId }) => themeService.setTheme(i.theme),
  'theme:setShell': (i: { shell: ThemeShellId }) => themeService.setShell(i.shell),
  'theme:import': (i: { name: string; css: string }) => themeService.importCustom(i.name, i.css),
  'theme:selectCustom': (i: { file: string }) => themeService.selectCustom(i.file),
  'theme:trustPack': (i: { packId: string; trusted: boolean; activate?: boolean }) => themeService.trustPack(i.packId, i.trusted, i.activate),
  'theme:createStarter': () => themeService.createStarter(),
  'theme:createStarterPack': (i: { packId?: string }) => themeService.createStarterPack(i?.packId),
  'theme:vibeStart': async (i: {
    provider: AgentProvider;
    prompt: string;
    name?: string;
    kind: 'css' | 'pack';
    existingFile?: string;
    images?: ImageRef[];
  }) => {
    const lang = workspace.settings().language ?? 'en';
    const scaffold = themeService.scaffoldVibeSkin({
      name: i.name,
      kind: i.kind,
      existingFile: i.existingFile,
    });
    const project = await workspace.addProject(scaffold.dir, lang === 'zh' ? '皮肤工坊' : 'Skin Studio');
    const instruction = buildVibeSkinPrompt({
      kind: scaffold.kind,
      label: scaffold.label,
      file: scaffold.file,
      targetPaths: scaffold.targetPaths,
      themesDir: scaffold.dir,
      userPrompt: i.prompt,
      editing: scaffold.editing,
      hasImages: !!i.images?.length,
      language: lang,
    });
    const task = await workspace.createTask({
      projectId: project.projectId,
      provider: i.provider,
      name: `✦ ${scaffold.label}`,
      title: lang === 'zh' ? `Vibe 皮肤：${scaffold.label}` : `Vibe Skin: ${scaffold.label}`,
      isolate: false,
      permissionMode: 'edits',
      instruction,
      images: i.images,
    });
    return { task, theme: scaffold.payload };
  },
  'theme:setCustomEnabled': (i: { enabled: boolean }) => themeService.setCustomEnabled(i.enabled),
  'theme:removeCustom': (i: { file?: string }) => themeService.removeCustom(i?.file),
  'theme:openFile': async (i: { file?: string; target?: 'auto' | 'css' | 'script' }) => {
    const file = themeService.customFilePath(i?.file, i?.target ?? 'auto');
    if (!existsSync(file)) throw new Error('No custom CSS file yet.');
    const problem = await shell.openPath(file);
    if (problem) throw new Error(problem);
  },
  'theme:openDir': async () => {
    const dir = themeService.ensureThemesDir();
    const problem = await shell.openPath(dir);
    if (problem) throw new Error(problem);
  },
  'theme:reset': () => themeService.reset(),
  'capabilities:refresh': (i: { localOnly?: boolean }) => workspace.refreshCapabilities({ localOnly: i?.localOnly }),
  // Sign-in runs the CLI's own login (it opens the browser); on success, recycle stale sessions & auto-resume paused turns.
  'provider:login': (i: { provider: 'claude' | 'codex'; method?: LoginMethod }) =>
    startLogin(i.provider, i.method, (ok) => {
      if (ok) void workspace.onAccountChanged(i.provider).catch(() => {});
      else void workspace.refreshCapabilities({ localOnly: true }).catch(() => {});
    }),
  'provider:loginWait': (i: { provider: 'claude' | 'codex'; host?: string }) => waitLogin(i.provider, i.host),
  'provider:loginCancel': (i: { provider: 'claude' | 'codex' }) => cancelLogin(i.provider),
  'provider:loginApiKey': async (i: { key: string }) => {
    const r = await loginWithApiKey(i.key);
    if (r.ok) await workspace.onAccountChanged('codex').catch(() => {});
    else await workspace.refreshCapabilities({ localOnly: true }).catch(() => {});
    return r;
  },
  'provider:logout': async (i: { provider: 'claude' | 'codex'; host?: string }) => {
    if (i.host) workspace.requireHost(i.host);
    const r = await logoutCli(i.provider, i.host);
    if (r.ok) await workspace.onAccountChanged(i.provider, i.host, { resumeRecentFailed: false, signedOut: true }).catch(() => {});
    return r;
  },
  'provider:refreshAccount': (i: { provider: CodingProvider; host?: string }) => {
    if (i.host) workspace.requireHost(i.host);
    return workspace.onAccountChanged(i.provider, i.host);
  },
  'apps:detect': () => desktopApps(),
  'models:list': async () => workspace.openAi()?.listModels() ?? [],
  'openai:setKey': async (i: { key: string }) => {
    if (process.env.AMW_NO_OPENAI === '1') return { ok: false, error: 'OpenAI is disabled for this run (AMW_NO_OPENAI=1).' };
    const k = i.key.trim();
    const problem = await checkOpenAiKey(k);
    if (problem) return { ok: false, error: problem };
    await keyStore.save(k); // rejects when a newer save or a clear won, so the key is on disk now
    ++keyRevision; // a read that started before this save must not apply the old key
    const env = envOpenAiKey();
    workspace.setOpenAi(new OpenAiClient(env || k), { source: env ? 'env' : 'saved', last4: (env || k).slice(-4) });
    return { ok: true, overriddenByEnv: !!env };
  },
  'openai:clearKey': async () => {
    ++keyRevision;
    keyStore.clear();
    await useBestKey();
  },
  'openai:retryKey': () => useBestKey(),
  'demo:seed': () => {
    if (!demoMode) throw new Error('Demo agents are only available in the demo entry (npm run demo).');
    return workspace.seedDemo(ensureDemoRepo());
  },
};

function registerIpc(): void {
  const isTrusted = (sender: Electron.WebContents, frame: Electron.WebFrameMain | null): boolean =>
    (!!win && !win.isDestroyed() && sender === win.webContents && frame === win.webContents.mainFrame) ||
    (!!floatingWin && !floatingWin.isDestroyed() && sender === floatingWin.webContents && frame === floatingWin.webContents.mainFrame);
  for (const channel of Object.keys(ipcSchemas) as IpcChannel[]) {
    ipcMain.handle(channel, async (event, raw: unknown) => {
      if (!isTrusted(event.sender, event.senderFrame))
        throw new Error('Unknown sender.');
      const parsed = ipcSchemas[channel].safeParse(raw ?? {});
      if (!parsed.success) throw new Error(`Invalid input for ${channel}: ${parsed.error.issues[0]?.message ?? ''}`);
      try {
        return await (handlers[channel] as (i: unknown) => unknown)(parsed.data);
      } catch (error) {
        log('ipc error', channel, error);
        throw error instanceof Error ? error : new Error(String(error));
      }
    });
  }
}

/**
 * While an agent works (here or on a host), the computer does not go to sleep on its own: asleep, a
 * local CLI stops and an SSH connection drops. The screen may still dim and lock; closing the lid
 * still sleeps (macOS decides that).
 */
let awakeId: number | null = null;
function keepAwake(on: boolean): void {
  if (on && awakeId === null) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && awakeId !== null) {
    powerSaveBlocker.stop(awakeId);
    awakeId = null;
  }
}

let stopEvents = () => {};

function wireEvents(): void {
  // Awake again: agents whose host connection went try again now rather than at their next wait.
  powerMonitor.on('resume', () => workspace.reconnectNow());
  powerMonitor.on('unlock-screen', () => workspace.reconnectNow());
  let snapshotTimer: NodeJS.Timeout | undefined;
  let mainPushTimer: NodeJS.Timeout | undefined;
  const pushMainSnapshotNow = () => {
    if (mainPushTimer) {
      clearTimeout(mainPushTimer);
      mainPushTimer = undefined;
    }
    if (!mainSnapshotPending) return;
    mainSnapshotPending = false;
    if (win && !win.isDestroyed()) win.webContents.send(EVENT_WORKSPACE, workspace.snapshot());
  };
  flushDeferredMainSnapshot = () => {
    if (!mainSnapshotPending) return;
    // Defer one tick so macOS completes focus activation before the renderer processes the fresh snapshot.
    setImmediate(pushMainSnapshotNow);
  };
  workspace.onChange(() => {
    if (snapshotTimer) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = undefined;
      const snap = workspace.snapshot();
      if (background || isMainFocused()) {
        mainSnapshotPending = false;
        if (mainPushTimer) {
          clearTimeout(mainPushTimer);
          mainPushTimer = undefined;
        }
        sendToWin(EVENT_WORKSPACE, snap);
      } else if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
        // Visible on another display or behind another app: relax full-snapshot pushes to 300ms so a
        // background-throttled renderer never builds up a huge IPC backlog before returning to focus.
        mainSnapshotPending = true;
        if (!mainPushTimer) {
          mainPushTimer = setTimeout(pushMainSnapshotNow, 300);
          mainPushTimer.unref?.();
        }
      } else {
        // Minimized or hidden: hold until the window returns.
        mainSnapshotPending = true;
      }
      syncFloatingForSnapshot(snap);
      keepAwake(snap.settings.keepAwake !== false && snap.tasks.some((t) => t.status === 'running' || t.status === 'starting'));
    }, 30);
  });
  // Batch transcript updates so a noisy stream cannot flood the renderer.
  const pending = new Map<string, TranscriptItem>();
  const resets = new Set<string>();
  let transcriptTimer: NodeJS.Timeout | undefined;
  workspace.onTranscript((taskId, item) => {
    if (item) pending.set(`${taskId}\u0000${item.id}`, { ...item });
    else {
      resets.add(taskId);
      for (const k of pending.keys()) if (k.startsWith(`${taskId}\u0000`)) pending.delete(k);
    }
    if (transcriptTimer) return;
    transcriptTimer = setTimeout(() => {
      transcriptTimer = undefined;
      const items = [...pending.values()];
      pending.clear();
      const reset = [...resets];
      resets.clear();
      sendToWin(EVENT_TRANSCRIPT, { items, resets: reset });
    }, 50);
  });
  stopEvents = () => {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    if (mainPushTimer) clearTimeout(mainPushTimer);
    if (transcriptTimer) clearTimeout(transcriptTimer);
    snapshotTimer = undefined;
    mainPushTimer = undefined;
    transcriptTimer = undefined;
    mainSnapshotPending = false;
    flushDeferredMainSnapshot = () => {};
  };
}

/**
 * Automated tests run the app in the background (AMW_BACKGROUND=1): no window on screen, no Dock icon,
 * never the frontmost app, so a test run does not take the keyboard from whoever is typing. The page
 * still renders and runs its timers as if shown.
 */
const background = process.env.AMW_BACKGROUND === '1';

/**
 * A link opened in the user's browser. Never under test (AMW_BACKGROUND, or AMW_OPEN_LINKS_LOG): an automated run
 * must not open pages in the user's own browser (a test's stand-in sign-in link showed them an error page); the
 * link is written to AMW_OPEN_LINKS_LOG when set, for tests to read.
 */
async function openLink(url: string): Promise<void> {
  if (process.env.AMW_OPEN_LINKS_LOG) return appendFileSync(process.env.AMW_OPEN_LINKS_LOG, `${url}\n`);
  if (background) return;
  await shell.openExternal(url);
}
if (background && process.platform === 'darwin') app.setActivationPolicy('accessory');

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    ...(background ? { show: false, paintWhenInitiallyHidden: true } : {}),
    minWidth: 900,
    minHeight: 600,
    title: demoMode ? 'Agent Workspace — Demo' : 'Agent Workspace',
    backgroundColor: '#f4f5f7',
    // Native-looking frame: traffic lights sit inside the sidebar on macOS.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // The mic opens at launch (meeting-style), before any click; without this
      // Chromium keeps the AudioContext suspended and the level stays at zero.
      autoplayPolicy: 'no-user-gesture-required',
      // Chromium's built-in PDF viewer, for PDF previews (no PDF library bundled).
      plugins: true,
      // Hidden in the background mode, it must keep rendering and running timers as if on screen.
      ...(background ? { backgroundThrottling: false } : {}),
    },
  });
  syncWindowTheme(themeService.current());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void openLink(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  let reloadBurst: number[] = [];
  win.webContents.on('render-process-gone', (_e, details) => {
    log('main render-process-gone:', details.reason, details.exitCode);
    noteStall({ where: 'render-gone', reason: details.reason, exitCode: details.exitCode });
    if (quitting || details.reason === 'clean-exit' || !win || win.isDestroyed()) return;
    const now = Date.now();
    reloadBurst = reloadBurst.filter((t) => now - t < 30_000);
    if (reloadBurst.length >= 3) return;
    reloadBurst.push(now);
    const dev = process.env.VITE_DEV_SERVER_URL;
    if (!app.isPackaged && dev && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(dev)) void win.loadURL(dev);
    else void win.loadFile(join(appRoot, 'out/renderer/index.html'));
  });
  win.on('unresponsive', () => {
    log('main window unresponsive');
    noteStall({ where: 'unresponsive' });
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (!app.isPackaged && devUrl && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(devUrl)) void win.loadURL(devUrl);
  else void win.loadFile(join(appRoot, 'out/renderer/index.html'));
  win.on('blur', () => {
    if (floatingBlurTimer) clearTimeout(floatingBlurTimer);
    floatingBlurTimer = setTimeout(() => {
      floatingBlurTimer = undefined;
      if (!isFloatingEnabled() || floatingDismissedWhileAway) return;
      if (!win || win.isDestroyed() || win.isFocused()) return;
      if (floatingWin && !floatingWin.isDestroyed() && floatingWin.isFocused()) return;
      showFloatingWindow({ inactive: true });
    }, 100);
  });
  win.on('minimize', () => {
    if (!isFloatingEnabled() || floatingDismissedWhileAway) return;
    showFloatingWindow({ inactive: true });
  });
  const onMainReturned = () => {
    if (floatingBlurTimer) {
      clearTimeout(floatingBlurTimer);
      floatingBlurTimer = undefined;
    }
    floatingDismissedWhileAway = false;
    if (hidesFloatingWhenMainFocused()) hideFloatingWindow();
    flushDeferredMainSnapshot();
  };
  win.on('focus', onMainReturned);
  win.on('restore', onMainReturned);
  win.on('enter-full-screen', () => {
    if (isMainFocused()) onMainReturned();
  });
  win.on('leave-full-screen', () => {
    if (isMainFocused()) onMainReturned();
  });
  win.on('show', () => {
    if (isMainFocused()) onMainReturned();
  });
  const onBrowserWindowFocus = (_e: Electron.Event, focused: BrowserWindow) => {
    if (focused === win) onMainReturned();
  };
  app.on('browser-window-focus', onBrowserWindowFocus);
  win.on('closed', () => {
    app.removeListener('browser-window-focus', onBrowserWindowFocus);
    win = null;
    if (floatingWin && !floatingWin.isDestroyed()) {
      floatingShown = false;
      floatingWin.destroy();
      floatingWin = null;
    }
  });
}

app.on('activate', () => {
  // macOS may activate the app before a click reaches a panel control. Only the
  // renderer's explicit focusMain action should promote the workspace in that case.
  if (process.platform === 'darwin' && floatingWin && !floatingWin.isDestroyed() && (floatingShown || floatingWin.isVisible()) &&
      pointerInFloatingPanel(floatingWin.getBounds(), screen.getCursorScreenPoint())) return;
  if (win && !win.isDestroyed()) {
    // When the main window is already visible, macOS itself is activating it — avoid redundant
    // show() + app.focus({ steal: true }) + focus() calls that trigger extra WindowServer passes.
    if (win.isMinimized() || !win.isVisible()) {
      bringMainToFront();
    } else {
      if (floatingBlurTimer) {
        clearTimeout(floatingBlurTimer);
        floatingBlurTimer = undefined;
      }
      floatingDismissedWhileAway = false;
      if (hidesFloatingWhenMainFocused()) hideFloatingWindow();
      flushDeferredMainSnapshot();
    }
  }
});

app.on('child-process-gone', (_e, details) => {
  if (details.reason === 'clean-exit') return;
  log('child-process-gone:', details.type, details.reason, details.exitCode);
  noteStall({ where: 'child-gone', type: details.type, reason: details.reason, exitCode: details.exitCode });
});

app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  hideFloatingWindow();
  if (win.isMinimized()) win.restore();
  win.focus();
});

function installMenu(): void {
  const isMac = process.platform === 'darwin';
  const openSettingsItem: MenuItemConstructorOptions = {
    label: 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    click: () => sendAppAction({ action: 'open-settings' }),
  };
  const resetAppearanceItem: MenuItemConstructorOptions = {
    label: 'Reset Appearance',
    click: () => {
      themeService.reset();
      sendAppAction({ action: 'reset-theme' });
    },
  };
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              openSettingsItem,
              resetAppearanceItem,
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : [
          {
            label: 'File',
            submenu: [openSettingsItem, resetAppearanceItem, { type: 'separator' as const }, { role: 'quit' as const }],
          },
        ]),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        {
          label: 'Floating Mini Overview',
          accelerator: 'CmdOrCtrl+Shift+M',
          click: () => {
            toggleFloatingWindow();
          },
        },
        resetAppearanceItem,
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Remote access (beta): this computer's link to the relay for its paired phones (remote-access.ts). */
let remote: RemoteAccess | null = null;
function startRemoteAccess(): void {
  const testRelay = allowTestEnv ? process.env.AMW_RELAY_URL : undefined;
  // The keychain is touched only once there is something to keep (an invite code entered), never at startup:
  // asking it whether encryption is available would prompt (or fail) on every launch.
  const canProtect = !testRelay;
  remote = new RemoteAccess({
    file: join(dataDir, 'remote-access.json'),
    workspace,
    host: hostname().replace(/\.local$/, ''),
    version: app.getVersion(),
    ...(testRelay ? { relay: testRelay, phoneUrl: process.env.AMW_PHONE_URL ?? testRelay } : {}),
    ...(canProtect
      ? {
          protect: {
            encrypt: (t: string) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from(t, 'utf8')),
            decrypt: (b: Buffer) => safeStorage.decryptString(b),
          },
        }
      : {}),
    onStatus: () => {
      sendToWin(EVENT_WORKSPACE, workspace.snapshot());
    },
    log: (...a: unknown[]) => console.warn(...a),
  });
}

app.whenReady().then(() => {
  // From source the Dock would show Electron's icon; packaged builds carry their own.
  if (!app.isPackaged && process.platform === 'darwin') app.dock?.setIcon(join(appRoot, 'build', 'icon.png'));
  // safeStorage can decrypt the saved key only after 'ready'; the keychain may wait for the OS.
  void useBestKey();
  // Microphone only (no camera, no screen) and writing to the clipboard (Copy buttons;
  // never reading it), and only for our own top-level page (never amw-preview:// iframes).
  const isAppOrigin = (url?: string) => !!url && !url.startsWith(`${PREVIEW_SCHEME}:`);
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const media = details as { mediaTypes?: string[]; requestingUrl?: string };
    const types = media.mediaTypes ?? [];
    const audioOnly = permission === 'media' && types.length > 0 && types.every((t) => t === 'audio');
    callback((audioOnly || permission === 'clipboard-sanitized-write') && wc === win?.webContents && isAppOrigin(media.requestingUrl ?? wc.getURL()));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => {
    if (wc !== win?.webContents || (origin && origin.startsWith(`${PREVIEW_SCHEME}:`))) return false;
    if (permission === 'clipboard-sanitized-write') return true;
    const media = details as { mediaType?: string } | undefined;
    return permission === 'media' && (!media?.mediaType || media.mediaType === 'audio');
  });
  if (!workspace.settings().language) workspace.updateSettings({ language: app.getLocale().startsWith('zh') ? 'zh' : 'en' });
  installMenu();
  registerIpc();
  servePreviews();
  wireEvents();
  createWindow();
  void workspace.refreshCapabilities();
  if (!demoMode) updater?.start(updateApi ? 500 : 15_000);
  if (!demoMode) startRemoteAccess();
  // Demo runs (and the tests built on them) leave the real native memory alone unless asked.
  // A test app on a copy of real records (AMW_MEMORY_SYNC=0) leaves the machines' memory to the app in daily use.
  if ((!demoMode && !(allowTestEnv && process.env.AMW_MEMORY_SYNC === '0')) || process.env.AMW_MEMORY_SYNC === '1') workspace.startMemorySync();
  if (demoMode && workspace.snapshot().tasks.length === 0) void workspace.seedDemo(ensureDemoRepo());
  // For existing users upgrading to a version with desktop banners (who already dismissed onboarding),
  // proactively trigger OS notification registration once; brand-new installs authorize inside Onboarding Step 6.
  if (app.isPackaged && !background && !demoMode) {
    const snap = workspace.snapshot();
    const nPref = snap.settings.notifications;
    const ob = snap.settings.onboarding;
    const onboardingShowing = !ob?.dismissed && (!!ob?.started || snap.tasks.length === 0);
    if (!onboardingShowing && nPref?.enabled !== false && !nPref?.permissionPrompted) {
      const promptTimer = setTimeout(() => {
        const latest = workspace.settings().notifications;
        if (latest?.enabled !== false && !latest?.permissionPrompted) {
          void sendTestNotification({ silent: true, initialPrompt: true });
        }
      }, 2200);
      promptTimer.unref?.();
    }
  }
});

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  stopEvents();
  themeService.close();
  // Phones keep what they last saw while the app is away: left with the relay before going.
  const flushed = remote ? remote.flush().finally(() => remote?.stop()) : Promise.resolve();
  void Promise.race([Promise.all([flushed, workspace.shutdown()]), new Promise<void>((r) => setTimeout(r, 5000))]).finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
