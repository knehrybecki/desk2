import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/api";
import { layersOver, visibleBox, watchFloaters, type Box, type Layer } from "@/lib/floaters";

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

/** Keeps the page of `surface` on the element until the returned function is called. */
export function holdStage(surface: Surface, find: () => Element | null): () => void {
  const owner = nextOwner();
  let turn = 0;
  let said = "";
  let frame = 0;
  let settled = 0;

  const say = (area: Bounds | null, last = false) => {
    turn += 1;
    void invoke("native_place", { word: { surface, owner, turn, area, view: [window.innerWidth, window.innerHeight], last } }).catch(() => {});
  };
  const measure = (): Bounds | null => {
    try {
      const stage = find();
      const box = stage && visibleBox(stage);
      return box ? pageArea(box, layersOver(stage, box, floaters.all())) : null;
    } catch (e) {
      // Better no page than a page over Desk.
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
    say(area);
  };
  const look = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      speak(false);
      if (performance.now() < settled) look();
    });
  };
  const onEvent = (e: Event) => {
    if (e.type === "animationstart" || e.type === "transitionrun") {
      // A spinner turns for ever: only a layer that moves in is worth following.
      if ((e.target as Element | null)?.closest?.(".xterm, svg")) return;
      settled = performance.now() + SETTLE;
    }
    look();
  };
  // Not only in a frame: an unseen window draws none.
  const onResize = () => speak(true);

  const floaters = watchFloaters(look);
  const beat = window.setInterval(() => speak(true), BEAT);
  EVENTS.forEach((name) => document.addEventListener(name, onEvent, true));
  window.addEventListener("resize", onResize);
  speak(true);
  return () => {
    cancelAnimationFrame(frame);
    window.clearInterval(beat);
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
