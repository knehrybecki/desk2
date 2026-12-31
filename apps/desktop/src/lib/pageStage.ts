import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/api";
import {
  couldOverlapStage,
  layersOver,
  makeCache,
  meets,
  SEALED,
  TOUCH,
  visibleBox,
  watchFloaters,
  type Box,
  type Layer,
  type MeasureCache,
  type StageHint,
} from "@/lib/floaters";

/**
 * Where a native page may stand (src-tauri/src/stage.rs). It is a view above the DOM and covers all of it, so Desk
 * repeats its place all the time: a page nobody speaks for goes away. Every native page in Desk uses this and nothing else.
 */
export type Surface = "browser" | "preview" | "panel";
export interface Bounds { x: number; y: number; width: number; height: number }

const BEAT = 1_000;
/** The mouse on its way over the window meets hundreds of elements. */
const HOVER = 120;
/** Longer than the animations of Desk's layers. */
const SETTLE = 350;
const SMALLEST = 80;
const GAP = 8;
/** How much of the pane must be left beside a layer nobody described. */
const ENOUGH = 0.6;

/** Cards and toasts stay for long: the page always makes room for them. */
const NOTICES = "[data-top-right-stack], .toast-stack";
/** The person reads these now: the page disappears instead of jumping. */
const TAKES_OVER = "[role='dialog'], [role='alertdialog'], [aria-modal='true'], [role='menu'], [role='listbox']";

/** The part of the stage left for the page: beside cards, or nothing under a menu, a dialog or a big layer. */
export function pageArea(stage: Box, layers: Layer[]): Bounds | null {
  if (layers.some(({ el }) => el.closest(TAKES_OVER) && !el.closest(NOTICES))) return null;
  let { top, bottom } = stage;
  let described = true;
  for (const { el, box } of layers) {
    if (box.left >= stage.right || box.right <= stage.left || box.top >= bottom || box.bottom <= top) continue;
    described &&= !!el.closest(NOTICES);
    if (box.top - top > bottom - box.bottom) bottom = box.top - GAP;
    else top = box.bottom + GAP;
  }
  if (!described && bottom - top < (stage.bottom - stage.top) * ENOUGH) return null;
  const x = Math.ceil(stage.left);
  const y = Math.ceil(top);
  const area = { x, y, width: Math.floor(stage.right) - x, height: Math.floor(bottom) - y };
  return area.width < SMALLEST || area.height < SMALLEST ? null : area;
}

let lastOwner = 0;
/** Greater than every number before it, also after the window reloads. */
const nextOwner = () => (lastOwner = Math.max(lastOwner + 1, Date.now() * 1_000));

const EVENTS = ["animationstart", "animationend", "transitionrun", "transitionend", "pointerover", "focusin", "toggle", "scroll", "fullscreenchange", "visibilitychange"];
/** Transitions that never move, resize, show or hide a layer. */
const QUIET_TRANSITIONS = new Set([
  "color",
  "fill",
  "stroke",
  "outline",
  "outline-color",
  "outline-offset",
  "text-decoration-color",
  "caret-color",
  "background-position",
]);

const isInfiniteAnimation = (el: Element, name: string, style: CSSStyleDeclaration): boolean => {
  const counts = style.animationIterationCount?.split(",").map((s) => s.trim()) ?? [];
  if (name && style.animationName) {
    const names = style.animationName.split(",").map((s) => s.trim());
    const idx = names.indexOf(name);
    if (idx >= 0) return counts[idx % counts.length] === "infinite";
  }
  if (counts.some((c) => c === "infinite")) return true;
  // Shorthand fallback (also covers happy-dom, which keeps `animation` without splitting longhands).
  return /\binfinite\b/.test(style.animation || (el as HTMLElement).style?.animation || "");
};

