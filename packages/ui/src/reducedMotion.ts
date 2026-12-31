/**
 * The switch "Ogranicz animacje" of Desk. It gives the same screen as reduced motion of the system: the rules under
 * `@media (prefers-reduced-motion: …)` are the only list of what stands, so a new style needs nothing more.
 */
const QUERY = "(prefers-reduced-motion: reduce)";
const REDUCE = /\(\s*prefers-reduced-motion\s*(?::\s*reduce\s*)?\)/gi;
const FULL = /\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/gi;

let chosen = false;
let sheets: MutationObserver | null = null;
/** The rules changed by the switch, with the words they had. */
const changed = new Map<CSSMediaRule, string>();
const listeners = new Set<() => void>();
let media: MediaQueryList | null = null;

const system = (): MediaQueryList | null =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null;

/** Less motion was chosen in Desk or in the system. */
export function prefersReducedMotion(): boolean {
  return chosen || Boolean(system()?.matches);
}

const tell = (): void => {
  for (const fn of [...listeners]) fn();
};

/** Calls `fn` after each change of the switch or of the system. Every turn of a chat asks, so they share one listener of the system. */
export function onReducedMotion(fn: () => void): () => void {
  if (!listeners.size) {
    media = system();
    media?.addEventListener?.("change", tell);
  }
  listeners.add(fn);
  return () => {
    if (!listeners.delete(fn) || listeners.size) return;
    media?.removeEventListener?.("change", tell);
    media = null;
  };
}

function changeRules(rules: CSSRuleList): void {
  for (const rule of rules) {
    if (rule instanceof CSSMediaRule && !changed.has(rule)) {
      const before = rule.media.mediaText;
      const after = before.replace(REDUCE, "(min-width: 0px)").replace(FULL, "(max-width: 0px)");
      if (after !== before) {
        changed.set(rule, before);
        rule.media.mediaText = after;
      }
    }
    const inner = (rule as CSSGroupingRule).cssRules;
    if (inner?.length) changeRules(inner);
  }
}

function changeSheets(): void {
  for (const sheet of document.styleSheets) {
    try {
      changeRules(sheet.cssRules);
    } catch {
      // A sheet that is still loading, or one from another address, cannot be read.
    }
  }
}

/** A screen opened later brings its own sheet: a link is ready at its `load`, a style at once. */
const onLoad = (e: Event): void => {
  if (e.target instanceof HTMLLinkElement) changeSheets();
};

export function setReducedMotion(on: boolean): void {
  if (on === chosen || typeof document === "undefined") return;
  chosen = on;
  if (on) {
    changeSheets();
    sheets = new MutationObserver(changeSheets);
    sheets.observe(document.head, { childList: true });
    document.addEventListener("load", onLoad, true);
  } else {
    sheets?.disconnect();
    sheets = null;
    document.removeEventListener("load", onLoad, true);
    for (const [rule, before] of changed) rule.media.mediaText = before;
    changed.clear();
  }
  tell();
}
