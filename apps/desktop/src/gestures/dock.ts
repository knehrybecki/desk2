import { APPS, CFG, type AppId } from './config';
import { clamp, element, Spring, viewport, type Point, type Size } from './shared';
import { noopDockAppsSink, noopSfx, type App, type DockAppsSink, type SfxFn } from './types';

type Side = 'l'|'r';
const write = { name:'Pisz', icon:'✐', color:'#e0a800' };
export type Person = { cx: number; cy: number; fw: number; fh: number; src: string };
type Burst = (x: number, y: number, n: number, options: {
  tx: number; ty: number; color: string; delay: number; jitter: number; life: number; speed: number;
}) => void;
export type DockIcon = {
  key: string; el: HTMLButtonElement; side: Side; idx: number; color: string;
  x: Spring; y: Spring; s: Spring; o: Spring;  delay: number;
};
export type DockDeps = { apps?: DockAppsSink; sfx?: SfxFn };

export function slots(count: number, {width,height}:Size): Record<Side,Point[]> {
  const total=Math.min(14,Math.max(2,count));
  const left=Math.max(2,Math.ceil(total/2));
  const spacing=Math.min(clamp(height*0.13,76,118),(height-CFG.ICON-32)/Math.max(left-1,1));
  const edge=Math.round(width*CFG.DOCK_EDGE);
  const column=(n:number,x:number)=>Array.from({length:n},(_,i)=>({
    x, y:(height-CFG.ICON)/2 + (i-(n-1)/2)*spacing,
  }));
  return {l:column(left,edge), r:column(total-left,width-edge-CFG.ICON)};
}

export class Dock {
  readonly icons: DockIcon[] = [];
  readonly person: Person = { cx: innerWidth / 2, cy: innerHeight * 0.34, fw: 220, fh: 260, src: 'domyślne' };
  private initialized = false;
  private awake = false;
  private flyOutAt = 0;
  private animation = 0;
  private loading=false;
  private readonly apps: DockAppsSink;
  private readonly sfx: SfxFn;

  constructor(deps: DockDeps = {}){
    this.apps = deps.apps ?? noopDockAppsSink;
    this.sfx = deps.sfx ?? noopSfx;
    this.add('claude',APPS.claude);
    this.add('write',write);
  }

  private add(key:string,item:{name:string;icon:string;color:string},app?:App){
    const el=document.createElement('button');
    el.type='button';
    el.className='icon';
    el.inert=true;
    el.tabIndex=-1;
    el.style.opacity='0';
    el.setAttribute('aria-label',item.name);
    if(app){
      el.dataset.bundle=app.bundleId;
      const image=document.createElement('img');
      image.alt='';
      image.src='data:image/png;base64,'+app.iconPng;
      image.draggable=false;
      el.append(image);
    }else{
      if(key==='write') el.dataset.act='write';
      else el.dataset.app=key;
      el.textContent=item.icon;
      el.style.color=item.color;
    }
    const tip=document.createElement('span');
    tip.className='tip';
    tip.textContent=item.name;
    const badge=document.createElement('i');
    badge.className='badge';
    el.append(badge,tip);
    const icon:DockIcon={key,el,side:'l',idx:this.icons.length,color:item.color,delay:0,
      x:new Spring(-200,120,14),y:new Spring(-200,120,14),s:new Spring(0.2,150,13),o:new Spring(0,90,16)};
    this.icons.push(icon);
    element('dockL').append(el);
    return icon;
  }

  async refresh(){
    if(this.loading) return;
    this.loading=true;
    try{
      const {apps}=await this.apps.appsList();
      const list=[...new Map(apps.filter(a=>a.bundleId).map(a=>[a.bundleId,a])).values()].slice(0,12);
      const old=this.icons.splice(2);
      for(const app of list){
        const key='app:'+app.bundleId;
        let icon=old.find(i=>i.key===key);
        if(icon) this.icons.push(icon);
        else icon=this.add(key,{name:app.name,icon:'',color:'#9cd2ff'},app);
        icon.el.classList.toggle('running',app.running);
      }
      for(const icon of old) if(!this.icons.includes(icon)) icon.el.remove();
      const left=slots(this.icons.length,viewport()).l.length;
      this.icons.forEach((icon,i)=>{
        icon.side=i<left?'l':'r';
        icon.idx=i<left?i:i-left;
        const box=element(i<left?'dockL':'dockR');
        if(icon.el.parentElement!==box) box.append(icon.el);
      });
    }finally{this.loading=false;}
  }

