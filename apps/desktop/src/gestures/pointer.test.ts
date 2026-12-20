import { expect, it } from 'vitest';
import { hand, square } from './fixtures';
import { classifyPose, released } from './hands';
import { Pointer, direction, pointing } from './pointer';

const start = { x: 30, y: 500 };
const angle = direction(hand(), square);
it('ignores a resting hand, translation and distance from camera', () => {
  const p = new Pointer(start);
  for (let i = 0; i < 50; i++) {
    const lm = hand('rest', i);
    const pose = classifyPose(lm, square, released, i);
    expect(p.step(pointing(pose.ext) ? direction(lm,square) : null, {x: 900,y: 60},square,i)).toEqual(start);
  }
  p.step(angle,null,square,100);
  const moved = hand('pointing',0,0.045).map(v => ({...v, x:v.x+0.2,y:v.y-0.1}));
  expect(p.step(direction(moved,square),null,square,133).x).toBeCloseTo(start.x);
});
it('crosses the screen with a small rotation, with greater gain without gaze', () => {
  function sweep(gaze: typeof start | null) {
    const p = new Pointer(start);
    for (let i=0;i<=16;i++) p.step(direction(hand('pointing',i),square),gaze,square,i*16);
    return p.pos.x;
  }
  expect(sweep(null)).toBeGreaterThan(920);
  expect(sweep(start)).toBeLessThan(sweep(null));
});
it('anchors on entry and after 300 uninterrupted ms far away, ignores small gaze noise', () => {
  const p = new Pointer(start);
  const near = {x: 100,y: 400}, far = {x: 800,y: 700};
  expect(p.step(angle,near,square,0)).toEqual(near);
  p.step(angle,far,square,10);
  expect(p.step(angle,start,square,300)).toEqual(near);
  p.step(angle,far,square,400);
  expect(p.step(angle,far,square,699)).toEqual(near);
  expect(p.step(angle,far,square,700)).toEqual(far);
  expect(p.step(angle,near,square,1100,true)).toEqual(far);
  p.step(null,null,square,1200);
  expect(p.step(angle,start,square,1300)).toEqual(start);
});
