// Wzrok z kamerki (port proto/public/gaze.js): cechy z punktów twarzy FaceLandmarker (478, z tęczówkami),
// kalibracja 5 punktów, najmniejsze kwadraty z regularyzacją, filtr One-Euro. Postęp kalibracji idzie według czasu,
// więc zgubiona twarz (patrzenie w róg ekranu) jej nie zawiesza.
import { OneEuro } from './hands';
import type { Point, Size } from './shared';

type Lm = { x: number; y: number };
export type GazeModel = { wx: number[]; wy: number[]; err: number };
export type Sample = { f: number[]; x: number; y: number };

const NOSE = 1, R_IRIS = 468, L_IRIS = 473;
const R_IN = 133, R_OUT = 33, R_UP = 159, R_DN = 145;
const L_IN = 362, L_OUT = 263, L_UP = 386, L_DN = 374;
const FACE_L = 234, FACE_R = 454, FACE_T = 10, FACE_B = 152;
const ratio = (v: number, a: number, b: number) => b - a === 0 ? 0.5 : (v - a) / (b - a);

export function gazeFeatures(lm: readonly Lm[] | null | undefined): number[] | null {
  if (!lm || lm.length < 478) return null;
  const fw = lm[FACE_R].x - lm[FACE_L].x, fh = lm[FACE_B].y - lm[FACE_T].y;
  if (Math.abs(fw) < 1e-4 || Math.abs(fh) < 1e-4) return null;
  const cx = (lm[FACE_L].x + lm[FACE_R].x) / 2, cy = (lm[FACE_T].y + lm[FACE_B].y) / 2;
  const eyeX = (ratio(lm[R_IRIS].x, lm[R_OUT].x, lm[R_IN].x) + ratio(lm[L_IRIS].x, lm[L_IN].x, lm[L_OUT].x)) / 2;
  const eyeY = (ratio(lm[R_IRIS].y, lm[R_UP].y, lm[R_DN].y) + ratio(lm[L_IRIS].y, lm[L_UP].y, lm[L_DN].y)) / 2;
  return [1, (lm[NOSE].x - cx) / fw, (lm[NOSE].y - cy) / fh, eyeX, eyeY];
}

