export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Rect = { x: number; y: number; w: number; h: number };

export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const viewport = (): Size => ({ width: innerWidth, height: innerHeight });
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error('Brak elementu #' + id);
  return found as T;
}

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Brak kontekstu Canvas 2D');
  return context;
}

export class Spring {
  t: number;
  vel = 0;

  constructor(public v: number, public k: number, private readonly damping: number) {
    this.t = v;
  }

  snap(value: number) {
    this.v = this.t = value;
    this.vel = 0;
  }

  step(dt: number) {
    const force = -this.k * (this.v - this.t) - this.damping * this.vel;
    this.vel += force * dt;
    this.v += this.vel * dt;
  }
}