/** Keeps the page of `surface` on the element until the returned function is called. */
export function holdStage(surface: Surface, find: () => Element | null): () => void {
  const owner = nextOwner();
  let turn = 0;
  let said = "";
  let lastArea: Bounds | null = null;
  let frame = 0;
  let settled = 0;
  let stageEl: Element | null = null;
  let stageBox: Box | null = null;
  let observedStage: Element | null = null;
  let active = new Set<Element>();
  /** Where the stage stood and what the DOM was when it was measured. */
  let stood = "";
  let measured = -1;
  /** A measurement is due in the next frame. */
  let due = false;
  /** Elements to judge in the next frame, with the names of their animations; `always`: a transition or a scroll. */
  const doubts = new Map<Element, { names: Set<string>; always: boolean; starts: boolean }>();
  let hover: number | undefined;

  const hint = (): StageHint => ({ el: stageEl, box: stageBox, active });

  const say = (area: Bounds | null, last = false) => {
    turn += 1;
    void invoke("native_place", { word: { surface, owner, turn, area, view: [window.innerWidth, window.innerHeight], last } }).catch(() => {});
  };
  const syncResizeTarget = (next: Element | null) => {
    if (!resizeObserver || next === observedStage) return;
    if (observedStage) resizeObserver.unobserve(observedStage);
    observedStage = next;
    if (observedStage) resizeObserver.observe(observedStage);
  };
  const standing = (stage: Element | null) => {
    const box = stage?.getBoundingClientRect();
    return JSON.stringify([box && [box.left, box.top, box.right, box.bottom], window.innerWidth, window.innerHeight]);
  };
  const measure = (): Bounds | null => {
    measured = floaters.version();
    try {
      const stage = find();
      stageEl = stage;
      stood = standing(stage);
      syncResizeTarget(stage);
      const box = stage && visibleBox(stage);
      stageBox = box;
      if (!stage || !box) {
        active = new Set();
        return null;
      }
      const layers = layersOver(stage, box, floaters.all());
      active = new Set(layers.map((layer) => layer.el));
      return pageArea(box, layers);
    } catch (e) {
      // Better no page than a page over Desk.
      stageEl = null;
      stageBox = null;
      stood = "";
      active = new Set();
      console.error("page stage", e);
      return null;
    }
  };
  const speak = (always: boolean) => {
    const area = measure();
    const next = JSON.stringify([area, window.innerWidth, window.innerHeight]);
    // A page out of sight stays so without a word.
    if (next === said && (!always || !area)) return;
    said = next;
    lastArea = area;
    say(area);
  };
  const ask = () => {
    if (document.hidden || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (document.hidden) {
        doubts.clear();
        return;
      }
      // Both, so that nobody waits in `doubts`.
      const affected = judge();
      if (!due && !affected) return;
      due = false;
      speak(false);
      if (performance.now() < settled) look();
    });
  };
  const look = () => {
    due = true;
    ask();
  };
  /**
   * Could the element have to do with a layer over the stage? Says so without a style or a box: reading them in an
   * event makes the web view work out the whole window again, and again for the next event of the same frame.
   */
  const related = (target: Element): boolean => {
    if (!stageEl) return false;
    if (target.contains(stageEl) || stageEl.contains(target)) return true;
    for (const el of active) if (el.contains(target) || target.contains(el)) return true;
    for (let node: Element | null = target; node && !node.contains(stageEl); node = node.parentElement) if (floaters.has(node)) return true;
    for (const el of floaters.all()) if (target.contains(el)) return true;
    return false;
  };
  const doubt = (target: Element, animation?: { name: string }, starts = false) => {
    if (!related(target)) return;
    const known = doubts.get(target) ?? { names: new Set<string>(), always: false, starts: false };
    if (animation) known.names.add(animation.name);
    else known.always = true;
    known.starts ||= starts;
    doubts.set(target, known);
    ask();
  };
  /** Once in a frame, with one look at the styles for all of them. */
  const judge = (): boolean => {
    if (!doubts.size) return false;
    const cache = makeCache();
    let affected = false;
    for (const [target, { names, always, starts }] of doubts) {
      if (!target.isConnected) continue;
      if (!always && [...names].every((name) => isInfiniteAnimation(target, name, cache.style(target)))) continue;
      if (!mayAffect(target, cache)) continue;
      affected = true;
      if (starts) settled = performance.now() + SETTLE;
    }
    doubts.clear();
    return affected;
  };
  const mayAffect = (target: Element, cache: MeasureCache): boolean => {
    const current = hint();
    if (current.el && (target === current.el || target.contains(current.el) || current.el.contains(target))) return true;
    for (const el of current.active) {
      if (el.contains(target) || target.contains(el)) return true;
    }
    for (let node: Element | null = target; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if ((node === target || floaters.has(node)) && couldOverlapStage(node, current, cache, true)) return true;
    }
    return false;
  };
  const onEvent = (e: Event) => {
    if (e.type === "visibilitychange") {
      if (document.hidden) {
        cancelAnimationFrame(frame);
        window.clearTimeout(hover);
        hover = undefined;
        frame = 0;
        settled = 0;
        doubts.clear();
      } else {
        floaters.sync();
        speak(true);
      }
      return;
    }
    if (document.hidden) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(e.type === "pointerover" || e.type === "focusin" ? ".xterm" : SEALED)) return;
    // No change in the DOM tells of these, but they may move a layer.
    floaters.touch();
    if (e.type === "pointerover") {
      hover ??= window.setTimeout(() => { hover = undefined; look(); }, HOVER);
    } else if (!target || e.type === "focusin" || e.type === "toggle" || e.type === "fullscreenchange") {
      // Without a target the whole page scrolled.
      look();
    } else if (e.type === "animationstart" || e.type === "animationend") {
      doubt(target, { name: (e as AnimationEvent).animationName ?? "" }, e.type === "animationstart");
    } else if (e.type === "scroll") {
      doubt(target);
    } else if (!QUIET_TRANSITIONS.has((e as TransitionEvent).propertyName)) {
      doubt(target, undefined, e.type === "transitionrun");
    }
  };
  // Not only in a frame: an unseen window draws none.
  const onResize = () => {
    floaters.touch();
    if (!document.hidden) speak(true);
  };

  const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => look()) : null;
  const floaters = watchFloaters(look, hint);
  /** Is there a reason to measure again? At rest only the place of the stage itself is looked at. */
  const moved = () => {
    if (measured !== floaters.version()) return true;
    try {
      const stage = find();
      return stage !== stageEl || standing(stage) !== stood;
    } catch {
      return true;
    }
  };
  // A covered window keeps its page where it was, without measuring: a page nobody speaks for is hidden, and a hidden
  // page stops, with its music, its sign-in and the work of an agent.
  const beat = window.setInterval(() => {
    if (!document.hidden && moved()) speak(true);
    else if (lastArea) say(lastArea);
  }, BEAT);
  EVENTS.forEach((name) => document.addEventListener(name, onEvent, true));
  window.addEventListener("resize", onResize);
  if (!document.hidden) speak(true);
  return () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(hover);
    window.clearInterval(beat);
    resizeObserver?.disconnect();
    floaters.stop();
    EVENTS.forEach((name) => document.removeEventListener(name, onEvent, true));
    window.removeEventListener("resize", onResize);
    say(null, true);
  };
}

/** `on` = there is a page to show. `find` gives the empty element the page stands on. */
export function usePageStage(surface: Surface, find: () => Element | null, on = true) {
  const latest = useRef(find);
  latest.current = find;
  useEffect(() => {
    if (on && isTauriRuntime()) return holdStage(surface, () => latest.current());
  }, [surface, on]);
}
