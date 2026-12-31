export type LightState = "rest" | "ready" | "listening" | "thinking" | "speaking" | "muted" | "dictating" | "improving" | "working";
export type LiveState = Extract<LightState, "listening" | "thinking" | "speaking" | "muted">;

/** 0:07, 12:40, 1:02:03. */
export function runClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
