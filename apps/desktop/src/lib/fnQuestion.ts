// The held-Fn question: everything said between key-down and key-up (plus a short grace) is one question.
// The recognizer closes a segment after a pause, so one hold can produce several finals.
import type { ScreenCapture } from "@desk2/protocol";

/** After the key went up (or after a late final) wait this long for more finals, then send. */
export const FN_GRACE_MS = 900;
/** A held-Fn question is dropped when no transcript arrives this long after the key went up. */
export const FN_FINAL_WAIT_MS = 20_000;

export interface FnQuestionDeps {
  send(text: string, shot: ScreenCapture | null): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
  /** Called once a released question finishes (sent or ended empty without anything to send). */
  onDone?: () => void;
}

export class FnQuestion {
  private phase: "idle" | "held" | "released" = "idle";
  private finals: string[] = [];
  private shot: ScreenCapture | null = null;
  private timer: unknown = null;
  private gen = 0;
  private holdId: number | null = null;
  private untaggedBlocked = false;

  constructor(private deps: FnQuestionDeps) {}

  /** True from key-down until the question was sent or dropped. */
  get pending(): boolean {
    return this.phase !== "idle";
  }

  /** Key down. Returns a token for `setShot`. */
  press(holdId?: number): number {
    const awaitingPreviousFinal = this.phase === "released";
    this.drop();
    this.phase = "held";
    this.holdId = holdId ?? null;
    this.untaggedBlocked = awaitingPreviousFinal;
    return ++this.gen;
  }

  setShot(token: number, shot: ScreenCapture): void {
    if (token === this.gen && this.phase !== "idle") this.shot = shot;
  }

  /** Key up. Returns true when a matching held question transitioned to released. */
  release(holdId?: number): boolean {
    if (this.phase !== "held") return false;
    if (holdId !== undefined && this.holdId !== null && holdId !== this.holdId) return false;
    this.phase = "released";
    this.arm(this.finals.length ? FN_GRACE_MS : FN_FINAL_WAIT_MS);
    return true;
  }

  /** A transcript segment. Returns false when no question is pending (the caller handles it otherwise). */
  final(raw: string, holdId?: number): boolean {
    if (this.phase === "idle") return false;
    if (holdId !== undefined) {
      if (this.holdId === null || holdId !== this.holdId) return true;
    } else if (this.untaggedBlocked) {
      // A previous hold was still awaiting its final when this hold began:
      // never pair an untagged transcript with the newer screenshot.
      return true;
    }
    const text = raw.trim();
    if (text) this.finals.push(text);
    if (this.phase === "released") {
      if (this.finals.length) this.arm(FN_GRACE_MS);
      else if (!text) {
        this.drop();
        this.deps.onDone?.();
      }
    }
    return true;
  }

  drop(): void {
    this.clear();
    this.phase = "idle";
    this.finals = [];
    this.shot = null;
    this.holdId = null;
    this.untaggedBlocked = false;
  }

  private clear(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  private arm(ms: number): void {
    this.clear();
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      this.flush();
    }, ms);
  }

  private flush(): void {
    const text = this.finals.join(" ");
    const shot = this.shot;
    this.drop();
    if (text) this.deps.send(text, shot);
    this.deps.onDone?.();
  }
}
