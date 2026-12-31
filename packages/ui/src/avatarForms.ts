/**
 * Outlines of the faces (docs/UI.md, "Awatary"). All come from one formula with the same number of points, so the browser
 * turns any of them smoothly into any other. They stand in custom properties of the page: a face names its outline
 * instead of carrying two thousand characters of it.
 */
type Radius = (angle: number) => number;
const UP = -Math.PI / 2;
const POINTS = 60;

/** 1 in the direction `at`, falling to 0 beside it. */
const near = (a: number, at: number, width: number) => Math.exp(-((Math.atan2(Math.sin(a - at), Math.cos(a - at)) / width) ** 2));
const oval = (a: number, x: number, y: number, n = 2) => (Math.abs(Math.cos(a) / x) ** n + Math.abs(Math.sin(a) / y) ** n) ** (-1 / n);
const petals = (count: number, base: number, depth: number, turn = 0): Radius => (a) => base + depth * Math.cos(count * (a + turn));

/** The far edge of a few circles, smoothed over nine directions. */
function puffs(circles: [x: number, y: number, r: number][]): Radius {
  const edge: Radius = (a) => Math.max(...circles.map(([x, y, r]) => {
    const along = x * Math.cos(a) + y * Math.sin(a);
    const inside = along * along - (x * x + y * y - r * r);
    return inside < 0 ? 0 : along + Math.sqrt(inside);
  }));
  return (a) => [-4, -3, -2, -1, 0, 1, 2, 3, 4].reduce((sum, k) => sum + edge(a + k * 0.045), 0) / 9;
}

/** The outline as a radius, and how far down it sits. */
const FORMS = {
  star: [(a) => 0.77 + 0.2 * Math.cos(5 * (a - UP)) + 0.02 * Math.cos(10 * (a - UP)), 3],
  clover: [petals(4, 0.84, 0.13, Math.PI / 4), 0],
  drop: [(a) => 0.8 + 0.24 * near(a, UP, 0.42), 5],
  cloud: [puffs([[-0.42, 0.12, 0.5], [0.02, -0.24, 0.6], [0.46, 0.1, 0.48], [0, 0.24, 0.52]]), 0],
  pebble: [(a) => 0.88 + 0.07 * Math.cos(2 * a + 0.7) + 0.035 * Math.cos(3 * a + 1), 0],
  bloom: [petals(6, 0.88, 0.075, Math.PI / 6), 0],
  square: [(a) => oval(a, 0.86, 0.86, 4), 0],
  pill: [(a) => oval(a, 0.98, 0.74, 3.2), 0],
  sprout: [(a) => 0.78 + 0.24 * near(a, UP - 0.55, 0.27) + 0.24 * near(a, UP + 0.55, 0.27), 6],
  round: [() => 0.9, 0],
  sun: [petals(12, 0.9, 0.045), 0],
  hex: [petals(6, 0.9, 0.035), 0],
  tri: [(a) => 0.83 + 0.11 * Math.cos(3 * (a - UP)), 4],
  // Of a state, not of a face: works, waits for the owner, failed.
  cog: [petals(8, 0.89, 0.075), 0],
  bubble: [(a) => 0.86 + 0.3 * near(a, 2.3, 0.2), -2],
  slump: [(a) => (Math.sin(a) > 0 ? oval(a, 0.98, 0.56, 3) : oval(a, 0.98, 0.62, 2.1)), 16],
} satisfies Record<string, [Radius, number]>;

export type AvatarForm = keyof typeof FORMS;

/** The outline in a field of 100 × 100. */
export function outline(form: AvatarForm): string {
  const [radius, down] = FORMS[form] as [Radius, number];
  const at = Array.from({ length: POINTS }, (_, i) => {
    const a = (i / POINTS) * Math.PI * 2;
    const r = radius(a) * 48;
    return [50 + Math.cos(a) * r, 50 + down + Math.sin(a) * r];
  });
  const middle = (p: number[], q: number[]) => `${((p[0] + q[0]) / 2).toFixed(1)} ${((p[1] + q[1]) / 2).toFixed(1)}`;
  return `M${middle(at[POINTS - 1], at[0])}${at.map((p, i) => `Q${p[0].toFixed(1)} ${p[1].toFixed(1)} ${middle(p, at[(i + 1) % POINTS])}`).join("")}Z`;
}

/** Puts the outlines on the page, once, as `--form-star` and so on. */
export function installAvatarForms(root: HTMLElement): void {
  for (const form of Object.keys(FORMS) as AvatarForm[]) root.style.setProperty(`--form-${form}`, `path("${outline(form)}")`);
}
