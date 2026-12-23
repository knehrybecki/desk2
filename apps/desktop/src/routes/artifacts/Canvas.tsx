import type { Artifact } from "@desk2/protocol";
import { LayoutGrid, Minus, Plus, Scan } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTr } from "@/dc/useTr";
import { isMac } from "@/lib/platform";
import { ArtifactPicture, Frame, running } from "./ArtifactFrame";
import { STATE_LOOK } from "./artifactData";
import { arrange, fit, inSight, readCanvas, saveCanvas, stepped, zoomAt, type Spot, type View } from "./canvasModel";

/** So many pages the owner has been in keep running, with what was typed in them; the older ones are pictures again. */
const AWAKE = 3;
/** Less than this is a click with a shaky hand. */
const DRAG = 4;

interface Props {
  project: string;
  /** From the oldest: a new one gets the next free place. */
  items: Artifact[];
  selected: string | null;
  /** The version of the selected one; of the others the newest is seen. */
  version: number | null;
  /** The owner works in the page of the selected one. */
  inside: boolean;
  /** Chosen in the list: bring it into view. Every choice is a new object. */
  target: { id: string } | null;
  full: boolean;
  onSelect: (id: string | null) => void;
  onEnter: (id: string) => void;
  onLeave: () => void;
}

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/**
 * The mockups of a project side by side. While the owner is not inside a page, a shield lies on it: every
 * gesture is about the canvas. The view is painted past React, so that moving does not draw anything anew.
 * Give it `key={project}`.
 */
