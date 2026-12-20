import { expect,it } from 'vitest';
import {route,shouldMove} from './routing';
it('routes desk elements locally and blocks all input while asleep',()=>{
  for(const mode of ['desk','overview'] as const){
    expect(route(mode,true)).toBe('desk');
    expect(route(mode,false)).toBe('mac');
  }
  expect(route('asleep',true)).toBe('off');
  expect(route('asleep',false)).toBe('off');
});
it('limits IPC to 60 moves/s and a pixel of displacement',()=>{
  const a={x:1,y:1};
  expect(shouldMove(a,{x:2,y:1},16)).toBe(false);
  expect(shouldMove(a,{x:2,y:1},17)).toBe(true);
  expect(shouldMove(a,{x:1.9,y:1},50)).toBe(false);
});
