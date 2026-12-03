import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { EVENT_APP_ACTION, EVENT_THEME, EVENT_TRANSCRIPT, EVENT_WORKSPACE, IPC_CHANNELS } from '../shared/ipc';

// Narrow bridge: only named, validated channels; no Node, no generic exec.
const allowed = new Set<string>(IPC_CHANNELS);

contextBridge.exposeInMainWorld('amw', {
  invoke(channel: string, payload?: unknown) {
    if (!allowed.has(channel)) return Promise.reject(new Error(`Channel not allowed: ${channel}`));
    return ipcRenderer.invoke(channel, payload ?? {});
  },
  onWorkspace(cb: (snapshot: unknown) => void) {
    const listener = (_e: unknown, s: unknown) => cb(s);
    ipcRenderer.on(EVENT_WORKSPACE, listener);
    return () => ipcRenderer.removeListener(EVENT_WORKSPACE, listener);
  },
  /** Where a file dropped on the window is on disk (empty for one that is not a file, e.g. pasted bytes). */
  pathForFile(file: File): string {
    return webUtils.getPathForFile(file);
  },
  onTranscript(cb: (update: unknown) => void) {
    const listener = (_e: unknown, items: unknown) => cb(items);
    ipcRenderer.on(EVENT_TRANSCRIPT, listener);
    return () => ipcRenderer.removeListener(EVENT_TRANSCRIPT, listener);
  },
  onTheme(cb: (payload: unknown) => void) {
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(EVENT_THEME, listener);
    return () => ipcRenderer.removeListener(EVENT_THEME, listener);
  },
  onAppAction(cb: (action: unknown) => void) {
    const listener = (_e: unknown, action: unknown) => cb(action);
    ipcRenderer.on(EVENT_APP_ACTION, listener);
    return () => ipcRenderer.removeListener(EVENT_APP_ACTION, listener);
  },
});
