import { reopened, keptTurns, type KeptChats } from "./keptChats";
import type { ChatUsage, Turn } from "./chatModel";
import type { ChatStore, Thread, ThreadMeta } from "./chatStore";
import { chatNow, isSpent, taskWaits } from "./childReports";
import type { MessageQueue, QueuedMessage } from "./messageQueue";
import type { TeamChannel } from "./teamChannel";
import { TILE_CHAT } from "./tileChat";
import { NEW_ADDRESSES, updateNote } from "./updateNote";

/** A conversation that works when an update restarts Desk, with all that it needs to go on as it was. */
export interface ResumeItem {
  chatId: string;
  sessionId: string | null;
  /** Missing: the page did not answer in time, so its own record of the conversation is used. */
  meta?: ThreadMeta;
  turns?: Turn[];
  usage?: ChatUsage | null;
  queue?: QueuedMessage[];
  /** Its answer was cut. Else only its queue goes on. */
  worked: boolean;
  /** It waited for an answer of the owner. */
  asked?: string | null;
  /** The persistent mode was on. */
  persistent?: boolean;
  /** The message in the channel of the team that this bot was answering. */
  reply?: string | null;
}
/** `crashed`: Desk ended again while it was going through the plan (the core writes this one). */
type Why = "limit" | "stopped" | "temporary" | "closed" | "unknown" | "crashed";
export interface Left { chatId: string; title: string; why: Why }
export interface ResumePlan { version: string; reason?: "update" | "restart"; items: ResumeItem[]; left: Left[]; leads: string[] }

export interface ResumeBackend {
  plan(): Promise<ResumePlan | null>;
  /** Takes the conversation out of the plan. Null: it had its turn. */
  claim(chatId: string): Promise<ResumeItem | null>;
  done(version: string, text: string, reason?: "update" | "restart"): Promise<void>;
  /** The slugs of the open sessions. */
  sessions(): Promise<string[]>;
  persist(chatId: string): Promise<unknown>;
}

/** Older ends are no news of this update. */
const RECENT_MS = 24 * 3600_000;
/** Between two agents: many of them at once would slow the computer down and fall under one limit. */
export const GAP_MS = 2_500;
/** So long a session may take to be on the list, and an agent to start. */
export const PATIENCE_MS = 60_000;
const STEP_MS = 500;
const NAMES = 160;

const REASON: Record<Why, string> = {
  limit: "limit konta",
  stopped: "zatrzymana przez Ciebie",
  temporary: "rozmowa tymczasowa",
  closed: "jej sesja jest zamknięta",
  unknown: "nie ma jej zapisu",
  crashed: "Desk zamknął się zaraz po jej wznowieniu",
};

const slugOf = (chatId: string) => (chatId.startsWith(TILE_CHAT) ? chatId.slice(TILE_CHAT.length) : undefined);
const lastAgent = (turns: readonly Turn[]) => turns.findLast((t) => t.role === "agent");
const named = (meta: Pick<ThreadMeta, "title" | "tile" | "id">) => meta.title || meta.tile || "Rozmowa";

/** The last message, when the agent said and did nothing after it. */
function unreadOf(turns: readonly Turn[]) {
  const at = turns.findLastIndex((t) => t.role === "user");
  const user = turns[at];
  if (user?.role !== "user" || turns.slice(at + 1).some((t) => t.role === "agent" && t.blocks.some((b) => b.kind !== "thinking"))) return null;
  return { text: user.text, attachments: user.attachments };
}

