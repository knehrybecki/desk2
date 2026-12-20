import type { Lips, MicLevel, MicState } from './types';
import { CFG } from './config';
import { slots, type Person } from './dock';
import { Hand, mapPoint } from './hands';
import { context2d, element, viewport, type Point, type Rect, type Size } from './shared';

export function handPoints(points:Point[],cursor:Point){
  const ys=points.map(p=>p.y);
  const scale=Math.max(1,CFG.HAND_MIN_PX/Math.max(1,Math.max(...ys)-Math.min(...ys)));
  return points.map(p=>({x:cursor.x+(p.x-points[8].x)*scale,y:cursor.y+(p.y-points[8].y)*scale}));
}

type Diagnostics = {
  awake: boolean; video: Size; fps: number; hands: readonly Hand[]; iconCount:number; person: Person; face: Rect | null;
  lips: Lips; micState: MicState; micLevel: MicLevel; error: string;
};

export class Diag {
  private readonly canvas = element<HTMLCanvasElement>('diag');
  private readonly ctx = context2d(this.canvas);
  private readonly panel = element('diagpanel');
  private readonly fpsEl = element('fpsinfo');
  private updated = -Infinity;
  private enabled = CFG.DIAG;
  private requested = false;

  toggle(awake: boolean) {
    this.enabled = !(this.enabled && (awake || this.requested));
    this.requested = this.enabled;
    this.updated = -Infinity;
  }

  resize() {
    this.canvas.width = innerWidth;
    this.canvas.height = innerHeight;
  }

  draw(now: number, info: Diagnostics) {
    const { awake, video, fps, hands, person, face, lips, micState, micLevel, error } = info;
    const visible = this.enabled && (awake || this.requested);
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.panel.hidden = this.fpsEl.hidden = !visible;
    const screen = viewport();
    for (const hand of hands) {
      if (!hand.present || !hand.lm || !hand.pose) continue;
      if(!visible && !awake && hand.openT<=0) continue;
      const raw=hand.lm.map(point=>mapPoint(point,video,screen));
      const points=handPoints(raw,hand.cursor??hand.pos);
      if(awake || visible){
        ctx.globalCompositeOperation='lighter';
        points.forEach((p,k)=>{
          const tip=k>0 && k%4===0;
          const radius=tip?4:2.6;
          ctx.fillStyle='rgba(124,196,255,.22)';
          ctx.beginPath();
          ctx.arc(p.x,p.y,radius*2.6,0,7);
          ctx.fill();
          ctx.fillStyle=tip?'#e8f6ff':'#9cd2ff';
          ctx.beginPath();
          ctx.arc(p.x,p.y,radius,0,7);
          ctx.fill();
        });
        ctx.globalCompositeOperation='source-over';
      }
      if(visible){
        ctx.fillStyle = '#fff';
        ctx.font = '12px ui-monospace, Menlo, monospace';
        ctx.fillText(`${hand.pose.g}  szczyp ${hand.pose.pr.toFixed(2)}`, points[0].x + 12, points[0].y + 18);
      }
      if (!awake && hand.openT > 0) {
        ctx.strokeStyle = '#7cc4ff';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(raw[9].x, raw[9].y, 34, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, hand.openT / CFG.WAKE_HOLD_MS));
        ctx.stroke();
      }
    }
    if (!visible) return;
    if (face) {
      ctx.strokeStyle = 'rgba(255,210,74,.7)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(face.x, face.y, face.w, face.h);
    }
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = 'rgba(124,196,255,.45)';
    ctx.lineWidth = 1;
    for (const column of Object.values(slots(info.iconCount, screen))) {
      if(!column.length) continue;
      ctx.strokeRect(column[0].x - 10, column[0].y - 10, CFG.ICON + 20, column[column.length - 1].y - column[0].y + CFG.ICON + 20);
    }
    ctx.setLineDash([]);
    if (now - this.updated < 150) return;
    this.updated = now;
    const hand = hands.find((h) => h.present && h.pose);
    const pose = hand?.pose;
    const lines = [
      `kamera ${video.width}×${video.height}  ekran ${screen.width}×${screen.height}  ${fps} kl/s`,
      pose ? `dłoń: ${pose.g}  szczyp ${pose.pr.toFixed(2)} (wł. <${CFG.PINCH_ON} / wył. >${CFG.PINCH_OFF})  palce ${pose.ext.map((e) => e.toFixed(2)).join(' ')}` : 'dłoń: brak',
      hand ? `rozmiar dłoni ${Math.round(hand.size)} px  otwarta ${Math.round(hand.openT)}/${CFG.WAKE_HOLD_MS} ms  pięść ${Math.max(0, Math.round(hand.fistT))}/${CFG.FIST_HOLD_MS} ms` : '',
      `osoba (${person.src}): szer. twarzy ${Math.round(person.fw)} px  dock ${info.iconCount}  ${awake ? 'obudzony' : 'uśpiony'}`,
      `usta: ${lips.faceVisible ? (lips.moving ? 'ruch' : 'bez ruchu') + ' ' + lips.openness.toFixed(2) : 'brak twarzy'} · bramka ${{ open: 'otwarta', closed: 'zamknięta', 'no-face': 'brak twarzy' }[micLevel.lipsGate]}`,
      `mikrofon: ${micState}  poziom ${micLevel.rms.toFixed(3)} / próg ${micLevel.thr.toFixed(3)}${micLevel.muted ? ' (wyciszony)' : ''}`,
    ];
    this.panel.textContent = lines.filter(Boolean).join('\n');
    if (error) {
      const row = document.createElement('span');
      row.className = 'err';
      row.textContent = '\nbłąd: ' + error;
      this.panel.appendChild(row);
    }
    this.fpsEl.textContent = fps + ' kl/s';
  }
}
