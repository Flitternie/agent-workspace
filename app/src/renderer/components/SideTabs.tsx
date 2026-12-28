import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { Icon, type IconName } from './bits';

/** The widest a tab menu gets (its CSS max-width). */
const MENU_W = 240;

export interface SideTabSpec {
  key: string;
  /** Its own test id (default: side-tab). */
  testId?: string;
  label: string;
  icon: IconName;
  title?: string;
  /** A small count beside the label (files changed this turn). */
  count?: number;
  /** A mark beside the label: its agent at work, or a reply not read yet. */
  mark?: 'running' | 'fresh';
}

export interface ToolChoice<Id extends string = string> {
  id: Id;
  label: string;
  icon: IconName;
}

/**
 * The agent's side column as tabs, as a browser's: the ones the user opened (tools such as Changes or
 * Files, and files), all alike and each closable; "+" opens another. The same tab row whatever is shown.
 */
export function SideTabs<Id extends string = string>({
  tabs,
  active,
  onSelect,
  onClose,
  choices,
  onAdd,
  onQuickOpen,
}: {
  tabs: SideTabSpec[];
  active: string | null;
  onSelect: (k: string) => void;
  onClose: (k: string) => void;
  /** Tools that can be opened (not open yet). */
  choices: ToolChoice<Id>[];
  onAdd: (id: Id) => void;
  onQuickOpen?: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [menu, setMenuState] = useState<false | 'add' | 'all'>(false);
  // Menus open under their button, placed in the window (the side column would clip them): kept inside it.
  const [at, setAt] = useState<{ top: number; left?: number; right?: number }>({ top: 0 });
  const setMenu = (m: false | 'add' | 'all', from?: HTMLElement) => {
    if (m && from) {
      const r = from.getBoundingClientRect();
      // From the button rightwards; leftwards from its right edge when the window has no room.
      setAt(r.left + MENU_W + 8 <= window.innerWidth ? { top: r.bottom + 4, left: r.left } : { top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    }
    setMenuState(m);
  };
  const menuStyle = { position: 'fixed' as const, top: at.top, left: at.left ?? 'auto', right: at.right ?? 'auto' };
  // More tabs than fit: which ends have more (faded), and a list of them all.
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = () => {
    const el = strip.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((cur) => (cur.left === left && cur.right === right ? cur : { left, right }));
  };
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    let raf = 0;
    measure();
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        reveal();
        measure();
      });
    });
    ro.observe(el);
    // A mouse wheel scrolls the row sideways (a trackpad already does).
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('wheel', wheel);
    };
  }, []);
  useEffect(measure, [tabs.length]);
  // The shown tab scrolled fully into view, clear of the faded ends, when there are more than fit (again
  // once laid out: the row is new each time the column switches between a tool and a file).
  const reveal = () => {
    const el = strip.current;
    const on = el?.querySelector<HTMLElement>('.side-tab.on');
    if (!el || !on) return;
    const pad = 32;
    const r = on.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const delta = r.left < box.left + pad ? r.left - (box.left + pad) : r.right > box.right - pad ? r.right - (box.right - pad) : 0;
    if (delta) el.scrollTo({ left: el.scrollLeft + delta, behavior: 'instant' });
  };
  useEffect(() => {
    reveal();
    const id = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(id);
  }, [active, tabs.length]);
  useEffect(() => {
    if (!menu) return;
    const away = () => setMenu(false);
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [menu]);
  const overflowing = edges.left || edges.right;
  return (
    <div className="side-tabs-row">
      <div ref={strip} className={`side-tabs${edges.left ? ' more-left' : ''}${edges.right ? ' more-right' : ''}`} onScroll={measure} role="tablist" aria-label={t('Side column')} data-testid="side-tabs">
        {tabs.map((tab) => (
          // The whole tab picks it (its close button aside), as a browser's.
          <div key={tab.key} role="tab" aria-selected={active === tab.key} className={`side-tab${active === tab.key ? ' on' : ''}`} title={tab.title} data-testid={tab.testId ?? 'side-tab'} data-key={tab.key} onClick={() => onSelect(tab.key)}>
            <button className="side-tab-name" tabIndex={0}>
              <Icon name={tab.icon} size={12} />
              <span className="truncate">{tab.label}</span>
              {tab.count ? <span className="side-tab-count">{tab.count}</span> : null}
              {tab.mark === 'running' ? <i className="rg-dot st-running" aria-label={t('running')} /> : tab.mark === 'fresh' ? <i className="rg-fresh-dot" aria-label={t('New reply')} /> : null}
            </button>
            {(
              <button
                className="side-tab-x"
                aria-label={t('Close {name}', { name: tab.label })}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(tab.key);
                }}
                data-testid="side-tab-close"
              >
                <Icon name="x" size={10} />
              </button>
            )}
          </div>
        ))}
      </div>
      {overflowing ? (
        <div className="side-tab-add-wrap" onMouseDown={(e) => e.stopPropagation()}>
          <button className="icon-btn" title={t('All tabs')} aria-label={t('All tabs')} aria-expanded={menu === 'all'} onClick={(e) => setMenu(menu === 'all' ? false : 'all', e.currentTarget)} data-testid="side-tab-all">
            <Icon name="chevron" size={12} />
          </button>
          {menu === 'all' ? (
            <div className="side-tab-menu" role="menu" data-testid="side-tab-list" style={menuStyle}>
              {tabs.map((tab) => (
                <button
                  key={tab.key}
                  role="menuitem"
                  className={active === tab.key ? 'on' : ''}
                  title={tab.title ?? tab.label}
                  onClick={() => {
                    setMenu(false);
                    onSelect(tab.key);
                  }}
                >
                  <Icon name={tab.icon} size={13} /> <span className="truncate">{tab.label}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="side-tab-add-wrap" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn side-tab-add" title={t('Open a tab')} aria-label={t('Open a tab')} aria-expanded={menu === 'add'} onClick={(e) => setMenu(menu === 'add' ? false : 'add', e.currentTarget)} data-testid="side-tab-add">
          <Icon name="plus" size={13} />
        </button>
        {menu === 'add' ? (
          <div className="side-tab-menu" role="menu" data-testid="side-tab-menu" style={menuStyle}>
            {choices.map((c) => (
              <button
                key={c.id}
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  onAdd(c.id);
                }}
                data-testid={`side-add-${c.id}`}
              >
                <Icon name={c.icon} size={13} /> {c.label}
              </button>
            ))}
            {onQuickOpen ? (
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  onQuickOpen();
                }}
                data-testid="side-add-file"
              >
                <Icon name="file" size={13} /> {t('Open a file…')} <span className="menu-kbd">⌘P</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
