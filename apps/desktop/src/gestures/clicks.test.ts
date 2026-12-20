import { expect, it } from 'vitest';
import { Clicks, contact, scrollV, triggerRatio } from './clicks';
import { hand, square } from './fixtures';

const a = {x:100,y:100}, b = {x:200,y:300};
it('uses hand scale, hysteresis and pointing for the side trigger',()=>{
  for (const i of [5,9,10]) {
    const lm=hand('pointing',0,0.045);
    lm[4]=lm[i];
    const r=triggerRatio(lm,square);
    expect(contact(true,r,false,null)).toBe('trigger');
    expect(contact(false,r,false,null)).toBeNull();
  }
  expect(contact(true,0.35,false,'trigger')).toBe('trigger');
  expect(contact(true,0.35,false,null)).toBeNull();
  expect(contact(true,0.5,false,'trigger')).toBeNull();
});
function tap(c:Clicks,t:number,pinch=false) {
  c.step(a,null,t);
  c.step(b,null,t+100);
  c.step(b,pinch?'pinch':'trigger',t+140);
  c.step(b,null,t+220);
  return c.step(b,null,t+315).events;
}
it('targets 130ms before closure, pinch also clicks, double fires once',()=>{
  for(const pinch of [true,false]){
    const c=new Clicks();
    expect(tap(c,0,pinch)).toEqual([]);
    expect(c.flush(571)).toEqual([{button:'left',action:'click',at:a}]);
    tap(c,1000);
    expect(tap(c,1320)).toEqual([{button:'left',action:'double',at:a}]);
    expect(c.flush(3000)).toEqual([]);
  }
});
it('ignores brief noise and a curled hand already touching',()=>{
  const c=new Clicks();
  c.step(a,'trigger',0);
  expect(c.step(a,'trigger',700).events).toEqual([]);
  c.step(a,null,800);
  c.step(a,'trigger',810);
  c.step(a,null,830);
  c.step(a,null,930);
  expect(c.flush(2000)).toEqual([]);
});
it('right clicks once or drags from the old target and releases on loss',()=>{
  const c=new Clicks();
  c.step(a,null,0);
  c.step(a,'trigger',100);
  expect(c.step(a,'trigger',400).progress).toBe(0.5);
  expect(c.step(a,'trigger',700).events).toEqual([{at:a,button:'right',action:'click'}]);
  expect(c.step(b,'trigger',800).events).toEqual([]);
  c.cancel(a);
  c.step(a,null,900);
  c.step(a,'trigger',1000);
  expect(c.step(b,'trigger',1200).events).toEqual([{at:a,button:'left',action:'down'}]);
  expect(c.step(b,'trigger',1800).at).toEqual(b);
  expect(c.cancel(b)).toEqual([{at:b,button:'left',action:'up'}]);
});
it('scroll rate follows the V angle and elapsed seconds',()=>{
  const speed=(angle:number)=>scrollV(hand('V',angle),square,0.05);
  expect(speed(90)).toBe(0);
  expect(speed(0)).toBeGreaterThan(speed(45));
  expect(speed(45)).toBeGreaterThan(0);
  expect(speed(180)).toBe(-speed(0));
});
