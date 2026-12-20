import { AI, activeModel, features, type HandClassifier, type Prediction, type Scores } from './classifier';
import { CFG } from './config';
import { clamp, distance, type Point, type Size } from './shared';

export function mapPoint(landmark: Point, video: Size, screen: Size, mirror = true): Point {
  const scale = Math.max(screen.width / video.width, screen.height / video.height);
  const x = (screen.width - video.width * scale) / 2 + landmark.x * video.width * scale;
  return { x: mirror ? screen.width - x : x, y: (screen.height - video.height * scale) / 2 + landmark.y * video.height * scale };
}

export class OneEuro {
  private value: number | null = null;
  private derivative = 0;
  private time = 0;

  constructor(private readonly minCut = 1.6, private readonly beta = 0.012, private readonly dCut = 1) {}

  private alpha(cutoff: number, dt: number) {
    const r = 2 * Math.PI * cutoff * dt;
    return r / (r + 1);
  }

  filter(value: number, now: number): number {
    if (this.value === null) {
      this.time = now;
      return this.value = value;
    }
    const dt = Math.max(0.001, (now - this.time) / 1000);
    this.time = now;
    const derivative = (value - this.value) / dt;
    this.derivative += this.alpha(this.dCut, dt) * (derivative - this.derivative);
    const cutoff = this.minCut + this.beta * Math.abs(this.derivative);
    this.value += this.alpha(cutoff, dt) * (value - this.value);
    return this.value;
  }

  reset() {
    this.value = null;
    this.derivative = 0;
  }
}

export type PinchState = { pinch: boolean; rawPinch: boolean; offAt: number | null };
export const released: PinchState = { pinch: false, rawPinch: false, offAt: null };
const fingers = [[8, 6], [12, 10], [16, 14], [20, 18]];

export type PoseExtras = { side?: string; model?: HandClassifier | null };
const gestureField: Record<string, 'point' | 'open' | 'fist' | 'v' | 'thumbUp' | 'thumbDown'> = {
  Pointing_Up: 'point', Open_Palm: 'open', Closed_Fist: 'fist', Victory: 'v', Thumb_Up: 'thumbUp', Thumb_Down: 'thumbDown',
};
const fieldNames = { point: 0, open: 0, fist: 0, v: 0, thumbUp: 0, thumbDown: 0 };
const modelField: Record<string, keyof typeof fieldNames> = {
  pointing: 'point', trigger: 'point', open: 'open', fist: 'fist', v: 'v', thumb_up: 'thumbUp', thumb_down: 'thumbDown',
};

/**
 * Each field: 1. the personal model (when confident), 2. the GestureRecognizer score above GESTURE_CONF,
 * 3. hand-written thresholds as the fallback.
 */
export function classifyPose(
  lm: readonly Point[], video: Size, previous: PinchState, now: number, scores?: Scores, extras: PoseExtras = {},
) {
  const dist = (a: number, b: number) => Math.hypot(
    (lm[a].x - lm[b].x) * video.width,
    (lm[a].y - lm[b].y) * video.height,
  );
  const size = dist(0, 9) || 1;
  const pr = dist(4, 8) / size;
  const ext = fingers.map(([tip, joint]) => dist(tip, 0) / Math.max(1, dist(joint, 0)));

  const model = extras.model === undefined ? activeModel() : extras.model;
  const guess: Prediction = model ? model.predict(features(lm, video, scores, extras.side)) : { label: 'none', conf: 0 };
  const byModel = guess.label !== 'none';
  let top = '', topScore = 0;
  for (const name of Object.keys(gestureField)) {
    if ((scores?.[name] ?? 0) > topScore) [top, topScore] = [name, scores![name]];
  }
  const byGesture = !byModel && topScore > AI.GESTURE_CONF;

  const rawPinch = byModel
    ? guess.label === 'pinch'
    : pr < (previous.rawPinch ? CFG.PINCH_OFF : CFG.PINCH_ON);
  const releaseStart = previous.offAt ?? now;
  const pinch = rawPinch || (previous.pinch && now - releaseStart < CFG.RELEASE_MS);
  const offAt = pinch && !rawPinch ? releaseStart : null;

  const curled = ext.every((extension) => extension < CFG.CURL_EXT);
  const thumbDy = (lm[0].y - lm[4].y) * video.height / size;
  const rule = {
    point: ext[0] >= CFG.POINT_EXT && ext.slice(1).every((extension) => extension < CFG.CURL_EXT),
    open: ext.every((extension) => extension > CFG.OPEN_EXT) && pr > 0.5,
    fist: ext.every((extension) => extension < 1) && !rawPinch,
    v: ext[0] > CFG.POINT_EXT && ext[1] > CFG.POINT_EXT && ext.slice(2).every((extension) => extension < CFG.CURL_EXT),
    thumbUp: curled && thumbDy > 0.9,
    thumbDown: curled && thumbDy < -0.5,
  };
  const field = (name: keyof typeof fieldNames) => byModel
    ? modelField[guess.label] === name
    : byGesture ? gestureField[top] === name : rule[name];
  const { point, open, fist, v, thumbUp, thumbDown } = Object.fromEntries(
    Object.keys(fieldNames).map((name) => [name, field(name as keyof typeof fieldNames)]),
  ) as Record<keyof typeof fieldNames, boolean>;

  const label: Prediction['label'] = byModel ? guess.label
    : pinch ? 'pinch' : thumbUp ? 'thumb_up' : thumbDown ? 'thumb_down' : v ? 'v' : fist ? 'fist' : open ? 'open' : point ? 'pointing' : 'none';
  const conf = byModel ? guess.conf : byGesture ? topScore : 0;
  const g = pinch ? 'uszczypnięcie' : fist ? 'pięść' : open ? 'otwarta dłoń' : 'dłoń';
  return { pinch, rawPinch, offAt, fist, open, point, v, thumbUp, thumbDown, label, conf, pr, ext, size, g };
}