export function Canvas({ project, items, selected, version, inside, target, full, onSelect, onEnter, onLeave }: Props) {
  const tr = useTr();
  const box = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [first] = useState(() => readCanvas(project));
  const [moved, setMoved] = useState(first.spots);
  const ids = items.map((a) => a.id).join("\n");
  const spots = useMemo(() => arrange(ids ? ids.split("\n") : [], moved), [ids, moved]);
  const view = useRef<View>(first.view ?? { x: 0, y: 0, z: 0.5 });
  const [z, setZ] = useState(view.current.z);
  const rest = useRef(0);
  const [awake, setAwake] = useState<string[]>([]);
  const here = inside && selected ? `${selected}/${version}` : null;
  if (here && awake[awake.length - 1] !== here) setAwake([...awake.filter((key) => key !== here), here].slice(-AWAKE));

  const room = () => ({ width: box.current?.clientWidth ?? 0, height: box.current?.clientHeight ?? 0 });
  const middle = (): Spot => ({ x: room().width / 2, y: room().height / 2 });
  const save = () => saveCanvas(project, { spots: { ...moved, ...spots }, view: view.current });
  const paint = (next: View, moving = true) => {
    view.current = next;
    const [el, back] = [world.current, box.current];
    if (!el || !back) return;
    el.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.z})`;
    for (const name of ["x", "y", "z"] as const) back.style.setProperty(`--${name}`, String(next[name]));
    window.clearTimeout(rest.current);
    if (moving) {
      el.dataset.moving = "true";
      rest.current = window.setTimeout(() => latest.current.settle(), 150);
    }
    setZ(next.z);
  };
  // Standing still, on whole pixels and without its own layer, the page is drawn anew at this zoom: sharp.
  const settle = () => {
    const { x, y, z } = view.current;
    delete world.current?.dataset.moving;
    paint({ x: Math.round(x), y: Math.round(y), z }, false);
    save();
  };
  const zoom = (next: number, at = middle()) => paint(zoomAt(view.current, at, next));
  const show = (which: string[]) => paint(fit(which.map((id) => spots[id]).filter(Boolean), room()));
  const press = (id: string) => (id === selected ? !inside && onEnter(id) : onSelect(id));
  const leave = () => {
    onLeave();
    box.current?.focus();
  };
  const latest = useRef({ settle, zoom, show, press, leave, save, paint, spots, selected, inside });
  latest.current = { settle, zoom, show, press, leave, save, paint, spots, selected, inside };

  useLayoutEffect(() => {
    if (first.view) paint(first.view, false);
    else show(target ? [target.id] : Object.keys(spots));
    return () => {
      window.clearTimeout(rest.current);
      latest.current.save();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (target && spots[target.id] && !inSight(spots[target.id], view.current, room())) show([target.id]);
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps
  // The rows above are about the chosen mockup, so choosing makes the canvas taller or shorter. What is on it stays where it was.
  const wasTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const top = box.current!.getBoundingClientRect().top;
    const by = top - (wasTop.current ?? top);
    wasTop.current = top;
    if (by && wasFull.current === full) paint({ ...view.current, y: view.current.y - by }, false);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  // Full screen gives the mockup the whole window, and back.
  const wasFull = useRef(full);
  useLayoutEffect(() => {
    if (wasFull.current !== full && selected) show([selected]);
    wasFull.current = full;
  }, [full]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(save, [spots]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Two fingers, pinching, ⌘ with scrolling. React listens to the wheel passively, and WebKit has its own pinch. ──
  useEffect(() => {
    const el = box.current!;
    const at = (e: { clientX: number; clientY: number }): Spot => {
      const { left, top } = el.getBoundingClientRect();
      return { x: e.clientX - left, y: e.clientY - top };
    };
    let pinch = 0;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const { x, y, z } = view.current;
      if (e.ctrlKey || e.metaKey) {
        // One notch of a mouse is as much as a big move of the fingers.
        if (!pinch) latest.current.zoom(z * Math.exp(-Math.max(-40, Math.min(40, e.deltaY * unit)) * 0.01), at(e));
        return;
      }
      const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
      latest.current.paint({ x: x - dx * unit, y: y - dy * unit, z });
    };
    type Gesture = Event & { scale: number; clientX: number; clientY: number };
    const onPinch = (raw: Event) => {
      const e = raw as Gesture;
      e.preventDefault();
      // After a pinch inside a page the next one does not start from 1 but from where that one ended.
      // When that was the first pinch of all, WebKit says 0 all through the next one: it tells nothing, so nothing moves.
      if (e.type === "gesturestart") pinch = e.scale > 0 ? view.current.z / e.scale : 0;
      else if (e.type === "gesturechange" && pinch) latest.current.zoom(pinch * e.scale, at(e));
      else pinch = 0;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    const pinches = ["gesturestart", "gesturechange", "gestureend"];
    pinches.forEach((name) => el.addEventListener(name, onPinch, { passive: false }));
    return () => {
      el.removeEventListener("wheel", onWheel);
      pinches.forEach((name) => el.removeEventListener(name, onPinch));
    };
  }, []);

  // ── The keyboard, and what comes out of a page ──
  const space = useRef(false);
  const holdSpace = (on: boolean) => {
    space.current = on;
    if (on) box.current?.setAttribute("data-space", "");
    else box.current?.removeAttribute("data-space");
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const now = latest.current;
      if (e.defaultPrevented || e.isComposing || document.querySelector('[role="dialog"]')) return;
      const done = (work: () => void) => {
        e.preventDefault();
        work();
      };
      if ((isMac() ? e.metaKey : e.ctrlKey) && !e.altKey) {
        if (e.key === "=" || e.key === "+") done(() => now.zoom(stepped(view.current.z, true)));
        else if (e.key === "-") done(() => now.zoom(stepped(view.current.z, false)));
        else if (e.key === "0") done(() => now.zoom(1));
        return;
      }
      const el = e.target as HTMLElement;
      if (typing(el) || e.metaKey || e.ctrlKey || e.altKey || !(el === document.body || box.current?.contains(el))) return;
      if (e.shiftKey && e.code === "Digit1") return done(() => now.show(Object.keys(now.spots)));
      if (e.shiftKey && e.code === "Digit2") return done(() => now.selected && now.show([now.selected]));
      if (e.code === "Space") return done(() => holdSpace(true));
      if (e.key === "Enter" && now.selected && !(el.tagName === "BUTTON")) return done(() => now.press(now.selected!));
      const arrow = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (arrow) {
        const by = e.shiftKey ? 240 : 60;
        const { x, y, z } = view.current;
        done(() => now.paint({ x: x + arrow[0] * by, y: y + arrow[1] * by, z }));
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !space.current) return;
      e.preventDefault();
      holdSpace(false);
    };
    // A page under the shield may ask for the focus by itself, and would then get what the owner types.
    const onBlur = () => {
      holdSpace(false);
      window.setTimeout(() => {
        const el = document.activeElement;
        if (el instanceof HTMLIFrameElement && box.current?.contains(el) && !el.closest('[data-inside="true"]')) box.current.focus();
      });
    };
    // Escape in the page the owner is in (page.rs), or in a frame that it made. Any other window is not listened to.
    const onMessage = (e: MessageEvent) => {
      if ((e.data as { deskArtifact?: unknown } | null)?.deskArtifact !== "leave" || !latest.current.inside) return;
      const page = box.current?.querySelector<HTMLIFrameElement>('[data-inside="true"] .mk-live iframe')?.contentWindow;
      for (let from = e.source as Window | null; page && from && from !== window; from = from.parent === from ? null : from.parent) {
        if (from === page) return latest.current.leave();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("message", onMessage);
    };
  }, []);

  // ── The pointer: a frame moves, the background and the space bar move the canvas ──
  const drag = useRef<{ id: string | null; el: HTMLElement | null; from: Spot; start: Spot; far: boolean } | null>(null);
  const onDown = (e: ReactPointerEvent) => {
    const on = e.target as HTMLElement;
    if (e.button > 1 || on.closest(".mk-zoom, .mk-held")) return;
    e.preventDefault();
    const el = on.closest<HTMLElement>("[data-frame]");
    const id = (e.button === 0 && !space.current && el?.dataset.frame) || null;
    if (inside && id !== selected) onLeave();
    box.current!.focus({ preventScroll: true });
    box.current!.setPointerCapture?.(e.pointerId);
    drag.current = { id, el, from: { x: e.clientX, y: e.clientY }, start: id ? spots[id] : view.current, far: false };
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const [dx, dy] = [e.clientX - d.from.x, e.clientY - d.from.y];
    if (!d.far && Math.hypot(dx, dy) < DRAG) return;
    d.far = true;
    box.current!.dataset.drag = d.id ? "frame" : "canvas";
    if (!d.id) return paint({ x: d.start.x + dx, y: d.start.y + dy, z: view.current.z });
    d.el!.style.left = `${d.start.x + dx / view.current.z}px`;
    d.el!.style.top = `${d.start.y + dy / view.current.z}px`;
  };
  const onUp = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    delete box.current?.dataset.drag;
    if (!d) return;
    if (d.id && d.far) {
      const spot = { x: Math.round(d.start.x + (e.clientX - d.from.x) / view.current.z), y: Math.round(d.start.y + (e.clientY - d.from.y) / view.current.z) };
      d.el!.style.left = `${spot.x}px`;
      d.el!.style.top = `${spot.y}px`;
      setMoved((all) => ({ ...all, ...spots, [d.id!]: spot }));
    } else if (!d.far && e.type === "pointerup" && e.button === 0 && !space.current) {
      if (d.id) press(d.id);
      else if (!inside) onSelect(null);
    }
  };

  const mod = isMac() ? "⌘" : "Ctrl ";
  const tool = (name: string, keys: string, icon: React.ReactNode, run: () => void, off = false) => (
    <button type="button" className="icon-btn" aria-label={tr(name)} title={`${tr(name)} · ${keys}`} disabled={off} onClick={run}>
      {icon}
    </button>
  );
  return (
    <div
      ref={box}
      className="mk-canvas"
      tabIndex={0}
      role="group"
      aria-label={tr("Płótno z makietami")}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <div className="mk-world" ref={world}>
        {items.map((a) => (
          <Board
            key={a.id}
            artifact={a}
            n={a.id === selected && version ? version : a.version}
            x={spots[a.id].x}
            y={spots[a.id].y}
            selected={a.id === selected}
            inside={inside && a.id === selected}
            awake={awake}
            press={latest}
          />
        ))}
      </div>
      <p className="caption mk-hint" role="status">
        {inside ? tr("Jesteś w środku makiety. Esc wychodzi.") : selected ? tr("Kliknij jeszcze raz albo naciśnij Enter, żeby wejść do środka.") : ""}
      </p>
      <div className="row mk-zoom" role="group" aria-label={tr("Powiększenie")}>
        {tool("Pomniejsz", `${mod}−`, <Minus size={14} aria-hidden="true" />, () => zoom(stepped(view.current.z, false)))}
        <button type="button" className="mono mk-percent" aria-label={`${Math.round(z * 100)}%. ${tr("Pokaż w 100%")}`} title={`${tr("Pokaż w 100%")} · ${mod}0`} onClick={() => zoom(1)}>
          {Math.round(z * 100)}%
        </button>
        {tool("Powiększ", `${mod}+`, <Plus size={14} aria-hidden="true" />, () => zoom(stepped(view.current.z, true)))}
        {tool("Dopasuj wszystkie", "⇧1", <LayoutGrid size={14} aria-hidden="true" />, () => show(Object.keys(spots)))}
        {tool("Dopasuj zaznaczoną", "⇧2", <Scan size={14} aria-hidden="true" />, () => selected && show([selected]), !selected)}
      </div>
    </div>
  );
}

interface BoardProps {
  artifact: Artifact;
  n: number;
  x: number;
  y: number;
  selected: boolean;
  inside: boolean;
  awake: string[];
  press: { readonly current: { press: (id: string) => void } };
}

/** One mockup: its name, and the page as a picture until the owner goes inside. */
const Board = memo(function Board({ artifact: { id, name, state, format }, n, x, y, selected, inside, awake, press }: BoardProps) {
  const tr = useTr();
  const key = `${id}/${n}`;
  const [ready, setReady] = useState("");
  const live = awake.includes(key);
  return (
    <div className="mk-frame" data-frame={id} data-selected={selected} data-inside={inside} style={{ left: x, top: y }}>
      <button
        type="button"
        className="mk-title"
        aria-pressed={selected}
        // The pointer is up to the canvas, which tells a click from a move.
        onClick={(e) => e.detail === 0 && press.current.press(id)}
      >
        {state && <span className={`dot ${STATE_LOOK[state][1]}`} aria-hidden="true" />}
        <span>{name}</span>
        {state && <span className="sr-only">, {tr(STATE_LOOK[state][2])}</span>}
      </button>
      <div className="mk-paper" inert={!inside}>
        {(!live || ready !== key) && <ArtifactPicture key={key} id={id} version={n} />}
        {live && <Live key={`live/${key}`} id={id} n={n} name={name} scripts={format === "html"} inside={inside} shown={ready === key} onShown={() => setReady(key)} />}
      </div>
      {!inside && <div className="mk-shield" />}
    </div>
  );
});

/** The page itself, running. One that took Desk down waits for the owner's word (ArtifactFrame.tsx). */
function Live({ id, n, name, scripts, inside, shown, onShown }: { id: string; n: number; name: string; scripts: boolean; inside: boolean; shown: boolean; onShown: () => void }) {
  const tr = useTr();
  const ref = useRef<HTMLDivElement>(null);
  const key = `${id}/${n}`;
  const [held, setHeld] = useState(() => scripts && running.tookDown(key));
  useLayoutEffect(() => {
    if (scripts && !held) return running.start(key);
  }, [scripts, held, key]);
  useEffect(() => {
    if (inside && shown) ref.current?.querySelector("iframe")?.focus();
  }, [inside, shown, held]);
  return (
    <div className="mk-live" ref={ref} data-shown={shown}>
      <Frame key={String(held)} id={id} version={n} how={held ? "still" : "live"} title={name} onShown={onShown} />
      {held && inside && (
        <div className="art-held mk-held">
          <span>{tr("Desk zamknął się, gdy ta strona była otwarta. Pokazuję ją bez skryptów.")}</span>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setHeld(false)}>
            {tr("Uruchom skrypty")}
          </button>
        </div>
      )}
    </div>
  );
}