/** What the page knows a moment before an update restarts Desk. */
export function planOf({ store, queue, team, waitsForDisk = () => false, now = Date.now }: {
  store: ChatStore; queue: MessageQueue; team?: Pick<TeamChannel, "replyOf">;
  /** It worked until its disk went away, and goes on when the disk is back. */
  waitsForDisk?: (chatId: string) => boolean;
  now?: () => number;
}): Pick<ResumePlan, "items" | "left" | "leads"> {
  store.flush();
  const items: ResumeItem[] = [];
  const left: Left[] = [];
  const leads: string[] = [];
  const leave = ({ meta }: Thread, why: Why) => void left.push({ chatId: meta.id, title: meta.temporary ? "" : named(meta), why });
  for (const thread of store.getSnapshot()) {
    const { meta, chat } = thread;
    // A terminal goes on in tmux, and its chat view shows it again.
    if (meta.mirror) continue;
    const worked = chat.busy || !!chat.pending || waitsForDisk(meta.id);
    if (worked && store.isStopping(meta.id)) leave(thread, "stopped");
    else if (worked || taskWaits(queue, meta.id)) {
      if (meta.temporary) {
        leave(thread, "temporary");
        continue;
      }
      items.push({
        chatId: meta.id, sessionId: chat.sessionId, meta, turns: keptTurns(chat.turns), usage: chat.usage, worked,
        queue: queue.list(meta.id).map((m) => (m.state === "sent" ? { ...m, state: undefined, givenId: undefined } : m)),
        asked: chat.pending ? chat.pending.summary || chat.pending.tool : null,
        persistent: chat.persistent?.status === "active",
        reply: team?.replyOf(meta.id) ?? null,
      });
    } else {
      if (meta.managerMode) leads.push(meta.id);
      const last = lastAgent(chat.turns);
      if (last?.role !== "agent" || now() - (last.endedAt ?? last.at) > RECENT_MS || meta.temporary) continue;
      const state = chatNow(thread, false);
      if (state.kind === "failed" && isSpent(state.text ?? "")) leave(thread, "limit");
      else if (state.kind === "none" && last.interrupted) leave(thread, "stopped");
    }
  }
  return { items, left, leads };
}

/** Names in a row, as many as fit. */
function row(names: string[]): string {
  const out: string[] = [];
  for (const name of names) {
    const short = name.length > 48 ? name.slice(0, 47) + "…" : name;
    if (out.length && [...out, short].join(", ").length > NAMES) return `${out.join(", ")} i jeszcze ${names.length - out.length}`;
    out.push(short);
  }
  return out.join(", ");
}

/** For the list of notices. */
export function reportOf(resumed: string[], left: { title: string; why: string }[]): string {
  const rest = left.map((l) => `${l.title || "rozmowa"} (${l.why})`);
  return [resumed.length ? `Wznowione: ${row(resumed)}.` : "", rest.length ? `Nie wznowione: ${row(rest)}.` : ""].filter(Boolean).join(" ");
}

interface Told { chatId: string; title: string; /** Empty: it goes on. */ why: string }

/** Goes on with the conversations that an update interrupted: each once, one after another, the leads last. */
export class UpdateResume {
  private running = false;

