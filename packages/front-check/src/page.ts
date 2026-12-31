// One walk over the page: what is really visible, what clips it, and what can be scrolled to.
// All coordinates are those of the top window, also for elements inside frames.

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What limits the elements inside of something. */
export interface Clip {
  /** The part that shows now, the window itself left out. */
  see: Box;
  /** The part that a person can bring into view by scrolling. */
  reach: Box;
  /** Who hides the rest for good; null is the window. */
  hidesX: PageNode | null;
  hidesY: PageNode | null;
  /** Nothing between here and the page cuts or scrolls sideways. */
  widensPage: boolean;
}

export interface Line extends Box {}

export interface PageNode {
  el: Element;
  tag: string;
  style: CSSStyleDeclaration;
  parent: PageNode | null;
  depth: number;
  order: number;
  box: Box;
  position: string;
  /** What limits this element. */
  clip: Clip;
  /** What limits its content. */
  inside: Clip;
  /** Its own visibility; children of a hidden element may still show. */
  shown: boolean;
  opacity: number;
  /** It, or something around it, is being animated now. */
  moving: boolean;
  /** Rotated or scaled, so its rectangle says little. */
  twisted: boolean;
  disabled: boolean;
  /** aria-hidden or inert here or above: a screen reader skips it. Only the second one also takes no clicks. */
  silent: false | "hidden" | "inert";
  /** The nearest fixed, sticky, dialog, menu or popover: it is meant to lie over the page. */
  layer: PageNode | null;
  /** Inside code, a terminal or an editor. */
  code: boolean;
  /** Inside a place where a person writes: its words never go to the report. */
  typed: boolean;
  text: string;
  lines: Line[];
  /** It has a text, and all of it lies where nobody can get. */
  lost: boolean;
}

export interface PageModel {
  nodes: PageNode[];
  texts: PageNode[];
  controls: PageNode[];
  /** Images, drawings, films, frames. */
  media: PageNode[];
  byElement: Map<Element, PageNode>;
  window: Box;
  touch: boolean;
  waitedMs: number;
  /** The page itself does not scroll sideways. */
  fixedX: boolean;
  /** Animations that move something now and will end by themselves. */
  settling: number;
}

const FAR = 1e7;
const SKIP = new Set(["script", "style", "noscript", "template", "head", "link", "meta", "title", "base", "br", "wbr", "source", "track", "param", "datalist", "option", "optgroup", "col", "colgroup"]);
const MEDIA = new Set(["img", "svg", "canvas", "video", "iframe", "object", "embed", "picture"]);
/** Their content is drawn by the browser or belongs to somebody else. */
const LEAF = new Set(["img", "svg", "canvas", "video", "audio", "object", "embed", "input", "select", "textarea", "progress", "meter", "math"]);
const CODE = new Set(["code", "pre", "kbd", "samp", "var", "textarea"]);
const LAYER_ROLES = new Set(["dialog", "alertdialog", "menu", "listbox", "tooltip"]);
const CONTROL_ROLES = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "combobox", "textbox", "searchbox", "slider", "spinbutton"]);

export const width = (b: Box) => b.right - b.left;
export const height = (b: Box) => b.bottom - b.top;
export const area = (b: Box) => Math.max(0, width(b)) * Math.max(0, height(b));
export const cross = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});
export const holds = (a: Box, b: Box, slack = 1) => a.left <= b.left + slack && a.top <= b.top + slack && a.right >= b.right - slack && a.bottom >= b.bottom - slack;
export const px = (value: string) => Number.parseFloat(value) || 0;

const EDITOR = /\b(monaco|cm-editor|CodeMirror|xterm|ace_editor)/;

const isEditor = (el: Element) => EDITOR.test(el.getAttribute("class") ?? "");

/** A person writes here, or a program that they run: a field, an editor, a terminal. */
export function isTyped(el: Element): boolean {
  const { localName } = el;
  if (localName === "input" || localName === "textarea" || localName === "select" || (el as HTMLElement).isContentEditable === true) return true;
  const role = el.getAttribute("role");
  return role === "textbox" || role === "searchbox" || (role === "combobox" && localName !== "button") || isEditor(el);
}

