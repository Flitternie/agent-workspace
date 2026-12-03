import type { ReactNode } from 'react';
import { t } from '../i18n';
import { Icon } from './bits';

/** The side column's frame, the same for every kind of content (a file preview, an agent's memory). */
export interface SideFrame {
  /** Dragged by the user (FocusView keeps it); ignored while maximized. */
  width?: number;
  maximized?: boolean;
  onToggleMax?: () => void;
  onClose: () => void;
  /** The side column's tabs (an agent's: changes, files, open files, map, side questions, memory): every panel shows them on top. */
  tabs?: ReactNode;
}

/**
 * One side panel: a title row that stays on top while the content scrolls (its own
 * actions, then maximize and close), an optional options row, and the content. Width,
 * maximizing and the resize bar are the frame's, so every kind of panel behaves alike.
 */
/**
 * `tabs`: the panel has tabs, as a browser's: they take the top row (with maximize and close), and the title
 * moves down to a quiet line at the top of the content.
 */
/**
 * The top of a side column with tabs, as a browser's: the tab strip, then a toolbar the shown tab runs
 * into (its title and actions, then maximize and hide). The same for every kind of content (a tool, a
 * file), so switching tabs never moves it; together as tall as the agent's header beside it.
 */
export function SideTopRow({ tabs, toolbar, maximized, onToggleMax, onClose, testIds = {} }: { tabs: ReactNode; toolbar?: ReactNode; maximized?: boolean; onToggleMax?: () => void; onClose: () => void; testIds?: { max?: string; close?: string } }) {
  return (
    <div className="side-top side-top-tabs">
      {/* The column's own controls (maximize, hide) at the top right, beside the tabs; the toolbar is the shown tab's. */}
      <div className="side-strip">
        {tabs}
        <div className="side-strip-end">
          {onToggleMax ? (
            <button className="icon-btn" title={maximized ? t('Back to the side (Esc)') : t('Maximize')} aria-label={maximized ? t('Back to the side (Esc)') : t('Maximize')} data-testid={testIds.max ?? 'side-maximize'} onClick={onToggleMax}>
              <Icon name={maximized ? 'collapse' : 'expand'} size={13} />
            </button>
          ) : null}
          <button className="icon-btn" title={t('Hide the side column')} aria-label={t('Hide the side column')} data-testid={testIds.close ?? 'side-close'} onClick={onClose}>
            <Icon name="x" size={13} />
          </button>
        </div>
      </div>
      <div className="side-toolbar">
        <div className="side-toolbar-main">{toolbar}</div>
      </div>
    </div>
  );
}

export function SidePanel({ title, subtitle, actions, options, tabs: ownTabs, label, testId, frame, children }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; options?: ReactNode; tabs?: ReactNode; label: string; testId: string; frame: SideFrame; children: ReactNode }) {
  const { width, maximized, onToggleMax, onClose } = frame;
  const tabs = ownTabs ?? frame.tabs;
  if (tabs)
    // Tabs: the shared top row, then the panel's own title (and its actions, options) above its content.
    return (
      <aside className={`memory side-panel with-tabs${maximized ? ' maximized' : ''}`} aria-label={label} data-testid={testId} style={width && !maximized ? { width } : undefined}>
        <SideTopRow
          tabs={tabs}
          maximized={maximized}
          onToggleMax={onToggleMax}
          onClose={onClose}
          toolbar={
            <>
              <span className="side-toolbar-title" data-testid="side-title-line" title={typeof subtitle === 'string' ? subtitle : undefined}>
                <span className="panel-title">{title}</span>
                {subtitle ? (
                  <span className="side-sub">
                    <bdi>{subtitle}</bdi>
                  </span>
                ) : null}
              </span>
              {actions}
            </>
          }
        />
        {options}
        {children}
      </aside>
    );
  return (
    <aside className={`memory side-panel${maximized ? ' maximized' : ''}`} aria-label={label} data-testid={testId} style={width && !maximized ? { width } : undefined}>
      <div className="side-top">
        <div className="side-head">
          <div className="side-ident">
            <div className="panel-title truncate">{title}</div>
            {subtitle ? <div className="side-sub truncate">{subtitle}</div> : null}
          </div>
          {actions}
          {onToggleMax ? (
            <button className="icon-btn" title={maximized ? t('Back to the side (Esc)') : t('Maximize')} aria-label={maximized ? t('Back to the side (Esc)') : t('Maximize')} data-testid="side-maximize" onClick={onToggleMax}>
              <Icon name={maximized ? 'collapse' : 'expand'} size={13} />
            </button>
          ) : null}
          <button className="icon-btn" title={t('Close')} aria-label={t('Close')} data-testid="side-close" onClick={onClose}>
            <Icon name="x" size={13} />
          </button>
        </div>
        {options}
      </div>
      {children}
    </aside>
  );
}
