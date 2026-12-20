import { expect, it } from 'vitest';
import { FistGate, GATE, Hold } from './gates';

const OPEN = [1.3, 1.3, 1.3, 1.3], CURL = [0.9, 0.9, 0.9, 0.9];

it('a resting curled hand never fires the fist', () => {
  const g = new FistGate();
  let fired = false;
  for (let t = 0; t < 5000; t += 33) fired ||= g.step(true, CURL, t, 33);
  expect(fired).toBe(false);
});

it('open then fist held fires once, then cools down', () => {
  const g = new FistGate();
  for (let t = 0; t < 300; t += 33) g.step(false, OPEN, t, 33);
  let at = -1;
  for (let t = 300; t < 300 + GATE.FIST_HOLD_MS + 200; t += 33) if (g.step(true, CURL, t, 33) && at < 0) at = t;
  expect(at).toBeGreaterThan(300 + GATE.FIST_HOLD_MS - 50);
  let again = false;
  for (let t = 2000; t < 2600; t += 33) again ||= g.step(true, CURL, t, 33);
  expect(again).toBe(false);
});

it('hold fires once per pose', () => {
  const h = new Hold(500);
  expect(h.step(true, 0)).toBe(false);
  expect(h.progress(250)).toBeCloseTo(0.5);
  expect(h.step(true, 500)).toBe(true);
  expect(h.step(true, 900)).toBe(false);
  h.step(false, 1000);
  expect(h.step(true, 1100)).toBe(false);
  expect(h.step(true, 1600)).toBe(true);
});
