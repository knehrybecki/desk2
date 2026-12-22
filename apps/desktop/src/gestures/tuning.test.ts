import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI, setActiveModel } from './classifier';
import { rnd, sampleHand } from './trainfixtures';
import { square } from './fixtures';
import { STEPS, Tuning, TUNING } from './tuning';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); setActiveModel(null); });

describe('naucz dłoń', () => {
  it('przechodzi pozy według czasu, pomija fazę przygotowania i klatki bez dłoni', () => {
    const t = new Tuning(() => undefined);
    const lm = sampleHand('open', rnd(1));
    expect(t.active).toBe(false);
    t.start(1000);
    expect(t.active).toBe(true);
    expect(t.step?.label).toBe('open');
    t.feed(lm, square, undefined, 1000 + TUNING.READY_MS - 1);
    expect(t.recording).toBe(false);
    t.feed(lm, square, undefined, 1000 + TUNING.READY_MS);
    t.feed(null, square, undefined, 1000 + TUNING.READY_MS + 30);
    t.feed([], square, undefined, 1000 + TUNING.READY_MS + 60);
    expect(t['counts'][0]).toBe(1);
    t.render(1000 + TUNING.POSE_MS);
    expect(t.step?.label).toBe(STEPS[1].label);
    t.feed(lm, square, undefined, 1000 + TUNING.POSE_MS + 100);
    expect(t['counts'][1]).toBe(0);
    t.cancel();
    expect(t.active).toBe(false);
  });

  it('na końcu uczy, zapisuje i zgłasza skuteczność', () => {
    const done: string[] = [];
    const t = new Tuning((m) => done.push(m));
    const r = rnd(4);
    t.start(0);
    for (let i = 0; i < STEPS.length; i++) {
      for (let k = 0; k < 90; k++) t.feed(sampleHand(STEPS[i].label, r), square, undefined, i * TUNING.POSE_MS + TUNING.READY_MS + k * 30);
    }
    t.render(STEPS.length * TUNING.POSE_MS);
    vi.advanceTimersByTime(TUNING.TRAIN_DELAY_MS + 1);
    expect(t.active).toBe(false);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatch(/nauczona.*kontrolnych: \d+%/);
  }, 30_000); // trains a model: slow when the whole suite runs in parallel

  it('odmawia zapisu przy skuteczności poniżej 85% i przy braku próbek', () => {
    const done: string[] = [];
    const t = new Tuning((m) => done.push(m));
    const r = rnd(8);
    t.start(0);
    // Same pose in every step: classes are indistinguishable.
    for (let i = 0; i < STEPS.length; i++) {
      for (let k = 0; k < 90; k++) t.feed(sampleHand('open', r), square, undefined, i * TUNING.POSE_MS + TUNING.READY_MS + k * 30);
    }
    t.render(STEPS.length * TUNING.POSE_MS);
    vi.advanceTimersByTime(TUNING.TRAIN_DELAY_MS + 1);
    expect(done[0]).toMatch(/Nie zapisano modelu.*skuteczność/);

    const empty = new Tuning((m) => done.push(m));
    empty.start(0);
    empty.render(STEPS.length * TUNING.POSE_MS);
    vi.advanceTimersByTime(TUNING.TRAIN_DELAY_MS + 1);
    expect(done[1]).toMatch(/Za mało próbek/);
    expect(AI.MIN_ACCURACY).toBe(0.85);
  }, 30_000); // trains a model too
});
