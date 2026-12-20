import { describe, expect, it } from "vitest";
import { FACE_UNLOCK, FaceUnlockTrigger, faceLooksAtScreen, faceUnlockCameraWanted } from "./faceUnlockModel";

/** Feeds a look every 50 ms from `from` to `to` (ms); returns the first "unlock" time or null. */
function look(t: FaceUnlockTrigger, from: number, to: number, looking = true): number | null {
  for (let now = from; now <= to; now += 50) if (t.update(now, looking) === "unlock") return now;
  return null;
}

describe("face unlock trigger", () => {
  it("opens the prompt after a steady look of about 1 s, once", () => {
    const t = new FaceUnlockTrigger();
    expect(look(t, 0, 900)).toBeNull();
    expect(t.update(1000, true)).toBe("unlock");
    expect(look(t, 1050, 5000)).toBeNull();
  });

  it("restarts the timer when the face is gone longer than the grace", () => {
    const t = new FaceUnlockTrigger();
    look(t, 0, 800);
    look(t, 850, 1300, false);
    expect(look(t, 1350, 2200)).toBeNull();
    expect(look(t, 2250, 2400)).not.toBeNull();
  });

  it("survives a short detector flicker", () => {
    const t = new FaceUnlockTrigger();
    look(t, 0, 500);
    look(t, 550, 700, false);
    expect(look(t, 750, 1200)).not.toBeNull();
  });

  it("never opens a second prompt while one is open, and waits 10 s after a cancel", () => {
    const t = new FaceUnlockTrigger();
    expect(look(t, 0, 1000)).toBe(1000);
    expect(t.begin()).toBe(false);
    t.finish(5000, false);
    expect(look(t, 5000, 5000 + FACE_UNLOCK.COOLDOWN_MS - 100)).toBeNull();
    expect(look(t, 15000, 17000)).not.toBeNull();
  });

  it("a finished success needs no cooldown and the manual button shares the single slot", () => {
    const t = new FaceUnlockTrigger();
    expect(t.begin()).toBe(true);
    expect(look(t, 0, 3000)).toBeNull();
    t.finish(3000, true);
    expect(look(t, 3050, 4200)).not.toBeNull();
  });

  it("reset forgets a running timer", () => {
    const t = new FaceUnlockTrigger();
    look(t, 0, 800);
    t.reset();
    expect(look(t, 850, 1500)).toBeNull();
  });

  it("camera only when on, locked and the OS can verify (not Linux)", () => {
    expect(faceUnlockCameraWanted(true, true, true)).toBe(true);
    expect(faceUnlockCameraWanted(false, true, true)).toBe(false);
    expect(faceUnlockCameraWanted(true, false, true)).toBe(false);
    expect(faceUnlockCameraWanted(true, true, false)).toBe(false);
  });

  it("counts only a face turned towards the screen", () => {
    expect(faceLooksAtScreen(null)).toBe(false);
    expect(faceLooksAtScreen([{ x: 0.5, y: 0.5 }])).toBe(false);
    const face = (noseX: number) => {
      const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
      lm[234] = { x: 0.3, y: 0.5 };
      lm[454] = { x: 0.7, y: 0.5 };
      lm[10] = { x: 0.5, y: 0.3 };
      lm[152] = { x: 0.5, y: 0.7 };
      lm[1] = { x: noseX, y: 0.5 };
      return lm;
    };
    expect(faceLooksAtScreen(face(0.5))).toBe(true);
    expect(faceLooksAtScreen(face(0.68))).toBe(false);
  });
});
