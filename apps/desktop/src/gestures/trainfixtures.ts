import { AI, features, type Sample } from './classifier';
import { hand, square } from './fixtures';

export function rnd(seed: number) {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}

/** Fixture hand for a class, with rotation, size and landmark noise. */
export function sampleHand(label: string, r: () => number) {
  const fixture = label === 'rest' ? 'rest' : label === 'thumb_up' ? 'up' : label === 'thumb_down' ? 'down' : label === 'fist' ? 'fist' : label === 'open' ? 'open' : label === 'v' ? 'V' : label;
  let lm = hand(fixture === 'pointing' ? 'pointing' : fixture, (r() - 0.5) * 30, 0.06 + r() * 0.06);
  if (label === 'rest') {
    const open = hand('open', 0, 0.1), fist = hand('fist', 0, 0.1);
    lm = open.map((p, i) => ({ ...p, x: (p.x + fist[i].x) / 2, y: (p.y + fist[i].y) / 2 }));
  }
  return lm.map((p) => ({ x: p.x + (r() - 0.5) * 0.004, y: p.y + (r() - 0.5) * 0.004, z: 0 }));
}

export function dataset(perClass: number, seed = 3): Sample[] {
  const r = rnd(seed);
  return AI.CLASSES.flatMap((label, y) => Array.from({ length: perClass }, () => ({ x: features(sampleHand(label, r), square), y })));
}
