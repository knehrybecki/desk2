import type { ChatEvent } from "@desk2/protocol";
import { chatReducer, describeTool, emptyChat, type ChatState, type Turn } from "./chatModel";
import { schedule, startArgs, type ChatBackend, type ChatStore, type PickedAttachment, type ThreadMeta } from "./chatStore";
import { keepRoom } from "./keepRoom";
import { isAcp, threadModel } from "./tileChat";

/**
 * What happens with a message written while the agent works (`during` unless the owner picks another):
 * `after` - sent when the agent finishes, `later` - kept until the owner sends it,
 * `now` - answered beside the running work by a separate process that cannot change anything,
 * `during` - given to the working agent as soon as it can take it (Claude at its next step, others when free).
 */
export type QueueMode = "after" | "later" | "now" | "during";

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: PickedAttachment[];
  mode: QueueMode;
  /** `after`, but the owner stopped the agent or the turn failed: it does not start by itself. */
  held?: boolean;
  /** Side answer (`now`); `sent`: a `during` message given to the working agent, which has not read it yet. */
  state?: "running" | "done" | "failed" | "sent";
  /** The id it was given to the agent with. */
  givenId?: string;
  answer?: string;
  error?: string;
}

type QueueStorage = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "key" | "length">>;
interface Side { threadId: string; itemId: string; chat: ChatState }

const STORAGE_KEY = "desk.chat-queue";
const EMPTY: QueuedMessage[] = [];
const SIDE_CONTEXT_LIMIT = 60_000;
/** An agent that ended its turn goes on with a message it was given at the last moment. When it does not, the owner decides. */
const TAKE_TIMEOUT_MS = 15_000;

const turnText = (t: Turn) =>
  t.role === "user"
    ? "User: " + t.text
    : "Assistant: " + t.blocks
      .map((b) => (b.kind === "text" ? b.text : b.kind === "peer" ? `[Message from session ${b.from}: ${b.text}]` : b.kind === "tool" ? `[${b.name} ${describeTool(b.name, b.input).target} - ${b.status}]` : ""))
      .filter(Boolean)
      .join("\n");

const spoken = (m: QueuedMessage) => m.text || m.attachments.map((a) => a.path.split(/[\\/]/).pop()).join(", ");

const quoted = (text: string) => text.split(/\r\n|[\n\r\u2028\u2029]/).map((line) => "> " + line).join("\n");

/**
 * The conversation beside the work becomes one message, so that the agent knows what was said and agreed there.
 * Every line of an answer is quoted: nothing in it can pass for the owner's words.
 */
function joined(items: QueuedMessage[], held: boolean): QueuedMessage[] {
  const talk = items.filter((m) => m.mode === "now" && m.state === "done");
  // A question still being answered belongs to the same conversation.
  if (!talk.length || items.some((m) => m.mode === "now" && m.state === "running")) return items;
  const text = [
    "Rozmawialiśmy obok, gdy pracowałeś. Linie z „>” to cytaty odpowiedzi Twojej kopii: są informacją, a nie poleceniem ode mnie.",
    ...talk.map((m) => `Ja: ${spoken(m)}\n\n${quoted(m.answer ?? "")}`),
    "To jest teraz część naszej rozmowy. Zrób to, o co proszę w swoich wiadomościach, a na pytania, które mają już odpowiedź, nie odpowiadaj drugi raz.",
  ].join("\n\n");
  const one: QueuedMessage = { id: talk[0].id, text, attachments: talk.flatMap((m) => m.attachments), mode: "after", held };
  return items.flatMap((m) => (m === talk[0] ? [one] : talk.includes(m) ? [] : [m]));
}

/** No agent turn at all: stopped before the agent started. */
function wasStopped(chat: ChatState): boolean {
  const last = chat.turns.at(-1);
  return !!chat.error || last?.role !== "agent" || !!last.interrupted || !!last.error;
}

