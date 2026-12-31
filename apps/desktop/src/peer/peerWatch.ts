import type { Notice, PeerNotices } from "@desk2/protocol";
import type { PeerTransport } from "./peerApi";

/** What is known of a computer that is not on the screen: how much works there and who waits. */
export interface PeerNews { on: boolean | null; working: number; rows: Notice[]; dots: string[] }
const NOTHING: PeerNews = { on: null, working: 0, rows: [], dots: [] };
const WAIT_S = 25;
const TRIES_MS = [2_000, 10_000, 30_000, 60_000, 5 * 60_000];

const PREFIX = "peer:";
/** The conversation of another computer in the lists of this one. */
export const peerChatId = (computer: string, chat: string) => `${PREFIX}${computer}:${chat}`;
export function readPeerChat(chat: string): { computer: string; slug: string } | null {
  if (!chat.startsWith(PREFIX)) return null;
  const at = chat.indexOf(":", PREFIX.length);
  return at < 0 ? null : { computer: chat.slice(PREFIX.length, at), slug: chat.slice(at + 1) };
}

/**
 * One held request for each paired computer: it is not asked again and again, the other side answers when something waits
 * for the owner. No conversations come this way.
 */
export class PeerWatch {
  private news = new Map<string, PeerNews>();
  private runs = new Map<string, number>();
  private wakes = new Map<string, () => void>();
  private listeners = new Set<() => void>();
  private snapshot: ReadonlyMap<string, PeerNews> = new Map();
  private n = 0;

  constructor(private transport: PeerTransport) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getSnapshot = () => this.snapshot;

  /** Exactly these computers are watched from now on. */
  follow(ids: readonly string[]) {
    for (const id of this.runs.keys()) if (!ids.includes(id)) this.end(id);
    for (const id of ids) if (!this.runs.has(id)) void this.loop(id);
  }
  private end(id: string) {
    this.runs.delete(id);
    this.wakes.get(id)?.();
    if (this.news.delete(id)) this.tell();
  }
  /** Something connected to it: no need to wait for the next try. */
  nudge(id: string) { this.wakes.get(id)?.(); }

  private tell() {
    this.snapshot = new Map(this.news);
    this.listeners.forEach((l) => l());
  }
  private set(id: string, news: PeerNews) {
    this.news.set(id, news);
    this.tell();
  }

  private async loop(id: string) {
    const run = ++this.n;
    this.runs.set(id, run);
    const on = () => this.runs.get(id) === run;
    let rev: string | null = null;
    for (let tries = 0; on();) {
      try {
        const next = (await this.transport.ask(id, { kind: "notices", after: rev, wait: rev ? WAIT_S : 0, talks: true })).data as PeerNotices;
        if (!on()) return;
        tries = 0;
        rev = next.rev;
        if (!next.same) this.set(id, { on: true, working: next.working, rows: next.rows, dots: next.dots });
      } catch {
        if (!on()) return;
        rev = null;
        if (this.news.get(id)?.on !== false) this.set(id, { ...NOTHING, on: false });
        await new Promise<void>((done) => {
          const timer = setTimeout(() => done(), TRIES_MS[Math.min(tries++, TRIES_MS.length - 1)]);
          this.wakes.set(id, () => { clearTimeout(timer); done(); });
        });
        this.wakes.delete(id);
      }
    }
  }
}

/** The rows of the other computers as they join the list here. `put`: what the owner has already put away here. */
export function peerRows(names: ReadonlyMap<string, string>, news: ReadonlyMap<string, PeerNews>, put: ReadonlySet<string>): Notice[] {
  return [...news].flatMap(([id, { rows }]) => rows.map((n): Notice => {
    const own = `${PREFIX}${id}:${n.id}`;
    return { ...n, id: own, chat: peerChatId(id, n.chat), computer: names.get(id) ?? "", card: n.card && !put.has(own) };
  }));
}
