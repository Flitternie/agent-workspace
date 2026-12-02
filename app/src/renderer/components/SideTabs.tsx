import { useEffect, useRef } from 'react';
import type { IconName } from './bits';
import { Icon } from './bits';
import { t } from '../i18n';

export type ToolTab = 'changes' | 'files' | 'map' | 'btw' | 'memory';
export type SideTab = ToolTab | 'file';

export interface ToolTabSpec {
  id: ToolTab;
  label: string;
  icon: IconName;
  /** A small count beside it (files changed this turn). */
  count?: number;
}

/**
 * The agent's side column as tabs, like an editor's: its tools first (changes, files, map, side
 * questions, memory: the ones it has), then the files opened in the preview, each closable. The same
 * file opened again comes back to its tab.
 */
export function SideTabs({ tools, files, active, current, onTool, onFile, onCloseFile }: { tools: ToolTabSpec[]; files: string[]; active: SideTab | null; current?: string; onTool: (id: ToolTab) => void; onFile: (path: string) => void; onCloseFile: (path: string) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  // The shown tab scrolled into view when there are more than fit.
  useEffect(() => void strip.current?.querySelector('.side-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), [active, current, files.length]);
  return (
    <div ref={strip} className="side-tabstrip" role="tablist" aria-label={t('Side column')} data-testid="side-tabs">
      {tools.map((tool) => (
        <button key={tool.id} role="tab" aria-selected={active === tool.id} className={`side-tab tool${active === tool.id ? ' on' : ''}`} title={tool.label} onClick={() => onTool(tool.id)} data-testid={`side-tab-${tool.id}`}>
          <Icon name={tool.icon} size={13} />
          <span className="side-tab-label">{tool.label}</span>
          {tool.count ? <span className="side-tab-count">{tool.count}</span> : null}
        </button>
      ))}
      {files.length ? <span className="side-tab-gap" aria-hidden /> : null}
      {files.map((p) => {
        const on = active === 'file' && current === p;
        return (
          <div key={p} role="tab" aria-selected={on} className={`side-tab file${on ? ' on' : ''}`} title={p} data-testid="side-tab-file" data-path={p}>
            <button className="side-tab-name" onClick={() => onFile(p)}>
              <Icon name="file" size={12} />
              <span className="truncate">{p.split('/').pop()}</span>
            </button>
            <button className="side-tab-x" aria-label={t('Close {name}', { name: p.split('/').pop() ?? p })} onClick={() => onCloseFile(p)} data-testid="side-tab-close">
              <Icon name="x" size={10} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
