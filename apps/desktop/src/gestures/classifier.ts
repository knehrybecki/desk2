import type { Point, Size } from './shared';

export const AI = {
  CLASSES: ['pointing', 'trigger', 'pinch', 'rest', 'open', 'fist', 'v', 'thumb_up', 'thumb_down'] as const,
  GESTURES: ['Open_Palm', 'Closed_Fist', 'Pointing_Up', 'Thumb_Up', 'Thumb_Down', 'Victory', 'ILoveYou', 'None'] as const,
  HIDDEN: 32,
  MIN_CONF: 0.7,
  GESTURE_CONF: 0.6,
  EPOCHS: 150,
  BATCH: 32,
  LR: 0.01,
  L2: 1e-4,
  HOLDOUT: 0.2,
  TRAIN_MS: 2500,
  MIN_ACCURACY: 0.85,
  MIN_PER_CLASS: 20,
  JITTER: 0.01,
  STORAGE_KEY: 'desk2.hand-model',
  VERSION: 1,
};

export type HandLabel = typeof AI.CLASSES[number];
export type Scores = Record<string, number>;
export type Prediction = { label: HandLabel | 'none'; conf: number };
export type Sample = { x: Float32Array; y: number };
export const INPUTS = 21 * 3 + AI.GESTURES.length;

/** 21x3 landmarks (wrist at origin, scaled by wrist to middle-MCP, left hand mirrored) + gesture scores. */
export function features(lm: readonly (Point & { z?: number })[], video: Size, scores?: Scores, side?: string): Float32Array {
  const out = new Float32Array(INPUTS);
  const px = (i: number) => lm[i].x * video.width;
  const py = (i: number) => lm[i].y * video.height;
  const size = Math.hypot(px(9) - px(0), py(9) - py(0)) || 1;
  const flip = side === 'Left' ? -1 : 1;
  for (let i = 0; i < 21; i++) {
    out[i * 3] = flip * (px(i) - px(0)) / size;
    out[i * 3 + 1] = (py(i) - py(0)) / size;
    out[i * 3 + 2] = ((lm[i].z ?? 0) - (lm[0].z ?? 0)) * video.width / size;
  }
  AI.GESTURES.forEach((name, i) => { out[63 + i] = scores?.[name] ?? 0; });
  return out;
}