  updatePerson(next: Person, dt: number) {
    if (!this.initialized) {
      Object.assign(this.person, next);
      this.initialized = true;
      return;
    }
    const alpha = 1 - Math.exp(-dt / CFG.DOCK_TAU);
    for (const key of ['cx', 'cy', 'fw', 'fh'] as const) this.person[key] += (next[key] - this.person[key]) * alpha;
    this.person.src = next.src;
  }

  icon(key: string) {
    return this.icons.find((icon) => icon.key === key);
  }

  badge(id: AppId, visible: boolean) {
    const badge = this.icon(id)?.el.querySelector<HTMLElement>('.badge');
    if (badge) badge.style.display = visible ? 'block' : 'none';
  }

  setOn(id: AppId | 'write', on: boolean) {
    this.icon(id)?.el.classList.toggle('on', on);
  }

  wake(from: Point, now: number, burst: Burst) {
    this.awake = true;
    const animation = ++this.animation;
    const positions = slots(this.icons.length, viewport());
    const size = CFG.ICON;
    this.icons.forEach((icon) => {
      const order = icon.idx * 2 + (icon.side === 'r' ? 1 : 0);
      const delay = 140 + order * 70;
      const target = positions[icon.side][icon.idx];
      icon.x.snap(from.x - size / 2 + (icon.side === 'l' ? -30 : 30));
      icon.y.snap(from.y - size / 2);
      icon.s.snap(0.12);
      icon.o.snap(0);
      icon.delay = now + delay;
      burst(from.x, from.y, 22, {
        tx: target.x + size / 2, ty: target.y + size / 2, color: icon.color,
        delay: delay - 120, jitter: 120, life: 1.0, speed: 220,
      });
      setTimeout(() => {
        if (animation === this.animation) this.sfx('whoosh', { pan: icon.side === 'l' ? -0.7 : 0.7 });
      }, delay);
    });
  }

  sleep(now: number, hasCards: boolean) {
    this.awake = false;
    this.animation++;
    this.flyOutAt = now + (hasCards ? 180 : 0);
    this.icons.forEach((icon) => {
      icon.el.inert = true;
      icon.el.tabIndex = -1;
    });
  }

  step(dt: number, now: number) {
    const positions = slots(this.icons.length, viewport());
    for (const icon of this.icons) {
      const target = positions[icon.side][icon.idx];
      if (!this.awake && now >= this.flyOutAt) {
        icon.x.t = icon.side === 'l' ? -CFG.ICON - 40 : innerWidth + 40;
        icon.y.t = target.y;
        icon.s.t = 0.6;
        icon.o.t = 0;
      } else if (this.awake && now >= icon.delay) {
        if (icon.delay) icon.x.vel += icon.side === 'l' ? -400 : 400;
        icon.delay = 0;
        icon.x.t = target.x;
        icon.y.t = target.y;
        icon.s.t = 1;
        icon.o.t = 1;
      }
      icon.x.step(dt);
      icon.y.step(dt);
      icon.s.step(dt);
      icon.o.step(dt);
      const opacity = clamp(icon.o.v, 0, 1);
      icon.el.style.transform = `translate(${icon.x.v.toFixed(1)}px,${icon.y.v.toFixed(1)}px) scale(${Math.max(0.05, icon.s.v).toFixed(3)})`;
      icon.el.style.opacity = opacity.toFixed(3);
      const interactive = this.awake && opacity > 0.3;
      icon.el.style.pointerEvents = interactive ? 'auto' : 'none';
      icon.el.inert = !this.awake || opacity <= 0.3;
      icon.el.tabIndex = interactive ? 0 : -1;
    }
  }
}
