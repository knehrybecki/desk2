import { noopPointerSink, type Mode, type PointerSink } from './types';
import type { Button } from './clicks';
import { distance, type Point } from './shared';

export const route = (mode: Mode, local: boolean) => mode === 'asleep' ? 'off' : local ? 'desk' : 'mac';
export const shouldMove = (last:Point|undefined, next:Point, elapsed:number) =>
  elapsed >= 1000/60 && (!last || distance(last,next) >= 1);

type Input = {at:Point; button?:Button; scroll?:number };

// Coalesce moves, but preserve move → button ordering across asynchronous IPC.
export class NativePointer {
  private queue: Input[] = [];
  private busy = false;
  private lastMove = -Infinity;
  private generation = 0;
  position?:Point;

  constructor(private enabled:()=>boolean,private error:(e:unknown)=>void,private sink:PointerSink=noopPointerSink) {}

  send(input:Input) {
    if (!this.enabled()) return;
    const tail=this.queue.at(-1);
    if (tail && !tail.button && !tail.scroll && !input.button && !input.scroll) this.queue.pop();
    this.queue.push(input);
    void this.drain();
  }

  reset() {
    this.generation++;
    this.queue=[];
    this.position=undefined;
  }

  get idle() {return !this.busy && !this.queue.length;}

  private async drain() {
    if (this.busy) return;
    this.busy=true;
    try {
      while(this.queue.length && this.enabled()) {
        const {at,button,scroll}=this.queue[0];
        const epoch=this.generation;
        const elapsed=performance.now()-this.lastMove;
        if (shouldMove(this.position,at,Infinity) && elapsed < 1000/60) {
          await new Promise(resolve=>setTimeout(resolve,Math.ceil(1000/60-elapsed)));
          continue;
        }
        this.queue.shift();
        if (shouldMove(this.position,at,elapsed)) {
          this.lastMove=performance.now();
          await this.sink.pointerMove(at);
          if (epoch!==this.generation || !this.enabled()) continue;
          this.position=at;
        }
        if (button) await this.sink.pointerButton(button);
        if (scroll) await this.sink.pointerScroll(scroll);
      }
    } catch(e) {
      this.queue=[];
      this.error(e);
    } finally { this.busy=false; }
  }
}
