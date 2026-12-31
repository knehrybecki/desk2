import { useEffect, useRef, useState, type ReactNode } from "react";
import { hasCssTransition, MOTION_MS } from "../chatMotion";

/** Smooth height disclosure via `grid-template-rows`; unmounts content after collapse finishes. */
export function Fold({ open, animate, children }: { open: boolean; animate: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const prevOpenRef = useRef(open);
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open === wasOpen) return;
    if (open) {
      setMounted(true);
      if (!animate || typeof requestAnimationFrame !== "function") {
        setShown(true);
        return;
      }
      // Start collapsed for 1 frame so opening transitions smoothly from 0fr -> 1fr.
      setShown(false);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setShown(true));
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    if (!animate || !hasCssTransition(ref.current)) {
      setShown(false);
      setMounted(false);
      return;
    }
    setShown(false);
    const timer = window.setTimeout(() => setMounted(false), MOTION_MS.enter + 40);
    return () => window.clearTimeout(timer);
  }, [open, animate]);

  if (!mounted) return null;
  const closing = !open;
  return (
    <div
      ref={ref}
      className="cx-fold"
      data-open={shown ? "true" : "false"}
      data-instant={animate ? undefined : "true"}
      aria-hidden={closing || undefined}
      // Keep closing content out of keyboard focus, selection and find-in-page.
      {...(closing ? { inert: true } : {})}
      onTransitionEnd={(e) => {
        if (closing && e.target === ref.current && e.propertyName === "grid-template-rows") setMounted(false);
      }}
    >
      <div className="cx-fold-in">{children}</div>
    </div>
  );
}

/** Whether a part is open. Until the person decides, it follows `start`. */
export function useOpen(start: boolean): [boolean, () => void] {
  const [chosen, choose] = useState<boolean | null>(null);
  const open = chosen ?? start;
  return [open, () => choose(!open)];
}

/** A row that opens. A link cannot be inside a button: a row with one (`name`) has its button laid under it. */
export function Toggle({ className, name, open, toggle, children }: { className: string; name?: string; open: boolean; toggle: () => void; children: ReactNode }) {
  if (!name) return <button type="button" className={className} aria-expanded={open} onClick={toggle}>{children}</button>;
  return (
    <div className={`${className} cx-linked`} data-open={open || undefined}>
      <button type="button" className="cx-over" aria-label={name} aria-expanded={open} onClick={toggle} />
      {children}
    </div>
  );
}
