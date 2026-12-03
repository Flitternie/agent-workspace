import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './bits';

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  disabled?: boolean;
  /** Its tooltip (a longer description). */
  title?: string;
  /** A quieter second line or note beside the label. */
  hint?: ReactNode;
}

/**
 * The app's dropdown, in place of the system's: the list opens in the page, drawn with the app's own
 * colours, so it follows the skin (a native <select> pops up the system's grey menu whatever the skin).
 * Worked with the keyboard (↑ ↓ Home End, Enter or Space to pick, Esc to close); it follows its field when
 * the page scrolls, and closes on a click elsewhere, the window losing focus or resizing.
 */
export function Select<V extends string = string>({
  value,
  options,
  onChange,
  className = '',
  ariaLabel,
  title,
  testId,
  placeholder,
  disabled,
}: {
  value: V;
  options: SelectOption<V>[];
  onChange: (v: V) => void;
  className?: string;
  ariaLabel?: string;
  title?: string;
  testId?: string;
  /** Shown when no option has the value. */
  placeholder?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number; minWidth: number; maxHeight: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value);
  const enabled = (i: number) => i >= 0 && i < options.length && !options[i].disabled;

  const place = () => {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const up = below < 180 && above > below;
    setAt({
      left: Math.min(r.left, window.innerWidth - Math.max(r.width, 160) - 8),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      minWidth: r.width,
      maxHeight: Math.max(120, (up ? above : below) - 4),
    });
  };
  const show = () => {
    if (disabled) return;
    place();
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const pick = (i: number) => {
    if (!enabled(i)) return;
    close();
    if (options[i].value !== value) onChange(options[i].value);
  };
  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir, n = 0; n < options.length; i += dir, n++) {
      const j = (i + options.length) % options.length;
      if (enabled(j)) return j;
    }
    return from;
  };

  useLayoutEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!list.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    };
    const shut = (e: Event) => {
      if (e.type === 'scroll') {
        if (list.current?.contains(e.target as Node)) return;
        // The page scrolled under it: the list follows its field, and closes once the field is out of view.
        const r = button.current?.getBoundingClientRect();
        if (r && r.bottom > 0 && r.top < window.innerHeight) return place();
      }
      close(false);
    };
    window.addEventListener('mousedown', away, true);
    window.addEventListener('scroll', shut, true);
    window.addEventListener('resize', shut);
    window.addEventListener('blur', shut);
    return () => {
      window.removeEventListener('mousedown', away, true);
      window.removeEventListener('scroll', shut, true);
      window.removeEventListener('resize', shut);
      window.removeEventListener('blur', shut);
    };
  }, [open]);

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => step(i, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => step(i, -1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(step(-1, 1));
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(step(options.length, -1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Tab') close(false);
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`input select app-select ${className}`.trim()}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title ?? current?.title}
        data-testid={testId}
        data-value={value}
        disabled={disabled}
        onClick={() => (open ? close() : show())}
        onKeyDown={onKey}
      >
        <span className="app-select-label truncate">{current?.label ?? placeholder ?? ''}</span>
        <span className="app-select-chevron" aria-hidden>
          <Icon name="chevron" size={11} />
        </span>
      </button>
      {open && at
        ? createPortal(
            <div
              ref={list}
              className="select-menu"
              role="listbox"
              aria-label={ariaLabel}
              data-testid={testId ? `${testId}-menu` : undefined}
              style={{ left: at.left, top: at.top, bottom: at.bottom, minWidth: at.minWidth, maxHeight: at.maxHeight }}
              onKeyDown={onKey}
            >
              {options.map((o, i) => (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={o.value === value}
                  className={i === active ? 'active' : ''}
                  disabled={o.disabled}
                  title={o.title}
                  data-value={o.value}
                  onMouseEnter={() => enabled(i) && setActive(i)}
                  onClick={() => pick(i)}
                >
                  <span className="select-check" aria-hidden>
                    {o.value === value ? <Icon name="check" size={12} /> : null}
                  </span>
                  <span className="select-option-label">{o.label}</span>
                  {o.hint ? <span className="select-option-hint">{o.hint}</span> : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
