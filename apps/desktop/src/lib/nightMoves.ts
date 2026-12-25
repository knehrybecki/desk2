import type { EveningMove, SessionInfo, SessionState } from "@desk2/protocol";
import { accountNote } from "./accountNote";
import type { AgentTurn } from "./chatModel";
import type { ChatStore, Thread } from "./chatStore";
import { chatNow, isSpent, taskWaits } from "./childReports";
import { isCloudSlug } from "./cloud";
import { earlierSlugs } from "./keptChats";
import type { MessageQueue } from "./messageQueue";
import { tileChatId } from "./tileChat";

/** A chat may go on by itself after a limit (another try, a paid key): it is looked at again after this. */
export const LOOK_AGAIN_MS = 1_500;

export interface Night {
  /** Unix seconds. */
  since: number;
  moves: EveningMove[];
}

interface Backend {
  /** The limit that ended the last turn in a terminal. */
  limit(slug: string): Promise<string | null>;
  /** The account to go on with; null: it waits for the morning. The core knows what was agreed to and what was tried. */
  account(conversation: string[], from: string): Promise<string | null>;
  /** The same conversation at another account. `task`: its first message there. Returns the new slug. */
  move(session: SessionInfo, account: string, task?: string): Promise<string>;
  sessions(): Promise<SessionInfo[]>;
  place(slug: string, parent: Pick<SessionInfo, "slug" | "born"> | null, depth: number): Promise<void>;
  /** The session of this slug stands no more. */
  moved(slug: string): Promise<void>;
}

/** Where a session has stopped. `key` changes with each stop. */
interface Stop { key: string; conversation: string; terminal: boolean }

const accountOf = (s: SessionInfo) => s.account || "claude-default";

/** A request that nobody answered: to go on would ask it again, so it is left to the owner. */
const asksStill = (turn: AgentTurn) => turn.blocks.some((b) => b.kind === "permission" && (b.state === "pending" || b.state === "cancelled"));

/**
 * In the silence of "Done for today": a Claude session that the limit of its account has stopped goes on at the
 * account that was agreed to for this night, or that Desk may take by itself. By day it does nothing.
 */
export class NightMoves {
  private sessions: SessionInfo[] = [];
  private states = new Map<string, SessionState>();
  private night: Night | null = null;
  private auto = false;
  private locked = true;
  /** The stops that were dealt with. */
  private tried = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private moving: string | null = null;
  /** Called when a session that was held stays where it is. */
  settled: () => void = () => {};

  constructor(private store: ChatStore, private queue: MessageQueue, private backend: Backend) {}

  connect(): () => void {
    // The queue holds its messages back a moment after the chat has stopped.
    const off = [this.store.subscribe(this.scan), this.queue.subscribe(this.scan)];
    return () => {
      off.forEach((stop) => stop());
      clearTimeout(this.timer);
      this.timer = undefined;
    };
  }

  /** What the window knows now. `auto`: Desk may change accounts by itself. */
  desk(now: { sessions: SessionInfo[]; states: SessionState[]; night: Night | null; auto: boolean; locked: boolean }) {
    this.sessions = now.sessions;
    this.states = new Map(now.states.map((s) => [s.slug, s]));
    this.night = now.night;
    this.auto = now.auto;
    this.locked = now.locked;
    this.scan();
  }

  /** It is being moved, or may be in a moment: how it ended is no news yet. */
  holds = (slug: string): boolean => this.moving === slug || this.sessions.some((s) => s.slug === slug && this.waits(s));

  private scan = () => {
    if (!this.night || this.locked || this.timer || this.moving) return;
    if (this.sessions.some((s) => this.waits(s))) this.timer = setTimeout(() => void this.run(), LOOK_AGAIN_MS);
  };

  private waits(session: SessionInfo): boolean {
    if (this.locked) return false;
    const stop = this.stop(session);
    return !!stop && !this.tried.has(stop.key);
  }

  private stop(s: SessionInfo): Stop | null {
    const { night } = this;
    if (!night || s.agent !== "claude" || s.orphan || isCloudSlug(s.slug)) return null;
    if (!this.auto && !night.moves.some((m) => m.from === accountOf(s))) return null;
    const thread = this.store.get(tileChatId(s.slug));
    return thread && !thread.meta.mirror ? this.chatStop(s, thread, night) : s.view === "chat" ? null : this.terminalStop(s, night);
  }

  private chatStop(s: SessionInfo, thread: Thread, night: Night): Stop | null {
    const { meta, chat } = thread;
    // Auto and the persistent mode go on by themselves, and so does a chat that a paid key answers for.
    if (meta.autoModel || meta.apiFallback || meta.mcpChanging || !chat.sessionId || chat.persistent?.status === "active") return null;
    if ((meta.account || "claude-default") !== accountOf(s) || this.store.isSuspended(meta.id)) return null;
    const now = chatNow(thread, taskWaits(this.queue, meta.id));
    if (now.kind !== "failed" || !isSpent(now.text ?? "")) return null;
    const turn = chat.turns.findLast((t): t is AgentTurn => t.role === "agent");
    if (!turn || asksStill(turn) || (turn.endedAt ?? turn.at) < night.since * 1000) return null;
    return { key: `${s.slug} ${turn.id}`, conversation: chat.sessionId, terminal: false };
  }

  private terminalStop(s: SessionInfo, night: Night): Stop | null {
    const state = this.states.get(s.slug);
    const conversation = state?.sessionId || s.sessionId;
    if (state?.state !== "idle" || !state.event.startsWith("Stop") || state.ts < night.since || !conversation) return null;
    return { key: `${s.slug} ${state.ts}`, conversation, terminal: true };
  }

  /** One after another. */
  private async run() {
    this.timer = undefined;
    for (;;) {
      const session = this.sessions.find((s) => this.waits(s));
      if (!session) break;
      const stop = this.stop(session)!;
      this.tried.add(stop.key);
      this.moving = session.slug;
      try {
        await this.move(session, stop);
      } catch (e) {
        // The core was locked before the window knew: it is asked again once Desk is open.
        if (/zablokowany|is locked/i.test(String(e))) {
          this.tried.delete(stop.key);
          this.locked = true;
        }
        console.warn("night move", session.slug, e);
      } finally {
        this.moving = null;
      }
    }
    this.settled();
  }

  private async move(session: SessionInfo, stop: Stop) {
    const from = session.slug;
    if (stop.terminal && !(await this.backend.limit(from))) return;
    const account = await this.backend.account([stop.conversation, from, ...earlierSlugs(from)], accountOf(session));
    // Somebody wrote to it meanwhile, or the night is over.
    if (!account || this.stop(session)?.key !== stop.key) return;
    const waiting = this.queue.list(tileChatId(from));
    const children = this.sessions.filter((s) => s.parent === from);
    const above = this.sessions.find((s) => s.slug === session.parent);
    const to = await this.backend.move(session, account, stop.terminal ? accountNote : undefined);
    if (!stop.terminal) this.queue.bringBack(tileChatId(to), waiting, accountNote);
    await this.backend.moved(from).catch(console.warn);
    if (above || children.length) await this.keepTree(to, session, above, children).catch(console.warn);
  }

  /** The one that gave it its work still hears from it, and it still hears from those it gave work to. */
  private async keepTree(to: string, session: SessionInfo, above: SessionInfo | undefined, children: SessionInfo[]) {
    const own = (await this.backend.sessions()).find((s) => s.slug === to);
    if (!own) return;
    if (above) await this.backend.place(to, above, session.depth ?? 0);
    for (const child of children) await this.backend.place(child.slug, own, child.depth ?? (session.depth ?? 0) + 1);
  }
}
