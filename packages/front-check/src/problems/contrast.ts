import { fade, gradientColors, hex, light, over, parseColor, ratio, type Color } from "../color";
import { round, type Finding } from "../finding";
import { area, branches, holds, isAbove, isWithin, letters, px, type Box, type PageModel, type PageNode } from "../page";

/** What a person sees at one spot: the letter and what is right next to it. */
interface Spot {
  letter: Color;
  ground: Color;
}

const MEDIA = new Set(["img", "video", "canvas", "svg", "iframe"]);

/** Elements that may lie under a text without being around it. */
function floors(page: PageModel): PageNode[] {
  return page.nodes.filter((n) => {
    if (!n.shown || n.tag === "html" || n.tag === "body") return false;
    if (n.style.mixBlendMode !== "normal") return true;
    if (n.tag === "svg") return area(n.box) > 3000;
    if (MEDIA.has(n.tag)) return true;
    if (n.position === "static") return false;
    return (parseColor(n.style.backgroundColor)?.[3] ?? 0) > 0 || n.style.backgroundImage !== "none";
  });
}

/** A picture may be anything between these two. */
const PICTURE: Color[] = [[0, 0, 0, 1], [255, 255, 255, 1]];

const under = (spots: Spot[], colors: Color[]) => spots.flatMap((s) => colors.map((c) => ({ letter: over(s.letter, c), ground: over(s.ground, c) })));

/** A small picture drawn once in the padding: the arrow of a list, the mark of an outside link. */
function besideText({ style }: PageNode): boolean {
  if (!/^(no-repeat(, )?)+$/.test(style.backgroundRepeat) || !style.backgroundImage.includes("url(")) return false;
  const size = /^([\d.]+)px/.exec(style.backgroundSize);
  if (size) return Number(size[1]) <= 32;
  const sides = [px(style.paddingLeft), px(style.paddingRight)];
  return Math.max(...sides) >= 10 && Math.max(...sides) > Math.min(...sides) + 4;
}

/** Changes colours in a way that this file does not count. A shadow and a finished blur do not. */
const recolors = ({ style }: PageNode) =>
  style.mixBlendMode !== "normal" || (style.filter !== "none" && !/^(\s*(blur\(0(px)?\)|drop-shadow\((?:[^()]|\([^()]*\))*\)|(brightness|contrast|saturate|opacity)\(1\)))+$/.test(style.filter));

/** Paints one element's background under what is already there. Null: nobody knows what comes out. */
function lay(spots: Spot[], node: PageNode): Spot[] | null {
  const { style } = node;
  // What is drawn under a text in the middle of a drawing cannot be read from styles.
  if (recolors(node) || node.tag === "svg") return null;
  let next = spots;
  if (style.backgroundImage !== "none" && !besideText(node)) {
    if (style.backgroundClip === "text") return null;
    next = under(spots, gradientColors(style.backgroundImage)?.slice(0, 6) ?? PICTURE);
    if (next.length > 64) return null;
  }
  const color = parseColor(style.backgroundColor);
  if (!color) return null;
  return color[3] === 0 ? next : next.map((s) => ({ letter: over(s.letter, color), ground: over(s.ground, color) }));
}

/** A mask or a cut lets only a part of the picture through, like a frame drawn as a full plane without its middle. */
const isCut = ({ style }: PageNode) => (style.maskImage || style.webkitMaskImage || "none") !== "none" || style.clipPath !== "none";

const done = (spots: Spot[]) => spots.every((s) => s.ground[3] > 0.995);

/** The floor and what is around it, up to the ancestor that it shares with the text. */
function ways(floor: PageNode, common: PageNode): PageNode[] {
  const list: PageNode[] = [];
  for (let n: PageNode | null = floor; n && n !== common; n = n.parent) list.push(n);
  return list;
}

/** Null: the text is hidden under something. "unknown": it lies on a picture. */
function look(node: PageNode, color: Color, box: Box, floors: PageNode[]): Spot[] | null | "unknown" {
  let spots: Spot[] = [{ letter: color, ground: [0, 0, 0, 0] }];
  const x = (box.left + box.right) / 2;
  const y = (box.top + box.bottom) / 2;
  const below = new Map<PageNode, PageNode[]>();
  for (const floor of floors) {
    const b = floor.box;
    if (b.left > x || b.right < x || b.top > y || b.bottom < y) continue;
    if (isWithin(node, floor) || isWithin(floor, node)) continue;
    const s = floor.clip.see;
    if (s.left > x || s.right < x || s.top > y || s.bottom < y) continue;
    const paths = branches(floor, node);
    if (!paths.common) continue;
    if (isAbove(floor, node, paths)) {
      // Something above mixes its colour with the letters.
      if (floor.style.mixBlendMode !== "normal") return "unknown";
      if (floor.opacity > 0.9 && (floor.tag === "img" || (parseColor(floor.style.backgroundColor)?.[3] ?? 0) > 0.9)) return null;
      continue;
    }
    below.set(paths.common, [...(below.get(paths.common) ?? []), floor]);
  }

  for (let n: PageNode | null = node; n; n = n.parent) {
    const floorsHere = below.get(n);
    if (floorsHere) {
      floorsHere.sort((a, b) => (isAbove(a, b) ? -1 : 1));
      for (const floor of floorsHere) {
        if (done(spots)) break;
        // Only a part of the text lies on it.
        if (!holds(floor.box, box, 2)) return "unknown";
        const seen = MEDIA.has(floor.tag) ? PICTURE : lay([{ letter: [0, 0, 0, 0], ground: [0, 0, 0, 0] }], floor)?.map((f) => f.ground);
        if (!seen) return "unknown";
        const alpha = floor.opacity / n.opacity;
        const painted = under(spots, seen.map((c) => fade(c, alpha)));
        // It may lie under the letters or not: both are counted.
        spots = ways(floor, n).some(isCut) ? [...spots, ...painted] : painted;
        if (spots.length > 64) return "unknown";
      }
    }
    if (!done(spots)) {
      const next = lay(spots, n);
      if (!next) return "unknown";
      spots = next;
    } else if (recolors(n)) return "unknown";
    const own = Number(n.style.opacity);
    if (own < 1) spots = spots.map((s) => ({ letter: fade(s.letter, own), ground: fade(s.ground, own) }));
    if (done(spots) && n.opacity === 1) break;
  }
  // The bare window: white, or dark when the page says that it is a dark one.
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  const dark = scheme.includes("dark") && (!scheme.includes("light") || matchMedia("(prefers-color-scheme: dark)").matches);
  const canvas: Color = dark ? [18, 18, 18, 1] : [255, 255, 255, 1];
  return spots.map((s) => ({ letter: over(s.letter, canvas), ground: over(s.ground, canvas) }));
}

