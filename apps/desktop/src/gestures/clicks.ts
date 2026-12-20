import { CFG } from './config';
import { distance, type Point, type Size } from './shared';

export type Contact = 'trigger' | 'pinch' | null;
export type ButtonAction = 'down' | 'up' | 'click' | 'double';
export type Button = { at: Point; action: ButtonAction; button: 'left' | 'right' };

export function triggerRatio(lm: readonly Point[], video: Size) {
  const dist = (a: number,b: number) => Math.hypot((lm[a].x-lm[b].x)*video.width,(lm[a].y-lm[b].y)*video.height);
  return Math.min(dist(4,5),dist(4,9),dist(4,10)) / Math.max(1,dist(0,9));
}

export function contact(pointing: boolean, ratio: number, pinch: boolean, previous: Contact): Contact {
  if (pinch) return 'pinch';
  return pointing && ratio < (previous === 'trigger' ? CFG.TRIGGER_OFF : CFG.TRIGGER_ON) ? 'trigger' : null;
}

// Positive dy scrolls up in Quartz. Integrate with frame time, not camera FPS.
export function scrollV(lm: readonly Point[], video: Size, dt: number) {
  const dx = (lm[8].x+lm[12].x-lm[5].x-lm[9].x)*video.width;
  const dy = (lm[5].y+lm[9].y-lm[8].y-lm[12].y)*video.height;
  const angle = Math.atan2(dy,Math.abs(dx))*180/Math.PI;
  const rate = Math.max(0,Math.abs(angle)-CFG.SCROLL_DEAD_DEG)/(90-CFG.SCROLL_DEAD_DEG);
  return Math.round(Math.sign(angle)*rate*CFG.SCROLL_PPS*Math.min(dt,0.1)) || 0;
}

type Sample = { at: Point; time: number };
type Press = Sample & { origin: Point; kind: Contact; drag: boolean; right: boolean; released?: number };

export class Clicks {
  private history: Sample[] = [];
  private press?: Press;
  private pending?: Sample;
  private armed = false;
  get closed() { return this.press?.kind ?? null; }

  cancel(at: Point): Button[] {
    const drag = this.press?.drag;
    this.press = this.pending = undefined;
    this.history = [];
    this.armed = false;
    return drag ? [{action:'up',button:'left',at}] : [];
  }

  // Delay a single click so a native double never becomes a triple.
  flush(now: number): Button[] {
    if (!this.pending || this.press || now-this.pending.time <= CFG.DOUBLE_MS) return [];
    const {at} = this.pending;
    this.pending = undefined;
    return [{action:'click',button:'left',at}];
  }

  step(at: Point, kind: Contact, now: number, canArm = true) {
    const events = this.flush(now);
    let progress = 0;
    if (!kind && !this.press) {
      this.armed = canArm;
      this.history.push({at,time:now});
      while (this.history.length > 1 && this.history[1].time <= now-CFG.PINCH_LOOKBACK_MS) this.history.shift();
    }
    if (kind && this.armed && !this.press) {
      this.armed = false;
      this.press = {at:this.history[0]?.at ?? at,time:now,origin:at,kind,drag:false,right:false};
    }
    const p = this.press;
    if (!p) return {events,progress,at};
    if (!kind) p.released ??= now;
    else p.released = undefined;
    const age = (p.released ?? now)-p.time;
    const valid = age >= CFG.TRIGGER_MS;
    const finish = p.released !== undefined && now-p.released >= CFG.RELEASE_MS;
    const single = () => {
      if (this.pending) events.push({action:'click',button:'left',at:this.pending.at});
      this.pending = undefined;
    };
    if (valid && kind && !p.drag && !p.right && p.kind === 'trigger') {
      if (age >= CFG.DRAG_MS && distance(at,p.origin) >= CFG.DRAG_PX) {
        single();
        p.drag = true;
        events.push({action:'down',button:'left',at:p.at});
      } else if (age >= CFG.RIGHT_MS) {
        single();
        p.right = true;
        events.push({action:'click',button:'right',at:p.at});
      } else progress = age/CFG.RIGHT_MS;
    }
    if (finish) {
      if (p.drag) events.push({action:'up',button:'left',at});
      else if (valid && !p.right) {
        if (this.pending && distance(this.pending.at,p.at) <= CFG.DRAG_PX) {
          events.push({action:'double',button:'left',at:this.pending.at});
          this.pending = undefined;
        } else {
          single();
          this.pending = {at:p.at,time:p.released!};
        }
      }
      this.press = undefined;
      this.history = [{time:now,at:p.drag ? at : p.at}];
      this.armed = canArm;
    }
    return {events,progress,at:p.drag ? at : p.at};
  }

}
