import type { Notice } from "@desk2/protocol";
import { parseQuestions } from "./attention";
import type { PermissionDetails } from "./chatModel";
import type { ChatStore } from "./chatStore";
import { threadOf } from "./notices";

/** `old`: it waits for nobody any more. */
export type Answered = "sent" | "old" | { failed: string };
export type Answer = { allow: boolean } | { text: string };

type Store = Pick<ChatStore, "get" | "answerPending" | "answerQuestion">;

/** The whole request of a conversation behind a notice, as long as it waits. */
export function askedBy(store: Pick<ChatStore, "get">, n: Notice): PermissionDetails | null {
  const thread = threadOf(n.chat);
  const pending = thread ? store.get(thread)?.chat.pending : null;
  return pending?.id === n.request ? pending : null;
}

/** Answers exactly this request. `tool`: answers one of Desk's own tools. */
export async function sendAnswer(n: Notice, how: Answer, store: Store, tool: (request: string, allow: boolean) => Promise<void>): Promise<Answered> {
  if (n.via === "tool") {
    if (!("allow" in how)) return "old";
    try {
      await tool(n.request, how.allow);
      return "sent";
    } catch (e) {
      // `mcp::NO_SUCH_APPROVAL`
      return /no such pending/i.test(String(e)) ? "old" : { failed: String(e) };
    }
  }
  const thread = threadOf(n.chat);
  const pending = askedBy(store, n);
  if (!thread || !pending) return "old";
  const [question] = parseQuestions(pending.summary);
  const sent = "allow" in how
    ? await store.answerPending(thread, n.request, how.allow)
    : !!question && await store.answerQuestion(thread, n.request, { [question.question]: how.text });
  if (sent) return "sent";
  // Still there: it was not taken, and the conversation keeps the reason.
  return askedBy(store, n) ? { failed: store.get(thread)?.chat.error ?? "" } : "old";
}
