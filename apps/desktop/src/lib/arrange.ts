import type { Layout } from "@desk2/protocol";
import { branchRows, orderedSessions, type SesModel } from "@/routes/sessionsModel";

export type ArrangeKind = "project" | "session";

/** Where a dragged project or session was let go. */
export interface ArrangeDrop {
  kind: ArrangeKind;
  /** Project path or session slug. */
  id: string;
  /** What it was dropped on; null for the free room of a grid column. */
  target: string | null;
  after: boolean;
  /** Column of the grid, when it was dropped there. */
  lane: number | null;
}

/** `ids` moved together next to `target`; the same list when that is not possible. */
export function moveNext(list: string[], ids: string[], target: string, after: boolean): string[] {
  if (ids.includes(target) || !list.includes(target)) return list;
  const rest = list.filter((x) => !ids.includes(x));
  const at = rest.indexOf(target) + (after ? 1 : 0);
  return [...rest.slice(0, at), ...list.filter((x) => ids.includes(x)), ...rest.slice(at)];
}

/** What the drop changes in the layout; null when nothing. */
export function arrange(layout: Pick<Layout, "sessionOrder">, model: SesModel, drop: ArrangeDrop): Partial<Layout> | null {
  if (drop.kind === "session") {
    const moved = model.sessions.find((s) => s.id === drop.id);
    const target = model.sessions.find((s) => s.id === drop.target);
    const project = model.projects.find((p) => p.id === moved?.projId);
    // A session belongs to the folder it runs in, so it stays in its project.
    if (!moved || !target || !project || target.projId !== moved.projId) return null;
    const own = orderedSessions(project, model.sessions);
    const rows = branchRows(project.worktrees);
    const rowOf = (wtId: string) => rows.find((r) => r.ids.has(wtId));
    const from = rowOf(moved.wtId);
    const to = rowOf(target.wtId);
    const ids = own.map((s) => s.id);
    const inRow = (row: typeof from) => own.filter((s) => row?.ids.has(s.wtId)).map((s) => s.id);
    let next: string[];
    if (from === to) next = moveNext(ids, [moved.id], target.id, drop.after);
    else {
      // Sessions of one branch stay together, so over another branch the whole branch moves.
      const theirs = inRow(to);
      next = moveNext(ids, inRow(from), drop.after ? theirs[theirs.length - 1] : theirs[0], drop.after);
    }
    if (next.every((id, i) => id === ids[i])) return null;
    return { sessionOrder: [...(layout.sessionOrder ?? []).filter((id) => !next.includes(id)), ...next] };
  }
  const ids = model.projects.map((p) => p.id);
  if (!ids.includes(drop.id)) return null;
  const next = drop.target === null ? ids : moveNext(ids, [drop.id], drop.target, drop.after);
  const lane = model.projects.find((p) => p.id === drop.id)!.lane;
  const newLane = drop.lane ?? lane;
  if (newLane === lane && next.every((id, i) => id === ids[i])) return null;
  return {
    projectOrder: next,
    // The other projects keep the columns they are in now.
    ...(drop.lane !== null && { projectLanes: Object.fromEntries(model.projects.map((p) => [p.id, p.id === drop.id ? newLane : p.lane])) }),
  };
}

/** The grid with another number of columns: the projects fill them in turn, in their order. */
export function withColumns(model: SesModel, columns: number): Partial<Layout> {
  const shown = model.projects.filter((p) => p.inGrid);
  return { autoLayout: false, columns, projectLanes: Object.fromEntries(shown.map((p, i) => [p.id, i % columns])) };
}

const START_PX = 6;
const EDGE_PX = 28;
/** A press shorter than this that moved nothing was a click with a slip of the hand. */
const SLIP_MS = 350;

/**
 * Dragging in the sessions screen, by attributes of its template:
 * `data-drag` (kind) with `data-drag-id` on a handle; `data-drop` with `data-drop-id`, `data-drop-axis` and,
 * for a session, `data-drop-scope` (its project) on a place; `data-drop-lane` on a grid column.
 * Pointer events, not the native drag: that one brings files to terminals.
 */
