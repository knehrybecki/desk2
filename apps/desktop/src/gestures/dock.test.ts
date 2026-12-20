import {expect,it} from 'vitest';
import {CFG} from './config';
import {slots} from './dock';
it('centres fixed columns, reserving the first two left slots and limiting each side to 7',()=>{
  const size={width:1280,height:720};
  expect(slots(2,size).l).toHaveLength(2);
  const {l,r}=slots(20,size);
  expect(l).toHaveLength(7);
  expect(r).toHaveLength(7);
  expect(l[0].x).toBe(Math.round(size.width*0.045));
  expect(l[0].x+r[0].x+CFG.ICON).toBe(size.width);
  expect(r.map(p=>p.y)).toEqual(l.map(p=>p.y));
  for (const column of Object.values(slots(11,size))) {
    expect(column[0].y+column.at(-1)!.y+CFG.ICON).toBeCloseTo(size.height);
    expect(column[0].y).toBeGreaterThan(0);
  }
});
