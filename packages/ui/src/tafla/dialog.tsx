import * as React from "react";
import { X } from "lucide-react";
import { cn } from "../utils";
import { IconButton } from "./button";

export type DialogTone = "plain" | "bad";

/**
 * Header of a Tafla dialog: optional 36×36 sign, title, optional subtitle, and close button.
 */
export function DialogHead({
  icon,
  title,
  titleId,
  subtitle,
  onClose,
  closeLabel,
  closeDisabled,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  titleId?: string;
  subtitle?: React.ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
}) {
  return (
    <header className="dlg-head">
      {icon && <span className="dlg-sign" aria-hidden="true">{icon}</span>}
      <div className="dlg-head-copy">
        <h2 className="dlg-title" id={titleId}>{title}</h2>
        {subtitle && <p className="dlg-sub">{subtitle}</p>}
      </div>
      {onClose && (
        <IconButton onClick={onClose} disabled={closeDisabled} aria-label={closeLabel ?? "Close"} title={closeLabel}>
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      )}
    </header>
  );
}

/** Footer bar of a Tafla dialog: separated by a top hairline and tinted subtly. */
export function DialogFoot({ className, children }: { className?: string; children: React.ReactNode }) {
  return <footer className={cn("dlg-foot", className)}>{children}</footer>;
}

/**
 * Scrim + dialog ("Tafla" surface, top lamp, optional sign). `.scrim` is absolutely positioned,
 * so render it inside the app shell root (`.app2`), not in a portal.
 */
export function Dialog({
  onClose,
  className,
  label,
  title,
  subtitle,
  tone,
  icon,
  small,
  closeLabel,
  closeDisabled,
  style,
  modal,
  children,
}: {
  onClose: () => void;
  className?: string;
  label?: string;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  /** `plain` uses the theme lamp; `bad` switches the top lamp and sign to red. */
  tone?: DialogTone;
  /** Sign shown in a 36×36 badge beside `title`. Without `icon`, no sign is drawn. */
  icon?: React.ReactNode;
  /** Narrower confirmation width (420 px instead of 480 px). */
  small?: boolean;
  closeLabel?: string;
  closeDisabled?: boolean;
  style?: React.CSSProperties;
  /** What is under it is `inert`. */
  modal?: boolean;
  children: React.ReactNode;
}) {
  const boxRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  React.useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = boxRef.current;
    return () => {
      const current = document.activeElement;
      if (before?.isConnected && (!current || current === document.body || node?.contains(current))) {
        before.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <div className="scrim" onClick={onClose}>
      <div
        ref={boxRef}
        className={cn("dialog", className)}
        role="dialog"
        aria-label={label}
        aria-modal={modal}
        data-tone={tone}
        data-small={small ? "true" : undefined}
        style={style}
        onClick={(e) => e.stopPropagation()}
      >
        {title !== undefined ? (
          <DialogHead
            icon={icon}
            title={title}
            subtitle={subtitle}
            onClose={onClose}
            closeLabel={closeLabel}
            closeDisabled={closeDisabled}
          />
        ) : null}
        {children}
      </div>
    </div>
  );
}
