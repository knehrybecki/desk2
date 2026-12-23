import type { Thread } from "@/lib/chatStore";

/** What a paired phone is told about, without a word of the conversation. */
export interface ChatNotice { kind: "waiting" | "finished"; id: string }

/** An answer older than this was not given just now: it came with a conversation read from the disk. */
const FRESH_MS = 60_000;

/** The hooks tell the phone about the terminals. A chat has none, so what happens in it is seen here. */
export function chatNotices(now: () => number = Date.now): (threads: readonly Thread[]) => ChatNotice[] {
  let known = new Map<string, { ended: number; asked: string }>();
  return (threads) => {
    const out: ChatNotice[] = [];
    const next: typeof known = new Map();
    for (const { meta, chat } of threads) {
      // A mirror is a view of a terminal. In the channel of the team every bot has a chat of its own.
      if (meta.mirror || meta.temporary || meta.id.startsWith("bot-team:")) continue;
      const before = known.get(meta.id);
      const last = chat.turns.findLast((t) => t.role === "agent" && !t.running);
      const turn = last?.role === "agent" ? last : undefined;
      const ended = turn?.endedAt ?? 0;
      const asked = chat.pending?.id ?? "";
      if (asked && asked !== before?.asked) out.push({ kind: "waiting", id: `${meta.id}:${chat.turns.at(-1)?.at ?? 0}:${asked}` });
      // The owner who stopped the agent knows that it does not work.
      if (before && ended > before.ended && !turn?.interrupted && now() - ended < FRESH_MS) out.push({ kind: "finished", id: `${meta.id}:${ended}` });
      next.set(meta.id, { ended, asked });
    }
    known = next;
    return out;
  };
}
