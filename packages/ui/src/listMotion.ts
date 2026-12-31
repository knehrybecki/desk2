import { MOTION_EASE, MOTION_MS, prefersReducedMotion } from "./chatMotion";

/** A row settles from at most this far, so rows never slide over each other across the screen. */
const FAR = 24;
/** A list longer than this is only shown: measuring it would cost more than the movement gives. */
const LONG = 300;

interface Spot { x: number; y: number }

/**
 * A row that comes to a list which is already on the screen fades in, and the rows around it settle into their new
 * places. The first look at a list, a search and a list that was exchanged for another one stay still.
 *
 * It listens to the page and not to React: the rows are measured after they change and before they are painted, once
 * in a frame, and only when a row came or went. New text in a row costs nothing.
 *
 * `rows` finds the rows, `data-row` or the id of the context menu says which one it is. With `settle: false` only the
 * new row moves, for tiles with a terminal in them.
 */
export function listMotion(rows: string, { settle = true } = {}): (root: HTMLElement | null) => void {
  let observer: MutationObserver | null = null;
  let frame = 0;
  return (root) => {
    cancelAnimationFrame(frame);
    frame = 0;
    observer?.disconnect();
    observer = null;
    if (!root || typeof MutationObserver !== "function") return;
    let known = "";
    let spots = new Map<string, Spot>();
    let moving: Animation[] = [];
    const move = (el: HTMLElement, from: Keyframe, to: Keyframe, duration: number) => {
      const a = el.animate([from, to], { duration, easing: MOTION_EASE.out });
      // The next change of the list may cut it short, and that is no error.
      a.finished?.catch(() => {});
      moving.push(a);
    };

    const look = () => {
      frame = 0;
      const found = [...root.querySelectorAll<HTMLElement>(rows)];
      let last = "";
      let under = 0;
      const keys = found.map((el) => {
        const own = el.dataset.row ?? el.dataset.ctxId ?? el.dataset.swarmRow;
        if (own) { last = own; under = 0; return `${el.dataset.ctxKind ?? ""}:${own}`; }
        return `${last}/${++under}`;
      });
      const now = keys.join("\n");
      if (now === known) return;
      known = now;
      const before = spots;
      if (found.length > LONG) { spots = new Map(); return; }
      for (const a of moving) a.cancel();
      moving = [];
      const area = root.getBoundingClientRect();
      const boxes = found.map((el) => el.getBoundingClientRect());
      spots = new Map(keys.map((key, i) => [key, { x: boxes[i].left - area.left + root.scrollLeft, y: boxes[i].top - area.top + root.scrollTop }]));
      if (!before.size || document.hidden || prefersReducedMotion() || document.activeElement?.matches("input[type=search]")) return;
      if (!keys.some((key) => before.has(key))) return;
      found.forEach((el, i) => {
        const box = boxes[i];
        if (box.bottom < area.top || box.top > area.bottom || typeof el.animate !== "function") return;
        const was = before.get(keys[i]);
        if (!was) {
          move(el, { opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }, MOTION_MS.enter);
          return;
        }
        if (!settle) return;
        const at = spots.get(keys[i])!;
        const near = (d: number) => Math.max(-FAR, Math.min(FAR, d));
        const [dx, dy] = [near(was.x - at.x), near(was.y - at.y)];
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        move(el, { transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }, MOTION_MS.base);
      });
    };
    look();
    // Several changes in a row come before one frame; measuring after each would lay the whole page out each time.
    observer = new MutationObserver(() => { frame ||= requestAnimationFrame(look); });
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-row", "data-ctx-id", "data-swarm-row"] });
  };
}
