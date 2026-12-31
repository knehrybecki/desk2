/**
 * What Desk draws over a native page. A native page covers everything in the DOM, so it must know every layer that
 * should be above it. Nothing here asks for a class or a role: a new layer is found because the browser would paint it
 * over the place of the page.
 */
export interface Box { left: number; top: number; right: number; bottom: number }

/** A resizer or a shadow may reach a few pixels into the page. */
export const TOUCH = 8;
/** Their insides change all the time and no layer of Desk lives there. */
export const SEALED = ".xterm, svg, canvas, iframe";
const RESCAN = 5_000;
const SMALL_TREE = 400;
const REPLACED = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "INPUT", "TEXTAREA", "SELECT", "svg"]);
const BORDER_SIDES = ["Top", "Right", "Bottom", "Left"] as const;

const set = (value: string | undefined) => !!value && value !== "none" && value !== "auto" && value !== "normal";
const alpha = (color: string) => {
  if (!color || color === "transparent") return 0;
  const parts = /(?:,\s*|\/\s*)([\d.]+)(%?)\s*\)$/.exec(color);
  const four = color.includes("/") || /^(rgba|hsla)/.test(color);
  return parts && four ? Number(parts[1]) / (parts[2] ? 100 : 1) : 1;
};

export const meets = (a: Box, b: Box, by = 0) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) > by && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > by;

const cut = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom),
});
const empty = (b: Box) => b.right - b.left <= 0 || b.bottom - b.top <= 0;
const positioned = (style: CSSStyleDeclaration) => !!style.position && style.position !== "static";
const moved = (style: CSSStyleDeclaration) =>
  set(style.transform) || set(style.translate) || set(style.scale) || set(style.rotate) || set(style.filter) || set(style.perspective);
