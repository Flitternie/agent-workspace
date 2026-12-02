import { useEffect, useRef, useState } from 'react';
import type { TabKey, ToolTab } from '../preview-store';
import { t } from '../i18n';
import { Icon, type IconName } from './bits';

export interface SideTabSpec {
  key: TabKey;
  label: string;
  icon: IconName;
  title?: string;
  /** A small count beside the label (files changed this turn). */
  count?: number;
}

export interface ToolChoice {
  id: ToolTab;
  label: string;
  icon: IconName;
}

/**
 * The agent's side column as tabs, as a browser's: the ones the user opened (tools such as Changes or
 * Files, and files), all alike and each closable; "+" opens another. The same tab row whatever is shown.
 */
export function SideTabs({
  tabs,
  active,
  onSelect,
  onClose,
  choices,
  onAdd,
  onQuickOpen,
}: {
  tabs: SideTabSpec[];
  active: TabKey | null;
  onSelect: (k: TabKey) => void;
  onClose: (k: TabKey) => void;
  /** Tools that can be opened (not open yet). */
  choices: ToolChoice[];
  onAdd: (id: ToolTab) => void;
  onQuickOpen?: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  // The shown tab scrolled into view when there are more than fit.
  useEffect(() => void strip.current?.querySelector('.side-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), [active, tabs.length]);
  useEffect(() => {
    if (!menu) return;
    const away = () => setMenu(false);
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [menu]);
  return (
    <div className="side-tabs-row">
      <div ref={strip} className="side-tabs" role="tablist" aria-label={t('Side column')} data-testid="side-tabs">
        {tabs.map((tab) => (
          <div key={tab.key} role="tab" aria-selected={active === tab.key} className={`side-tab${active === tab.key ? ' on' : ''}`} title={tab.title ?? tab.label} data-testid="side-tab" data-key={tab.key}>
            <button className="side-tab-name" onClick={() => onSelect(tab.key)}>
              <Icon name={tab.icon} size={12} />
              <span className="truncate">{tab.label}</span>
              {tab.count ? <span className="side-tab-count">{tab.count}</span> : null}
            </button>
            <button className="side-tab-x" aria-label={t('Close {name}', { name: tab.label })} onClick={() => onClose(tab.key)} data-testid="side-tab-close">
              <Icon name="x" size={10} />
            </button>
          </div>
        ))}
      </div>
      <div className="side-tab-add-wrap" onMouseDown={(e) => e.stopPropagation()}>
        <button className="icon-btn side-tab-add" title={t('Open a tab')} aria-label={t('Open a tab')} aria-expanded={menu} onClick={() => setMenu(!menu)} data-testid="side-tab-add">
          <Icon name="plus" size={13} />
        </button>
        {menu ? (
          <div className="side-tab-menu" role="menu" data-testid="side-tab-menu">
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
