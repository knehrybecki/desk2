// What a live conversation shows over Desk: the words, the loudness and the way of the assistant's cursor.
// The pictures themselves are in livePaint.ts.
import type { Screen } from "./nav";

export type LiveMode = "listening" | "speaking" | "thinking" | "muted";
export interface LiveCaption {
  role: "u" | "a";
  text: string;
}

const SPOKEN = /^(Ty|Claude|Codex|Antigravity): (.+)$/su;

/** Rust sends the words as "Ty: …" and "Claude: …"; every other text is a note about the state. */
export function nextCaption(prev: LiveCaption | null, ev: { mode?: string; text?: string }): LiveCaption | null {
  const text = ev.text?.trim() ?? "";
  const said = SPOKEN.exec(text);
  if (said) return { role: said[1] === "Ty" ? "u" : "a", text: said[2] };
  // "muted" with anything but the usual note is a reason why the voice does not work.
  if (ev.mode === "muted" && text && !/wycisz/i.test(text)) return { role: "a", text };
  return prev;
}

/** Reports older than this are from a microphone or a voice that has stopped. */
const FRESH_MS = 450;
/** The output is measured as RMS: normal speech is about 0.1 to 0.25. */
const OUTPUT_GAIN = 4;

/** How loud it is now, 0 to 1: the person while listening, the assistant while speaking. */
export class LiveLevel {
  private mic = { level: 0, at: -Infinity };
  private voice = { level: 0, at: -Infinity };

  heard(level: number, now: number): void {
    this.mic = { level, at: now };
  }
  played(level: number | null, now: number): void {
    this.voice = { level: Math.min(1, (level ?? 0) * OUTPUT_GAIN), at: now };
  }
  at(mode: LiveMode, now: number): number {
    if (mode === "listening") return now - this.mic.at < FRESH_MS ? this.mic.level : 0;
    if (mode === "speaking") {
      if (now - this.voice.at < FRESH_MS) return this.voice.level;
      // Codex and Antigravity play their voice themselves, so Desk cannot measure it.
      const t = now / 1000;
      return 0.2 + 0.45 * Math.abs(Math.sin(t * 5.3) * Math.sin(t * 2.1 + 1)) + 0.15 * Math.abs(Math.sin(t * 9.7));
    }
    return 0;
  }
}

export const LIVE_GUIDE_EVENT = "desk2:live-guide";
export const GUIDE_MS = 850;
let stages = 0;
/** LiveStage says that it is on the screen: only then there is a cursor to wait for. */
export function stageShown(): () => void {
  stages += 1;
  return () => { stages -= 1; };
}

export const prefersStill = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The cursor of the assistant flies to the button of a screen in the rail. Resolves when it is there. */
export async function guideTo(screen: Screen): Promise<void> {
  if (!stages || document.hidden || prefersStill()) return;
  const button = document.querySelector<HTMLElement>(`[data-screen="${screen}"]`) ?? document.querySelector<HTMLElement>("[data-screen-more]");
  const box = button?.getBoundingClientRect();
  if (!button || !box?.width) return;
  window.dispatchEvent(new CustomEvent(LIVE_GUIDE_EVENT, { detail: { x: box.left + box.width / 2, y: box.top + box.height / 2 } }));
  await new Promise((resolve) => setTimeout(resolve, GUIDE_MS));
  button.animate?.(
    [{ boxShadow: "0 0 0 1px var(--accent), 0 0 26px var(--accent)" }, { boxShadow: "0 0 0 1px transparent, 0 0 26px transparent" }],
    { duration: 1100, easing: "ease-out" },
  );
}
