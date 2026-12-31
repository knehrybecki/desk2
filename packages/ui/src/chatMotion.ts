/** Shared chat motion durations in ms; mirrors `styles/motion.css` (`--m-*`). */
export const MOTION_MS = {
  fast: 140,
  base: 200,
  enter: 240,
  count: 260,
} as const;

/** The curve of an entrance for `element.animate`; mirrors `--m-ease-out`. */
export const MOTION_EASE = { out: "cubic-bezier(0.22, 1, 0.36, 1)" } as const;

export { prefersReducedMotion } from "./reducedMotion";

/** True when CSS transitions are enabled on `el` (false under reduced motion or when no stylesheet is attached). */
export function hasCssTransition(el: Element | null): boolean {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") return false;
  const raw = window.getComputedStyle(el).transitionDuration;
  if (!raw) return false;
  return raw.split(",").some((part) => parseFloat(part) > 0);
}
