import { expect, it } from 'vitest';
import { CAL, CAL_POINTS, CalibrationRun, calibrate, fitLinear, gazeFeatures, predictGaze } from './gaze';

function face(headX: number, eyeX: number, eyeY: number) {
  const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  lm[234] = { x: 0.4, y: 0.5 }; lm[454] = { x: 0.6, y: 0.5 }; lm[10] = { x: 0.5, y: 0.35 }; lm[152] = { x: 0.5, y: 0.65 };
  lm[1] = { x: 0.5 + headX * 0.2, y: 0.5 };
  lm[33] = { x: 0.44, y: 0.45 }; lm[133] = { x: 0.48, y: 0.45 }; lm[159] = { x: 0.46, y: 0.44 }; lm[145] = { x: 0.46, y: 0.46 };
  lm[362] = { x: 0.52, y: 0.45 }; lm[263] = { x: 0.56, y: 0.45 }; lm[386] = { x: 0.54, y: 0.44 }; lm[374] = { x: 0.54, y: 0.46 };
  lm[468] = { x: 0.44 + 0.04 * eyeX, y: 0.44 + 0.02 * eyeY }; lm[473] = { x: 0.52 + 0.04 * eyeX, y: 0.44 + 0.02 * eyeY };
  return lm;
}

it('features need 478 landmarks and follow the iris', () => {
  expect(gazeFeatures([])).toBeNull();
  const a = gazeFeatures(face(0, 0.3, 0.5))!, b = gazeFeatures(face(0, 0.7, 0.5))!;
  expect(b[3]).toBeGreaterThan(a[3]);
});

it('fits an exact linear map', () => {
  const F = [[1, 0, 0], [1, 1, 0], [1, 0, 1], [1, 1, 1], [1, 0.5, 0.2]];
  const w = fitLinear(F, F.map((f) => 3 + 2 * f[1] - f[2]), 0)!;
  expect(w[0]).toBeCloseTo(3); expect(w[1]).toBeCloseTo(2); expect(w[2]).toBeCloseTo(-1);
});

it('calibrates from samples and predicts screen points', () => {
  const samples = [];
  for (let k = 0; k < 40; k++) {
    const ex = (k % 5) / 4, ey = Math.floor(k / 8) / 4;
    samples.push({ f: gazeFeatures(face(0, ex, ey))!, x: 100 + 1300 * ex, y: 50 + 800 * ey });
  }
  const m = calibrate(samples)!;
  expect(m.err).toBeLessThan(20);
  const p = predictGaze(m, gazeFeatures(face(0, 0.5, 0.5)))!;
  expect(p.x).toBeCloseTo(750, -1);
  expect(calibrate(samples.slice(0, 10))).toBeNull();
});

it('calibration advances by time even without a face', () => {
  const run = new CalibrationRun(0, { width: 1000, height: 800 });
  expect(run.tick(1000)).toBe('wait');
  expect(run.faceLost(1000)).toBe(true);
  expect(run.tick(CAL.MAX_MS)).toBe('next');
  let t = CAL.MAX_MS, step = '';
  for (let i = 1; i < CAL_POINTS.length; i++) { t += CAL.MAX_MS; step = run.tick(t); }
  expect(step).toBe('done');
});

it('a point with samples ends early', () => {
  const run = new CalibrationRun(0, { width: 1000, height: 800 });
  for (let t = 700; t < 1600; t += 100) run.feed([1, 0, 0, 0.5, 0.5], t);
  expect(run.tick(CAL.POINT_MS)).toBe('next');
  expect(run.samples[0]).toMatchObject({ x: 500, y: 400 });
});
