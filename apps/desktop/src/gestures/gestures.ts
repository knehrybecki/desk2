import { Clicks, contact, scrollV, triggerRatio, type Button } from './clicks';
import { CFG } from './config';
import { isCameraCover, isCupPose, KawaGate, LockGate } from './deskActions';
import { assignHandSlots, Hand, mapPoint, type HandDetection } from './hands';
import { Palms } from './modes';
import { FistGate, GATE, Hold } from './gates';
import { direction, Pointer } from './pointer';
import { NativePointer, route } from './routing';
import type { Point, Size } from './shared';
import {
  noopPointerSink,
  noopResumeSfx,
  noopSfx,
  type CardLike,
  type CardsAdapter,
  type Mode,
  type PointerSink,
  type SfxFn,
  type WritingAdapter,
} from './types';

type Callbacks = {
  mode: () => Mode;
  change: (mode:Mode,point?:Point) => void;
  gaze: () => Point|null;
  error: (e:unknown)=>void;
  thumb: (up:boolean) => void;
  paused: () => boolean;
  /** Desk 2.0 Głos screen: false keeps pointer, click, scroll and window-mode gestures off (only Bezpiecznik, Kawa and Blokada run). */
  pointer?: () => boolean;
  /** F1 "kawa": fist then cup pose held 1 s. Wired to api.coffeeSet. */
  coffee?: () => void;
  /** F2 "blokada": palm covering camera held 1 s. Wired to api.lockDesk. Never unlocks from a gesture. */
  lock?: () => void;
  sink?: PointerSink;
  sfx?: SfxFn;
  resumeSfx?: () => void;
};
type Capture = {kind:'mac'|'local'|'pen'} | {kind:'card'; card:CardLike; offset:Point};

export class Gestures {
  readonly hands = [new Hand(0), new Hand(1)] as const;
  private readonly dot = document.getElementById('cur0') ?? document.createElement('div');
  private readonly pointer = new Pointer({x:innerWidth/2,y:innerHeight/2});
  private readonly clicks = new Clicks();
  private palms=new Palms();
  private fist=new FistGate();
  private kawa=new KawaGate();
  private lockGate=new LockGate();
  private thumbUp=new Hold(GATE.THUMB_HOLD_MS);
  private thumbDown=new Hold(GATE.THUMB_HOLD_MS);
  private waitForRelease=false;
  private readonly mac:NativePointer;
  private readonly sink:PointerSink;
  private readonly playSfx:SfxFn;
  private readonly resumeAudio:() => void;
  private hovered?: HTMLElement;
  private owner?:Hand;
  private capture?:Capture;
  private pollAt=0;
  private polling=false;
  private local=false;
  lastHandAt = -Infinity;
  progress=0;

  constructor(private cards:CardsAdapter,private writing:WritingAdapter,private callbacks:Callbacks) {
    this.sink=callbacks.sink ?? noopPointerSink;
    this.playSfx=callbacks.sfx ?? noopSfx;
    this.resumeAudio=callbacks.resumeSfx ?? noopResumeSfx;
    this.mac=new NativePointer(()=>this.callbacks.mode()!=='asleep',callbacks.error,this.sink);
  }

  get pos(){ return this.pointer.pos; }

