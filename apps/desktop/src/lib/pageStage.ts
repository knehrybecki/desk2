import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/api";
import {
  couldOverlapStage,
  layersOver,
  meets,
  SEALED,
  TOUCH,
  visibleBox,
  watchFloaters,
  type Box,
  type Layer,
  type StageHint,
} from "@/lib/floaters";

/**
 * Where a native page may stand (src-tauri/src/stage.rs). It is a view above the DOM and covers all of it, so Desk
 * repeats its place all the time: a page nobody speaks for goes away. Every native page in Desk uses this and nothing else.
 */
export type Surface = "browser" | "preview" | "panel";
export interface Bounds { x: number; y: number; width: number; height: number }

const BEAT = 1_000;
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

const isInfiniteAnimation = (el: Element, e: Event): boolean => {
  const style = getComputedStyle(el);
  const counts = style.animationIterationCount?.split(",").map((s) => s.trim()) ?? [];
  const name = (e as AnimationEvent).animationName;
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
  const measure = (): Bounds | null => {
    try {
      const stage = find();
      stageEl = stage;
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
  const look = () => {
    if (document.hidden || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (document.hidden) return;
      speak(false);
      if (performance.now() < settled) look();
    });
  };
  const eventMayAffect = (target: Element): boolean => {
    const current = hint();
    if (current.el && (target === current.el || target.contains(current.el) || current.el.contains(target))) return true;
    for (const el of current.active) {
      if (el.contains(target) || target.contains(el)) return true;
    }
    if (couldOverlapStage(target, current, undefined, true)) return true;
    for (let node: Element | null = target.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (floaters.has(node) && couldOverlapStage(node, current, undefined, true)) return true;
    }
    return false;
  };
  const onEvent = (e: Event) => {
    if (e.type === "visibilitychange") {
      if (document.hidden) {
        cancelAnimationFrame(frame);
        frame = 0;
        settled = 0;
      } else {
        floaters.sync();
        speak(true);
      }
      return;
    }
    if (document.hidden) return;
    const target = e.target instanceof Element ? e.target : null;
    if (e.type === "animationstart" || e.type === "animationend") {
      if (!target || target.closest(SEALED) || isInfiniteAnimation(target, e) || !eventMayAffect(target)) return;
      if (e.type === "animationstart") settled = performance.now() + SETTLE;
    } else if (e.type === "transitionrun" || e.type === "transitionend") {
      const prop = (e as TransitionEvent).propertyName;
      if (!target || target.closest(SEALED) || (prop && QUIET_TRANSITIONS.has(prop)) || !eventMayAffect(target)) return;
      if (e.type === "transitionrun") settled = performance.now() + SETTLE;
    } else if (e.type === "scroll") {
      if (target) {
        if (target.closest(SEALED)) return;
        if (stageEl && stageBox && !target.contains(stageEl) && !meets(stageBox, target.getBoundingClientRect(), TOUCH)) return;
      }
    } else if (e.type === "pointerover" || e.type === "focusin") {
      if (target?.closest(".xterm")) return;
    }
    look();
  };
  // Not only in a frame: an unseen window draws none.
  const onResize = () => {
    if (!document.hidden) speak(true);
  };

  const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => look()) : null;
  const floaters = watchFloaters(look, hint);
  // A covered window keeps its page where it was, without measuring: a page nobody speaks for is hidden, and a hidden
  // page stops, with its music, its sign-in and the work of an agent.
  const beat = window.setInterval(() => {
    if (!document.hidden) speak(true);
    else if (lastArea) say(lastArea);
  }, BEAT);
  EVENTS.forEach((name) => document.addEventListener(name, onEvent, true));
  window.addEventListener("resize", onResize);
  if (!document.hidden) speak(true);
  return () => {
    cancelAnimationFrame(frame);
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