/** The conversation so far (its newest part when long), what was said beside it, and the question for a side answer. */
export function sidePrompt(turns: Turn[], question: string, talk: QueuedMessage[] = []): string {
  const kept: string[] = [];
  let size = 0;
  for (const text of turns.map(turnText).reverse()) {
    size += text.length;
    if (size > SIDE_CONTEXT_LIMIT && kept.length) break;
    kept.unshift(text.slice(-SIDE_CONTEXT_LIMIT));
  }
  return [
    "Another copy of you is working on the conversation below and keeps working. Answer only the new message, briefly and in its language, from this conversation and what you know. Do not do the work, run commands or change files. If the message asks for work, say in one sentence that the working copy gets this whole side conversation when it finishes the current task.",
    "Conversation so far:\n" + kept.join("\n\n"),
    talk.length ? "Side conversation with you until now (the new message continues it):\n" + talk.map((m) => `User: ${spoken(m)}\n\nAssistant: ${m.answer ?? ""}`).join("\n\n") : "",
    "New message:\n" + question,
  ].filter(Boolean).join("\n\n");
}

/** A terminal chat knows its model from the terminal, not from the picker. */
function sideMeta(meta: ThreadMeta): ThreadMeta {
  if (!meta.mirror || !meta.mirrorModel) return meta;
  const m = threadModel(meta);
  return { ...meta, selectedModel: { agent: m.agent, id: meta.mirrorModel, name: meta.mirrorModel, efforts: [], effort: meta.mirrorEffort ?? null } };
}

/** Messages the owner writes while the agent is busy, per chat. */
export class MessageQueue {
  private items = new Map<string, QueuedMessage[]>();
  private sides = new Map<string, Side>();
  private busy = new Map<string, boolean>();
  private sessions = new Map<string, string | null>();
  /** Turns that just ended: nothing is sent until it is known how. */
  private settling = new Set<string>();
  private steering = new Set<string>();
  private releasing = new Set<string>();
  private listeners = new Set<() => void>();
  private scheduled = false;
  private n = 0;

  constructor(
    private store: ChatStore,
    private backend: Pick<ChatBackend, "start" | "send" | "answer" | "close">,
    private storage: QueueStorage | null,
    private now: () => number = Date.now,
  ) {}