export type ModelJSON = { v: number; d: number; h: number; classes: string[]; w1: number[]; b1: number[]; w2: number[]; b2: number[] };

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class HandClassifier {
  readonly c = AI.CLASSES.length;
  w1: Float32Array; b1: Float32Array; w2: Float32Array; b2: Float32Array;

  constructor(readonly d = INPUTS, readonly h = AI.HIDDEN, seed = 1) {
    const rand = rng(seed);
    const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
    this.w1 = Float32Array.from({ length: h * d }, () => gauss() * Math.sqrt(2 / d));
    this.b1 = new Float32Array(h);
    this.w2 = Float32Array.from({ length: this.c * h }, () => gauss() * Math.sqrt(1 / h));
    this.b2 = new Float32Array(this.c);
  }

  private forward(x: Float32Array, hid: Float32Array, p: Float32Array) {
    const { d, h, c } = this;
    for (let j = 0; j < h; j++) {
      let s = this.b1[j];
      const o = j * d;
      for (let i = 0; i < d; i++) s += this.w1[o + i] * x[i];
      hid[j] = s > 0 ? s : 0;
    }
    let max = -Infinity;
    for (let k = 0; k < c; k++) {
      let s = this.b2[k];
      const o = k * h;
      for (let j = 0; j < h; j++) s += this.w2[o + j] * hid[j];
      p[k] = s;
      if (s > max) max = s;
    }
    let sum = 0;
    for (let k = 0; k < c; k++) sum += p[k] = Math.exp(p[k] - max);
    for (let k = 0; k < c; k++) p[k] /= sum;
  }

  probs(x: Float32Array): Float32Array {
    const p = new Float32Array(this.c);
    this.forward(x, new Float32Array(this.h), p);
    return p;
  }

  predict(x: Float32Array): Prediction {
    const p = this.probs(x);
    let best = 0;
    for (let k = 1; k < this.c; k++) if (p[k] > p[best]) best = k;
    return { label: p[best] >= AI.MIN_CONF ? AI.CLASSES[best] : 'none', conf: p[best] };
  }

  accuracy(samples: readonly Sample[]): number {
    if (!samples.length) return 0;
    const p = new Float32Array(this.c), hid = new Float32Array(this.h);
    let ok = 0;
    for (const s of samples) {
      this.forward(s.x, hid, p);
      let best = 0;
      for (let k = 1; k < this.c; k++) if (p[k] > p[best]) best = k;
      if (best === s.y) ok++;
    }
    return ok / samples.length;
  }

  /** Adam, mini-batches. Stops at EPOCHS or TRAIN_MS, whichever comes first. */
  fit(samples: readonly Sample[], seed = 7, clock: () => number = () => performance.now()) {
    const { d, h, c } = this;
    const rand = rng(seed);
    const params = [this.w1, this.b1, this.w2, this.b2];
    const grads = params.map((a) => new Float32Array(a.length));
    const m = params.map((a) => new Float32Array(a.length));
    const v = params.map((a) => new Float32Array(a.length));
    const hid = new Float32Array(h), p = new Float32Array(c), dh = new Float32Array(h);
    const order = samples.map((_, i) => i);
    const start = clock();
    let t = 0;
    for (let epoch = 0; epoch < AI.EPOCHS && clock() - start < AI.TRAIN_MS; epoch++) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      for (let b = 0; b < order.length; b += AI.BATCH) {
        const batch = order.slice(b, b + AI.BATCH);
        grads.forEach((g) => g.fill(0));
        for (const idx of batch) {
          const s = samples[idx];
          this.forward(s.x, hid, p);
          p[s.y] -= 1;
          dh.fill(0);
          for (let k = 0; k < c; k++) {
            grads[3][k] += p[k];
            const o = k * h;
            for (let j = 0; j < h; j++) {
              grads[2][o + j] += p[k] * hid[j];
              dh[j] += p[k] * this.w2[o + j];
            }
          }
          for (let j = 0; j < h; j++) {
            if (hid[j] <= 0) continue;
            grads[1][j] += dh[j];
            const o = j * d;
            for (let i = 0; i < d; i++) grads[0][o + i] += dh[j] * s.x[i];
          }
        }
        t++;
        const inv = 1 / batch.length;
        const c1 = 1 - 0.9 ** t, c2 = 1 - 0.999 ** t;
        params.forEach((param, n) => {
          const decay = n % 2 === 0 ? AI.L2 : 0;
          for (let i = 0; i < param.length; i++) {
            const g = grads[n][i] * inv + decay * param[i];
            m[n][i] = 0.9 * m[n][i] + 0.1 * g;
            v[n][i] = 0.999 * v[n][i] + 0.001 * g * g;
            param[i] -= AI.LR * (m[n][i] / c1) / (Math.sqrt(v[n][i] / c2) + 1e-8);
          }
        });
      }
    }
  }

  toJSON(): ModelJSON {
    return {
      v: AI.VERSION, d: this.d, h: this.h, classes: [...AI.CLASSES],
      w1: Array.from(this.w1), b1: Array.from(this.b1), w2: Array.from(this.w2), b2: Array.from(this.b2),
    };
  }

  static fromJSON(json: unknown): HandClassifier | null {
    const j = json as Partial<ModelJSON> | null;
    if (!j || j.v !== AI.VERSION || j.d !== INPUTS || j.h !== AI.HIDDEN) return null;
    if (j.classes?.join() !== AI.CLASSES.join()) return null;
    const net = new HandClassifier(j.d, j.h);
    const fill = (target: Float32Array, src: unknown) => {
      if (!Array.isArray(src) || src.length !== target.length || src.some((n) => !Number.isFinite(n))) return false;
      target.set(src as number[]);
      return true;
    };
    return fill(net.w1, j.w1) && fill(net.b1, j.b1) && fill(net.w2, j.w2) && fill(net.b2, j.b2) ? net : null;
  }
}

/** Shuffled split, trains on the train part, returns held-out accuracy. */
export function trainModel(samples: readonly Sample[], seed = 7, clock?: () => number) {
  const rand = rng(seed);
  const shuffled = [...samples];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const cut = Math.round(shuffled.length * (1 - AI.HOLDOUT));
  const train = shuffled.slice(0, cut), test = shuffled.slice(cut);
  const model = new HandClassifier(INPUTS, AI.HIDDEN, seed);
  model.fit(train, seed, clock);
  return { model, accuracy: model.accuracy(test), train: train.length, test: test.length };
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const store = (): Store | null => typeof localStorage === 'undefined' ? null : localStorage;

export function saveModel(model: HandClassifier, storage: Store | null = store()) {
  storage?.setItem(AI.STORAGE_KEY, JSON.stringify(model.toJSON()));
}

export function loadModel(storage: Store | null = store()): HandClassifier | null {
  try {
    const raw = storage?.getItem(AI.STORAGE_KEY);
    return raw ? HandClassifier.fromJSON(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

let active: HandClassifier | null | undefined;
/** The personal model used by classifyPose; loaded lazily from localStorage. */
export function activeModel(): HandClassifier | null {
  if (active === undefined) active = loadModel();
  return active;
}
export function setActiveModel(model: HandClassifier | null) { active = model; }
