import { PEER_AWAY, PEER_SETTINGS, type ChangeApplies, type PeerAsk, type PeerBoard, type PeerCatalog, type PeerChat, type PeerFault, type PeerOlder, type PeerRoute, type PeerSkill, type PeerTalk, type PeerTalkAsk, type PeerTalks } from "@desk2/protocol";
import type { Turn } from "@/lib/chatModel";
import type { Catalog } from "@/lib/chatChoices";
import type { PickedAttachment } from "@/lib/chatStore";
import { faultOf, newKey, type PeerAbout, type PeerTransport } from "./peerApi";
import { PeerThreads, type Outgoing } from "./peerThreads";

/**
 * How it stands with the other computer. `lost`: there was a connection and what it showed stays readable; `off`: there is
 * nothing to show yet; `gone`: that computer has taken this one off its list.
 */
export type LinkState = "connecting" | "on" | "lost" | "off" | "old" | "newer" | "locked" | "gone";

export interface Back { minutes: number; finished: number; waiting: number }
export interface PeerState {
  link: LinkState;
  about: PeerAbout | null;
  route: PeerRoute | null;
  /** Too long for a click to feel at once. */
  slow: boolean;
  /** When the connection went, and since when what is shown may be out of date. */
  lostAt: number | null;
  back: Back | null;
  board: PeerBoard | null;
  /** The list of its Rozmowy; null until it was asked for and came. */
  talks: { rows: PeerTalk[]; cut: number } | null;
  outgoing: Outgoing[];
  /** The conversations that are on the screen. */
  watched: readonly string[];
}

const WAIT_S = 25;
const SLOW_MS = 700;
const BACK_MS = 12_000;
/** After this long the other side may stand elsewhere: the owner decides about a message that hangs. */
const STILL_FRESH_MS = 10 * 60_000;
/** Between the tries: soon at first, and once a minute in the end. */
const TRIES_MS = [1_000, 3_000, 5_000, 10_000, 20_000, 30_000, 60_000];
const FOR_GOOD: Partial<Record<string, LinkState>> = { old: "old", newer: "newer", unauthorized: "gone", unknown: "gone", locked: "locked" };

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const outboxKey = (id: string) => `desk2.peer-outbox.${id}`;

/** The one computer whose work is on the screen: its list, the conversations that are open, and what goes there. */
export class PeerLink {
  readonly threads: PeerThreads;
  private state: PeerState = { link: "connecting", about: null, route: null, slow: false, lostAt: null, back: null, board: null, talks: null, outgoing: [], watched: [] };
  private listeners = new Set<() => void>();
  /** Raised by every start and stop: what was begun before counts no more. */
  private run = 0;
  private chatRun = 0;
  private wanted: string[] = [];
  private listRun = 0;
  private listed = false;
  private listRev: string | null = null;
  /** The files that the owner chose in this window. A message taken back out of the other queue names files of that
   *  computer: such a path must never open a file here. */
  private chosen = new Set<string>();
  private tries = 0;
  private wake: (() => void) | null = null;
  private lines = new Map<string, Promise<void>>();
  private applies: ChangeApplies = null;
  private catalogue: { at: number; value: Promise<PeerCatalog> } | null = null;

