import type { SessionState } from "@desk2/protocol";
import type { Thread } from "./chatStore";

/** Every tool an agent uses writes a new time, so the start of its work is carried over from the state before. */
export function keepSince(before: SessionState | undefined, next: SessionState): SessionState {
  if (next.state !== "working") return next;
  return { ...next, since: before?.state === "working" ? before.since ?? before.ts : next.ts };
}

/** Since when each working session works, Unix ms: a chat from the message it answers, a terminal from its hooks. */
export function workSince(states: readonly SessionState[], threads: readonly Thread[]): Map<string, number> {
  const since = new Map<string, number>();
  for (const s of states) if (s.state === "working") since.set(s.slug, (s.since ?? s.ts) * 1000);
  for (const t of threads) {
    if (!t.meta.tile || t.meta.mirror || !t.chat.busy) continue;
    const asked = t.chat.turns.findLast((turn) => turn.role === "user")?.at;
    if (asked) since.set(t.meta.tile, asked);
  }
  return since;
}
