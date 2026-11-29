import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { matchCommands, menuKey, typingCommand } from '../../shared/commandMenu';
import type { SlashCommand } from '../../shared/types';

/** The composer's "/" menu (logic in shared/commandMenu, the same in every interface). */
export function useCommandMenu(commands: SlashCommand[], box: RefObject<HTMLTextAreaElement | null>, draft: string, setDraft: (text: string) => void, hint?: string) {
  const [active, setActive] = useState(0);
  // Escape hides the menu for what is typed now; typing something else shows it again.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const items = useMemo(() => matchCommands(commands, draft), [commands, draft]);
  const open = (items.length > 0 || (!!hint && typingCommand(draft))) && dismissed !== draft;
  useEffect(() => setActive(0), [draft]);
  const choose = (command: SlashCommand) => {
    setDraft('/' + command.name + ' ');
    setDismissed(null);
    box.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (!open) return false;
    const action = menuKey({ key: e.key, shiftKey: e.shiftKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing }, draft, items, active);
    if (!action) return false;
    e.preventDefault();
    if (action.type === 'move') setActive(action.active);
    else if (action.type === 'hide') setDismissed(draft);
    else choose(action.command);
    return true;
  };
  return { open, items, active, setActive, choose, onKeyDown, hint };
}

export function CommandMenu({ m }: { m: ReturnType<typeof useCommandMenu> }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [m.active, m.items]);
  if (!m.open) return null;
  return (
    <div className="mention-pop command-pop" data-testid="command-pop" role="listbox">
      <div className="project-list" ref={list}>
        {m.items.map((c, i) => (
          <button
            type="button"
            key={c.name}
            role="option"
            aria-selected={i === m.active}
            className={`project-item${i === m.active ? ' active' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => m.setActive(i)}
            onClick={() => m.choose(c)}
            data-testid="command-item"
          >
            <span className="project-item-text">
              <span className="project-item-name mono">
                /{c.name}
                {c.hint ? <span className="muted"> {c.hint}</span> : null}
              </span>
              {c.description ? <span className="project-item-path truncate">{c.description}</span> : null}
            </span>
          </button>
        ))}
        {m.hint ? (
          <div className="project-item muted small" data-testid="command-hint" style={{ color: 'var(--text-3, var(--muted))', cursor: 'default' }}>
            {m.hint}
          </div>
        ) : null}
      </div>
    </div>
  );
}