  update(detections: readonly HandDetection[], video: Size, screen: Size, now: number, dt: number) {
    this.expire(now);
    const mapped = detections.slice(0, 2).map(d => ({...d, wrist: mapPoint(d.landmarks[0], video, screen)}));
    const slots = assignHandSlots(this.hands, mapped, screen.width, now);
    const updated = mapped.map((d, index) => {
      const hand = this.hands[slots[index]];
      hand.update(d, video, screen, now);
      hand.cursor=undefined;
      this.lastHandAt = now;
      return hand;
    });
    const mode=this.callbacks.mode();
    if(this.callbacks.paused()){ this.release(); return; }
    const palms=updated.filter(h=>h.pose?.open).map(h=>({i:h.i,x:h.wrist!.x}));
    if(mode==='asleep'){
      if(!palms.length) this.waitForRelease=false;
      if(this.waitForRelease) return;
      for(const h of updated){
        h.openT=h.pose?.open?h.openT+dt*1000:0;
        if(h.openT>=CFG.WAKE_HOLD_MS){
          h.openT=0;
          this.callbacks.change('desk',mapPoint(h.lm![9],video,screen));
          return;
        }
      }
      return;
    }
    // Bezpiecznik (GESTY C5): pięść 1 s, ale tylko świadoma (zaraz po otwartej dłoni), nie luźno opuszczona ręka.
    const lead=updated.find(h=>h===this.owner) ?? updated[0];
    if(lead?.pose){
      // F2 "blokada": zakrycie kamery otwartą dłonią przez 1 s.
      if(this.callbacks.lock && this.lockGate.step(isCameraCover(lead.pose.open,lead.pose.size,video.height),dt*1000)){
        this.callbacks.lock?.();
        return;
      }
      // F1 "kawa": pięść, a potem dłoń złożona jak przy kubku przez 1 s.
      if(this.callbacks.coffee && this.kawa.step(lead.pose.fist,isCupPose(lead.pose,lead.pose.ext),now,dt*1000)){
        this.callbacks.coffee?.();
      }
      const fired=this.fist.step(lead.pose.fist,lead.pose.ext,now,dt*1000);
      lead.fistT=this.fist.progress*CFG.FIST_HOLD_MS;
      if(fired) return this.callbacks.change('asleep');
      // Kciuk w górę / w dół (C3, C4): trzymane 0,5 s, raz na pozę.
      if(this.thumbUp.step(lead.pose.thumbUp,now)) { this.playSfx('release'); this.callbacks.thumb(true); }
      if(this.thumbDown.step(lead.pose.thumbDown,now)) { this.playSfx('whoosh'); this.callbacks.thumb(false); }
      this.progress=Math.max(this.thumbUp.progress(now),this.thumbDown.progress(now),this.kawa.progress,this.lockGate.progress);
    }
    if(this.callbacks.pointer && !this.callbacks.pointer()) return;
    const change=this.palms.step(palms,mode,screen.width,now);
    if(change) return this.callbacks.change(change);
    const active=(h:Hand)=>h.pose!.point || h.pose!.rawPinch;
    const hand=updated.find(h=>h===this.owner && (active(h)||this.clicks.closed))
      ?? updated.find(active) ?? updated.find(h=>h.pose!.open) ?? updated[0];
    if (!hand || (this.clicks.closed && hand!==this.owner)) return;
    if(hand!==this.owner){
      this.pointer.stop();
      this.clicks.cancel(this.pos);
      this.owner=hand;
    }
    const pose=hand.pose!, lm=hand.lm!;
    const point=pose.point && !pose.v;
    const v=pose.v;
    const kind=contact(point,triggerRatio(lm,video),pose.rawPinch&&!pose.fist&&!v,this.clicks.closed);
    const at=this.pointer.step(point?direction(lm,video):null,this.callbacks.gaze(),screen,now,!!kind||!!this.clicks.closed);
    const result=this.clicks.step(at,kind,now,point||pose.open);
    this.progress=Math.max(this.progress,result.progress);
    for(const button of result.events) this.button(button);
    if(point || kind || this.capture || result.events.length){
      if(!this.clicks.closed) this.pointer.pos=result.at;
      hand.cursor=result.at;
      this.move(result.at);
    }
    if(v && !this.clicks.closed) this.scroll(scrollV(lm,video,dt));
  }

  private target(at:Point) {
    const target=document.elementFromPoint(at.x,at.y);
    return target?.closest<HTMLElement>('.icon, .card, [data-overlay-hit]') ? target as HTMLElement : null;
  }

  private hover(target:HTMLElement|null) {
    const el=target?.closest<HTMLElement>('button,.card') ?? undefined;
    if(el===this.hovered) return;
    this.hovered?.classList.remove('hover');
    el?.classList.add('hover');
    if(el?.classList.contains('icon')) this.playSfx('tick');
    this.hovered=el;
  }

