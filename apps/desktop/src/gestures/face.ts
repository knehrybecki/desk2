import { CFG } from './config';
import type { Lips } from './types';
import { mapPoint } from './hands';
import { clamp, type Point, type Rect, type Size } from './shared';

type Blendshape = { categoryName: string; score: number };

export function mouthOpenness(categories: readonly Blendshape[]): number {
  const score = (name: string) => categories.find((category) => category.categoryName === name)?.score ?? 0;
  return clamp(score('jawOpen') * (1 - score('mouthClose')) + 0.15 * score('mouthFunnel') * (1 - score('mouthPucker')), 0, 1);
}

export class LipMotion {
  private samples: { time: number; value: number }[] = [];

  update(now: number, openness: number | null): Lips {
    if (openness === null) {
      this.samples = [];
      return { faceVisible: false, moving: false, openness: 0 };
    }
    const value = clamp(openness, 0, 1);
    this.samples.push({ time: now, value });
    this.samples = this.samples.filter((sample) => now - sample.time <= CFG.LIPS_WINDOW_MS);
    const n = this.samples.length;
    const mean = this.samples.reduce((sum, sample) => sum + sample.value, 0) / n;
    const variance = this.samples.reduce((sum, sample) => sum + (sample.value - mean) ** 2, 0) / n;
    return { faceVisible: true, moving: n >= 3 && variance > CFG.LIPS_VARIANCE, openness: value };
  }
}

export function faceBounds(landmarks: readonly Point[], video: Size, screen: Size): Rect {
  const points = landmarks.map((point) => mapPoint(point, video, screen));
  const x = Math.min(...points.map((point) => point.x));
  const y = Math.min(...points.map((point) => point.y));
  const right = Math.max(...points.map((point) => point.x));
  const bottom = Math.max(...points.map((point) => point.y));
  return { x, y, w: right - x, h: bottom - y };
}
