import {it,expect} from 'vitest';
import {handPoints} from './diag';
import {hand} from './fixtures';
it('anchors index tip at the cursor and enlarges a distant hand to 150px',()=>{
  const cursor={x:212,y:99};
  const points=handPoints(hand('pointing',0,45),cursor);
  const y=points.map(p=>p.y);
  expect(points[8]).toEqual(cursor);
  expect(Math.max(...y)-Math.min(...y)).toBeCloseTo(150);
});