  constructor(private desk: {
    store: ChatStore;
    queue: MessageQueue;
    kept: Pick<KeptChats, "open">;
    team: Pick<TeamChannel, "goOn">;
    backend: ResumeBackend;
    /** A locked Desk starts no agent. */
    locked: () => boolean;
    /** The session that opened this one. */
    parent: (slug: string) => string | null | undefined;
    /** The settings to go on with, when something else decides about some of them. */
    settings?: (meta: ThreadMeta) => Promise<ThreadMeta>;
    sleep?: (ms: number) => Promise<void>;
  }) {}

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const plan = await this.unlockedDo(() => this.desk.backend.plan());
      if (plan) await this.go(plan);
    } finally {
      this.running = false;
    }
  }

  private sleep = (ms: number) => this.desk.sleep?.(ms) ?? new Promise<void>((done) => setTimeout(done, ms));

  private async unlocked() {
    while (this.desk.locked()) await this.sleep(STEP_MS);
  }

  /** The core may be locked a moment before the page knows. */
  private async unlockedDo<T>(what: () => Promise<T>): Promise<T> {
    for (;;) {
      await this.unlocked();
      try {
        return await what();
      } catch (e) {
        if (!/zablokowany|is locked/i.test(String(e))) throw e;
        await this.sleep(STEP_MS);
      }
    }
  }

  private async until(done: () => boolean | Promise<boolean>): Promise<boolean> {
    for (let waited = 0; ; waited += STEP_MS) {
      if (await done()) return true;
      if (waited >= PATIENCE_MS) return false;
      await this.sleep(STEP_MS);
    }
  }

  private async go({ version, reason, items, left, leads }: ResumePlan) {
    const { store, backend } = this.desk;
    for (const lead of leads) store.note(lead, `[Desk: ${NEW_ADDRESSES}]`);
    const told: Told[] = left.map((l) => ({ ...l, why: REASON[l.why] }));
    // A lead hears in one message how its sessions came through.
    const line = [...items].sort((a, b) => Number(!!a.meta?.managerMode) - Number(!!b.meta?.managerMode));
    for (const [i, { chatId, meta }] of line.entries()) {
      if (i) await this.sleep(GAP_MS);
      const why = await this.resume(version, reason, chatId, told).catch((e) => String(e));
      if (why === null) continue;
      told.push({ chatId, title: named(store.get(chatId)?.meta ?? meta ?? { id: chatId, title: "", tile: slugOf(chatId) ?? null }), why });
    }
    const report = reportOf(told.filter((t) => !t.why).map((t) => t.title), told.filter((t) => t.why));
    if (reason) await backend.done(version, report, reason);
    else await backend.done(version, report);
  }

  /** Empty: it goes on. Null: nothing to tell. Else why it does not. */
  private async resume(version: string, reason: "update" | "restart" | undefined, chatId: string, told: Told[]): Promise<string | null> {
    const { store, queue, kept, team, backend, parent } = this.desk;
    const slug = slugOf(chatId);
    // The list of sessions comes a moment after the start.
    const isOpen = async () => (await backend.sessions().catch((): string[] => [])).includes(slug!);
    if (slug && !(await this.until(isOpen))) return (await this.unlockedDo(() => backend.claim(chatId))) && REASON.closed;
    const item = await this.unlockedDo(() => backend.claim(chatId));
    if (!item) return null;
    const meta = item.meta && (await this.desk.settings?.({ ...item.meta, id: chatId }) ?? item.meta);
    // The owner was quicker: the conversation goes on with their message.
    const now = store.get(chatId);
    if (now?.meta.started || now?.chat.busy) return null;
    if (meta) {
      store.seed({ ...meta, id: chatId, started: false, mirror: false, mcpChanging: false }, { ...reopened(chatId, item.turns ?? []), usage: item.usage ?? null, sessionId: item.sessionId });
    } else if (!kept.open(chatId)) return REASON.unknown;
    if (item.reply) team.goOn(chatId, item.reply);
    const children = told.filter((t) => slug && parent(slugOf(t.chatId) ?? "") === slug)
      .map((t) => `${slugOf(t.chatId)} (${t.title}): ${t.why ? `stoi, ${t.why}` : "pracuje dalej"}`);
    const note = item.worked ? updateNote({ version, reason, asked: item.asked, unread: unreadOf(store.get(chatId)!.chat.turns), children }) : undefined;
    queue.bringBack(chatId, item.queue ?? [], note);
    // Its disk is away: the message waits, and goes out when the disk is back.
    if (store.isSuspended(chatId)) return "";
    const failed = () => store.get(chatId)?.chat.error ?? null;
    if (!(await this.until(() => !!store.get(chatId)?.meta.started || !!failed()))) return "agent się nie uruchomił";
    if (failed()) return failed();
    if (item.persistent) {
      // After the message, which would else be taken for the first round.
      await this.sleep(STEP_MS);
      await backend.persist(chatId).catch(() => {});
    }
    return "";
  }
}