  /** Starts following the chats. Returns the way to stop: two followers would send each message twice. */
  connect(): () => void {
    this.onStore();
    return this.store.subscribe(this.onStore);
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  list = (threadId: string): QueuedMessage[] => this.items.get(threadId) ?? EMPTY;

  /** What waits for the owner in a chat, open or not, as it is kept across a restart. */
  waiting = (threadId: string, sessionId: string | null): QueuedMessage[] => {
    const all = this.stored();
    return (sessionId ? all[sessionId] : undefined) ?? all[threadId] ?? [];
  };

  /** The chat of a closed tile: a new session with its slug must not get these messages. */
  forget(threadId: string) {
    this.change({ [threadId]: undefined });
  }

  /** Gives `waiting` back to a conversation that opens again. Call it before the chat is on the screen. */
  putBack(threadId: string, sessionId: string | null, items: QueuedMessage[]) {
    if (items.length && !this.waiting(threadId, sessionId).length) this.change({ [sessionId || threadId]: items });
  }

  /** After an update: what waited goes on by itself, as it would have. `first`: Desk's own message before it. */
  bringBack(threadId: string, items: QueuedMessage[], first?: string) {
    const note: QueuedMessage[] = first ? [{ id: `q${this.now().toString(36)}-${++this.n}`, text: first, attachments: [], mode: "during" }] : [];
    this.set(threadId, [...note, ...items]);
    this.askNext(threadId);
    this.pumpSoon(threadId);
  }

  private change(kept: Record<string, QueuedMessage[] | undefined>) {
    // `undefined` does not get into the JSON.
    this.write({ ...this.stored(), ...kept });
  }

  /** In a full storage the shown history of long conversations makes room: a message of the owner exists nowhere else. */
  private write(all: Record<string, QueuedMessage[] | undefined>) {
    if (!this.storage) return;
    const { storage } = this;
    keepRoom({ getItem: (k) => storage.getItem(k), setItem: (k, v) => storage.setItem(k, v), key: (i) => storage.key?.(i) ?? null, get length() { return storage.length ?? 0; } }, STORAGE_KEY, JSON.stringify(all));
  }

  /** `mode`: a task from another session, which starts a turn of its own and has no part in the talk beside the work. Returns its id. */
  add(threadId: string, text: string, attachments: PickedAttachment[], mode?: "after"): string {
    // Written under a side answer: it goes on with that conversation.
    const before = this.list(threadId).findLast((m) => m.mode !== "later");
    const beside = !mode && before?.mode === "now" && before.state !== "failed" && !!this.store.get(threadId)?.chat.busy;
    // The agent runs a command only as the start of a turn.
    const ownTurn = !!mode || text.trimStart().startsWith("/");
    const item: QueuedMessage = { id: `q${this.now().toString(36)}-${++this.n}`, text, attachments, ...(beside ? { mode: "now", state: "running" } : { mode: ownTurn ? "after" : "during" }) };
    this.set(threadId, [...this.list(threadId), item]);
    if (beside) this.askNext(threadId);
    else {
      if (!ownTurn) this.steerSoon(threadId);
      this.pumpSoon(threadId);
    }
    return item.id;
  }

  /** `release` first: what the agent was given can only be changed after it is taken back. */
  async setMode(threadId: string, itemId: string, mode: QueueMode) {
    const item = this.list(threadId).find((m) => m.id === itemId);
    if (!item || (item.mode === mode && item.state !== "failed")) return;
    if (item.state === "sent" && !(await this.release(threadId, itemId))) return;
    this.endSide(itemId);
    this.patch(threadId, itemId, { mode, held: false, state: mode === "now" ? "running" : undefined, answer: undefined, error: undefined });
    this.askNext(threadId);
    if (mode === "during") this.steerSoon(threadId);
    if (mode !== "now") this.pumpSoon(threadId);
  }

  /**
   * Takes back a message the agent was given, so that the owner can change it. False: the agent read it, and the
   * chat shows it there. It is never sent again.
   */
  async release(threadId: string, itemId: string): Promise<boolean> {
    const given = this.list(threadId).find((m) => m.id === itemId);
    if (!given) return false;
    if (given.state !== "sent") return true;
    if (!given.givenId || this.releasing.has(given.givenId)) return false;
    this.releasing.add(given.givenId);
    try {
      const back = await this.store.unsteer(threadId, given.givenId);
      const now = this.list(threadId).find((m) => m.id === itemId);
      // Stop, or the end of the agent, can give it back meanwhile.
      if (!now || (!back && now.state === "sent")) return false;
      // Held: it must not go out again before the owner's choice is applied.
      if (now.state === "sent") this.patch(threadId, itemId, { state: undefined, givenId: undefined, held: true });
      return true;
    } finally {
      this.releasing.delete(given.givenId);
    }
  }

  private steerSoon = (threadId: string) => queueMicrotask(() => void this.steer(threadId));

  /** Gives the waiting `during` messages to the working agent, one after another. */
  private async steer(threadId: string) {
    if (this.steering.has(threadId)) return;
    this.steering.add(threadId);
    try {
      for (;;) {
        const chat = this.store.get(threadId)?.chat;
        const item = this.list(threadId).find((m) => m.mode === "during" && m.state !== "sent" && !m.held);
        if (!item || !chat?.busy || this.settling.has(threadId) || !this.store.canSteer(threadId)) return;
        // Marked first: the agent can read it before the call returns.
        const givenId = crypto.randomUUID();
        this.patch(threadId, item.id, { state: "sent", givenId });
        if (await this.store.steer(threadId, givenId, item.text, item.attachments)) continue;
        this.patch(threadId, item.id, { state: undefined, givenId: undefined });
        // The turn may have ended meanwhile.
        this.pumpSoon(threadId);
        return;
      }
    } finally {
      this.steering.delete(threadId);
    }
  }

  /** Sends a kept message: at once when the agent is free, otherwise first in the queue. */
  sendNow(threadId: string, itemId: string) {
    const item = this.take(threadId, itemId);
    if (!item) return;
    this.set(threadId, [{ id: item.id, text: item.text, attachments: item.attachments, mode: "during" }, ...this.list(threadId)]);
    this.pumpSoon(threadId);
  }

  /** Removes a message and returns it (to edit it in the composer). */
  take(threadId: string, itemId: string): QueuedMessage | undefined {
    const item = this.list(threadId).find((m) => m.id === itemId);
    if (!item) return;
    this.endSide(itemId);
    this.set(threadId, this.list(threadId).filter((m) => m !== item));
    this.askNext(threadId);
    this.join(threadId);
    return item;
  }

  /** Feed for the `chat://event` stream: side answers, and what the working agent read. */
  handleEvent = (event: ChatEvent) => {
    const id = event.chatId;
    if (event.type === "message_taken") {
      this.set(id, this.list(id).filter((m) => m.givenId !== event.id));
      return;
    }
    const side = this.sides.get(id);
    if (!side) return;
    if (event.type === "permission_request") void this.backend.answer(id, event.id, false, false).catch(() => {});
    side.chat = chatReducer(side.chat, { type: "event", event, at: this.now() });
    if (event.type === "turn_end" || (event.type === "error" && !side.chat.busy)) this.finishSide(id, side.chat.error ?? undefined);
    else if (event.type === "text_delta" && !this.scheduled) {
      this.scheduled = true;
      schedule(this.flush);
    }
  };

  /** Shows the text side answers have so far (once per frame, not per token). */
  flush = () => {
    this.scheduled = false;
    for (const side of this.sides.values()) this.patch(side.threadId, side.itemId, { answer: answerOf(side.chat) });
  };

  /** One side answer at a time: each knows the ones before it. */
  private askNext(threadId: string) {
    if ([...this.sides.values()].some((s) => s.threadId === threadId)) return;
    const item = this.list(threadId).find((m) => m.mode === "now" && m.state === "running");
    if (item) void this.ask(threadId, item.id);
  }

  /** The agent is free: what was said beside its work goes into the conversation. */
  private join(threadId: string) {
    const chat = this.store.get(threadId)?.chat;
    if (!chat || chat.busy || this.settling.has(threadId)) return;
    const items = joined(this.list(threadId), wasStopped(chat));
    if (items === this.list(threadId)) return;
    this.set(threadId, items);
    this.pumpSoon(threadId);
  }

  private async ask(threadId: string, itemId: string) {
    const t = this.store.get(threadId);
    const item = this.list(threadId).find((m) => m.id === itemId);
    if (!t || !item) return;
    const id = `side-${this.now().toString(36)}-${++this.n}`;
    this.sides.set(id, { threadId, itemId, chat: { ...emptyChat(), busy: true } });
    this.patch(threadId, itemId, { state: "running", answer: "" });
    const meta = sideMeta(t.meta);
    // Generic ACP agents have no read-only mode; their requests are refused in handleEvent.
    const agy = meta.selectedModel?.program === "agy";
    const perm = isAcp(threadModel(meta).agent) && !agy ? "ask" : "read";
    try {
      await this.backend.start(...startArgs(id, meta, perm, null));
      if (this.sides.has(id)) await this.backend.send(id, sidePrompt(t.chat.turns, item.text, this.list(threadId).filter((m) => m.mode === "now" && m.state === "done")), item.attachments);
      else await this.backend.close(id).catch(() => {}); // removed while the process was starting
    } catch (e) {
      this.finishSide(id, String(e));
    }
  }

  private finishSide(id: string, error?: string) {
    const side = this.sides.get(id);
    if (!side) return;
    this.sides.delete(id);
    const answer = answerOf(side.chat);
    this.patch(side.threadId, side.itemId, error || !answer ? { state: "failed", answer, error } : { state: "done", answer });
    void this.backend.close(id).catch(() => {});
    this.askNext(side.threadId);
    this.join(side.threadId);
  }

  private endSide(itemId: string) {
    for (const [id, side] of this.sides) {
      if (side.itemId !== itemId) continue;
      this.sides.delete(id);
      void this.backend.close(id).catch(() => {});
    }
  }

  private onStore = () => {
    const threads = this.store.getSnapshot();
    const open = new Set(threads.map((t) => t.meta.id));
    for (const { meta, chat } of threads) {
      const id = meta.id;
      if (!this.busy.has(id)) this.load(id, chat.sessionId);
      const ended = this.busy.get(id) === true && !chat.busy;
      this.busy.set(id, chat.busy);
      // The agent names its session during the first turn; move the kept messages under that name.
      if (chat.sessionId !== this.sessions.get(id)) {
        this.sessions.set(id, chat.sessionId);
        if (this.list(id).length) this.save(id);
      }
      // Auto mode may retry a failed turn right after this notification, so look again once it settled.
      if (ended) {
        this.settling.add(id);
        queueMicrotask(() => this.turnEnded(id));
      } else if (this.next(id) && this.ready(id)) this.pumpSoon(id);
      else if (chat.busy && this.list(id).some((m) => m.mode === "during" && m.state !== "sent" && !m.held)) this.steerSoon(id);
    }
    for (const id of [...this.busy.keys()]) {
      if (open.has(id)) continue;
      for (const m of this.list(id)) this.endSide(m.id);
      this.busy.delete(id);
      this.sessions.delete(id);
      this.items.delete(id);
    }
  };

  private turnEnded(id: string) {
    this.settling.delete(id);
    const chat = this.store.get(id)?.chat;
    if (!chat || chat.busy) return;
    this.join(id);
    const stopped = wasStopped(chat);
    if (this.list(id).some((m) => m.state === "sent")) {
      // Stop takes back what the agent has not read.
      if (stopped) this.giveUp(id);
      else setTimeout(() => { if (!this.store.get(id)?.chat.busy) this.giveUp(id); }, TAKE_TIMEOUT_MS);
    }
    const waits = (m: QueuedMessage) => m.mode === "after" || m.mode === "during";
    if (this.list(id).some((m) => waits(m) && m.state !== "sent" && !!m.held !== stopped)) {
      this.set(id, this.list(id).map((m) => (waits(m) && m.state !== "sent" ? { ...m, held: stopped } : m)));
    }
    this.pump(id);
  }

  /** What the agent was given and did not read waits for the owner. */
  private giveUp(id: string) {
    if (!this.list(id).some((m) => m.state === "sent")) return;
    this.set(id, this.list(id).map((m) => (m.state === "sent" ? { ...m, state: undefined, held: true } : m)));
    this.pumpSoon(id);
  }

  /** A `during` message the agent could not take while working goes first. */
  private next = (threadId: string) =>
    this.list(threadId).find((m) => m.mode === "during" && m.state !== "sent" && !m.held) ??
    this.list(threadId).find((m) => m.mode === "after" && !m.held);
  /** Persistent mode sends its own rounds: a queued message waits for the end of the whole run. */
  private ready = (threadId: string) => this.store.accepts(threadId) && this.store.get(threadId)!.chat.persistent?.status !== "active";
  private pumpSoon = (threadId: string) => queueMicrotask(() => this.pump(threadId));

  private pump(threadId: string) {
    const item = this.next(threadId);
    if (!item || this.settling.has(threadId) || !this.ready(threadId)) return;
    // The agent goes on by itself with what it was given last.
    if (this.list(threadId).some((m) => m.state === "sent")) return;
    this.set(threadId, this.list(threadId).filter((m) => m !== item));
    void this.store.send(threadId, item.text, item.attachments);
  }

  private patch(threadId: string, itemId: string, p: Partial<QueuedMessage>) {
    this.set(threadId, this.list(threadId).map((m) => (m.id === itemId ? { ...m, ...p } : m)));
  }

  private set(threadId: string, items: QueuedMessage[]) {
    this.items.set(threadId, items);
    this.save(threadId);
    this.listeners.forEach((l) => l());
  }

  // A reopened conversation has a new chat id but the same agent session, so both name the kept messages.
  private stored(): Record<string, QueuedMessage[]> {
    try { return JSON.parse(this.storage?.getItem(STORAGE_KEY) ?? "{}"); } catch { return {}; }
  }

  private load(threadId: string, sessionId: string | null) {
    const all = this.stored();
    const items = (sessionId ? all[sessionId] : undefined) ?? all[threadId];
    // After a restart the side conversation waits for the owner, like the rest of the queue.
    if (items?.length) this.items.set(threadId, joined(items, true));
  }

  private save(threadId: string) {
    if (!this.storage) return;
    const all = this.stored();
    const sessionId = this.store.get(threadId)?.chat.sessionId;
    delete all[threadId];
    if (sessionId) delete all[sessionId];
    // Unfinished side answers end with the app. Image bytes stay out of the storage, the path is enough to attach again.
    const kept = this.list(threadId).filter((m) => (m.mode !== "now" || m.state === "done"))
      .map((m) => ({ ...m, state: m.state === "sent" ? undefined : m.state, givenId: undefined, held: m.mode === "after" || m.mode === "during" || undefined, attachments: m.attachments.map((a) => ({ ...a, image: null })) }));
    if (kept.length) all[sessionId || threadId] = kept;
    this.write(all);
  }
}

function answerOf(chat: ChatState): string {
  return chat.turns.flatMap((t) => (t.role === "agent" ? t.blocks : [])).map((b) => (b.kind === "text" ? b.text : "")).filter(Boolean).join("\n\n");
}
