import type { SessionInfo } from "@desk2/protocol";
import type { ChatStore } from "./chatStore";
import { tileChatId } from "./tileChat";

/**
 * Sessions whose terminal has just ended while the agent of their chat did nothing: that agent ends too, as a tile
 * without a terminal always did. One that works stays on the list until the person ends it, also after it is done:
 * its answer must not vanish. `known` keeps what each session was the last time.
 */
export function idleOrphans(sessions: SessionInfo[], store: Pick<ChatStore, "get">, known: Map<string, "open" | "orphan">): string[] {
  const idle: string[] = [];
  const live = new Set(sessions.map((s) => s.slug));
  for (const slug of known.keys()) if (!live.has(slug)) known.delete(slug);
  for (const { slug, orphan } of sessions) {
    const chat = store.get(tileChatId(slug))?.chat;
    if (orphan && known.get(slug) === "open" && chat && !chat.busy && !chat.pending) idle.push(slug);
    known.set(slug, orphan ? "orphan" : "open");
  }
  return idle;
}
