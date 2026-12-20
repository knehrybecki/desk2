import { describe, expect, it } from 'vitest';
import { CFG } from './config';
import { faceBounds, LipMotion, mouthOpenness } from './face';

describe('sygnał ust', () => {
  it('wylicza otwarcie z jawOpen, mouthClose i kształtu ust', () => {
    expect(mouthOpenness([{ categoryName: 'jawOpen', score: 0.8 }, { categoryName: 'mouthClose', score: 0.75 }])).toBeCloseTo(0.2);
    expect(mouthOpenness([{ categoryName: 'mouthFunnel', score: 0.5 }])).toBeCloseTo(0.075);
    expect(mouthOpenness([{ categoryName: 'jawOpen', score: 1 }, { categoryName: 'mouthFunnel', score: 1 }])).toBe(1);
    expect(mouthOpenness([])).toBe(0);
  });

  it('odróżnia ruch od stałego otwarcia ust oraz drobnego szumu', () => {
    const detector = new LipMotion();
    detector.update(0, 0.4);
    detector.update(33, 0.41);
    expect(detector.update(66, 0.4)).toMatchObject({ faceVisible: true, moving: false });
    expect(detector.update(100, 0.04)).toEqual({ faceVisible: true, moving: true, openness: 0.04 });
    for (let i = 1; i < 4; i++) detector.update(100 + CFG.LIPS_WINDOW_MS + i * 30, 0.2);
    expect(detector.update(600, 0.2)).toMatchObject({ moving: false });
  });

  it('czyści okno ruchu po utracie twarzy', () => {
    const detector = new LipMotion();
    detector.update(0, 0.1);
    detector.update(30, 0.9);
    expect(detector.update(60, 0.1).moving).toBe(true);
    expect(detector.update(90, null)).toEqual({ faceVisible: false, moving: false, openness: 0 });
    expect(detector.update(120, 0.9).moving).toBe(false);
  });

  it('podaje ramkę twarzy w odbitych współrzędnych ekranu', () => {
    const size = { width: 1000, height: 1000 };
    const box = faceBounds([{ x: 0.125, y: 0.25 }, { x: 0.25, y: 0.5 }], size, size);
    expect(box).toEqual({ x: 750, y: 250, w: 125, h: 250 });
  });
});