  constructor(readonly id: string, private transport: PeerTransport, private storage: Store | null = null, private now: () => number = Date.now) {
    this.threads = new PeerThreads(id);
    try {
      const kept = JSON.parse(storage?.getItem(outboxKey(id)) ?? "[]") as Outgoing[];
      this.state.outgoing = kept.map((o) => (o.state === "failed" ? o : { ...o, state: "unsure" }));
    } catch { /* nothing readable was kept */ }
    this.threads.show(this.state.outgoing);
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getSnapshot = () => this.state;
  private set(patch: Partial<PeerState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Nothing is asked while Desk here is locked or its window is hidden. */
  start() {
    if (this.running) return;
    this.running = true;
    void this.loop(++this.run);
  }
  stop() {
    // The strip on that computer goes at once, not with the end of the request that it still holds.
    if (this.running && this.state.link === "on") void this.transport.ask(this.id, { kind: "board", after: PEER_AWAY, wait: 0 }).catch(() => {});
    this.running = false;
    this.run++;
    this.chatRun++;
    this.listRun++;
    this.wake?.();
  }
  private running = false;

  /** „Połącz teraz”. */
  retry() {
    this.tries = 0;
    if (!this.running) return;
    if (this.state.link !== "on" && this.state.link !== "lost") this.set({ link: "connecting" });
    if (this.wake) this.wake();
  }

  private pause(ms: number) {
    return new Promise<void>((done) => {
      const timer = setTimeout(() => end(), ms);
      const end = () => { clearTimeout(timer); if (this.wake === end) this.wake = null; done(); };
      this.wake = end;
    });
  }

  private async loop(run: number) {
    const on = () => run === this.run;
    while (on()) {
      let answered = false;
      try {
        const about = await this.transport.look(this.id);
        if (!on()) return;
        if (about.locked) throw { code: "locked", message: "" } satisfies PeerFault;
        const lost = this.state.lostAt;
        const board = this.state.board;
        this.tries = 0;
        this.set({ link: "on", about, lostAt: null, ...this.speed(about.route) });
        void this.follow(++this.chatRun);
        void this.followTalks(++this.listRun);
        void this.sendAgain();
        let first = true;
        while (on()) {
          const next = await this.ask<PeerBoard | { rev: string; same: true }>({ kind: "board", after: this.state.board?.rev ?? null, wait: first ? 0 : WAIT_S });
          if (!on()) return;
          answered = true;
          if (!("same" in next)) {
            this.set({ board: next });
            this.threads.retain(new Set([...next.sessions, ...next.hidden].map((s) => s.slug)));
          }
          if (first && lost && board) this.returned(lost, board);
          first = false;
        }
      } catch (e) {
        if (!on()) return;
        // A right was changed there while the answer was held. The connection is fine: ask at once what is allowed now.
        if (answered && faultOf(e).code === "forbidden") continue;
        this.failed(faultOf(e));
        this.chatRun++;
        this.listRun++;
        await this.pause(TRIES_MS[Math.min(this.tries++, TRIES_MS.length - 1)]!);
      }
    }
  }

  private failed({ code }: PeerFault) {
    // Locked here: the owner sees the lock, and nothing is asked until it is open again.
    if (code === "lockedHere") return;
    const link = FOR_GOOD[code] ?? (this.state.board ? "lost" : "off");
    const hidden = link === "gone" || link === "locked";
    if (hidden) this.listRev = null;
    this.set({ link, back: null, lostAt: this.state.lostAt ?? this.now(), ...(hidden && { board: null, talks: null }) });
  }

  private speed(route: PeerRoute | null) {
    return { route, slow: !!route && route.latencyMs >= SLOW_MS };
  }

  /** What went on there meanwhile, in one sentence for a moment. */
  private returned(since: number, before: PeerBoard) {
    const now = this.state.board!;
    const working = (b: PeerBoard, slug: string) => b.states.some((s) => s.slug === slug && s.state === "working") || !!b.chats.find((c) => c.slug === slug)?.look?.busy;
    const waits = (b: PeerBoard, slug: string) => b.states.some((s) => s.slug === slug && s.state === "waiting") || !!b.chats.find((c) => c.slug === slug)?.asks;
    const finished = before.sessions.filter((s) => working(before, s.slug) && !working(now, s.slug) && !waits(now, s.slug)).length;
    const back = { minutes: Math.max(1, Math.round((this.now() - since) / 60_000)), finished, waiting: now.sessions.filter((s) => waits(now, s.slug)).length };
    this.set({ back });
    setTimeout(() => { if (this.state.back === back) this.set({ back: null }); }, BACK_MS);
  }

  /** One question to the other side. A lost connection is seen here first, by whoever asks. */
  async ask<T = unknown>(ask: PeerAsk): Promise<T> {
    const { data, route } = await this.transport.ask(this.id, ask);
    if (route && (route.kind !== this.state.route?.kind || Math.abs(route.latencyMs - (this.state.route?.latencyMs ?? 0)) > Math.max(20, route.latencyMs / 3))) this.set(this.speed(route));
    return data as T;
  }

  /** Whether Desk there knows this. Null until it has answered. */
  can(skill: PeerSkill): boolean | null {
    const { about } = this.state;
    return about && !!about.peer.can?.includes(skill);
  }

  // ---- Rozmowy -----------------------------------------------------------------------------------------------

  /** Asked for only while Rozmowy of that computer are on the screen. */
  list(on: boolean) {
    if (this.listed === on) return;
    this.listed = on;
    if (this.running && this.state.link === "on") void this.followTalks(++this.listRun);
  }

  private async followTalks(run: number) {
    const on = () => run === this.listRun && this.running && this.listed;
    while (on() && this.can("talks")) {
      try {
        const next = await this.ask<PeerTalks>({ kind: "talks", after: this.listRev, wait: this.state.talks ? WAIT_S : 0 });
        if (!on()) return;
        if (!next.same) this.takeTalks(next);
      } catch {
        // As in `follow`: whether the connection is lost, the list of sessions notices.
        if (on()) await new Promise((done) => setTimeout(done, 1_000));
      }
    }
  }

  private takeTalks({ rev, rows, part, order, cut }: Exclude<PeerTalks, { same: true }>) {
    const before = part ? this.state.talks?.rows ?? [] : [];
    const all = new Map([...before, ...rows].map((r) => [r.slug, r]));
    const next = (order ?? before.map((r) => r.slug)).flatMap((slug) => all.get(slug) ?? []);
    this.listRev = rev;
    this.set({ talks: { rows: next, cut } });
  }

  /** An empty conversation there; returns its slug. */
  newTalk = () => this.once<{ slug: string }>({ kind: "newTalk", key: newKey() }).then((made) => made.slug);
  talk = <T = unknown>(slug: string, what: { act: Exclude<PeerTalkAsk["act"], "move"> } | { act: "move"; project: string | null }) => this.ask<T>({ kind: "talk", slug, ...what });

  // ---- the open conversations --------------------------------------------------------------------------------

  /** The conversations that are on the screen now; the others are not asked about. */
  watch(slugs: readonly string[]) {
    const next = [...new Set(slugs)].sort();
    if (next.join("\n") === this.wanted.join("\n")) return;
    this.wanted = next;
    this.set({ watched: next });
    // The other side ends the request before this one by itself.
    if (this.running && this.state.link === "on") void this.follow(++this.chatRun);
  }

  private async follow(run: number) {
    const on = () => run === this.chatRun && this.running;
    while (on() && this.wanted.length) {
      try {
        const { chats } = await this.ask<{ chats: PeerChat[] }>({ kind: "chats", want: this.wanted.slice(0, 16).map((slug) => this.threads.want(slug)), wait: WAIT_S });
        if (!on()) return;
        this.threads.apply(chats);
      } catch {
        // The list notices the same and brings the conversations back with it.
        if (on()) await new Promise((done) => setTimeout(done, 1_000));
      }
    }
  }

  /** Older messages of a conversation. */
  async older(slug: string) {
    const first = this.threads.get(slug)?.thread.chat.turns[0];
    if (first) this.threads.addOlder(slug, await this.ask<PeerOlder>({ kind: "older", slug, before: first.id }));
  }

  /**
   * All of a conversation, for copying. The older messages are not put on the screen, so a long one does not stop the
   * window. `whole` is false when the beginning could not be read; what came until then is there.
   */
  async whole(slug: string): Promise<{ turns: readonly Turn[]; whole: boolean }> {
    const now = this.threads.get(slug);
    if (!now) return { turns: [], whole: false };
    const shown = now.thread.chat.turns;
    const parts: Turn[][] = [];
    const known = new Set(shown.map((t) => t.id));
    let first = shown[0]?.id;
    let more = now.more;
    try {
      while (more && first) {
        const part = await this.ask<Partial<PeerOlder>>({ kind: "older", slug, before: first });
        const turns = (part.turns ?? []).map((t) => t.turn as unknown as Turn).filter((t) => !known.has(t.id));
        // It says that there is more and gives nothing, or the session is a terminal now.
        if (!part.turns || (part.cut && !turns.length)) break;
        turns.forEach((t) => known.add(t.id));
        parts.unshift(turns);
        first = turns[0]?.id ?? first;
        more = !!part.cut;
      }
    } catch (e) { console.warn("whole conversation of another computer", e); }
    return { turns: [...parts.flat(), ...shown], whole: !more };
  }

  // ---- what the owner does -----------------------------------------------------------------------------------

  private outbox(change: (all: Outgoing[]) => Outgoing[]) {
    const outgoing = change(this.state.outgoing);
    this.set({ outgoing });
    this.threads.show(outgoing);
    try {
      if (outgoing.length) this.storage?.setItem(outboxKey(this.id), JSON.stringify(outgoing));
      else this.storage?.removeItem(outboxKey(this.id));
    } catch { /* it still stands in this window */ }
  }
  private patch = (key: string, patch: Partial<Outgoing>) => this.outbox((all) => all.map((o) => (o.key === key ? { ...o, ...patch } : o)));

  choose(files: readonly PickedAttachment[]) { for (const f of files) this.chosen.add(f.path); }

  /** Of these files, those that are on this computer. */
  own = (files: readonly PickedAttachment[]) => files.filter((f) => this.chosen.has(f.path));

  /** The message stands in the conversation at once and stays until the other side has it. */
  send(slug: string, text: string, files: readonly PickedAttachment[]) {
    const out: Outgoing = { key: newKey(), slug, text, files: files.map((f) => f.path), here: files.map((f) => this.chosen.has(f.path)), sent: [], at: this.now(), state: "sending", before: this.threads.count(slug, text) };
    this.outbox((all) => [...all, out]);
    return this.deliver(out.key, slug);
  }

  /** In one conversation one after another, in the order they were written. */
  private deliver(key: string, slug: string) {
    const line = (this.lines.get(slug) ?? Promise.resolve()).then(() => this.push(key));
    this.lines.set(slug, line);
    return line;
  }

  private async push(key: string) {
    const out = () => this.state.outgoing.find((o) => o.key === key);
    const item = out();
    if (!item) return;
    if (item.state !== "sending") this.patch(key, { state: "sending", error: undefined, code: undefined });
    try {
      for (let i = item.sent.length; i < item.files.length; i++) {
        const path = item.files[i]!;
        const there = item.here?.[i] ? await this.transport.sendFile(this.id, path) : path;
        this.patch(key, { sent: [...(out()?.sent ?? []), there] });
      }
      const answer = await this.ask<{ terminal?: true }>({ kind: "say", key, slug: item.slug, text: item.text, files: out()?.sent ?? [] });
      if (answer?.terminal) return this.patch(key, { state: "failed", error: "terminal" });
      // It is there now. It leaves this list once the conversation shows it, so that it does not blink.
      await this.shown(item);
      this.outbox((all) => all.filter((o) => o.key !== key));
    } catch (e) {
      const { code, message } = faultOf(e);
      // Whether it got there is not known: with the same key it can go again without being said twice.
      if (code === "offline" || code === "lockedHere" || code === "locked" || code === "busy") this.patch(key, { state: "unsure" });
      else this.patch(key, { state: "failed", error: message, code });
    }
  }

  private shown({ slug, text, before }: Outgoing) {
    return new Promise<void>((done) => {
      const end = () => { clearTimeout(timer); off(); done(); };
      const there = () => !this.wanted.includes(slug) || this.threads.count(slug, text) > before;
      const timer = setTimeout(end, 3_000);
      const off = this.threads.subscribe(() => { if (there()) end(); });
      if (there()) end();
    });
  }

  private sendAgain() {
    for (const o of this.state.outgoing) {
      if (o.state !== "unsure") continue;
      if (this.now() - o.at > STILL_FRESH_MS) this.patch(o.key, { state: "old" });
      else void this.deliver(o.key, o.slug);
    }
  }
  sendNow = (key: string) => { const o = this.state.outgoing.find((x) => x.key === key); if (o) void this.deliver(key, o.slug); };
  drop = (key: string) => this.outbox((all) => all.filter((o) => o.key !== key));

  /** False: somebody was faster, or the request has changed meanwhile. */
  async answer(slug: string, request: string, allow: boolean, always: boolean, answers?: Record<string, string>): Promise<boolean> {
    try {
      await this.ask({ kind: "answer", slug, request, allow, always, ...(answers && { answers }) });
      return true;
    } catch (e) {
      if (faultOf(e).code === "stale") return false;
      throw e;
    }
  }
  hold = (request: string, question: string, option: string) => this.transport.hold(this.id, request, question, option);

  async configure(slug: string, change: Record<string, unknown>): Promise<boolean> {
    // What the window adds for itself, such as the agents of this computer, has no meaning there.
    const said = Object.fromEntries(PEER_SETTINGS.flatMap((k) => (k in change ? [[k, change[k] ?? null]] : [])));
    if (!Object.keys(said).length) return false;
    const done = await this.ask<{ applies?: ChangeApplies; terminal?: true }>({ kind: "configure", slug, change: said });
    this.applies = done.applies ?? null;
    return !done.terminal;
  }
  /** When the last change starts to work there. */
  lastApplies = () => this.applies;

  /** Models, agents and accounts of that computer; asked again after a while. */
  catalog(): Promise<PeerCatalog & { catalog: Catalog | null }> {
    if (!this.catalogue || this.now() - this.catalogue.at > 5 * 60_000) {
      const value = this.ask<PeerCatalog>({ kind: "catalog" });
      this.catalogue = { at: this.now(), value };
      value.catch(() => { this.catalogue = null; });
    }
    return this.catalogue.value as Promise<PeerCatalog & { catalog: Catalog | null }>;
  }

  /** A new chat there; returns its slug. Asked again after a lost connection it opens nothing twice. */
  async open(what: { project: string; agent: string; branch?: string; account?: string }): Promise<string> {
    return (await this.once<{ slug: string }>({ kind: "open", key: newKey(), ...what })).slug;
  }

  /** With a key: asked again after a lost connection it does nothing twice. */
  private async once<T>(ask: Extract<PeerAsk, { key: string }>): Promise<T> {
    for (let again = 0; ; again++) {
      try {
        return await this.ask<T>(ask);
      } catch (e) {
        if (faultOf(e).code !== "offline" || again >= 2) throw e;
        await new Promise((done) => setTimeout(done, 1_500));
      }
    }
  }
}
