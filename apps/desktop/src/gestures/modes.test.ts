import {it,expect} from 'vitest';
import {Palms,back} from './modes';
it('requires two reversals in a second and ignores jitter',()=>{
  const p=new Palms();
  const wave=(x:number,t:number)=>p.step([{i:0,x}],'desk',1000,t);
  wave(10,0);wave(140,200);wave(130,250);
  expect(wave(10,400)).toBeUndefined();
  expect(wave(170,550)).toBe('asleep');
  wave(10,1000); wave(140,1600); wave(10,2100);
  expect(wave(170,2300)).toBeUndefined();
});
it('spreads, closes and backs out one level at a time',()=>{
  const p=new Palms();
  const palms=(x:number)=>[{i:0,x:100},{i:1,x}];
  p.step(palms(400),'desk',1000,0);
  expect(p.step(palms(650),'desk',1000,100)).toBe('overview');
  expect(p.step(palms(400),'overview',1000,200)).toBe('desk');
  expect(back('overview')).toBe('desk');
  expect(back('desk')).toBe('asleep');
});
