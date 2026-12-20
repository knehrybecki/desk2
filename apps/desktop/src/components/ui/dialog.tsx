import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Scrim + dialog as in the mockup. `.scrim` is absolutely positioned, so render it inside the
 * app shell root (`.app2`), not in a portal.
 */
export function Dialog({
  onClose,
  className,
  label,
  style,
  children,
}: {
  onClose: () => void;
  className?: string;
  label?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="scrim" onClick={onClose}>
      <div
        className={cn("dialog", className)}
        role="dialog"
        aria-label={label}
        style={style}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