export function isControl(node: PageNode): boolean {
  const { el, tag } = node;
  if (tag === "button" || tag === "select" || tag === "textarea" || tag === "summary") return true;
  if (tag === "a" && el.hasAttribute("href")) return true;
  if (tag === "input") return (el as HTMLInputElement).type !== "hidden";
  const role = el.getAttribute("role");
  return role !== null && CONTROL_ROLES.has(role);
}

const isDisabled = (el: Element, tag: string) =>
  el.getAttribute("aria-disabled") === "true" ||
  ((tag === "button" || tag === "input" || tag === "select" || tag === "textarea" || tag === "fieldset") && (el as HTMLButtonElement).disabled) ||
  (tag === "label" && ((el as HTMLLabelElement).control as HTMLInputElement | null)?.disabled === true);

/** Elements that change their place or visibility right now. */
function animated(doc: Document): { found: Set<Element>; ending: number } {
  const found = new Set<Element>();
  let ending = 0;
  for (const animation of doc.getAnimations()) {
    if (animation.playState !== "running") continue;
    const effect = animation.effect as KeyframeEffect | null;
    const target = effect?.target;
    if (!target || effect.pseudoElement) continue;
    // An endless change of colour does not move anything.
    const keys = effect.getKeyframes().flatMap((frame) => Object.keys(frame));
    if (keys.every((key) => key === "offset" || key === "computedOffset" || key === "easing" || key === "composite" || /color|shadow|backgroundPosition/i.test(key))) continue;
    found.add(target);
    // One that follows scrolling has no time of its own.
    if (animation.timeline === doc.timeline && Number.isFinite(effect.getComputedTiming().endTime)) ending++;
  }
  return { found, ending };
}

/** Turned or scaled, not only moved. */
function twists(style: CSSStyleDeclaration): boolean {
  if (style.rotate !== "none" || (style.scale !== "none" && style.scale !== "1")) return true;
  const t = style.transform;
  if (t === "none") return false;
  const m = /^matrix\(([^)]+)\)/.exec(t)?.[1].split(",").map(Number);
  if (!m) return true;
  return Math.abs(m[0] - 1) > 0.01 || Math.abs(m[1]) > 0.01 || Math.abs(m[2]) > 0.01 || Math.abs(m[3] - 1) > 0.01;
}

const limited = (overflow: string) => overflow === "hidden" || overflow === "clip";

/** A list turned upside down (the newest at the bottom) starts at its end: what is out of sight lies above. */
const reversed = (style: CSSStyleDeclaration, way: "row" | "column") => style.display.includes("flex") && style.flexDirection === `${way}-reverse`;

