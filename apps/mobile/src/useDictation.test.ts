import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, deferred, flush, type Runtime } from './testing/hookRuntime';
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
const env=vi.hoisted(()=>({voice:null as any}));
vi.mock('./callVoice',()=>({loadCallVoice:()=>env.voice}));
import { useDictation } from './useDictation';
let rt:Runtime;
beforeEach(()=>{rt=createRuntime();});
afterEach(()=>rt.unmount());
describe('dictation only after an explicit tap',()=>{
  it('uses the recognizer result instead of a scripted PR sentence and never sends it',async()=>{
    let handlers:any;
    env.voice={requestPermissions:vi.fn(async()=>true),listen:vi.fn(h=>{handlers=h;}),stopListening:vi.fn()};
    const receive=vi.fn();
    const render=()=>rt.render(()=>useDictation(true,receive));
    expect(render().recording).toBe(false);
    expect(env.voice.requestPermissions).not.toHaveBeenCalled();
    await render().toggle();
    handlers.onInterim('początek');
    expect(render().interim).toBe('początek');
    handlers.onFinal('prawdziwe słowa'); handlers.onEnd();
    expect(receive).toHaveBeenCalledExactlyOnceWith('prawdziwe słowa');
    expect(render().recording).toBe(false);
  });
  it('shows denied/unavailable errors and stops when the screen closes',async()=>{
    const receive=vi.fn();
    env.voice={requestPermissions:vi.fn(async()=>false),listen:vi.fn(),stopListening:vi.fn()};
    const render=(enabled=true)=>rt.render(()=>useDictation(enabled,receive));
    await render().toggle();
    expect(render().error).toBe('permission');
    expect(env.voice.listen).not.toHaveBeenCalled();
    env.voice.requestPermissions.mockResolvedValue(true);
    await render().toggle();
    render(false);
    expect(env.voice.stopListening).toHaveBeenCalled();
  });
  it('ignores a permission result after leaving the screen',async()=>{
    const gate=deferred<boolean>();
    env.voice={requestPermissions:()=>gate.promise,listen:vi.fn(),stopListening:vi.fn()};
    const receive=vi.fn();
    const render=(enabled=true)=>rt.render(()=>useDictation(enabled,receive));
    void render().toggle();
    render(false);
    gate.resolve(true); await flush();
    expect(env.voice.listen).not.toHaveBeenCalled();
    expect(receive).not.toHaveBeenCalled();
  });
});

it('does not insert speech into another session after changing tabs', async () => {
  let handlers:any;
  env.voice={requestPermissions:async()=>true,listen:(h:any)=>{handlers=h;},stopListening:vi.fn()};
  const receive=vi.fn();
  const render=(scope:string)=>rt.render(()=>useDictation(true,receive,scope));
  await render('first').toggle();
  const previous=handlers;
  render('second');
  previous.onFinal('for first');
  expect(receive).not.toHaveBeenCalled();
  expect(render('second').recording).toBe(false);
});
