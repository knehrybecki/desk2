import { describe, expect, it } from 'vitest';
import type { HandClassifier } from './classifier';
import { CFG } from './config';
import { hand } from './fixtures';
import { assignHandSlots, classifyPose, mapPoint, OneEuro, released } from './hands';

type Landmark = [number, number];
const OPEN: Landmark[] = [
  [0.50, 0.80], [0.42, 0.72], [0.35, 0.66], [0.29, 0.60], [0.20, 0.55],
  [0.39, 0.58], [0.38, 0.43], [0.38, 0.33], [0.37, 0.22],
  [0.50, 0.55], [0.50, 0.37], [0.50, 0.27], [0.50, 0.15],
  [0.60, 0.57], [0.61, 0.43], [0.63, 0.34], [0.64, 0.24],
  [0.69, 0.63], [0.72, 0.50], [0.74, 0.46], [0.77, 0.38],
];

const FIST: Landmark[] = [
  [0.50, 0.80], [0.40, 0.73], [0.38, 0.65], [0.38, 0.58], [0.44, 0.54],
  [0.39, 0.58], [0.39, 0.46], [0.43, 0.49], [0.52, 0.60],
  [0.50, 0.55], [0.50, 0.43], [0.52, 0.48], [0.54, 0.59],
  [0.60, 0.57], [0.61, 0.47], [0.61, 0.51], [0.61, 0.62],
  [0.69, 0.63], [0.72, 0.54], [0.69, 0.59], [0.67, 0.65],
];
const points = (values: Landmark[]) => values.map(([x, y]) => ({ x, y }));
const frame = { width: 1000, height: 1000 };
function pinchPose(thumbDistance: number) {
  const pose = points(OPEN);
  pose[4] = { x: pose[8].x + thumbDistance * 0.25, y: pose[8].y };
  return pose;
}

describe('pozy dłoni', () => {
  it('rozpoznaje otwartą dłoń i pięść z ustalonych landmarków', () => {
    expect(classifyPose(points(OPEN), frame, released, 100)).toMatchObject({ open: true, pinch: false, fist: false, g: 'otwarta dłoń' });
    expect(classifyPose(points(FIST), frame, released, 100)).toMatchObject({ open: false, pinch: false, fist: true, g: 'pięść' });
  });

  it('stosuje histerezę i wymaga nieprzerwanego rozwarcia przez RELEASE_MS', () => {
    const middle = (CFG.PINCH_ON + CFG.PINCH_OFF) / 2;
    expect(classifyPose(pinchPose(middle), frame, released, 0).pinch).toBe(false);
    const pinched = classifyPose(pinchPose(0.20), frame, released, 10);
    expect(pinched).toMatchObject({ pinch: true, rawPinch: true, offAt: null, g: 'uszczypnięcie' });
    const stillPinched = classifyPose(pinchPose(middle), frame, pinched, 20);
    expect(stillPinched.rawPinch).toBe(true);
    const releasing = classifyPose(pinchPose(0.55), frame, stillPinched, 30);
    expect(releasing).toMatchObject({ pinch: true, rawPinch: false, offAt: 30 });
    expect(classifyPose(pinchPose(0.55), frame, releasing, 29 + CFG.RELEASE_MS).pinch).toBe(true);
    expect(classifyPose(pinchPose(0.55), frame, releasing, 30 + CFG.RELEASE_MS).pinch).toBe(false);
    expect(classifyPose(pinchPose(0.20), frame, releasing, 40)).toMatchObject({ pinch: true, offAt: null });
    expect(classifyPose(pinchPose(0.55), frame, pinched, 0).offAt).toBe(0);
  });
});

