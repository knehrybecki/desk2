import { CFG } from './config';
import { OneEuro } from './hands';
import { clamp, distance, type Point, type Size } from './shared';

export type Landmark = Point & { z?: number };

export function pointing(ext: readonly number[]) {
  return ext[0] >= CFG.POINT_EXT && ext.slice(1).every(e => e < CFG.CURL_EXT);
}

// Angles of the mirrored direction relative to the two image axes.
// MediaPipe z uses the same units as x. Depth separates pitch from yaw.
export function direction(lm: readonly Landmark[], video: Size): Point {
  function angles(a: Landmark, b: Landmark) {
    const x = (a.x - b.x) * video.width;
    const y = (b.y - a.y) * video.height;
    const z = ((b.z ?? 0) - (a.z ?? 0)) * video.width;
    const deg = 180 / Math.PI;
    return { x: deg * Math.atan2(x, Math.hypot(y, z)), y: deg * Math.atan2(y, Math.hypot(x, z)) };
  }
  const finger = angles(lm[5], lm[8]);
  const wrist = angles(lm[0], lm[5]);
  const blend = (axis: keyof Point) => finger[axis] + CFG.WRIST_WEIGHT * (wrist[axis] - finger[axis]);
  return { x: blend('x'), y: blend('y') };
}

export class Pointer {
  private fx = new OneEuro(1.1, 0.05);
  private fy = new OneEuro(1.1, 0.05);
  private previous?: Point;
  private farSince?: number;

  constructor(public pos: Point) {}

  stop() {
    this.previous = this.farSince = undefined;
    this.fx.reset();
    this.fy.reset();
  }

  step(angle: Point | null, gaze: Point | null, screen: Size, now: number, locked = false) {
    if (!angle) {
      this.stop();
      return this.pos;
    }
    const current = { x: this.fx.filter(angle.x, now), y: this.fy.filter(angle.y, now) };
    const previous = this.previous;
    this.previous = current;
    const span = gaze ? CFG.SCREEN_DEG : CFG.SOLO_SCREEN_DEG;
    let { x, y } = this.pos;
    if (previous) {
      x += (current.x - previous.x) * screen.width / span;
      y += (current.y - previous.y) * screen.height / span;
    }
    if (!locked && gaze && (!previous || distance(gaze, { x, y }) > CFG.GAZE_JUMP_PX)) {
      this.farSince ??= now;
      if (!previous || now - this.farSince >= CFG.GAZE_JUMP_MS) {
        ({ x, y } = gaze);
        this.farSince = undefined;
      }
    } else this.farSince = undefined;
    return this.pos = { x: clamp(x, 0, screen.width - 1), y: clamp(y, 0, screen.height - 1) };
  }
}