export type Pose = ReturnType<typeof classifyPose>;
export type Wrist = { wrist: Point; side?: string };
type Slot = { wrist?: Point; velocity?: Point; lastSeen: number; side?: string };

export function assignHandSlots(slots: readonly [Slot, Slot], detections: readonly Wrist[], width: number, now: number) {
  const cost = (i: number, d: Wrist) => {
    const hand = slots[i];
    if (!hand.wrist || now - hand.lastSeen > CFG.HAND_LOST_MS) {
      return 1000 + (i === 0 ? d.wrist.x : width - d.wrist.x) * 0.01;
    }
    const elapsed = clamp(now - hand.lastSeen, 0, 70);
    const projected = {
      x: hand.wrist.x + (hand.velocity?.x ?? 0) * elapsed,
      y: hand.wrist.y + (hand.velocity?.y ?? 0) * elapsed,
    };
    const sidePenalty = hand.side && d.side && hand.side !== d.side ? 100 : 0;
    return Math.min(800, distance(projected, d.wrist) + sidePenalty);
  };
  if (detections.length === 0) return [];
  if (detections.length === 1) return [cost(0, detections[0]) <= cost(1, detections[0]) ? 0 : 1];
  return cost(0, detections[0]) + cost(1, detections[1]) <= cost(0, detections[1]) + cost(1, detections[0])
    ? [0, 1] : [1, 0];
}

export type HandDetection = { landmarks: readonly Point[]; side?: string; scores?: Record<string, number> };

export class Hand implements Slot {
  private readonly fx = new OneEuro();
  private readonly fy = new OneEuro();
  pinchState = { ...released };
  present = false;
  lastSeen = -Infinity;
  wrist?: Point;
  velocity?: Point;
  side?: string;
  lm?: readonly Point[];
  pose?: Pose;
  size = 0;
  cursor?: Point;
  pos: Point = { x: 0, y: 0 };
  raw: Point = this.pos;
  fistT = 0;
  openT = 0;

  constructor(readonly i: number) {}

  get pinch() { return this.pinchState.pinch; }

  update(detection: HandDetection & Wrist, video: Size, screen: Size, now: number) {
    const elapsed = now - this.lastSeen;
    if (elapsed > CFG.HAND_LOST_MS) this.reset();
    if (this.wrist && elapsed > 0) {
      this.velocity = {
        x: (detection.wrist.x - this.wrist.x) / elapsed,
        y: (detection.wrist.y - this.wrist.y) / elapsed,
      };
    }
    this.lastSeen = now;
    this.present = true;
    this.wrist = detection.wrist;
    this.side ??= detection.side;
    this.lm = detection.landmarks;
    const pose = classifyPose(this.lm, video, this.pinchState, now, detection.scores, { side: this.side });
    this.pose = this.pinchState = pose;
    this.size = pose.size * Math.max(screen.width / video.width, screen.height / video.height);
    const tip = mapPoint(this.lm[8], video, screen);
    const thumb = mapPoint(this.lm[4], video, screen);
    const blend = this.pinch ? 1 : clamp((0.75 - pose.pr) / (0.75 - CFG.PINCH_ON), 0, 1);
    this.raw = { x: tip.x + (thumb.x - tip.x) * blend / 2, y: tip.y + (thumb.y - tip.y) * blend / 2 };
    this.pos = { x: this.fx.filter(this.raw.x, now), y: this.fy.filter(this.raw.y, now) };
  }

  reset() {
    this.present = false;
    this.cursor = undefined;
    this.wrist = this.velocity = this.side = this.lm = this.pose = undefined;
    this.pinchState = { ...released };
    this.fx.reset();
    this.fy.reset();
    this.openT = this.fistT = 0;
  }
}