export function watchArrange(onDrop: (drop: ArrangeDrop) => void): () => void {
  const life = new AbortController();
  const on = { capture: true, signal: life.signal };
  let drag: { handle: HTMLElement; kind: ArrangeKind; id: string; scope: string; name: string; x: number; y: number; at: number; moving: boolean } | null = null;
  let drop: ArrangeDrop | null = null;
  let line: HTMLElement | null = null;
  let label: HTMLElement | null = null;
  let shield: HTMLElement | null = null;

  const end = () => {
    drag = null;
    drop = null;
    line?.remove();
    label?.remove();
    shield?.remove();
    line = label = shield = null;
    document.documentElement.removeAttribute("data-arranging");
  };

  const showLine = (left: number, top: number, width: number, height: number) => {
    if (line) Object.assign(line.style, { display: "block", left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  };

  /** What is under the pointer, below the shield. */
  const under = (x: number, y: number) => {
    if (shield) shield.style.pointerEvents = "none";
    const at = document.elementFromPoint(x, y);
    if (shield) shield.style.pointerEvents = "";
    return at;
  };

  const scroller = (at: Element) => {
    for (let box = at.parentElement; box; box = box.parentElement) {
      if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
    }
    return null;
  };

  /** Lies over the window, so that no row on the way takes the hover. The wheel still reaches the list below. */
  const cover = () => {
    shield = document.body.appendChild(document.createElement("div"));
    shield.className = "arrange-shield";
    shield.addEventListener("wheel", (e) => {
      const at = under(e.clientX, e.clientY);
      at && scroller(at)?.scrollBy(0, e.deltaY);
    }, { passive: true });
  };

  const find = (x: number, y: number) => {
    drop = null;
    if (line) line.style.display = "none";
    const at = under(x, y);
    if (!drag || !at) return;
    // Not over its own row: a click with a slip of the hand has to reach it.
    if (!shield && !drag.handle.contains(at)) cover();
    const box = scroller(at);
    if (box) {
      const r = box.getBoundingClientRect();
      if (y < r.top + EDGE_PX) box.scrollTop -= 12;
      else if (y > r.bottom - EDGE_PX) box.scrollTop += 12;
    }
    const laneEl = drag.kind === "project" ? at.closest<HTMLElement>("[data-drop-lane]") : null;
    const lane = laneEl ? Number(laneEl.dataset.dropLane) : null;
    const place = at.closest<HTMLElement>(`[data-drop="${drag.kind}"]`);
    if (place) {
      const target = place.dataset.dropId ?? "";
      if (target === drag.id || (drag.kind === "session" && place.dataset.dropScope !== drag.scope)) return;
      const r = place.getBoundingClientRect();
      const across = place.dataset.dropAxis === "x";
      const after = across ? x > r.left + r.width / 2 : y > r.top + r.height / 2;
      drop = { kind: drag.kind, id: drag.id, target, after, lane };
      if (across) showLine((after ? r.right : r.left) - 1, r.top, 2, r.height);
      else showLine(r.left, (after ? r.bottom : r.top) - 1, r.width, 2);
    } else if (laneEl) {
      const own = [...laneEl.querySelectorAll<HTMLElement>('[data-drop="project"]')];
      const last = own[own.length - 1];
      if (last?.dataset.dropId === drag.id) return;
      const r = laneEl.getBoundingClientRect();
      drop = { kind: "project", id: drag.id, target: last?.dataset.dropId ?? null, after: true, lane };
      showLine(r.left, last ? last.getBoundingClientRect().bottom + 2 : r.top, r.width, 2);
    }
  };

  window.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.pointerType === "touch" || !(e.target instanceof Element)) return;
    if (e.target.closest("input, textarea, .icon-btn, .branch")) return;
    const handle = e.target.closest<HTMLElement>('[data-drag="project"], [data-drag="session"]');
    if (!handle) return;
    drag = {
      handle, kind: handle.dataset.drag as ArrangeKind, id: handle.dataset.dragId ?? "", scope: handle.dataset.dragScope ?? "",
      name: handle.dataset.dragName ?? "", x: e.clientX, y: e.clientY, at: performance.now(), moving: false,
    };
  }, on);
  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.moving) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < START_PX) return;
      drag.moving = true;
      document.documentElement.setAttribute("data-arranging", "");
      window.getSelection()?.removeAllRanges();
      line = document.body.appendChild(document.createElement("div"));
      line.className = "arrange-line";
      label = document.body.appendChild(document.createElement("div"));
      label.className = "arrange-label";
      label.textContent = drag.name;
    }
    e.preventDefault();
    if (label) label.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;
    find(e.clientX, e.clientY);
  }, on);
  window.addEventListener("pointerup", () => {
    const moved = drag?.moving;
    const done = drop;
    const slip = !done && !!drag && performance.now() - drag.at < SLIP_MS;
    end();
    if (!moved || slip) return;
    // The click that follows would open what was dragged.
    const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener("click", stop, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener("click", stop, true));
    if (done) onDrop(done);
  }, on);
  window.addEventListener("pointercancel", end, on);
  window.addEventListener("blur", end, { signal: life.signal });
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !drag?.moving) return;
    e.stopPropagation();
    e.preventDefault();
    end();
  }, on);
  return () => { end(); life.abort(); };
}
