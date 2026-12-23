import type { ClipGate } from "@/lib/clipGate";

/** A program in a terminal changed the clipboard, or was kept from it. */
export type ClipNotice = { kind: "copied"; preview: string } | { kind: "blocked"; name: string };

const PREVIEW_CHARS = 60;
/** Only a few notices fit on the screen, so blocked tries of one terminal must not push out the one about a real copy. */
export const BLOCKED_EVERY_MS = 10_000;

let listener: ((notice: ClipNotice) => void) | null = null;
const lastBlocked = new WeakMap<ClipGate, number>();

/** The start of the text in one line, with line ends shown and characters that could disguise it left out. */
export function clipPreview(text: string): string {
  const line = text
    .slice(0, 4000)
    .trim()
    .replace(/\s*[\r\n]+\s*/g, " ⏎ ")
    .replace(/\s+/g, " ")
    .replace(/\p{C}/gu, "");
  const chars = [...line];
  return chars.length > PREVIEW_CHARS || text.length > 4000 ? `${chars.slice(0, PREVIEW_CHARS).join("")}…` : line;
}

/** One place shows the notices of all terminals, also of those not on the screen. */
export function watchClipNotices(next: (notice: ClipNotice) => void): () => void {
  listener = next;
  return () => {
    if (listener === next) listener = null;
  };
}

/** Handles a clipboard write of a program in the terminal called `name`. */
export async function programCopy(gate: ClipGate, name: string, text: string, write: (text: string) => Promise<void>, nowMs = Date.now()): Promise<void> {
  const verdict = gate.ask(text, nowMs);
  if (!text || verdict === "repeat") return;
  if (verdict === "block") {
    if (nowMs - (lastBlocked.get(gate) ?? -Infinity) < BLOCKED_EVERY_MS) return;
    lastBlocked.set(gate, nowMs);
    listener?.({ kind: "blocked", name });
    return;
  }
  try {
    await write(text);
  } catch {
    return;
  }
  listener?.({ kind: "copied", preview: clipPreview(text) });
}