export function fitLinear(F: readonly number[][], t: readonly number[], lambda = 1e-3): number[] | null {
  const n = F[0].length, M = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  for (let r = 0; r < F.length; r++) for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) M[i][j] += F[r][i] * F[r][j];
    M[i][n] += F[r][i] * t[r];
  }
  for (let i = 1; i < n; i++) M[i][i] += lambda;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) if (r !== c) {
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export const dot = (w: readonly number[], f: readonly number[]) => w.reduce((s, wi, i) => s + wi * f[i], 0);
export const predictGaze = (m: GazeModel | null, f: number[] | null): Point | null =>
  m && f ? { x: dot(m.wx, f), y: dot(m.wy, f) } : null;

export function calibrate(samples: readonly Sample[]): GazeModel | null {
  if (samples.length < 15) return null;
  const F = samples.map((s) => s.f);
  const wx = fitLinear(F, samples.map((s) => s.x)), wy = fitLinear(F, samples.map((s) => s.y));
  if (!wx || !wy) return null;
  const err = Math.sqrt(samples.reduce((a, s) => a + (dot(wx, s.f) - s.x) ** 2 + (dot(wy, s.f) - s.y) ** 2, 0) / samples.length);
  return { wx, wy, err };
}

export const CAL_POINTS: readonly (readonly [number, number])[] = [[0.5, 0.5], [0.1, 0.12], [0.9, 0.12], [0.9, 0.88], [0.1, 0.88]];
export const CAL = { SETTLE_MS: 650, POINT_MS: 1700, MIN_SAMPLES: 4, MAX_MS: 4700, FACE_LOST_MS: 500, KEY: 'desk2.gaze' };

/** Maszyna stanów kalibracji bez DOM: feed() zbiera próbki, tick() przesuwa punkty według czasu. */
export class CalibrationRun {
  i = 0;
  samples: Sample[] = [];
  private t0: number;
  private nPoint = 0;
  lastFace = -Infinity;
  constructor(now: number, private screen: Size) { this.t0 = now; }
  get target(): Point { const [px, py] = CAL_POINTS[this.i]; return { x: px * this.screen.width, y: py * this.screen.height }; }
  feed(f: number[], now: number) {
    this.lastFace = now;
    if (now - this.t0 > CAL.SETTLE_MS) { this.samples.push({ f, ...this.target }); this.nPoint++; }
  }
  /** 'next' przy zmianie punktu, 'done' po ostatnim. */
  tick(now: number): 'wait' | 'next' | 'done' {
    const dt = now - this.t0;
    if ((dt >= CAL.POINT_MS && this.nPoint >= CAL.MIN_SAMPLES) || dt >= CAL.MAX_MS) {
      this.i++; this.t0 = now; this.nPoint = 0;
      return this.i >= CAL_POINTS.length ? 'done' : 'next';
    }
    return 'wait';
  }
  faceLost(now: number) { return now - this.lastFace > CAL.FACE_LOST_MS; }
}

export class Gaze {
  model: GazeModel | null = null;
  pos: Point | null = null;
  present = false;
  seen = -Infinity;
  private fx = new OneEuro(0.6, 0.004);
  private fy = new OneEuro(0.6, 0.004);
  private run?: CalibrationRun;
  private el?: HTMLElement;
  private dot?: HTMLElement;

  constructor(private done: (ok: boolean, err?: number) => void) {
    try {
      const raw = localStorage.getItem(CAL.KEY);
      const m = raw ? JSON.parse(raw) as GazeModel : null;
      if (m && Array.isArray(m.wx) && m.wx.length === 5 && Array.isArray(m.wy) && m.wy.length === 5) this.model = m;
    } catch { this.model = null; }
  }

  get calibrating() { return !!this.run; }

  /** Punkt wzroku na ekranie albo null (brak modelu, brak twarzy, kalibracja). */
  point(now: number): Point | null {
    return this.model && this.present && !this.run && now - this.seen < 300 ? this.pos : null;
  }

  update(lm: readonly Lm[] | null | undefined, now: number, screen: Size) {
    const f = gazeFeatures(lm);
    this.present = !!f;
    if (!f) return;
    this.seen = now;
    if (this.run) { this.run.feed(f, now); return; }
    const p = predictGaze(this.model, f);
    if (!p) return;
    this.pos = {
      x: Math.min(screen.width - 1, Math.max(0, this.fx.filter(p.x, now))),
      y: Math.min(screen.height - 1, Math.max(0, this.fy.filter(p.y, now))),
    };
  }

  start(now: number, screen: Size) {
    if (this.run) return;
    this.run = new CalibrationRun(now, screen);
    this.el = document.createElement('div');
    this.el.id = 'cal';
    this.el.innerHTML = '<div class="cal-dot"></div><div class="cal-txt"></div>';
    document.body.append(this.el);
    this.dot = this.el.querySelector<HTMLElement>('.cal-dot') ?? undefined;
    this.show();
  }

  cancel() { this.run = undefined; this.el?.remove(); }

  private show() {
    if (!this.run || !this.dot) return;
    const { x, y } = this.run.target;
    this.dot.style.left = x + 'px';
    this.dot.style.top = y + 'px';
    this.dot.classList.remove('go');
    void this.dot.offsetWidth;
    this.dot.classList.add('go');
  }

  /** Wywoływać co klatkę. Zwraca 'next' przy nowym punkcie (dźwięk). */
  tick(now: number) {
    const run = this.run;
    if (!run || !this.el) return;
    const txt = this.el.querySelector('.cal-txt');
    if (txt) txt.textContent = run.faceLost(now) ? 'Nie widzę twarzy: spójrz w stronę kamerki' : `Patrz na świecący punkt (${run.i + 1}/${CAL_POINTS.length})`;
    const step = run.tick(now);
    if (step === 'next') { this.show(); return 'next'; }
    if (step !== 'done') return;
    this.cancel();
    const m = calibrate(run.samples);
    if (m) {
      this.model = m;
      this.fx.reset(); this.fy.reset();
      localStorage.setItem(CAL.KEY, JSON.stringify(m));
    }
    this.done(!!m, m ? Math.round(m.err) : undefined);
    return 'done';
  }
}
