import type { SessionInfo } from "@desk2/protocol";
import { isQuestionTool } from "@/lib/attention";
import type { Thread } from "@/lib/chatStore";
import { chatNow } from "@/lib/childReports";
import type { ProgramStatus } from "@/lib/programStatus";

/** What Rust passes on to the phones and to the system notifications (`owner_events.rs`): never a word of the conversation. */
export interface OwnerEvent { id: string; what: "approval" | "question" | "finished" | "failed"; /** The conversation as the phone knows it. */ chat: string; /** For Rust alone: work on a disk that is away has not ended. */ path?: string }

/** An answer older than this was not given just now: it came with a conversation read from the disk. */
const FRESH_MS = 60_000;

/** The id of a conversation in the lists of the phone, as `conversation_of` in mcp.rs. */
export function phoneChat(threadId: string): string {
  if (threadId.startsWith("seschat:")) return threadId.slice("seschat:".length);
  return threadId.startsWith("bot:") ? threadId : `talk:${threadId}`;
}

/** The hooks tell about the terminals. A chat has none, so what happens in it is seen here. */
export function chatNotices(taskWaits: (threadId: string) => boolean = () => false, now: () => number = Date.now): (threads: readonly Thread[]) => OwnerEvent[] {
  let known = new Map<string, { ended: string; asked: string; worked: boolean }>();
  return (threads) => {
    const out: OwnerEvent[] = [];
    const next: typeof known = new Map();
    for (const thread of threads) {
      const { meta, chat } = thread;
      // A mirror is a view of a terminal. In the channel of the team every bot has a chat of its own.
      if (meta.mirror || meta.temporary || meta.id.startsWith("bot-team:")) continue;
      const before = known.get(meta.id);
      const state = chatNow(thread, taskWaits(meta.id));
      const name = phoneChat(meta.id);
      const at = chat.turns.at(-1)?.at ?? 0;
      let { ended = "", asked = "" } = before ?? {};
      if (state.kind === "asks" && chat.pending) {
        if (chat.pending.id !== asked) out.push({ id: `chat-asks:${meta.id}:${at}:${chat.pending.id}`, what: isQuestionTool(chat.pending.tool) ? "question" : "approval", chat: name });
        asked = chat.pending.id;
      } else asked = "";
      const last = chat.turns.findLast((t) => t.role === "agent");
      const stamp = Math.max(at, last?.role === "agent" ? last.endedAt ?? 0 : 0);
      if (state.kind === "done" || state.kind === "failed") {
        const end = `${state.kind}:${stamp}:${chat.turns.at(-1)?.id}`;
        // Without `before` it is a conversation from the disk. It counts when it was seen at work, or has just ended between two looks.
        if (before && end !== ended && (before.worked || now() - stamp < FRESH_MS)) out.push({ id: `chat-end:${meta.id}:${end}`, what: state.kind === "done" ? "finished" : "failed", chat: name, path: meta.cwd });
        ended = end;
      } else if (state.kind === "none") ended = "";
      next.set(meta.id, { ended, asked, worked: state.kind === "work" || state.kind === "asks" });
    }
    known = next;
    return out;
  };
}

/** Terminals of agents without hooks, when the program itself says how it stands (OSC 7501). Claude and Codex tell Rust. */
export function programNotices(): (statuses: Record<string, ProgramStatus>, sessions: readonly SessionInfo[]) => OwnerEvent[] {
  let known: Record<string, ProgramStatus> = {};
  return (statuses, sessions) => {
    const out: OwnerEvent[] = [];
    for (const [slug, now] of Object.entries(statuses)) {
      const before = known[slug]?.status;
      const agent = sessions.find((s) => s.slug === slug)?.agent;
      if (!agent || agent === "claude" || agent === "codex" || before === now.status) continue;
      const what = now.status === "waiting" ? "approval" : before !== "working" && before !== "waiting" ? null
        : now.status === "error" ? "failed" : now.status === "finished" || now.status === "idle" ? "finished" : null;
      if (what) out.push({ id: `program:${slug}:${now.status}:${now.ts}`, what, chat: slug });
    }
    known = statuses;
    return out;
  };
}