/** Which of the texts that a screen reader skips are ordinary ones, like the head of a table made of plain boxes. */
function ordinary(page: PageModel): (node: PageNode, box: Box) => boolean {
  const marked = (node: PageNode) => {
    let n = node;
    while (n.parent?.silent) n = n.parent;
    return n;
  };
  // With a button inside it is the page behind an open window, not a text hidden by itself.
  const parts = new Set(page.controls.filter((c) => c.silent).map(marked));
  const fields = page.nodes.filter((n) => n.typed && !n.parent?.typed);
  // On a field it is mostly a copy of what is typed there. This only spares a needless look: the words are never quoted (wordsOf).
  const onField = (box: Box) => fields.some(({ box: f }) => f.left < box.right && f.right > box.left && f.top < box.bottom && f.bottom > box.top);
  return (node, box) => node.silent === "hidden" && !parts.has(marked(node)) && !onField(box);
}

export function contrast(page: PageModel): Finding[] {
  const found: Finding[] = [];
  const below = floors(page);
  const isOrdinary = ordinary(page);

  const judge = (node: PageNode, style: CSSStyleDeclaration, box: Box, opacity: number) => {
    if (style.backgroundClip === "text" || style.textShadow !== "none") return;
    const fill = parseColor(style.webkitTextFillColor || style.color);
    if (!fill || fill[3] < 0.05) return;
    const spots = look(node, fade(fill, opacity), box, below);
    // Hidden from a screen reader and on a picture: two suspicions about one text are only noise.
    if (!spots || (node.silent && spots === "unknown")) return;
    const size = px(style.fontSize);
    const bold = Number(style.fontWeight) >= 700;
    const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    if (spots === "unknown") {
      found.push({ kind: "contrast", severity: "low", sure: false, node, box, numbers: { need, color: hex(fill) }, variant: "unknown" });
      return;
    }
    const each = spots.map((s) => Math.floor(ratio(s.letter, s.ground) * 100) / 100);
    const best = Math.max(...each);
    const worst = Math.min(...each);
    // Between two colours of a gradient or a picture there is every colour in between, also that of the letters.
    const grounds = spots.map((s) => light(s.ground));
    const letter = light(spots[0].letter);
    const between = spots.length > 1 && Math.min(...grounds) < letter && letter < Math.max(...grounds);
    if (worst >= need && !between) return;
    const at = spots[each.indexOf(best)];
    const pale = best < need && !between;
    if (node.silent && !pale) return;
    const sure = pale && !node.silent;
    found.push({
      kind: "contrast",
      severity: !sure ? "low" : best < 2 ? "high" : best < need * 0.67 ? "medium" : "low",
      sure, node, box,
      numbers: { ratio: round(pale ? best : worst, 2), need, color: hex(at.letter), background: hex(at.ground) },
      variant: sure ? undefined : pale ? "hidden" : "unknown",
      // One pale colour used in forty places is one thing to repair. For white and black the background is at fault.
      cause: pale ?hex(fill) + (light(fill) > 0.85 || light(fill) < 0.015 ? `/${hex(at.ground)}` : "") + (node.opacity < 1 ? `@${round(node.opacity, 1)}` : "") : undefined,
    });
  };

  for (const node of page.texts) {
    if (node.moving || node.disabled || letters(node.text) === 0) continue;
    let box = node.lines[0];
    for (const line of node.lines) if (area(line) > area(box)) box = line;
    if (node.silent && !isOrdinary(node, box)) continue;
    judge(node, node.style, box, 1);
  }
  for (const node of page.controls) {
    const el = node.el as HTMLInputElement;
    if ((node.tag !== "input" && node.tag !== "textarea") || !node.shown || node.moving || node.disabled || node.silent) continue;
    const typed = el.value && node.tag === "input" && !/^(checkbox|radio|range|color|file|hidden|image|password)$/.test(el.type);
    // What a person typed never goes to the report.
    if (typed || (node.tag === "textarea" && el.value)) judge(node, node.style, node.box, 1);
    else if (el.placeholder && !el.value) {
      const style = el.ownerDocument.defaultView!.getComputedStyle(el, "::placeholder");
      judge(node, style, node.box, Number(style.opacity));
    }
  }
  return found;
}
