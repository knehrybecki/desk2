import { describe, it, expect, vi } from "vitest";
import { ChatDictation, rewriteDraft } from "./chatComposer";
import { MicLease } from "./micLease";
describe("composer services", () => {
 it("uses the model result and leaves an edited draft intact", async () => {
  let draft="source"; const write=vi.fn((x:string)=>{draft=x});
  let done!:(x:string)=>void; const api=vi.fn(()=>new Promise<string>(r=>done=r));
  const pending=rewriteDraft(()=>draft,write,api); draft="new draft"; done("rewritten"); await pending;
  expect(api).toHaveBeenCalledWith("source"); expect(write).not.toHaveBeenCalled();
 });
 it("routes only this chat's microphone capture and never sends it as a command", async () => {
  let final:(x:any)=>void=()=>{}; let state:(x:any)=>void=()=>{};
  const backend={voiceStart:vi.fn(async()=>{}),voiceStop:vi.fn(async()=>{}),
    onVoiceFinal:async(f:any)=>{final=f;return()=>{}},onVoiceState:async(f:any)=>{state=f;return()=>{}}};
  const text=vi.fn(); const lease=new MicLease(); const d=new ChatDictation(backend,lease,text,vi.fn());
  await d.start(); expect(backend.voiceStart).toHaveBeenCalledWith({owner:"chat"});
  state({owner:"chat",captureId:3,listening:true});
  final({owner:"call",captureId:2,text:"wrong"}); expect(text).not.toHaveBeenCalled();
  final({owner:"chat",captureId:3,text:"hej desk, wpisz tekst"}); expect(text).toHaveBeenCalledWith("hej desk, wpisz tekst");
  await d.stop();await d.start();
  expect(backend.voiceStart).toHaveBeenCalledTimes(2);
  await d.dispose(); expect(backend.voiceStop.mock.calls).toEqual([[{owner:"chat"}],[{owner:"chat"}]]);
 });
 it("forwards selected native dictation provider and streams live partials verbatim", async () => {
  let partial:(x:any)=>void=()=>{}; let final:(x:any)=>void=()=>{}; let state:(x:any)=>void=()=>{};
  const backend={voiceStart:vi.fn(async()=>{}),voiceStop:vi.fn(async()=>{}),
    onVoicePartial:async(f:any)=>{partial=f;return()=>{}},
    onVoiceFinal:async(f:any)=>{final=f;return()=>{}},
    onVoiceState:async(f:any)=>{state=f;return()=>{}}};
  const text=vi.fn(); const onPartial=vi.fn(); const lease=new MicLease();
  const d=new ChatDictation(backend,lease,text,vi.fn(),undefined,onPartial,"claude");
  await d.start();
  expect(backend.voiceStart).toHaveBeenCalledWith({owner:"chat",provider:"claude"});
  state({owner:"chat",captureId:12,listening:true});
  partial({owner:"chat",captureId:12,text:"Siemano co tam"});
  expect(onPartial).toHaveBeenCalledWith("Siemano co tam");
  final({owner:"chat",captureId:12,text:"Siemano, co tam u Ciebie?"});
  expect(text).toHaveBeenCalledWith("Siemano, co tam u Ciebie?");
  expect(onPartial).toHaveBeenLastCalledWith("");
  await d.dispose();
 });
});
