// Pure rules for "Twarz do odblokowania" (no DOM, no MediaPipe). A face looking at the screen only
// TRIGGERS the system authentication (Touch ID / Windows Hello); our own code never matches faces,
// and nothing else (gesture, voice, photo) unlocks.
import { gazeFeatures } from "./gaze";

export const FACE_UNLOCK = {
  /** The face must look at the screen this long without a break before the prompt opens. */
  STEADY_MS: 1000,
  /** A face lost for less than this does not restart the timer (detector flicker). */
  LOST_GRACE_MS: 300,
  /** After a cancel or failure no new prompt for this long. */
  COOLDOWN_MS: 10_000,
  /** Max head turn (nose offset from the face centre, in face widths / heights) that still counts as looking. */
  MAX_YAW: 0.12,
  MAX_PITCH: 0.18,
} as const;

/** The camera is on only while Desk is locked, the setting is on and the system can verify the owner (not Linux). */
export const faceUnlockCameraWanted = (enabled: boolean, locked: boolean, canVerify: boolean): boolean => enabled && locked && canVerify;

/** True when the 478 FaceLandmarker points show a face turned roughly towards the screen. */
export function faceLooksAtScreen(landmarks: readonly { x: number; y: number }[] | null | undefined): boolean {
  const f = gazeFeatures(landmarks);
  return !!f && Math.abs(f[1]) <= FACE_UNLOCK.MAX_YAW && Math.abs(f[2]) <= FACE_UNLOCK.MAX_PITCH;
}

export class FaceUnlockTrigger {
  private since: number | null = null;
  private lastLook = -Infinity;
  private prompting = false;
  private cooldownUntil = -Infinity;

  /** Feed one camera frame. Returns "unlock" exactly once per steady look; the caller then runs the system prompt. */
  update(now: number, looking: boolean): "unlock" | null {
    if (looking) {
      if (this.since === null || now - this.lastLook > FACE_UNLOCK.LOST_GRACE_MS) this.since = now;
      this.lastLook = now;
    } else if (this.since !== null && now - this.lastLook > FACE_UNLOCK.LOST_GRACE_MS) {
      this.since = null;
    }
    if (!looking || this.since === null || this.prompting || now < this.cooldownUntil) return null;
    if (now - this.since < FACE_UNLOCK.STEADY_MS) return null;
    this.since = null;
    return this.begin() ? "unlock" : null;
  }

  /** Claims the single prompt slot (also used by the manual button). False when a prompt is already open. */
  begin(): boolean {
    if (this.prompting) return false;
    this.prompting = true;
    return true;
  }

  /** The prompt closed. A cancel or failure starts the cooldown. */
  finish(now: number, ok: boolean): void {
    this.prompting = false;
    this.since = null;
    if (!ok) this.cooldownUntil = now + FACE_UNLOCK.COOLDOWN_MS;
  }

  /** Setting turned off or Desk unlocked: forget the timers. */
  reset(): void {
    this.since = null;
    this.lastLook = -Infinity;
  }
}
