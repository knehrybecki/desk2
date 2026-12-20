import type { Mode } from './types';
import { CFG } from './config';

export const back = (mode: Mode):Mode => mode==='overview'?'desk':'asleep';

export class Palms {
  private gap?:number;
  private swing?:{x:number;sign:number;turns:number;since:number;id:number};

  step(hands:{i:number;x:number}[],mode:Mode,width:number,now:number):Mode|undefined {
    if(hands.length!==2) this.gap=undefined;
    if(hands.length!==1) this.swing=undefined;
    if(hands.length===2){
      const gap=Math.abs(hands[1].x-hands[0].x);
      this.gap??=gap;
      const delta=(gap-this.gap)/width;
      if(mode==='desk' && delta>CFG.SPREAD || mode==='overview' && delta < -CFG.SPREAD){
        this.gap=gap;
        return mode==='desk'?'overview':'desk';
      }
      this.gap=mode==='desk'?Math.min(this.gap,gap):Math.max(this.gap,gap);
    }
    if(hands.length===1){
      const {x,i}=hands[0];
      const s=this.swing;
      if(!s || now-s.since>CFG.WAVE_MS || s.id!==i){
        this.swing={x,sign:0,turns:0,since:now,id:i};
        return;
      }
      const dx=x-s.x;
      if(Math.sign(dx)===s.sign) s.x=x;
      else if(Math.abs(dx)>=width*CFG.WAVE_SWING){
        if(s.sign) s.turns++;
        s.sign=Math.sign(dx);
        s.x=x;
        if(s.turns>=2){
          this.swing=undefined;
          return 'asleep';
        }
      }
    }
  }
}
