import type { VoiceFinalEvent, VoicePartialEvent, VoiceEvents, VoiceStartOptions, VoiceStopOptions } from "@desk2/protocol";
import { MicLease, type MicGrant } from "./micLease";
interface VoiceBackend {
 voiceStart(opts: VoiceStartOptions): Promise<unknown>; voiceStop(which: VoiceStopOptions): Promise<void>;
 voiceLiveStop?(): Promise<void>;
 voiceSpeakStop?(): Promise<void>;
 onVoicePartial?(cb:(event:VoicePartialEvent)=>void):Promise<()=>void>;
 onVoiceFinal(cb:(event:VoiceFinalEvent)=>void):Promise<()=>void>;
 onVoiceState(cb:(event:VoiceEvents["voice://state"])=>void):Promise<()=>void>;
 onVoiceError?(cb:(event:VoiceEvents["voice://error"])=>void):Promise<()=>void>;
}
export async function rewriteDraft(read:()=>string, write:(text:string)=>void, improve:(text:string)=>Promise<string>) {
 const before=read(); if (!before.trim()) return;
 const after=await improve(before);
 if (read() === before) write(after);
}
/** Captures text only. Speech never presses Send or authorizes a tool. */
export class ChatDictation {
 private grant:MicGrant|null=null; private offs:(()=>void)[]=[]; private dead=false; private active=false;
 constructor(
  private api:VoiceBackend,
  private lease:MicLease,
  private text:(text:string)=>void,
  private listening:(on:boolean)=>void,
  private onError?:(msg:string)=>void,
  private onPartial?:(text:string)=>void,
  private provider?:string,
 ){}
 async start() {
  if(this.active) return; this.cleanup();this.dead=false;this.active=true;
  this.grant=this.lease.acquire("chat"); const grant=this.grant;
  try {
   await this.api.voiceLiveStop?.().catch(()=>{});
   await this.api.voiceSpeakStop?.().catch(()=>{});
   this.offs.push(await this.api.onVoiceState(e=>{
    if(!this.dead && e.owner==="chat" && this.lease.holds("chat",grant.token)) {
     if(e.captureId!==undefined)this.lease.bindCapture("chat",e.captureId,grant.token);
     this.active=e.listening;this.listening(e.listening);
    }
   }));
   if(this.api.onVoicePartial){
    this.offs.push(await this.api.onVoicePartial(e=>{
     if(!this.dead && this.lease.holds("chat",grant.token) && this.lease.accepts("chat",e) && e.owner==="chat"){
      this.onPartial?.(e.text);
     }
    }));
   }
   this.offs.push(await this.api.onVoiceFinal(e=>{
    if(!this.dead && this.lease.holds("chat",grant.token) && this.lease.accepts("chat",e) && e.owner==="chat"){
     this.onPartial?.("");
     this.text(e.text);
    }
   }));
   if(this.api.onVoiceError){
    this.offs.push(await this.api.onVoiceError(e=>{
     if(!this.dead && (!e.owner || e.owner==="chat") && this.lease.holds("chat",grant.token)){
      this.active=false;this.listening(false);this.onPartial?.("");if(e.message)this.onError?.(e.message);
     }
    }));
   }
   if(this.dead){this.cleanup();return;}
   if(!this.lease.holds("chat",grant.token)){this.cleanup();return;}
   await this.api.voiceStart({owner:"chat", ...(this.provider ? {provider:this.provider} : {})});
   if(this.dead){if(this.lease.holds("chat",grant.token))await this.api.voiceStop({owner:"chat"});this.cleanup();return;}
   this.listening(true);
  } catch(e){this.cleanup();this.listening(false);throw e;}
 }
 async stop() { if(this.active && this.grant && this.lease.holds("chat",this.grant.token))await this.api.voiceStop({owner:"chat"}); this.active=false;this.listening(false); }
 private cleanup(){this.active=false;this.offs.splice(0).forEach(f=>f());if(this.grant)this.lease.release("chat",this.grant.token);this.grant=null;}
 async dispose(){this.dead=true;this.onPartial?.("");await this.stop();this.cleanup();}
}