const clipsOverflow = (style: CSSStyleDeclaration) =>
  /hidden|clip|auto|scroll/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`);

/** Drawn apart from the text around it, so it can lie over something else. */
const floats = (style: CSSStyleDeclaration) => positioned(style) || moved(style);

type Hold = "fixed" | "absolute" | "flow";
const toHold = (position: string): Hold => (position === "fixed" ? "fixed" : position === "absolute" ? "absolute" : "flow");

interface AncestorInfo { clip: Box; opacity: number }
interface Level { el: Element; z: number }

export interface MeasureCache {
  readonly view: Box;
  style(el: Element): CSSStyleDeclaration;
  rect(el: Element): Box;
  readonly ancestors: Record<Hold, Map<Element, AncestorInfo | null>>;
  readonly levels: Map<Element, Level[]>;
}

export const makeCache = (): MeasureCache => {
  const styles = new Map<Element, CSSStyleDeclaration>();
  const rects = new Map<Element, Box>();
  return {
    view: { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
    style(el) {
      let s = styles.get(el);
      if (!s) {
        s = getComputedStyle(el);
        styles.set(el, s);
      }
      return s;
    },
    rect(el) {
      let r = rects.get(el);
      if (!r) {
        r = el.getBoundingClientRect();
        rects.set(el, r);
      }
      return r;
    },
    ancestors: { fixed: new Map(), absolute: new Map(), flow: new Map() },
    levels: new Map(),
  };
};

const ancestorInfo = (node: Element | null, hold: Hold, cache: MeasureCache): AncestorInfo | null => {
  if (!node) return { clip: cache.view, opacity: 1 };
  const map = cache.ancestors[hold];
  if (map.has(node)) return map.get(node)!;
  const style = cache.style(node);
  if (style.display === "none") {
    map.set(node, null);
    return null;
  }
  const ownOpacity = style.opacity === "" ? 1 : Number(style.opacity);
  // A box only cuts what it holds: a fixed layer escapes a list that scrolls.
  const skips = hold === "fixed" ? !moved(style) : hold === "absolute" && !positioned(style) && !moved(style);
  const up = ancestorInfo(node.parentElement, skips ? hold : toHold(style.position), cache);
  if (!up) {
    map.set(node, null);
    return null;
  }
  const opacity = up.opacity * ownOpacity;
  if (opacity < 0.05) {
    map.set(node, null);
    return null;
  }
  let clip = up.clip;
  if (!skips && node !== document.body && node !== document.documentElement && clipsOverflow(style)) {
    clip = cut(clip, cache.rect(node));
    if (empty(clip)) {
      map.set(node, null);
      return null;
    }
  }
  const info: AncestorInfo = { clip, opacity };
  map.set(node, info);
  return info;
};

/** The part of the element that can be seen: cut by the window and by every box it scrolls in. Null when there is none. */
export function visibleBox(el: Element): Box | null {
  let box: Box = el.getBoundingClientRect();
  if (empty(box)) return null;
  let style = getComputedStyle(el);
  if (style.visibility === "hidden" || style.visibility === "collapse") return null;
  let opacity = 1;
  let hold = style.position;
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (node !== el) style = getComputedStyle(node);
    if (style.display === "none") return null;
    opacity *= style.opacity === "" ? 1 : Number(style.opacity);
    if (node === el) continue;
    // A box only cuts what it holds: a fixed layer escapes a list that scrolls.
    if (hold === "fixed" ? !moved(style) : hold === "absolute" && !positioned(style) && !moved(style)) continue;
    if (node !== document.body && node !== document.documentElement && clipsOverflow(style)) box = cut(box, node.getBoundingClientRect());
    hold = style.position;
  }
  if (opacity < 0.05) return null;
  box = cut(box, { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
  return empty(box) ? null : { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
}

function painted(el: Element, style: CSSStyleDeclaration): boolean {
  if (REPLACED.has(el.tagName)) return true;
  if (alpha(style.backgroundColor) > 0.02 || set(style.backgroundImage) || set(style.boxShadow) || set(style.backdropFilter)) return true;
  for (const side of BORDER_SIDES) {
    const line = style[`border${side}Style` as "borderTopStyle"];
    if (set(line) && line !== "hidden" && parseFloat(style[`border${side}Width` as "borderTopWidth"]) > 0 && alpha(style[`border${side}Color` as "borderTopColor"]) > 0.02) {
      return true;
    }
  }
  for (let node = el.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === Node.TEXT_NODE && !!node.nodeValue?.trim()) return true;
  }
  return false;
}

/** The boxes the element paints over `area`. An invisible wrapper counts with what is in it, not with its own size. */
function paintedBoxes(el: Element, area: Box, cache: MeasureCache, into: Box[] = [], depth = 0): Box[] {
  const style = cache.style(el);
  if (style.display === "none") return into;
  const ownOpacity = style.opacity === "" ? 1 : Number(style.opacity);
  if (ownOpacity < 0.05) return into;
  const anc = ancestorInfo(el.parentElement, toHold(style.position), cache);
  if (!anc || anc.opacity * ownOpacity < 0.05 || !meets(area, anc.clip, TOUCH)) return into;

  if (painted(el, style)) {
    if (style.visibility === "hidden" || style.visibility === "collapse") return into;
    const raw = cache.rect(el);
    if (empty(raw) || !meets(area, raw, TOUCH)) return into;
    const box = cut(raw, anc.clip);
    if (!empty(box) && meets(area, box, TOUCH)) {
      into.push({ left: box.left, top: box.top, right: box.right, bottom: box.bottom });
    }
  } else if (depth < 12) {
    if (el !== document.body && el !== document.documentElement && clipsOverflow(style)) {
      const clipped = cut(anc.clip, cache.rect(el));
      if (empty(clipped) || !meets(area, clipped, TOUCH)) return into;
    }
    // A floating child is found on its own.
    for (const child of el.children) {
      if (!floats(cache.style(child))) paintedBoxes(child, area, cache, into, depth + 1);
    }
  }
  return into;
}

const isContext = (el: Element, style: CSSStyleDeclaration, styleOf: (node: Element) => CSSStyleDeclaration) => {
  if (style.position === "fixed" || style.position === "sticky" || moved(style)) return true;
  if ((style.opacity !== "" && Number(style.opacity) < 1) || style.isolation === "isolate" || set(style.backdropFilter)) return true;
  if (set(style.mixBlendMode) || /transform|opacity|filter/.test(style.willChange ?? "") || /paint|layout|strict|content/.test(style.contain ?? "")) return true;
  if (!set(style.zIndex)) return false;
  return positioned(style) || /flex|grid/.test(el.parentElement ? styleOf(el.parentElement).display : "");
};

/** The stacking contexts the element is in, from the outside in, each with its z-index. */
function levels(el: Element, cache?: MeasureCache): Level[] {
  const existing = cache?.levels.get(el);
  if (existing) return existing;
  const styleOf = cache ? (node: Element) => cache.style(node) : getComputedStyle;
  const chain: Level[] = [];
  let entry: Level | null = null;
  let inner = el;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = styleOf(node);
    inner = node;
    if (isContext(node, style, styleOf)) {
      if (node !== el) chain.unshift(entry ?? { el, z: -0.5 });
      entry = { el: node, z: set(style.zIndex) ? Number(style.zIndex) || 0 : 0 };
    } else if (!entry && positioned(style)) {
      entry = { el: node, z: 0 };
    }
  }
  // Plain content lies under everything that is positioned.
  chain.unshift(entry ?? { el: inner, z: -0.5 });
  cache?.levels.set(el, chain);
  return chain;
}

const onTop = (el: Element) => {
  try {
    return !!el.closest(":modal, :popover-open");
  } catch {
    return false;
  }
};

/** Would the browser paint `el` over `stage`? */
export function isAbove(el: Element, stage: Element, cache?: MeasureCache): boolean {
  if (onTop(el)) return true;
  const a = levels(el, cache);
  const b = levels(stage, cache);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (!a[i] || !b[i]) break;
    if (a[i].el === b[i].el) continue;
    if (a[i].z !== b[i].z) return a[i].z > b[i].z;
    break;
  }
  return !!(stage.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** Is a dialog open that stops the work? A card in the corner asks too, but the person can go on working beside it. */
export const dialogOpen = () =>
  [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"]')].some(
    (e) => !e.closest("[data-top-right-stack]") && e.getClientRects().length > 0,
  );

export interface Layer { el: Element; box: Box }

/** Every layer drawn over `stage`, among the `candidates`. */
export function layersOver(stage: Element, area: Box, candidates: Iterable<Element>): Layer[] {
  const found: Layer[] = [];
  const cache = makeCache();
  for (const el of candidates) {
    if (!el.isConnected || el.contains(stage) || stage.contains(el)) continue;
    const boxes = paintedBoxes(el, area, cache);
    if (boxes.length && isAbove(el, stage, cache)) boxes.forEach((box) => found.push({ el, box }));
  }
  return found;
}

export interface StageHint {
  el: Element | null;
  box: Box | null;
  active: ReadonlySet<Element>;
}

/** Could `el` plausibly overlap `stage` right now (or be a fixed/zero-size wrapper that paints over it)? */
export function couldOverlapStage(el: Element, hint: StageHint, cache = makeCache(), allowClippedSlide = false): boolean {
  if (!el.isConnected || !hint.box) return false;
  if (hint.el && (el.contains(hint.el) || hint.el.contains(el))) return false;
  const style = cache.style(el);
  if (style.position === "fixed") return true;
  const raw = cache.rect(el);
  if (meets(hint.box, raw, TOUCH)) return true;
  if (!empty(raw) && !(allowClippedSlide && style.position === "absolute")) return false;
  // A zero-size wrapper or an absolute layer animating in can reach `stage` unless clipped outside it.
  const anc = ancestorInfo(el.parentElement, toHold(style.position), cache);
  return !!anc && meets(hint.box, anc.clip, TOUCH);
}

export interface FloaterWatcher {
  all: () => Iterable<Element>;
  has: (el: Element) => boolean;
  /** Grows with every change in the DOM and with every `touch`: the same number means nothing can have moved. */
  version: () => number;
  /** Something happened that no change in the DOM shows, e.g. a rule for a new width of the window. */
  touch: () => void;
  /** Re-scans once if DOM mutated or the periodic timer ticked while the window was hidden. */
  sync: () => void;
  stop: () => void;
}

/** Keeps the list of elements that float, as Desk changes. `changed` runs after every change that may move a layer. */
export function watchFloaters(changed: () => void, stageHint?: () => StageHint): FloaterWatcher {
  let floaters = new Set<Element>();
  let soon: number | undefined;
  let stale = false;
  let version = 0;
  let scanned = -1;

  const look = (el: Element, into: Set<Element>, styleOf: (node: Element) => CSSStyleDeclaration = getComputedStyle): boolean => {
    if (el.closest(SEALED) && !el.matches("svg, canvas, iframe")) return false;
    const isFloater = floats(styleOf(el));
    if (isFloater) into.add(el);
    else into.delete(el);
    return isFloater;
  };
  const lookInside = (root: Element, into: Set<Element>, onChange?: (el: Element, added: boolean) => void, styleOf?: (node: Element) => CSSStyleDeclaration) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, (node) =>
      (node as Element).matches(SEALED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const el = node as Element;
      const had = onChange ? into.has(el) : false;
      const has = look(el, into, styleOf);
      if (onChange && had !== has) onChange(el, has);
    }
  };
  const rescan = (notify: boolean) => {
    window.clearTimeout(soon);
    soon = undefined;
    if (document.hidden) {
      stale = true;
      return;
    }
    stale = false;
    scanned = version;
    const prev = floaters;
    const next = new Set<Element>();
    if (document.body) lookInside(document.body, next);
    floaters = next;
    if (!notify) return;
    if (!stageHint) {
      changed();
      return;
    }
    const hint = stageHint();
    const cache = makeCache();
    for (const el of next) {
      if (!prev.has(el) && couldOverlapStage(el, hint, cache)) {
        changed();
        return;
      }
    }
    for (const el of prev) {
      if (!next.has(el) && (hint.active.has(el) || couldOverlapStage(el, hint, cache))) {
        changed();
        return;
      }
    }
  };

  const targetMayAffect = (target: Element, hint: StageHint, isAttr: boolean, cache: MeasureCache): boolean => {
    if (hint.el && (target === hint.el || target.contains(hint.el) || hint.el.contains(target))) return true;
    for (const el of hint.active) {
      if (el.contains(target) || (isAttr && target.contains(el))) return true;
    }
    for (let node: Element | null = target; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (floaters.has(node) && couldOverlapStage(node, hint, cache)) return true;
    }
    if (isAttr) {
      for (const el of floaters) {
        if (target.contains(el) && couldOverlapStage(el, hint, cache)) return true;
      }
    }
    return false;
  };

  const observer = new MutationObserver((records) => {
    if (document.hidden) {
      stale = true;
      return;
    }
    const hint = stageHint?.();
    const cache = hint ? makeCache() : undefined;
    const styleOf = cache ? (node: Element) => cache.style(node) : getComputedStyle;
    let dirty = false;
    let removedAny = false;

    const markIfRelevant = (el: Element, added: boolean) => {
      if (dirty) return;
      if (!hint) {
        dirty = true;
        return;
      }
      if (added ? couldOverlapStage(el, hint, cache) : (hint.active.has(el) || couldOverlapStage(el, hint, cache))) {
        dirty = true;
      }
    };

    for (const record of records) {
      const target = record.target as Element;
      if (!(target instanceof Element) || target.closest?.(SEALED)) continue;
      version += 1;

      if (!hint) dirty = true;

      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        const had = floaters.has(node);
        const has = look(node, floaters, styleOf);
        if (had !== has) markIfRelevant(node, has);
        if (!node.matches(SEALED)) lookInside(node, floaters, markIfRelevant, styleOf);
      }

      if (!removedAny) {
        for (const node of record.removedNodes) {
          if (node instanceof Element) {
            removedAny = true;
            break;
          }
        }
      }

      if (record.type === "attributes") {
        if (record.attributeName === "open") dirty = true;
        const had = floaters.has(target);
        const has = look(target, floaters, styleOf);
        if (had !== has) {
          markIfRelevant(target, has);
        } else if (has && !dirty && hint) {
          if (hint.active.has(target) || couldOverlapStage(target, hint, cache)) dirty = true;
        }
        // A class or attribute can make something inside float.
        if (record.attributeName !== "style" && target.firstElementChild) {
          if (target.getElementsByTagName("*").length <= SMALL_TREE) {
            lookInside(target, floaters, markIfRelevant, styleOf);
          } else {
            soon ??= window.setTimeout(() => rescan(true), 200);
          }
        }
      }

      if (!dirty && hint && cache && targetMayAffect(target, hint, record.type === "attributes", cache)) {
        dirty = true;
      }
    }

    if (removedAny) {
      for (const el of floaters) {
        if (!el.isConnected) {
          floaters.delete(el);
          if (!hint || hint.active.has(el)) dirty = true;
        }
      }
    }

    if (dirty) changed();
  });

  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  // What a change did to elements far from it, seen a moment later. Nothing changed: nothing to look for.
  const timer = window.setInterval(() => {
    if (version !== scanned) rescan(true);
  }, RESCAN);
  rescan(false);
  return {
    all: () => floaters,
    has: (el: Element) => floaters.has(el),
    version: () => version,
    touch: () => {
      version += 1;
    },
    sync: () => {
      if (stale && !document.hidden) rescan(false);
    },
    stop: () => {
      observer.disconnect();
      window.clearInterval(timer);
      window.clearTimeout(soon);
    },
  };
}