  private move(at:Point) {
    const target=this.target(at);
    this.hover(target);
    this.local=!!target || this.writing.active || (!!this.capture && this.capture.kind!=='mac');
    const grab=this.capture;
    if(grab?.kind==='card') this.cards.place(grab.card.id,at.x+grab.offset.x,at.y+grab.offset.y);
    if(grab?.kind==='pen') this.writing.move(at);
    if(route(this.callbacks.mode(),this.local)==='mac') this.mac.send({at});
  }

  button(button:Button) {
    const {at,action}=button;
    const target=this.target(at);
    const dest=route(this.callbacks.mode(),!!target || this.writing.active);
    if(dest==='off') return;
    this.resumeAudio();
    if(action==='up'){
      if(this.capture?.kind==='pen') this.writing.up();
      if(this.capture?.kind==='mac') this.mac.send({at:target ? this.mac.position ?? at : at,button});
      this.capture=undefined;
      return;
    }
    if(dest==='mac'){
      if(action==='down') this.capture={kind:'mac'};
      this.mac.send({at,button});
    } else if(action==='down'){
      const card=this.cards.cardAt(target);
      this.capture={kind:'local'};
      if(card){
        this.cards.focus(card.id);
        this.capture={kind:'card',card,offset:{x:card.x-at.x,y:card.y-at.y}};
      }else if(!target && this.writing.active){
        this.capture={kind:'pen'};
        this.writing.down(at);
      }
    }else if(button.button==='left') {
      target?.closest<HTMLElement>('input,button,.card')?.focus();
      target?.click();
    }
  }

  scroll(dy:number){
    if(!dy) return;
    const target=this.target(this.pos);
    const dest=route(this.callbacks.mode(),!!target || this.writing.active);
    if(dest==='mac') this.mac.send({at:this.pos,scroll:dy});
    else if(dest==='desk') target?.closest('.log,.files')?.scrollBy(0,-dy);
  }

  followMouse(at:Point) {
    if(this.callbacks.mode()==='asleep'||this.clicks.closed||!this.mac.idle) return;
    this.pointer.pos=this.mac.position=at;
    this.local=false;
    this.hover(this.target(at));
  }

  render(now:number){
    const awake=this.callbacks.mode()!=='asleep';
    this.dot.style.display=awake?'block':'none';
    if(!awake) return;
    const at=this.local ? this.owner?.cursor ?? this.pos : this.mac.position;
    this.dot.hidden=!at;
    if(at) this.dot.style.transform=`translate(${at.x}px,${at.y}px)`;
    this.dot.classList.toggle('pinch',!!this.clicks.closed);
    if(!this.local && this.mac.idle && !this.polling && now>=this.pollAt){
      this.polling=true;
      this.pollAt=now+50;
      const before=this.mac.position;
      void this.sink.cursor().then(p=>{
        if(!p) this.pollAt=Infinity;
        else if(!this.local && before===this.mac.position) this.followMouse(p);
      }).catch(()=>{this.pollAt=Infinity;}).finally(()=>{this.polling=false;});
    }
  }

  expire(now:number) {
    for(const button of this.clicks.flush(now)) this.button(button);
    for(const hand of this.hands){
      if(!hand.present || now-hand.lastSeen<=CFG.HAND_LOST_MS) continue;
      if(hand===this.owner) this.release();
      hand.reset();
    }
  }

  private release(){
    for(const button of this.clicks.cancel(this.pos)) this.button(button);
    this.pointer.stop();
    this.progress=0;
    this.owner=undefined;
    this.capture=undefined;
    this.hover(null);
  }

  suspend(){
    this.release();
    this.waitForRelease=this.hands.some(h=>h.present&&h.pose?.open);
    this.palms=new Palms();
    this.mac.reset();
    this.local=false;
    for(const hand of this.hands) hand.reset();
  }

  sim(i:number,x:number,y:number,pinch:boolean){
    const hand=this.hands[i];
    if(!hand || this.callbacks.mode()==='asleep') return;
    this.owner=hand;
    hand.lastSeen=this.lastHandAt=performance.now();
    hand.present=true;
    this.pointer.pos=hand.cursor={x,y};
    if(pinch && !hand.pinch) this.button({at:this.pos,action:'click',button:'left'});
    hand.pinchState.pinch=pinch;
    this.move(this.pos);
  }
}