describe('priorytet decyzji o pozie', () => {
  const model = (label: string, conf = 0.9) => ({ predict: () => ({ label, conf }) }) as unknown as HandClassifier;
  const pose = (lm: ReturnType<typeof hand>, scores?: Record<string, number>, m: HandClassifier | null = null) =>
    classifyPose(lm, frame, released, 0, scores, { model: m });

  it('progi: wskazywanie, V i kciuk bez modelu i bez GestureRecognizer', () => {
    expect(pose(hand('pointing'))).toMatchObject({ point: true, v: false, label: 'pointing', conf: 0 });
    expect(pose(hand('V'))).toMatchObject({ point: false, v: true, label: 'v' });
    expect(pose(hand('up'))).toMatchObject({ thumbUp: true, thumbDown: false, label: 'thumb_up' });
    expect(pose(hand('down'))).toMatchObject({ thumbUp: false, thumbDown: true, label: 'thumb_down' });
  });

  it('GestureRecognizer powyżej 0.6 wygrywa z progami', () => {
    const lm = hand('pointing');
    expect(pose(lm, { Victory: 0.9 })).toMatchObject({ v: true, point: false, label: 'v', conf: 0.9 });
    expect(pose(lm, { Open_Palm: 0.8 })).toMatchObject({ open: true, point: false });
    expect(pose(lm, { Thumb_Up: 0.7 }).thumbUp).toBe(true);
    expect(pose(hand('open'), { Pointing_Up: 0.95 })).toMatchObject({ point: true, open: false });
    expect(pose(lm, { Victory: 0.5 })).toMatchObject({ v: false, point: true });
  });

  it('pewny model osobisty wygrywa z GestureRecognizer, niepewny oddaje decyzję dalej', () => {
    const lm = hand('pointing');
    expect(pose(lm, { Victory: 0.95 }, model('fist'))).toMatchObject({ fist: true, v: false, point: false, label: 'fist', conf: 0.9 });
    expect(pose(lm, undefined, model('trigger'))).toMatchObject({ point: true, label: 'trigger' });
    expect(pose(lm, undefined, model('pinch')).rawPinch).toBe(true);
    expect(pose(lm, { Victory: 0.95 }, model('none', 0.4))).toMatchObject({ v: true, label: 'v' });
    expect(pose(lm, undefined, model('rest'))).toMatchObject({ point: false, open: false, fist: false });
  });
});

describe('mapowanie kursora', () => {
  it('odwzorowuje piksele bez wzmocnienia i odbija oś X', () => {
    expect(mapPoint({ x: 0.25, y: 0.75 }, frame, frame)).toEqual({ x: 750, y: 750 });
    expect(mapPoint({ x: 0.25, y: 0.75 }, frame, frame, false)).toEqual({ x: 250, y: 750 });
  });

  it('uwzględnia obcięcie po bokach oraz na górze i dole przy object-fit cover', () => {
    expect(mapPoint({ x: 0, y: 0.5 }, { width: 1600, height: 900 }, { width: 900, height: 900 })).toEqual({ x: 1250, y: 450 });
    expect(mapPoint({ x: 0.25, y: 0 }, frame, { width: 1200, height: 800 })).toEqual({ x: 900, y: -200 });
  });
});

describe('OneEuro', () => {
  it('przepuszcza pierwszą próbkę, gładzi szum i zbiega do pozycji bez przyspieszenia', () => {
    const filter = new OneEuro();
    expect(filter.filter(30, 0)).toBe(30);
    const value = filter.filter(32, 16);
    expect(value).toBeGreaterThan(30);
    expect(value).toBeLessThan(32);
    let next = value;
    for (let t = 32; t < 3000; t += 16) next = filter.filter(32, t);
    expect(next).toBeCloseTo(32, 5);
    filter.reset();
    expect(filter.filter(90, 3000)).toBe(90);
  });

  it('szybciej reaguje na duży ruch niż filtr o stałym odcięciu', () => {
    const adaptive = new OneEuro();
    const fixed = new OneEuro(1.6, 0);
    adaptive.filter(0, 0);
    fixed.filter(0, 0);
    expect(adaptive.filter(400, 16)).toBeGreaterThan(fixed.filter(400, 16));
  });
});

describe('sloty dłoni', () => {
  it('pierwsze sloty wybiera według pozycji na ekranie', () => {
    const empty = { lastSeen: -Infinity };
    expect(assignHandSlots([empty, empty], [{ wrist: { x: 900, y: 10 } }, { wrist: { x: 250, y: 10 } }], 1000, 100)).toEqual([1, 0]);
  });

  it('przewiduje skrzyżowanie z ruchu nadgarstków bez etykiet dłoni', () => {
    const a = { wrist: { x: 490, y: 200 }, velocity: { x: 2, y: 0 }, lastSeen: 100 };
    const b = { wrist: { x: 510, y: 200 }, velocity: { x: -2, y: 0 }, lastSeen: 100 };
    expect(assignHandSlots([a, b], [{ wrist: { x: 480, y: 200 } }, { wrist: { x: 520, y: 200 } }], 1000, 115)).toEqual([1, 0]);
  });

  it('używa strony do rozróżnienia ręki przy niemal wspólnej pozycji i zgubieniu drugiej ręki', () => {
    const a = { wrist: { x: 490, y: 200 }, side: 'Left', lastSeen: 100 };
    const b = { wrist: { x: 510, y: 200 }, side: 'Right', lastSeen: 100 };
    expect(assignHandSlots([a, b], [{ wrist: { x: 493, y: 201 }, side: 'Right' }], 1000, 116)).toEqual([1]);
    expect(assignHandSlots([a, b], [
      { wrist: { x: 492, y: 200 }, side: 'Right' },
      { wrist: { x: 508, y: 200 }, side: 'Left' },
    ], 1000, 116)).toEqual([1, 0]);
  });
});
