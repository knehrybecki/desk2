import type { CoffeeLevel, CoffeeStatus } from "@desk2/protocol";

/**
 * New Desk 2.0 gestures from Glos.dc.html (group F: "Kawa i blokada"):
 * - F1 "kawa": fist followed by cup pose held for 1 s -> cycles coffee via api.coffeeSet.
 * - F2 "blokada": open palm covering the camera for 1 s -> locks via api.lockDesk.
 * - F3 "Odblokowanie twarzą": UI only for now (owner face enrolment comes later).
 *   Never unlock the desk from a gesture.
 */
export const DESK_GATE = {
  KAWA_HOLD_MS: 1000,
  KAWA_FROM_FIST_MS: 1200,
  LOCK_HOLD_MS: 1000,
  COOLDOWN_MS: 2000,
  COVER_SIZE_RATIO: 0.45,
  CUP_EXT_MIN: 0.85,
  CUP_EXT_MAX: 1.25,
  CUP_THUMB_GAP_MIN: 0.35,
} as const;

export type CupPoseInput = {
  fist: boolean;
  open: boolean;
  point: boolean;
  v: boolean;
  rawPinch: boolean;
  pr: number;
};

/** Cup-shaped hand (fingers partially curled, thumb open away from index tip). */
export function isCupPose(pose: CupPoseInput, ext: readonly number[]): boolean {
  if (pose.fist || pose.open || pose.point || pose.v || pose.rawPinch) return false;
  if (ext.length < 4 || pose.pr <= DESK_GATE.CUP_THUMB_GAP_MIN) return false;
  return ext.every((e) => e >= DESK_GATE.CUP_EXT_MIN && e <= DESK_GATE.CUP_EXT_MAX);
}

/** Open palm held close to the lens, covering a large share of the frame height. */
export function isCameraCover(open: boolean, palmSizePx: number, frameHeight: number): boolean {
  if (!open || frameHeight <= 0) return false;
  return palmSizePx / frameHeight >= DESK_GATE.COVER_SIZE_RATIO;
}

/** Fist then cup pose held for 1 s: returns true once, then enters cooldown. */
export class KawaGate {
  private t = 0;
  private armed = false;
  private fistAt = -Infinity;

  get progress(): number {
    return this.armed && this.t > 0 ? Math.min(1, this.t / DESK_GATE.KAWA_HOLD_MS) : 0;
  }

  step(fist: boolean, cup: boolean, now: number, dtMs: number): boolean {
    if (fist) this.fistAt = now;
    if (this.t < 0) {
      this.t = Math.min(0, this.t + dtMs);
      return false;
    }
    if (!cup) {
      this.t = 0;
      this.armed = false;
      return false;
    }
    if (this.t === 0 && !this.armed) {
      this.armed = now - this.fistAt <= DESK_GATE.KAWA_FROM_FIST_MS;
      if (!this.armed) return false;
    }
    this.t += dtMs;
    if (this.t >= DESK_GATE.KAWA_HOLD_MS) {
      this.t = -DESK_GATE.COOLDOWN_MS;
      this.armed = false;
      return true;
    }
    return false;
  }
}

/** Open palm covering the camera for 1 s: returns true once, then enters cooldown. */
export class LockGate {
  private t = 0;

  get progress(): number {
    return this.t > 0 ? Math.min(1, this.t / DESK_GATE.LOCK_HOLD_MS) : 0;
  }

  step(covering: boolean, dtMs: number): boolean {
    if (this.t < 0) {
      this.t = Math.min(0, this.t + dtMs);
      return false;
    }
    if (!covering) {
      this.t = 0;
      return false;
    }
    this.t += dtMs;
    if (this.t >= DESK_GATE.LOCK_HOLD_MS) {
      this.t = -DESK_GATE.COOLDOWN_MS;
      return true;
    }
    return false;
  }
}

/** Matches Shell.tsx coffee cycle: off -> awake (1 h) -> lid -> off. */
export function nextCoffeeLevel(current: CoffeeLevel): CoffeeLevel {
  if (current === "off") return "awake";
  if (current === "awake") return "lid";
  return "off";
}

export async function cycleCoffee(
  getStatus: () => Promise<CoffeeStatus>,
  setCoffee: (level: CoffeeLevel) => Promise<CoffeeStatus>,
): Promise<CoffeeStatus> {
  const status = await getStatus();
  return setCoffee(nextCoffeeLevel(status.level));
}

export function triggerDeskLock(lockDesk: () => Promise<void>): Promise<void> {
  return lockDesk();
}
