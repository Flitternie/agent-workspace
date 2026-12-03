// The window's long frames, noted to find what makes the app freeze (a resize, a zoom, a move to another
// display): each frame of more than 300 ms goes to logs/stalls.jsonl with what was on screen (the view, the
// window's size and zoom, how many elements, how many agents at work) and the scripts that took longest.
// Sizes and names only; nothing of the conversations. At most one entry every two seconds.
import { call } from './api';

const LONG_MS = 300;

/** Which view is on screen. */
function view(): string {
  if (document.querySelector('[data-testid="research-view"], [data-testid="research-node"]')) return 'research';
  if (document.querySelector('[data-testid="focus-title"]')) return 'agent';
  if (document.querySelector('[data-testid="agent-card"]')) return 'overview';
  return 'other';
}

export function watchStalls(): void {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')) return;
  let last = 0;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as Array<PerformanceEntry & { blockingDuration?: number; scripts?: Array<{ duration: number; invoker?: string; sourceFunctionName?: string; sourceURL?: string }> }>) {
      if (e.duration < LONG_MS || Date.now() - last < 2000) continue;
      last = Date.now();
      const scripts = [...(e.scripts ?? [])]
        .sort((a, b) => b.duration - a.duration)
        .slice(0, 5)
        .map((s) => `${s.sourceFunctionName || s.invoker || '?'} ${Math.round(s.duration)}ms ${(s.sourceURL ?? '').split('/').pop() ?? ''}`.slice(0, 200));
      void call('diag:stall', {
        ms: Math.round(e.duration),
        blockingMs: Math.round(e.blockingDuration ?? 0),
        view: view(),
        zoom: Math.round(window.devicePixelRatio * 100) / 100,
        width: window.innerWidth,
        height: window.innerHeight,
        nodes: document.getElementsByTagName('*').length,
        working: document.querySelectorAll('.status-running').length,
        scripts,
      }).catch(() => {});
    }
  }).observe({ type: 'long-animation-frame', buffered: false });
}
