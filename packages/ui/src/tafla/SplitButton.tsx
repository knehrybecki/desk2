import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface SplitAction {
  label: string;
  description?: string;
  icon?: ReactNode;
  shortcut?: string;
  className?: string;
  disabled?: boolean;
  onSelect: () => void;
}

export interface SplitButtonProps {
  label: string;
  icon?: ReactNode;
  title?: string;
  menuLabel?: string;
  onClick: () => void;
  items: readonly SplitAction[];
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/** One primary action and a menu. A controlled parent can close competing menus. */
export function SplitButton({ label, icon, title, menuLabel = "Więcej", onClick, items, disabled, open, onOpenChange }: SplitButtonProps) {
  const [local, setLocal] = useState(false);
  const expanded = open ?? local;
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pending = useRef<string | null>(null);
  const change = (next: boolean) => {
    if (open === undefined) setLocal(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!expanded) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) change(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  });

  const focusItem = (key: string) => {
    const rows = menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    if (!rows?.length) return;
    const current = Array.from(rows).findIndex((el) => el === document.activeElement);
    const index = key === "Home" ? 0 : key === "End" ? -1
      : key === "ArrowUp" ? Math.max(current, 0) - 1 : current + 1;
    rows[(index + rows.length) % rows.length].focus();
  };
  useLayoutEffect(() => {
    if (expanded && pending.current) focusItem(pending.current);
    pending.current = null;
  }, [expanded]);
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape" && expanded) {
      e.preventDefault();
      e.stopPropagation();
      change(false);
      trigger.current?.focus();
    } else if (e.key === "Tab" && expanded) {
      change(false);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || (expanded && (e.key === "Home" || e.key === "End"))) {
      e.preventDefault();
      const key = e.key;
      if (expanded) focusItem(key);
      else {
        pending.current = key;
        change(true);
      }
    }
  };
  const select = (run: () => void) => {
    if (expanded) change(false);
    run();
  };
  return (
    <span ref={root} className="new-chat-split c-split" data-popup="true" onKeyDown={keys}>
      <button type="button" className="btn-ghost new-chat" title={title} disabled={disabled} onClick={() => select(onClick)}>
        {icon}<span>{label}</span>
      </button>
      <button type="button" className="btn-ghost new-chat-more" ref={trigger} disabled={disabled || !items.length}
        aria-haspopup="menu" aria-expanded={expanded} aria-label={menuLabel} title={menuLabel} onClick={() => change(!expanded)}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {expanded && (
        <div className="menu new-chat-menu" role="menu" aria-label={menuLabel} ref={menu}>
          {items.map((item, index) => (
            <button type="button" key={index} role="menuitem" className={item.className} disabled={item.disabled} onClick={() => select(item.onSelect)}>
              {item.icon}
              <span className="new-menu-txt"><span>{item.label}</span>{item.description && <small>{item.description}</small>}</span>
              {item.shortcut !== undefined && <span className="kbd">{item.shortcut}</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
