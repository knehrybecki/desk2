import type { PeerChat, PeerOlder } from "@desk2/protocol";
import { emptyChat, type ChatState, type Turn, type UserTurn } from "@/lib/chatModel";
import type { Thread, ThreadMeta } from "@/lib/chatStore";
import type { QueuedMessage } from "@/lib/messageQueue";
import { tileChatId } from "@/lib/tileChat";

/** A conversation of Rozmowy on the other computer; else a session. */
export const isTalk = (slug: string) => slug.startsWith("talk:");

/** A conversation on the other computer, as this window keeps it. */
export interface PeerThread {
  thread: Thread;
  queue: QueuedMessage[];
  /** There are older messages that were not asked for yet. */
  more: boolean;
}
/** A message on its way. `unsure`: the connection went before the answer; it goes again with the same key. `old`: only the owner may send it now. */
export interface Outgoing { key: string; slug: string; text: string; files: string[]; /** Of each file: it was chosen on this computer. The others are there already. */ here: boolean[]; sent: string[]; at: number; state: "sending" | "unsure" | "old" | "failed"; /** `code` of the refusal; older saved ones have only the words. */ error?: string; code?: string;
  /** How often this text stood there when it was sent: once more means that it has arrived. */
  before: number }

type Full = Exclude<PeerChat, { terminal: true }>;
interface Kept { rev: string; revs: string[]; packs: Map<string, Turn>; older: Turn[]; server: Turn[]; full: Full | null; terminal: boolean; view: PeerThread | null }

/** Turns keep their identity from one answer to the next, so only what changed is drawn again. */
export class PeerThreads {
  private kept = new Map<string, Kept>();
  private listeners = new Set<() => void>();
  private outgoing: Outgoing[] = [];

  /** Both computers may have a session of the same name: a draft for one must not turn up in the other. */
  constructor(private computer: string) {}
  idOf = (slug: string) => `${tileChatId(slug)}@${this.computer}`;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  private tell() { this.listeners.forEach((l) => l()); }

  get(slug: string): PeerThread | null { return this.kept.get(slug)?.view ?? null; }
  /** Known to be open as a terminal there. For one of Rozmowy: it is not there any more. */
  isTerminal(slug: string): boolean { return !!this.kept.get(slug)?.terminal; }

  /** What the next request says about this conversation. */
  want(slug: string) {
    const kept = this.kept.get(slug);
    return { slug, after: kept?.terminal ? "terminal" : kept?.rev || null, have: kept ? [...kept.packs.keys()] : [] };
  }

  apply(answers: readonly PeerChat[]) {
    for (const answer of answers) {
      const kept: Kept = this.kept.get(answer.slug) ?? { rev: "", revs: [], packs: new Map(), older: [], server: [], full: null, terminal: false, view: null };
      this.kept.set(answer.slug, kept);
      if (answer.terminal) {
        Object.assign(kept, { terminal: true, rev: "", view: null });
        continue;
      }
      const packs = new Map<string, Turn>();
      const news = new Map(answer.turns.map((t) => [t.rev, t.turn as unknown as Turn]));
      for (const rev of answer.revs) {
        const turn = news.get(rev) ?? kept.packs.get(rev);
        if (turn) packs.set(rev, turn);
      }
      const server = [...packs.values()];
      // The other side sends only the newest ones. What moved out of them stays here as older, unless it is a new conversation.
      const before = [...kept.older, ...kept.server];
      const joint = server.length ? before.findIndex((t) => t.id === server[0]!.id) : -1;
      kept.older = joint > 0 ? before.slice(0, joint) : [];
      Object.assign(kept, { terminal: false, rev: answer.rev, revs: answer.revs, packs, server, full: answer });
      this.draw(answer.slug);
    }
    if (answers.length) this.tell();
  }

  addOlder(slug: string, { turns, cut }: PeerOlder) {
    const kept = this.kept.get(slug);
    if (!kept?.full) return;
    const known = new Set([...kept.older, ...kept.server].map((t) => t.id));
    kept.older = [...turns.map((t) => t.turn as unknown as Turn).filter((t) => !known.has(t.id)), ...kept.older];
    kept.full = { ...kept.full, cut };
    this.draw(slug);
    this.tell();
  }

  /** The messages on their way stand at the end of their conversation until the other side has them. */
  show(outgoing: readonly Outgoing[]) {
    const touched = new Set([...this.outgoing, ...outgoing].map((o) => o.slug));
    this.outgoing = [...outgoing];
    touched.forEach((slug) => this.draw(slug));
    this.tell();
  }

  /** How often the other side shows this text, in the conversation or in the queue. */
  count(slug: string, text: string): number {
    const kept = this.kept.get(slug);
    const same = (t: string) => t.trim() === text.trim();
    return (kept?.server.filter((t) => t.role === "user" && same(t.text)).length ?? 0) + ((kept?.full?.queue as { text: string }[] | undefined)?.filter((m) => same(m.text)).length ?? 0);
  }

  private draw(slug: string) {
    const kept = this.kept.get(slug);
    if (!kept?.full) return;
    const { meta, chat, queue, cut } = kept.full;
    const waiting = this.outgoing.filter((o) => o.slug === slug && this.count(slug, o.text) <= o.before).map((o): UserTurn => ({ id: `out-${o.key}`, role: "user", text: o.text, attachments: o.files, at: o.at }));
    kept.view = {
      thread: { meta: { ...(meta as unknown as ThreadMeta), id: this.idOf(slug), tile: isTalk(slug) ? null : slug }, chat: { ...emptyChat(), ...(chat as Partial<ChatState>), turns: [...kept.older, ...kept.server, ...waiting] } },
      queue: queue as unknown as QueuedMessage[], more: cut,
    };
  }

  /** Sessions that are not there any more. Conversations of Rozmowy have a list of their own. */
  retain(slugs: ReadonlySet<string>) {
    for (const slug of this.kept.keys()) if (!slugs.has(slug) && !isTalk(slug)) this.kept.delete(slug);
  }
}
