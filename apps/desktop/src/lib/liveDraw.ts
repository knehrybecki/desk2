// A drawing of the agent in another program: what it may ask for, and the points the mouse goes through. Everything is in
// pixels of the agent's picture. Pure rules, no DOM, no Tauri; the strokes are made by src-tauri/src/screen/stroke.rs.

export interface Spot { x: number; y: number }
export interface Box extends Spot { w: number; h: number }

export interface DrawStroke {
  /** The button goes down at the first and up at the last. One point is a dot. */
  points: Spot[];
  /** Pressed before this stroke and for those after it: a brush or a colour. */
  pick?: Spot & { why: string };
}

export interface Drawing {
  /** The only part of the window where the button may be held. */
  canvas: Box;
  strokes: DrawStroke[];
}

export const MAX_STROKES = 60;
export const MAX_POINTS = 40;
/** Between two points of a curve, and around an ellipse. */
const CURVE_STEPS = 8;
const ELLIPSE_STEPS = 48;

const numbers = (v: unknown, n: number): number[] | null =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? v : null;
const inside = (p: Spot, b: Box) => p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h;
const round = (v: number) => Math.round(v * 10) / 10;

function readBox(v: unknown): Box | null {
  const [x, y, w, h] = numbers(v, 4) ?? [];
  return x === undefined || w! <= 0 || h! <= 0 ? null : { x, y: y!, w: w!, h: h! };
}

/** A smooth line through all the points (Catmull-Rom), which never leaves the canvas. */
export function curve(points: Spot[], canvas: Box): Spot[] {
  if (points.length < 3) return points;
  const held = (p: Spot) => ({
    x: round(Math.min(canvas.x + canvas.w, Math.max(canvas.x, p.x))),
    y: round(Math.min(canvas.y + canvas.h, Math.max(canvas.y, p.y))),
  });
  // A closed line has no corner where it closes.
  const closed = points[0].x === points.at(-1)!.x && points[0].y === points.at(-1)!.y;
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n - 1) % (n - 1)] : points[Math.min(n - 1, Math.max(0, i))]);
  const out = [points[0]];
  for (let i = 0; i < n - 1; i++) {
    const [a, b, c, d] = [at(i - 1), points[i], points[i + 1], at(i + 2)];
    for (let s = 1; s <= CURVE_STEPS; s++) {
      const t = s / CURVE_STEPS;
      const one = (p: number, q: number, r: number, u: number) =>
        0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - u) * t * t + (3 * q - p - 3 * r + u) * t * t * t);
      out.push(held({ x: one(a.x, b.x, c.x, d.x), y: one(a.y, b.y, c.y, d.y) }));
    }
  }
  return out;
}

function shape(kind: unknown, { x, y, w, h }: Box): Spot[] | null {
  if (kind === "rect") return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y }];
  if (kind !== "ellipse") return null;
  return Array.from({ length: ELLIPSE_STEPS + 1 }, (_, i) => {
    const turn = (i / ELLIPSE_STEPS) * 2 * Math.PI;
    return { x: round(x + (w / 2) * (1 + Math.cos(turn))), y: round(y + (h / 2) * (1 + Math.sin(turn))) };
  });
}

/** What the agent wrote -> a checked drawing, or the reason it was refused. `name`: checks a text that the person reads. */
export function readDrawing(
  raw: Record<string, unknown>, picture: { width: number; height: number }, name: (v: unknown) => string | { error: string },
): Drawing | string {
  const all = { x: 0, y: 0, w: picture.width, h: picture.height };
  const canvas = readBox(raw.canvas);
  if (!canvas) return "canvas must be [x, y, width, height]";
  if (!inside(canvas, all) || !inside({ x: canvas.x + canvas.w, y: canvas.y + canvas.h }, all)) return "the canvas is outside the screenshot";
  if (!Array.isArray(raw.strokes) || !raw.strokes.length) return "strokes must be a list";
  if (raw.strokes.length > MAX_STROKES) return `only ${MAX_STROKES} strokes in one drawing`;
  const strokes: DrawStroke[] = [];
  for (const [i, value] of raw.strokes.entries()) {
    const no = (why: string) => `stroke ${i + 1}: ${why}`;
    if (!value || typeof value !== "object" || Array.isArray(value)) return no("is not an object");
    const r = value as Record<string, unknown>;
    let points: Spot[];
    if (r.shape !== undefined) {
      const box = readBox(r.box);
      if (!box) return no("box must be [x, y, width, height]");
      const made = shape(r.shape, box);
      if (!made) return no("shape must be rect or ellipse");
      points = made;
    } else {
      if (!Array.isArray(r.points) || !r.points.length) return no("points must be a list");
      if (r.points.length > MAX_POINTS) return no(`only ${MAX_POINTS} points`);
      points = [];
      for (const p of r.points) {
        const at = numbers(p, 2);
        if (!at) return no("a point must be [x, y]");
        points.push({ x: at[0], y: at[1] });
      }
    }
    if (!points.every((p) => inside(p, canvas))) return no("leaves the canvas");
    if (r.curve === true) points = curve(points, canvas);
    if (r.pick === undefined) {
      strokes.push({ points });
      continue;
    }
    const pick = (r.pick ?? {}) as Record<string, unknown>;
    const at = numbers([pick.x, pick.y], 2);
    if (!at) return no("pick needs x and y");
    const spot = { x: Math.round(at[0]), y: Math.round(at[1]) };
    if (!inside(spot, { ...all, w: all.w - 1, h: all.h - 1 })) return no("pick is outside the screenshot");
    const why = name(pick.why);
    if (typeof why !== "string") return no(why.error);
    strokes.push({ points, pick: { ...spot, why } });
  }
  return { canvas, strokes };
}

/** The pick that holds for this stroke: its own, or the last one before it. */
export const pickFor = ({ strokes }: Drawing, n: number) => strokes.slice(0, n + 1).findLast((s) => s.pick)?.pick;

/** Each brush and colour once. */
export function picksOf({ strokes }: Drawing): NonNullable<DrawStroke["pick"]>[] {
  const seen = new Map<string, NonNullable<DrawStroke["pick"]>>();
  for (const { pick } of strokes) if (pick && !seen.has(`${pick.x},${pick.y}`)) seen.set(`${pick.x},${pick.y}`, pick);
  return [...seen.values()];
}

/** Where the button goes down when a stroke goes on from this share of it, and where it goes up: what lies there gets a click. */
export function pressedAt(points: Spot[], from: number): [Spot, Spot] {
  const last = points.at(-1)!;
  const far = points.map((p, i) => (i ? Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) : 0));
  let left = from * far.reduce((sum, one) => sum + one, 0);
  for (let i = 1; i < points.length; i++) {
    if (left <= far[i]) {
      const [a, b, t] = [points[i - 1], points[i], far[i] ? left / far[i] : 0];
      return [{ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, last];
    }
    left -= far[i];
  }
  return [last, last];
}

export const middleOfBox = (b: Box): Spot => ({ x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) });

/** "1 kreska", "3 kreski", "15 kresek". */
export const strokesText = (n: number): string =>
  `${n} ${n === 1 ? "kreska" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "kreski" : "kresek"}`;
