// What Desk draws over the other applications: the agent's labels, and the place of a click it asks about. The core
// keeps this page in a clear panel over the part of the desktop from the agent's picture, and clicks go through it
// (src-tauri/src/freefall/overlay.rs). It may call one command, so nothing here may import lib/api.ts.
import { type CSSProperties, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { BarMarks } from "@/lib/bar";
import { useCore } from "@/lib/useCore";

interface Place { x: number; y: number }
interface Box extends Place { width: number; height: number }
/** As Desk's window gave it, with the button that macOS has found at the place of the click. */
export type Drawn = Omit<BarMarks, "target"> & { target: (Place & { around: Box | null; ring?: Box | null }) | null };

/** Room for a label beside its pointer: the widest one, and as tall as its text needs (styles/marks.css). */
const WIDE = 277;
const tall = (text: string) => 37 + 18 * Math.ceil(text.length / 28);
/** The circle around a place where nothing is known to be. */
const CIRCLE = 44;

export function MarksPage() {
  const marks = useCore<Drawn | null>("freefall://marks", () => invoke("freefall_marks"), null);
  const [before, setBefore] = useState(marks);
  /** What was drawn last stays while it fades away. Each new drawing after that is a new `turn`, with its own motion. */
  const [last, setLast] = useState<{ marks: Drawn; turn: number } | null>(null);
  if (marks !== before) {
    setBefore(marks);
    if (marks) setLast({ marks, turn: (last?.turn ?? 0) + (before ? 0 : 1) });
  }
  return (
    <div className="mk" data-gone={!marks} key={last?.turn}>
      {last?.marks.labels.map(({ x, y, text, kind }, i) =>
        kind === "number" || kind === "chosen" ? (
          <span key={i} className="mk-number" data-chosen={kind === "chosen"} style={{ left: x, top: y }}>{text}</span>
        ) : kind === "pointer" ? (
          <Pointer key={i} x={x} y={y} />
        ) : kind ? (
          <Part key={i} x={x} y={y} text={kind === "part" ? text : ""} area={last.marks.area} />
        ) : (
          <Label key={i} x={x} y={y} text={text} area={last.marks.area} />
        ))}
      {last?.marks.target && <Target {...last.marks.target} />}
    </div>
  );
}

/** One of the six parts of a window with very many controls; `x`, `y`: its middle. */
function Part({ x, y, text, area }: Place & { text: string; area: Box }) {
  const [width, height] = [area.width / 3, area.height / 2];
  return (
    <div className="mk-part" style={{ left: x - width / 2 + 3, top: y - height / 2 + 3, width: width - 6, height: height - 6 }}>
      {text && <span>{text}</span>}
    </div>
  );
}

/** Beside its place, on the side with room for it. */
function Label({ x, y, text, area }: Place & { text: string; area: Box }) {
  const left = x + WIDE > area.width;
  const up = y + tall(text) > area.height;
  return (
    <div data-left={left} data-up={up}>
      <Pointer x={x} y={y} />
      <p className="mk-label" style={{ [left ? "right" : "left"]: left ? area.width - x : x, [up ? "bottom" : "top"]: up ? area.height - y : y }}>{text}</p>
    </div>
  );
}

function Target({ x, y, around, ring }: NonNullable<Drawn["target"]>) {
  // A canvas: nothing is pressed in its middle, and its edge is inside the program.
  if (ring) return <span className="mk-ring" data-canvas="true" style={{ left: ring.x, top: ring.y, width: ring.width, height: ring.height }} />;
  const box = around ?? { x: x - CIRCLE / 2, y: y - CIRCLE / 2, width: CIRCLE, height: CIRCLE };
  return (
    <div className="mk-target">
      <span className="mk-ring" data-round={!around} style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />
      <Pointer x={x} y={y} />
    </div>
  );
}

const Pointer = ({ x, y }: Place) => (
  <span className="mk-pointer" style={{ left: x, top: y, "--x": `${x}px`, "--y": `${y}px` } as CSSProperties}>
    <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><path d="M6.2 4.4 24.6 12.700c1 .5.9 1.900-.1 2.200l-7.300 2.200-3.400 7c-.5 1-1.900.9-2.200-.2L4.400 6c-.3-1.100.8-2.100 1.800-1.600z" fill="#FFFFFF" stroke="#0A0A0B" strokeWidth="1.7" strokeLinejoin="round" /></svg>
  </span>
);
