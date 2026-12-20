import { describe, expect, it } from 'vitest';
import { AI, features, HandClassifier, INPUTS, loadModel, saveModel, trainModel } from './classifier';
import { hand, square } from './fixtures';
import { dataset, rnd, sampleHand } from './trainfixtures';

describe('klasyfikator dłoni', () => {
  it('uczy się na separowalnych danych z fixture i ma >95% na próbkach kontrolnych', () => {
    const { model, accuracy } = trainModel(dataset(110));
    expect(accuracy).toBeGreaterThan(0.95);
    expect(model.predict(features(sampleHand('thumb_up', rnd(99)), square)).label).toBe('thumb_up');
  });

  it('normalizuje: przesunięcie i skala nie zmieniają cech, lustro lewej dłoni jest równe prawej', () => {
    const a = features(hand('pointing', 0, 0.05), square);
    const b = features(hand('pointing', 0, 0.1).map((p) => ({ ...p, x: p.x + 0.1 })), square);
    a.forEach((v, i) => expect(b[i]).toBeCloseTo(v, 4));
    const mirrored = hand('pointing').map((p) => ({ ...p, x: 1 - p.x }));
    const left = features(mirrored, square, undefined, 'Left');
    const right = features(hand('pointing'), square, undefined, 'Right');
    right.forEach((v, i) => expect(left[i]).toBeCloseTo(v, 4));
    expect(a).toHaveLength(INPUTS);
  });

  it('przy niskiej pewności zwraca none', () => {
    const net = new HandClassifier();
    const out = net.predict(new Float32Array(INPUTS));
    expect(out.conf).toBeLessThan(AI.MIN_CONF);
    expect(out.label).toBe('none');
  });

  it('zapis i odczyt wag z localStorage dają te same predykcje', () => {
    const { model } = trainModel(dataset(30));
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    saveModel(model, storage);
    expect(mem.has('desk2.hand-model')).toBe(true);
    const loaded = loadModel(storage)!;
    const x = features(sampleHand('v', rnd(5)), square);
    expect(Array.from(loaded.probs(x))).toEqual(Array.from(model.probs(x)));
    mem.set('desk2.hand-model', '{"v":1}');
    expect(loadModel(storage)).toBeNull();
  });
});
