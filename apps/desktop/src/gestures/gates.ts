// Bramki gestów (port proto/public/gates.js). Źródło: log sesji właściciela 2026-12-17 — luźno zgięta,
// opuszczona ręka była brana za pięść. Gest trzymany liczy się tylko, gdy zaczął się zaraz po wyraźnie innej pozie.
export const GATE = {
  FIST_HOLD_MS: 1000,     // bezpiecznik: pięść trzymana 1 s (GESTY C5)
  FIST_FROM_OPEN_MS: 900, // pięść liczy się tylko, gdy zaczęła się najwyżej tyle po wyprostowanej dłoni
  OPENISH_EXT: 1.05,
  COOLDOWN_MS: 1500,
  THUMB_HOLD_MS: 500,     // kciuk w górę / w dół (GESTY C3, C4)
};

export const isOpenish = (ext: readonly number[]) => ext[1] > GATE.OPENISH_EXT && ext[2] > GATE.OPENISH_EXT - 0.05;

/** Świadome zaciśnięcie pięści: true raz, po FIST_HOLD_MS, tylko gdy pięść zaczęła się zaraz po otwartej dłoni. */
export class FistGate {
  private t = 0;
  private armed = false;
  private openAt = -Infinity;
  get progress() { return this.armed && this.t > 0 ? Math.min(1, this.t / GATE.FIST_HOLD_MS) : 0; }
  step(fist: boolean, ext: readonly number[], now: number, dtMs: number): boolean {
    if (isOpenish(ext)) this.openAt = now;
    if (this.t < 0) { this.t = Math.min(0, this.t + dtMs); return false; }
    if (!fist) { this.t = 0; this.armed = false; return false; }
    if (this.t === 0 && !this.armed) {
      this.armed = now - this.openAt <= GATE.FIST_FROM_OPEN_MS;
      if (!this.armed) return false;
    }
    this.t += dtMs;
    if (this.t >= GATE.FIST_HOLD_MS) { this.t = -GATE.COOLDOWN_MS; this.armed = false; return true; }
    return false;
  }
}

/** Poza trzymana przez ms: true raz; kolejny raz dopiero po puszczeniu pozy. */
export class Hold {
  private since?: number;
  private fired = false;
  constructor(private ms: number) {}
  progress(now: number) { return this.since === undefined || this.fired ? 0 : Math.min(1, (now - this.since) / this.ms); }
  step(on: boolean, now: number): boolean {
    if (!on) { this.since = undefined; this.fired = false; return false; }
    this.since ??= now;
    if (!this.fired && now - this.since >= this.ms) { this.fired = true; return true; }
    return false;
  }
}
