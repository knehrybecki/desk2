import { invoke } from "@tauri-apps/api/core";
import type { QueryClient } from "@tanstack/react-query";

// The conversation with ChatGPT Dot. It lives in ChatGPT: the service hands it out in pages, and Desk puts them
// together in the query cache, together with the messages that are still on their way.

export interface DotMessage {
  id: string;
  /** "assistant" is the Dot, "user" is the person. */
  role: string;
  text: string;
  createdAtMs: number;
  /** Names of the attached files, empty when ChatGPT gives none. */
  files?: string[];
}

export interface DotPage {
  messages: DotMessage[];
  /** Where the older messages start, `null` at the beginning of the conversation. */
  older: string | null;
}

/** `requestId` stays the same when the message is sent again, so ChatGPT never gets it twice. */
export interface DotOutgoing {
  requestId: string;
  text: string;
  createdAtMs: number;
  error?: string;
}

/** How long after the person's last message Desk keeps asking often for the answer. */
const ANSWER_MS = 3 * 60_000;

export const dotHistoryKey = (dotId: string | null) => ["chatgpt-dot-history", dotId];
export const dotOutgoingKey = (dotId: string | null) => ["chatgpt-dot-outgoing", dotId];

export async function readDotPage(dotId: string | null, before?: string): Promise<DotPage> {
  // An app built before the pages existed takes `limit` and returns the bare list.
  const page = await invoke<DotPage | DotMessage[]>("chatgpt_dot_history", { dotId, before, limit: 20 });
  return Array.isArray(page) ? { messages: page, older: null } : page;
}

/** The newest page over what is already here. Older messages stay as long as the page still touches them. */
export function withNewest(known: DotPage | undefined, page: DotPage): DotPage {
  const fresh = new Set(page.messages.map((m) => m.id));
  const meet = known?.messages.findIndex((m) => fresh.has(m.id)) ?? -1;
  if (!known || meet < 1) return page;
  return { messages: [...known.messages.slice(0, meet), ...page.messages], older: known.older };
}

export function withOlder(known: DotPage, page: DotPage, before: string): DotPage {
  const here = new Set(known.messages.map((m) => m.id));
  return {
    messages: [...page.messages.filter((m) => !here.has(m.id)), ...known.messages],
    older: page.older === before ? null : page.older,
  };
}

/** The person wrote last, not long ago: an answer can come any moment. */
export function awaitsDot(page: DotPage | undefined, now = Date.now()): boolean {
  const last = page?.messages.at(-1);
  return last?.role === "user" && now - last.createdAtMs < ANSWER_MS;
}

let sending: Promise<unknown> = Promise.resolve();

/** Messages go out one after another, so they reach the Dot in the order they were written. */
export function sendToDot(qc: QueryClient, dotId: string | null, message: DotOutgoing): Promise<unknown> {
  const change = (next: (list: DotOutgoing[]) => DotOutgoing[]) =>
    qc.setQueryData<DotOutgoing[]>(dotOutgoingKey(dotId), (list = []) => next(list));
  const { requestId, text } = message;
  const pending = { ...message, error: undefined };
  change((list) => (list.some((m) => m.requestId === requestId)
    ? list.map((m) => (m.requestId === requestId ? pending : m))
    : [...list, pending]));

  sending = sending.then(async () => {
    try {
      const { sent } = await invoke<{ sent: DotMessage }>("chatgpt_dot_send", { text, dotId, requestId });
      // A page read before the send does not have the message yet and would hide it for a moment.
      await qc.cancelQueries({ queryKey: dotHistoryKey(dotId) });
      qc.setQueryData<DotPage>(dotHistoryKey(dotId), (page) =>
        page?.messages.some((m) => m.id === sent.id) ? page : { older: page?.older ?? null, messages: [...(page?.messages ?? []), sent] });
      change((list) => list.filter((m) => m.requestId !== requestId));
      void qc.invalidateQueries({ queryKey: dotHistoryKey(dotId) });
    } catch (e) {
      change((list) => list.map((m) => (m.requestId === requestId ? { ...m, error: String(e) } : m)));
    }
  });
  return sending;
}
