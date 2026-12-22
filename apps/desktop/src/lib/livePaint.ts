// The three looks of a live conversation, painted on a canvas over the window. Approved mockup:
// claude.ai artifact A8uCJUqkA7GVM6oj894At3, page "Wow" (A Zorza, B Kula, C Fala).
import type { LiveLook } from "./voiceDefaults";

export interface LiveFrame {
  /** Seconds since the conversation began. */
  t: number;
  /** 0 to 1: the light comes in. */
  on: number;
  /** 0 to 1, already smoothed. */
  level: number;
  thinking: boolean;
  w: number;
  h: number;
  /** Where the light of Zorza begins: the microphone in the bar. */
  from: { x: number; y: number };
}
type Rgb = readonly [number, number, number];

const COLORS: readonly Rgb[] = [[56, 189, 248], [129, 140, 248], [52, 211, 153], [167, 139, 250]];
const INKS: readonly Rgb[] = [[14, 116, 220], [109, 60, 246], [16, 185, 129], [56, 189, 248], [192, 80, 240]];
const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a))})`;

/** Kula stands this high above the bottom of the window; the words go above it. */
const ORB_ABOVE = 174;
const WAVE_ABOVE = 112;

function glow(c: CanvasRenderingContext2D, x: number, y: number, r: number, color: Rgb, a: number): void {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, rgba(color, a));
  g.addColorStop(0.45, rgba(color, a * 0.35));
  g.addColorStop(1, rgba(color, 0));
  c.fillStyle = g;
  c.fillRect(x - r, y - r, r * 2, r * 2);
}

let mask: HTMLCanvasElement | null = null;
/** What stays free of light: everything but a soft band `wide` px deep along the edges. */
function middle(wide: number, w: number, h: number): HTMLCanvasElement | null {
  mask ??= document.createElement("canvas");
  mask.width = Math.max(1, Math.round(w / 4));
  mask.height = Math.max(1, Math.round(h / 4));
  const c = mask.getContext("2d");
  if (!c) return null;
  const fade = (length: number, g: CanvasGradient) => {
    for (let i = 0; i <= 8; i++) {
      const depth = i / 8;
      const at = Math.min(0.5, (depth * wide * 1.6) / length);
      const dark = `rgba(0,0,0,${1 - (1 - depth) ** 2.6})`;
      g.addColorStop(at, dark);
      g.addColorStop(1 - at, dark);
    }
    return g;
  };
  c.fillStyle = fade(w, c.createLinearGradient(0, 0, mask.width, 0));
  c.fillRect(0, 0, mask.width, mask.height);
  c.globalCompositeOperation = "destination-in";
  c.fillStyle = fade(h, c.createLinearGradient(0, 0, 0, mask.height));
  c.fillRect(0, 0, mask.width, mask.height);
  return mask;
}

function zorza(c: CanvasRenderingContext2D, f: LiveFrame): void {
  const { t, on, level, w, h, from } = f;
  // The light runs around the window from the microphone.
  const reach = 1 - (1 - Math.min(1, t / 1.2)) ** 2;
  c.beginPath();
  c.arc(from.x, from.y, 20 + reach * Math.hypot(w, h), 0, Math.PI * 2);
  c.clip();
  const ring = (alpha: number) => {
    const g = c.createConicGradient(t * 0.7, w / 2, h / 2);
    for (let i = 0; i <= 16; i++) {
      const k = i % 16;
      const breath = 0.62 + 0.38 * Math.sin(t * 2.4 + k * 2.2);
      g.addColorStop(i / 16, rgba(COLORS[Math.floor(k / 2) % 4], alpha * breath * on));
    }
    return g;
  };
  c.fillStyle = ring(0.5 + level * 0.35);
  c.fillRect(0, 0, w, h);
  const dark = middle(Math.min(40 + level * 85, Math.min(w, h) / 3.2), w, h);
  if (dark) {
    c.globalCompositeOperation = "destination-out";
    c.drawImage(dark, 0, 0, w, h);
    c.globalCompositeOperation = "lighter";
  }
  c.strokeStyle = ring(0.95);
  c.lineWidth = 1.6 + level * 2.4;
  c.beginPath();
  c.roundRect(1.5, 1.5, w - 3, h - 3, 11);
  c.stroke();
}

function kula(c: CanvasRenderingContext2D, f: LiveFrame, x: number, y: number, size: number): void {
  const { t, on, level, thinking } = f;
  const r = size * (1 + level * 0.28) * (1 - (1 - on) ** 3);
  if (r < 1) return;
  glow(c, x, y, r * 3.4, COLORS[thinking ? 3 : 0], 0.4 * on);
  glow(c, x, y, r * 2.3, COLORS[1], 0.36 * on);
  const drop = (grow: number, wobble: number, phase: number) => {
    c.beginPath();
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * Math.PI * 2;
      const wave = (Math.sin(a * 3 + t * 1.9 + phase) + Math.sin(a * 5 - t * 2.6 + phase) * 0.55) * wobble * (size / 56);
      const q = r * grow + wave * (0.35 + level);
      if (i) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  };
  c.save();
  drop(1, 3.2, 0);
  c.globalCompositeOperation = "source-over";
  c.fillStyle = `rgba(10,18,44,${on})`;
  c.fill();
  c.clip();
  c.globalCompositeOperation = "lighter";
  const speed = thinking ? 3.2 : 1.1;
  INKS.forEach((ink, i) => {
    const a = t * speed * (i % 2 ? 1 : -0.8) + i * 1.26;
    const q = r * (0.6 + 0.16 * Math.sin(t * 1.3 + i));
    glow(c, x + Math.cos(a) * q, y + Math.sin(a) * q, r * 1.15, ink, 0.85 * on);
  });
  glow(c, x - r * 0.38, y - r * 0.5, r * 0.55, [255, 255, 255], 0.5 * on);
  glow(c, x + r * 0.3, y + r * 0.95, r * 0.7, [125, 211, 252], 0.4 * on);
  c.restore();
  for (let k = 0; k < 3; k++) {
    drop(1.1 + k * 0.12 * (0.6 + level), 4 + k * 1.6, k * 2.1);
    c.strokeStyle = rgba(COLORS[k], (0.5 - k * 0.13) * on);
    c.lineWidth = 1.4;
    c.stroke();
  }
}

function fala(c: CanvasRenderingContext2D, f: LiveFrame, base: number, scale: number): void {
  const { t, on, level, w, h } = f;
  const amp = (16 + level * 58) * on * scale;
  glow(c, w / 2, h - 10 * scale, Math.min(560, w * 0.47), COLORS[1], 0.2 * on);
  const step = Math.max(2, w / 150);
  for (let k = 0; k < 16; k++) {
    const p = k / 15;
    c.beginPath();
    for (let x = 0; x <= w + step; x += step) {
      const u = Math.min(1, x / w);
      const calm = Math.sin(Math.PI * u) ** 2.2;
      const y = base
        + Math.sin(u * 7 + t * 2.1 + p * 1.9) * amp * calm * (0.25 + p * 0.75)
        + Math.sin(u * 15 - t * 3 + p * 3) * amp * 0.26 * calm;
      if (x) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    const g = c.createLinearGradient(0, 0, w, 0);
    const a = on * (0.16 + 0.5 * p);
    g.addColorStop(0, rgba(COLORS[0], 0));
    g.addColorStop(0.25, rgba(COLORS[0], a));
    g.addColorStop(0.5, rgba(COLORS[1], a));
    g.addColorStop(0.75, rgba(COLORS[2], a));
    g.addColorStop(1, rgba(COLORS[2], 0));
    c.strokeStyle = g;
    c.lineWidth = k === 15 ? 2.6 : 1.1;
    c.stroke();
  }
}

/** `small`: the preview in the settings, where the drop and the wave stand in the middle. */
export function paintLive(c: CanvasRenderingContext2D, look: LiveLook, f: LiveFrame, small = false): void {
  c.clearRect(0, 0, f.w, f.h);
  c.save();
  c.globalCompositeOperation = "lighter";
  if (look === "kula") kula(c, f, f.w / 2, small ? f.h / 2 : f.h - ORB_ABOVE, small ? f.h * 0.22 : 56);
  else if (look === "fala") fala(c, f, small ? f.h / 2 : f.h - WAVE_ABOVE, small ? f.h / 170 : 1);
  else zorza(c, f);
  c.restore();
}
