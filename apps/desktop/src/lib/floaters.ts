/**
 * What Desk draws over a native page. A native page covers everything in the DOM, so it must know every layer that
 * should be above it. Nothing here asks for a class or a role: a new layer is found because the browser would paint it
 * over the place of the page.
 */
export interface Box { left: number; top: number; right: number; bottom: number }

/** A resizer or a shadow may reach a few pixels into the page. */
const TOUCH = 8;
/** Their insides change all the time and no layer of Desk lives there. */
const SEALED = ".xterm, svg, canvas, iframe";
const RESCAN = 5_000;
const SMALL_TREE = 400;
const REPLACED = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "INPUT", "TEXTAREA", "SELECT", "svg"]);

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

/** Drawn apart from the text around it, so it can lie over something else. */
const floats = (style: CSSStyleDeclaration) => positioned(style) || moved(style);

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
    const overflow = `${style.overflow} ${style.overflowX} ${style.overflowY}`;
    if (node !== document.body && node !== document.documentElement && /hidden|clip|auto|scroll/.test(overflow)) box = cut(box, node.getBoundingClientRect());
    hold = style.position;
  }
  if (opacity < 0.05) return null;
  box = cut(box, { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
  return empty(box) ? null : { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
}

function painted(el: Element): boolean {
  if (REPLACED.has(el.tagName)) return true;
  const style = getComputedStyle(el);
  if (alpha(style.backgroundColor) > 0.02 || set(style.backgroundImage) || set(style.boxShadow) || set(style.backdropFilter)) return true;
  if (["Top", "Right", "Bottom", "Left"].some((side) => {
    const line = style[`border${side}Style` as "borderTopStyle"];
    return set(line) && line !== "hidden" && parseFloat(style[`border${side}Width` as "borderTopWidth"]) > 0 && alpha(style[`border${side}Color` as "borderTopColor"]) > 0.02;
  })) return true;
  return [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && !!node.nodeValue?.trim());
}

/** The boxes the element paints. An invisible wrapper counts with what is in it, not with its own size. */
function paintedBoxes(el: Element, into: Box[] = [], depth = 0): Box[] {
  if (painted(el)) {
    const box = visibleBox(el);
    if (box) into.push(box);
  } else if (depth < 12) {
    // A floating child is found on its own.
    for (const child of el.children) if (!floats(getComputedStyle(child))) paintedBoxes(child, into, depth + 1);
  }
  return into;
}

interface Level { el: Element; z: number }

const isContext = (el: Element, style: CSSStyleDeclaration) => {
  if (style.position === "fixed" || style.position === "sticky" || moved(style)) return true;
  if ((style.opacity !== "" && Number(style.opacity) < 1) || style.isolation === "isolate" || set(style.backdropFilter)) return true;
  if (set(style.mixBlendMode) || /transform|opacity|filter/.test(style.willChange ?? "") || /paint|layout|strict|content/.test(style.contain ?? "")) return true;
  if (!set(style.zIndex)) return false;
  return positioned(style) || /flex|grid/.test(el.parentElement ? getComputedStyle(el.parentElement).display : "");
};

/** The stacking contexts the element is in, from the outside in, each with its z-index. */
function levels(el: Element): Level[] {
  const chain: Level[] = [];
  let entry: Level | null = null;
  let inner = el;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    inner = node;
    if (isContext(node, style)) {
      if (node !== el) chain.unshift(entry ?? { el, z: -0.5 });
      entry = { el: node, z: set(style.zIndex) ? Number(style.zIndex) || 0 : 0 };
    } else if (!entry && positioned(style)) {
      entry = { el: node, z: 0 };
    }
  }
  // Plain content lies under everything that is positioned.
  chain.unshift(entry ?? { el: inner, z: -0.5 });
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
export function isAbove(el: Element, stage: Element): boolean {
  if (onTop(el)) return true;
  const a = levels(el);
  const b = levels(stage);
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
  for (const el of candidates) {
    if (!el.isConnected || el.contains(stage) || stage.contains(el)) continue;
    const boxes = paintedBoxes(el).filter((box) => meets(area, box, TOUCH));
    if (boxes.length && isAbove(el, stage)) boxes.forEach((box) => found.push({ el, box }));
  }
  return found;
}

/** Keeps the list of elements that float, as Desk changes. `changed` runs after every change that may move a layer. */
export function watchFloaters(changed: () => void): { all: () => Iterable<Element>; stop: () => void } {
  let floaters = new Set<Element>();
  let soon: number | undefined;

  const look = (el: Element, into: Set<Element>) => {
    if (el.closest(SEALED) && !el.matches("svg, canvas, iframe")) return;
    if (floats(getComputedStyle(el))) into.add(el);
    else into.delete(el);
  };
  const lookInside = (root: Element, into: Set<Element>) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, (node) =>
      (node as Element).matches(SEALED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) look(node as Element, into);
  };
  const rescan = () => {
    window.clearTimeout(soon);
    soon = undefined;
    const next = new Set<Element>();
    if (document.body) lookInside(document.body, next);
    floaters = next;
    changed();
  };

  const observer = new MutationObserver((records) => {
    let any = false;
    for (const record of records) {
      const target = record.target as Element;
      if (target.closest?.(SEALED)) continue;
      any = true;
      record.addedNodes.forEach((node) => {
        if (!(node instanceof Element)) return;
        look(node, floaters);
        if (!node.matches(SEALED)) lookInside(node, floaters);
      });
      record.removedNodes.forEach((node) => {
        if (node instanceof Element) floaters.forEach((el) => !el.isConnected && floaters.delete(el));
      });
      if (record.type !== "attributes") continue;
      look(target, floaters);
      // A class can make something inside float.
      if (record.attributeName === "style" || !target.firstElementChild) continue;
      if (target.getElementsByTagName("*").length <= SMALL_TREE) lookInside(target, floaters);
      else soon ??= window.setTimeout(rescan, 200);
    }
    if (any) changed();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  // A rule can change without a change in the DOM, e.g. with the width of the window.
  const timer = window.setInterval(rescan, RESCAN);
  rescan();
  return {
    all: () => floaters,
    stop: () => {
      observer.disconnect();
      window.clearInterval(timer);
      window.clearTimeout(soon);
    },
  };
}
