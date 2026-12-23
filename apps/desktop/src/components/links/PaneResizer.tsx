import { useState } from "react";

export const PANE_MIN = 320;

/** The width of a pane beside a conversation, kept under `key`. `max` is asked every time: it depends on the window. */
export function usePaneWidth(key: string, first: number, max: () => number): [width: number, resize: (w: number) => void] {
  const clamp = (w: number) => Math.round(Math.max(PANE_MIN, Math.min(w, max())));
  const [width, setWidth] = useState(() => {
    try {
      return clamp(Number(localStorage.getItem(key)) || first);
    } catch {
      return clamp(first);
    }
  });
  const resize = (w: number) => {
    const next = clamp(w);
    setWidth(next);
    try {
      localStorage.setItem(key, String(next));
    } catch { /* the width lasts until restart */ }
  };
  return [width, resize];
}

/** The left edge of a pane: drag it, or use the arrows. */
export function PaneResizer({ label, width, max, onResize }: { label: string; width: number; max: number; onResize: (w: number) => void }) {
  return (
    <div className="session-browser-resize" role="separator" tabIndex={0} aria-label={label} aria-orientation="vertical"
      aria-valuenow={width} aria-valuemin={PANE_MIN} aria-valuemax={Math.round(max)}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const pane = e.currentTarget.parentElement;
        if (pane && e.currentTarget.hasPointerCapture(e.pointerId)) onResize(pane.getBoundingClientRect().right - e.clientX);
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        onResize(width + (e.key === "ArrowLeft" ? 20 : -20));
      }} />
  );
}