export function readPage(options: { touch?: boolean; waitedMs?: number }): PageModel {
  const nodes: PageNode[] = [];
  const texts: PageNode[] = [];
  const controls: PageNode[] = [];
  const media: PageNode[] = [];
  const byElement = new Map<Element, PageNode>();
  let settling = 0;
  const root = document.documentElement;
  const view: Box = { left: 0, top: 0, right: root.clientWidth || innerWidth, bottom: innerHeight };

  function windowClip(doc: Document, frame: Box, scrollX: number, scrollY: number, outer: Clip | null): { clip: Clip; owner: Element } {
    const html = getComputedStyle(doc.documentElement);
    const fromBody = html.overflowX === "visible" && html.overflowY === "visible" && doc.body;
    const style = fromBody ? getComputedStyle(doc.body) : html;
    const rtl = html.direction === "rtl";
    const holdX = limited(style.overflowX);
    const holdY = limited(style.overflowY);
    const everywhere: Box = { left: -FAR, top: -FAR, right: FAR, bottom: FAR };
    return {
      owner: fromBody ? doc.body : doc.documentElement,
      clip: {
        see: outer ? cross(outer.see, frame) : everywhere,
        reach: {
          left: holdX ? frame.left : rtl ? -FAR : frame.left - scrollX,
          right: holdX ? frame.right : rtl ? frame.right - scrollX : FAR,
          top: holdY ? frame.top : frame.top - scrollY,
          bottom: holdY ? frame.bottom : FAR,
        },
        hidesX: null,
        hidesY: null,
        widensPage: !outer,
      },
    };
  }

  /** The limits for what lies inside `node`. */
  function within(node: PageNode, from: Clip): Clip {
    const { style, el, box } = node;
    const ox = style.overflowX;
    const oy = style.overflowY;
    if (ox === "visible" && oy === "visible") return from;
    const pad: Box = {
      left: box.left + px(style.borderLeftWidth),
      top: box.top + px(style.borderTopWidth),
      right: box.right - px(style.borderRightWidth),
      bottom: box.bottom - px(style.borderBottomWidth),
    };
    const see = { ...from.see };
    const reach = { ...from.reach };
    let { hidesX, hidesY } = from;
    if (ox !== "visible") {
      see.left = Math.max(see.left, pad.left);
      see.right = Math.min(see.right, pad.right);
      // A hidden overflow that a script has scrolled is a slider.
      if (limited(ox) && el.scrollLeft === 0) {
        if (pad.left > reach.left || pad.right < reach.right) hidesX = node;
        reach.left = Math.max(reach.left, pad.left);
        reach.right = Math.min(reach.right, pad.right);
      } else {
        const back = (style.direction === "rtl") !== reversed(style, "row");
        reach.left = back ? -FAR : pad.left - el.scrollLeft;
        reach.right = back ? pad.right - el.scrollLeft : FAR;
      }
    }
    if (oy !== "visible") {
      see.top = Math.max(see.top, pad.top);
      see.bottom = Math.min(see.bottom, pad.bottom);
      if (limited(oy) && el.scrollTop === 0) {
        if (pad.top > reach.top || pad.bottom < reach.bottom) hidesY = node;
        reach.top = Math.max(reach.top, pad.top);
        reach.bottom = Math.min(reach.bottom, pad.bottom);
      } else {
        const back = reversed(style, "column");
        reach.top = back ? -FAR : pad.top - el.scrollTop;
        reach.bottom = back ? pad.bottom - el.scrollTop : FAR;
      }
    }
    return { see, reach, hidesX, hidesY, widensPage: from.widensPage && ox === "visible" };
  }

  function readDocument(doc: Document, dx: number, dy: number, frameNode: PageNode | null, frame: Box): void {
    const win = doc.defaultView;
    if (!win || !doc.documentElement) return;
    const { found: moving, ending } = animated(doc);
    settling += ending;
    const range = doc.createRange();
    const { clip: start, owner } = windowClip(doc, frame, win.scrollX, win.scrollY, frameNode?.inside ?? null);

    // Three limits travel down: for content in the flow, for absolute and for fixed descendants.
    function visit(el: Element, parent: PageNode | null, flow: Clip, absolute: Clip, fixed: Clip): void {
      const tag = el.localName;
      if (SKIP.has(tag)) return;
      const style = win!.getComputedStyle(el);
      const display = style.display;
      if (display === "none") return;
      const own = Number(style.opacity);
      const opacity = (parent?.opacity ?? 1) * own;
      const isMoving = (parent?.moving ?? false) || (moving.size > 0 && moving.has(el));
      if (opacity < 0.02 && !isMoving) return;
      const position = style.position;
      if (position === "absolute" && style.clip !== "auto") return;
      const clipPath = style.clipPath;
      if (clipPath !== "none" && /^inset\((50|100)%|^circle\(0|^polygon\(0(px|%)? 0(px|%)?, 0(px|%)? 0/.test(clipPath)) return;
      const r = el.getBoundingClientRect();
      const box: Box = { left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy };
      const clipped = style.overflowX !== "visible" || style.overflowY !== "visible";
      if (clipped && r.width <= 1.5 && r.height <= 1.5) return;

      const role = el.getAttribute("role");
      const clip = position === "fixed" ? fixed : position === "absolute" ? absolute : flow;
      const node: PageNode = {
        el, tag, style, parent, box, position, clip,
        depth: parent ? parent.depth + 1 : 0,
        order: nodes.length,
        inside: clip,
        shown: style.visibility === "visible",
        opacity,
        moving: isMoving,
        twisted: (parent?.twisted ?? false) || twists(style),
        disabled: (parent?.disabled ?? false) || isDisabled(el, tag) || style.cursor === "not-allowed",
        silent: el.hasAttribute("inert") ? "inert" : parent?.silent || (el.getAttribute("aria-hidden") === "true" && "hidden"),
        layer: parent?.layer ?? null,
        typed: (parent?.typed ?? false) || isTyped(el),
        code: (parent?.code ?? false) || CODE.has(tag) || (el as HTMLElement).isContentEditable === true || isEditor(el),
        text: "",
        lines: [],
        lost: false,
      };
      if (position === "fixed" || position === "sticky" || tag === "dialog" || (role !== null && LAYER_ROLES.has(role)) || el.hasAttribute("popover")) node.layer = node;
      if (clipped && el !== owner && el !== doc.documentElement) node.inside = within(node, clip);
      nodes.push(node);
      byElement.set(el, node);

      if (MEDIA.has(tag)) {
        if (node.shown) media.push(node);
        if (tag === "iframe") readFrame(el as HTMLIFrameElement, node);
      }
      if (isControl(node)) controls.push(node);
      if (tag === "svg") readDrawing(el, node);
      if (LEAF.has(tag) || tag === "iframe" || style.contentVisibility === "hidden") return;

      if (node.shown) readText(node, el.shadowRoot ?? el);

      const contains = style.transform !== "none" || style.translate !== "none" || style.filter !== "none" || style.contain.includes("paint") || style.willChange.includes("transform") || tag === "foreignObject";
      const forAbsolute = position !== "static" || contains ? node.inside : absolute;
      const forFixed = contains ? node.inside : fixed;
      const visitAll = (list: Iterable<Element>) => {
        for (const child of list) visit(child, node, node.inside, forAbsolute, forFixed);
      };
      if (tag === "details" && !(el as HTMLDetailsElement).open) {
        const summary = el.querySelector(":scope > summary");
        if (summary) visitAll([summary]);
      } else if (el.shadowRoot) visitAll(el.shadowRoot.children);
      else if (tag === "slot") {
        const slot = el as HTMLSlotElement;
        const given = slot.assignedElements();
        visitAll(given.length ? given : slot.assignedNodes().length ? [] : slot.children);
      } else visitAll(el.children);
    }

    /** Diagrams and maps often hold ordinary HTML in the middle of a drawing. */
    function readDrawing(svg: Element, node: PageNode): void {
      for (const part of svg.getElementsByTagName("foreignObject")) {
        // One inside another was read together with it.
        if (byElement.has(part)) continue;
        const scale = (part as SVGForeignObjectElement).getScreenCTM();
        if (!scale || Math.abs(scale.a - 1) > 0.01 || Math.abs(scale.b) > 0.01 || Math.abs(scale.d - 1) > 0.01) node.twisted = true;
        for (const one of moving) if (svg.contains(one) && one.contains(part)) node.moving = true;
        visit(part, node, node.inside, node.inside, node.inside);
      }
    }

    function readText(node: PageNode, from: ParentNode): void {
      let text = "";
      const list = node.tag === "slot" && (from as HTMLSlotElement).assignedNodes?.().length ? (from as HTMLSlotElement).assignedNodes() : from.childNodes;
      for (const child of list) {
        if (child.nodeType !== 3) continue;
        const value = child.nodeValue!;
        if (!/\S/.test(value)) continue;
        text += (text ? " " : "") + value;
        range.selectNodeContents(child);
        for (const r of range.getClientRects()) {
          if (r.width < 0.5 || r.height < 0.5) continue;
          const last = node.lines[node.lines.length - 1];
          const line = { left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy };
          // Only what touches: a line that mixes two directions comes in pieces with other words between them.
          if (last && Math.abs(last.top - line.top) < 2 && Math.abs(last.bottom - line.bottom) < 2 && line.left <= last.right + 1 && line.right >= last.left - 1) {
            last.left = Math.min(last.left, line.left);
            last.right = Math.max(last.right, line.right);
          } else node.lines.push(line);
        }
      }
      // Moved away on purpose, for example behind a logo.
      const { reach } = node.inside;
      if (!node.lines.some((l) => l.right > reach.left && l.left < reach.right && l.bottom > reach.top && l.top < reach.bottom)) {
        node.lost = node.lines.length > 0;
        node.lines = [];
        return;
      }
      node.text = `${node.text} ${text}`.replace(/\s+/g, " ").trim();
      if (texts[texts.length - 1] !== node) texts.push(node);
    }

    // What is fixed does not move with the page, so scrolling never brings the rest of it.
    visit(doc.documentElement, frameNode, start, start, { ...start, reach: frame, widensPage: false });
  }

  function readFrame(frameEl: HTMLIFrameElement, node: PageNode): void {
    let doc: Document | null = null;
    try {
      doc = frameEl.contentDocument;
    } catch {
      // Another origin: the driver has to run the check inside of that frame.
    }
    if (!doc || node.twisted) return;
    const { style, box } = node;
    const left = box.left + px(style.borderLeftWidth) + px(style.paddingLeft);
    const top = box.top + px(style.borderTopWidth) + px(style.paddingTop);
    readDocument(doc, left, top, node, { left, top, right: left + frameEl.clientWidth - px(style.paddingLeft) - px(style.paddingRight), bottom: top + frameEl.clientHeight - px(style.paddingTop) - px(style.paddingBottom) });
  }

  readDocument(document, 0, 0, null, view);

  const start = nodes[0]?.clip;
  return {
    nodes, texts, controls, media, byElement,
    window: view,
    touch: options.touch ?? (matchMedia("(pointer: coarse)").matches || innerWidth <= 600),
    waitedMs: options.waitedMs ?? performance.now(),
    fixedX: start ? start.reach.left > -FAR && start.reach.right < FAR : false,
    settling,
  };
}

/** `inner` lies inside `outer`, or is the same. */
export function isWithin(inner: PageNode, outer: PageNode): boolean {
  let n: PageNode | null = inner;
  while (n && n.depth > outer.depth) n = n.parent;
  return n === outer;
}

/** The nodes on the way from the nearest common ancestor to each of the two, that ancestor left out. */
export function branches(a: PageNode, b: PageNode): { common: PageNode | null; a: PageNode[]; b: PageNode[] } {
  const left: PageNode[] = [];
  const right: PageNode[] = [];
  let x: PageNode | null = a;
  let y: PageNode | null = b;
  while (x !== y) {
    if (x && (!y || x.depth >= y.depth)) {
      left.unshift(x);
      x = x.parent;
    } else if (y) {
      right.unshift(y);
      y = y.parent;
    }
  }
  return { common: x, a: left, b: right };
}

/** How high a branch is painted: static content, then what is positioned, by z-index. */
function level(branch: PageNode[]): number {
  for (const { position, style, parent } of branch) {
    const z = style.zIndex === "auto" ? null : Number(style.zIndex);
    if (position !== "static") return z ?? 0;
    if (z !== null && /flex|grid/.test(parent?.style.display ?? "")) return z;
    if (style.opacity !== "1" || style.transform !== "none") return 0;
  }
  return -0.5;
}

/** `a` is painted over `b`. */
export function isAbove(a: PageNode, b: PageNode, ways = branches(a, b)): boolean {
  const difference = level(ways.a) - level(ways.b);
  return difference !== 0 ? difference > 0 : a.order > b.order;
}

export function letters(text: string): number {
  return text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
}
