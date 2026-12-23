import type { Size } from "./pageSize";

/** Where a frame lies on the canvas, in its own pixels. */
export interface Spot {
  x: number;
  y: number;
}
/** What part of the canvas is seen: a point of it is on the screen at `point * z + (x, y)`. */
export interface View extends Spot {
  z: number;
}

/** The computer screen a mockup is laid out on (pageSize.ts). */
export const FRAME: Size = { width: 1600, height: 1000 };
const COLUMNS = 4;
const GAP = 80;
/** The name stands above the frame and keeps its size, so it needs more room when seen from afar. */
const ROW = 320;
const LEAST = 0.05;
const MOST = 4;
const STEPS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];

const near = (a: Spot, b: Spot) => Math.abs(a.x - b.x) < FRAME.width + GAP && Math.abs(a.y - b.y) < FRAME.height + GAP;

/** Every frame has its place: the remembered one, or the first free one in rows of four. */
export function arrange(ids: string[], saved: Record<string, Spot>): Record<string, Spot> {
  const spots: Record<string, Spot> = {};
  for (const id of ids) if (saved[id]) spots[id] = saved[id];
  for (const id of ids) {
    if (spots[id]) continue;
    const taken = Object.values(spots);
    let at: Spot;
    let i = 0;
    do {
      at = { x: (i % COLUMNS) * (FRAME.width + GAP), y: Math.floor(i / COLUMNS) * (FRAME.height + ROW) };
      i += 1;
    } while (taken.some((spot) => near(at, spot)));
    spots[id] = at;
  }
  return spots;
}

export const limit = (z: number) => Math.min(MOST, Math.max(LEAST, z));

/** Another zoom with the same point of the canvas under `at` (a point of the screen). */
export function zoomAt(view: View, at: Spot, z: number): View {
  const next = limit(z);
  const k = next / view.z;
  return { x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k, z: next };
}

/** The next round zoom, up or down. */
export const stepped = (z: number, up: boolean) => (up ? STEPS.find((s) => s > z * 1.001) : [...STEPS].reverse().find((s) => s < z * 0.999)) ?? limit(z);

/** All of `spots` in the middle of the room, never bigger than in reality. */
export function fit(spots: Spot[], room: Size): View {
  if (!spots.length || room.width <= 0 || room.height <= 0) return { x: 0, y: 0, z: 0.5 };
  const left = Math.min(...spots.map((s) => s.x));
  const top = Math.min(...spots.map((s) => s.y));
  const width = Math.max(...spots.map((s) => s.x)) + FRAME.width - left;
  const height = Math.max(...spots.map((s) => s.y)) + FRAME.height - top;
  // Above for the name, below for the buttons of the zoom.
  const [side, above, below] = [24, 40, 60];
  const z = limit(Math.min(1, (room.width - 2 * side) / width, (room.height - above - below) / height));
  return { x: (room.width - width * z) / 2 - left * z, y: above + (room.height - above - below - height * z) / 2 - top * z, z };
}

/** The whole frame is seen and big enough to tell what it is. */
export function inSight(spot: Spot, view: View, room: Size): boolean {
  const [x, y] = [spot.x * view.z + view.x, spot.y * view.z + view.y];
  return view.z >= 0.15 && x >= 0 && y >= 0 && x + FRAME.width * view.z <= room.width && y + FRAME.height * view.z <= room.height;
}

// ── What Desk remembers of a canvas, for each project ──

interface Saved {
  spots: Record<string, Spot>;
  view: View | null;
}
const where = (project: string) => `desk2.canvas:${project}`;
const isSpot = (v: unknown): v is Spot => !!v && [(v as Spot).x, (v as Spot).y].every(Number.isFinite);

export function readCanvas(project: string): Saved {
  try {
    const { spots, view } = (JSON.parse(localStorage.getItem(where(project)) ?? "{}") ?? {}) as Partial<Saved>;
    return {
      spots: Object.fromEntries(Object.entries(spots ?? {}).filter(([, spot]) => isSpot(spot))),
      view: isSpot(view) && view.z > 0 ? { x: view.x, y: view.y, z: limit(view.z) } : null,
    };
  } catch {
    return { spots: {}, view: null };
  }
}

export function saveCanvas(project: string, saved: Saved): void {
  try {
    localStorage.setItem(where(project), JSON.stringify(saved));
  } catch {
    /* The layout lasts until the screen is left. */
  }
}
