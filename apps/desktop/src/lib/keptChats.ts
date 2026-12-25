import type { FileChange, HistorySession } from "@desk2/protocol";
import { chatReducer, emptyChat, ended, type Block, type ChatState, type ChatUsage, type Turn } from "./chatModel";
import type { ChatStore, Thread, ThreadMeta } from "./chatStore";
import { keepRoom } from "./keepRoom";
import { TalkTabs } from "./talkTabs";
import { threadModel, tileChatId } from "./tileChat";

/** A conversation Desk keeps, on the screen or not. */
export interface KeptRecord {
  id: string;
  title: string;
  projectName: string;
  /** Slug of its Sesje tile; null: a conversation of Rozmowy. */
  tile: string | null;
  sessionId: string | null;
  /** Last message, Unix ms. */
  at: number;
  agent: string;
  /** It was in Manager mode. */
  manager?: boolean;
}

const META_KEYS = [
  "title", "modelIdx", "effort", "perm", "cwd", "projectPath", "projectName", "createdAt", "acpModel", "selectedModel",
  "autoModel", "managerMode", "availableAgents", "fastMode", "ultracode", "account", "disabledMcp", "tile", "tileAgent", "routeReason",
] as const satisfies readonly (keyof ThreadMeta)[];

interface Stored {
  meta: Pick<ThreadMeta, (typeof META_KEYS)[number]>;
  sessionId: string | null;
  usage: ChatUsage | null;
  turns: Turn[];
}

type KeptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "desk2.loose.";
const OPEN_KEY = "desk2.loose-open";
const MAX_TURNS = 60;
const MAX_OUTPUT = 4_000;
/** Characters of changed lines in one conversation. */
const MAX_CHANGES = 100_000;

/** Rozmowy holds every chat that is neither a Sesje tile nor a bot's own chat or its part in the team channel. */
export const isLoose = (t: Thread) => !t.meta.tile && !/^bot(-team)?:/.test(t.meta.id);
/** A tile's own chat, not a view of its terminal. */
const isTileChat = ({ meta }: Thread) => !!meta.tile && !meta.mirror && meta.id === tileChatId(meta.tile);

const lastAt = (turns: Turn[], fallback: number) => turns.at(-1)?.at ?? fallback;

/**
 * The last turns, short enough to keep. Tool output is only a preview in a reopened conversation (the agent has its own
 * full transcript), and the lines of file changes stay in the newest answers; the older ones keep their counts.
 */
export function keptTurns(turns: Turn[]): Turn[] {
  let left = MAX_CHANGES;
  const shorter = (change: FileChange): FileChange => {
    const size = change.hunks.reduce((sum, hunk) => sum + hunk.lines.reduce((n, line) => n + line.length, 0), 0);
    if (size > left) return { ...change, hunks: [], cut: true };
    left -= size;
    return change;
  };
  const slim = (b: Block): Block => {
    if (b.kind === "subagent") return { ...b, children: newestFirst(b.children, slim) };
    if (b.kind !== "tool") return b;
    const long = (b.output?.length ?? 0) > MAX_OUTPUT;
    return { ...b, ...(long && { output: b.output!.slice(0, MAX_OUTPUT) + "\n…" }), ...(b.changes && { changes: b.changes.map(shorter) }) };
  };
  return newestFirst(turns.slice(-MAX_TURNS), (t) => (t.role === "agent" ? { ...t, blocks: newestFirst(t.blocks, slim) } : t));
}
/** `map` that starts at the end of the list. */
const newestFirst = <T>(list: T[], fn: (item: T) => T): T[] => [...list].reverse().map(fn).reverse();

/** Kept turns as a conversation. The app ended while the agent was at work: neither that answer nor its agents go on. */
export function reopened(id: string, turns: Turn[]): ChatState {
  const chat = { ...emptyChat(), turns };
  const last = turns.at(-1);
  return ended(
    last?.role === "agent" && last.running
      ? chatReducer(chat, { type: "event", event: { chatId: id, type: "turn_end", sessionId: null, interrupted: true }, at: last.at })
      : chat,
  );
}

let wanted: string | null = null;
/** Rozmowy shows this conversation: now, or as soon as the person is there. */
export function showLoose(id: string) {
  wanted = id;
  window.dispatchEvent(new Event(SHOW_LOOSE));
}
export const SHOW_LOOSE = "desk2:show-loose";
export function takeLoose(): string | null {
  const id = wanted;
  wanted = null;
  return id;
}

/** "/clear" of a conversation of Rozmowy: it stays on the list and an empty one with its settings takes the screen. */
export function startAfresh(store: Pick<ChatStore, "create" | "close">, { meta }: Thread) {
  showLoose(store.create({ ...meta, id: undefined, title: "" }));
  void store.close(meta.id);
}

/** A new session has the slug of an earlier one, or the tile was closed: its chat starts empty. */
export function forgetTileChat(slug: string) {
  try { localStorage.removeItem(PREFIX + tileChatId(slug)); } catch { /* no storage: nothing is kept */ }
}

const movers = new Set<(from: string, to: string, account: string) => void>();
const earlier = new Map<string, string[]>();
/** The slugs a session had before its account was changed, oldest first, while this window runs. */
export const earlierSlugs = (slug: string): string[] => earlier.get(slug) ?? [];
/** A tile's session goes on under another slug, at another account: what its chat showed goes with it. */
export function moveTileChat(from: string, to: string, account: string) {
  earlier.set(to, [...earlierSlugs(from), from].filter((s) => s !== to));
  earlier.delete(from);
  movers.forEach((move) => move(from, to, account));
}

/**
 * Keeps the conversations of Rozmowy and of the chats in Sesje tiles across a restart or a page reload: the last turns,
 * the settings and the agent session, so the next message continues the same conversation. Temporary conversations are
 * never written.
 */
export class KeptChats {
  private records = new Map<string, KeptRecord>();
  private written = new Map<string, { meta: ThreadMeta; length: number; busy: boolean; sessionId: string | null }>();
  private listeners = new Set<() => void>();
  private snap: KeptRecord[] = [];
  private restored = false;
  /** The cards of Rozmowy: not the same as the conversations in memory. */
  readonly tabs: TalkTabs;

  constructor(private store: ChatStore, private storage: KeptStorage | null) {
    this.tabs = new TalkTabs(store, storage);
  }

  /**
   * Restores the conversations that were in memory (what waits or reports in one finds it there) and starts following
   * the store. Returns the way to stop.
   */
  connect(): () => void {
    if (!this.restored) {
      this.restored = true;
      this.load();
      for (const id of this.openIds()) this.open(id);
      // The one looked at last may no longer be among them.
      const { active } = this.tabs.get();
      if (active && !this.open(active)) this.tabs.close(active);
    }
    this.onStore();
    movers.add(this.move);
    const off = this.store.subscribe(this.onStore);
    const offTabs = this.tabs.connect(this.latest);
    return () => {
      movers.delete(this.move);
      off();
      offTabs();
    };
  }

  private move = (from: string, to: string, account: string) => {
    const raw = this.pack(from);
    if (!raw) return;
    if (from !== to) this.remove(tileChatId(from));
    const stored = JSON.parse(raw) as Stored;
    this.seed(tileChatId(to), { ...stored, meta: { ...stored.meta, tile: to, account } });
  };

  /** The conversation of Rozmowy with the latest message, of those in memory. */
  private latest = () => this.loose().find((r) => this.store.get(r.id))?.id ?? "";

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  /** The conversations of Rozmowy, newest first. */
  loose = (): KeptRecord[] => this.snap;

  /** Everything Desk keeps or kept since it started, also of tiles closed meanwhile. */
  all = (): KeptRecord[] => [...this.records.values()];

  /** The conversation that continues this agent session, in Rozmowy or in a tile. */
  find(sessionId: string): KeptRecord | undefined {
    return [...this.records.values()].find((r) => r.sessionId === sessionId && this.read(r.id));
  }

  /** Puts a kept conversation back on the screen. False when it is not kept here. */
  open(id: string): boolean {
    if (this.store.get(id)) return true;
    const stored = this.read(id);
    if (stored) this.seed(id, stored);
    return !!stored;
  }

  /** The chat of a tile that opens again and may get another slug: call the result with that slug. */
  carry(slug: string): (to: string) => void {
    const stored = this.read(tileChatId(slug));
    return (to) => {
      if (stored) this.seed(tileChatId(to), { ...stored, meta: { ...stored.meta, tile: to } });
    };
  }

  /** What is kept of a tile's chat, with the answer being written now and settings chosen before the first message. */
  pack(slug: string): string | null {
    const thread = this.store.get(tileChatId(slug));
    return thread && isTileChat(thread) && !thread.meta.temporary
      ? JSON.stringify(packed(thread))
      : this.storage?.getItem(PREFIX + tileChatId(slug)) ?? null;
  }

  /** Keeps what `pack` gave for the session that has this slug now; `revive` shows it once its tile is there. */
  unpack(slug: string, raw: string) {
    try {
      const stored = JSON.parse(raw) as Stored;
      this.set(PREFIX + tileChatId(slug), JSON.stringify({ ...stored, meta: { ...stored.meta, tile: slug } }));
    } catch { /* a damaged record: the session opens with an empty chat */ }
  }

  revive(slug: string) {
    const id = tileChatId(slug);
    const now = this.store.get(id)?.chat;
    const stored = now?.turns.length || now?.sessionId ? null : this.read(id);
    if (stored) this.seed(id, stored);
  }

  /** Takes a conversation off the list. Returns the way back. */
  remove(id: string): () => void {
    const raw = this.storage?.getItem(PREFIX + id);
    void this.store.close(id);
    this.storage?.removeItem(PREFIX + id);
    this.records.delete(id);
    this.written.delete(id);
    this.publish();
    return () => {
      if (!raw) return;
      this.set(PREFIX + id, raw);
      this.load();
    };
  }

  private seed(id: string, { meta, turns, usage, sessionId }: Stored) {
    this.store.seed({ ...meta, id, started: false, tile: meta.tile ?? null, mirror: false }, { ...reopened(id, turns), usage, sessionId });
  }

  private onStore = () => {
    const threads = this.store.getSnapshot().filter((t) => (isLoose(t) || isTileChat(t)) && !t.meta.temporary);
    let changed = false;
    for (const t of threads) {
      const w = this.written.get(t.meta.id);
      if (!t.chat.turns.length) {
        // Nothing was said here yet, or "/clear" ended what is written: the old conversation must not come back.
        if (!w || t.chat.sessionId) continue;
        this.storage?.removeItem(PREFIX + t.meta.id);
        this.records.delete(t.meta.id);
        this.written.delete(t.meta.id);
        changed = true;
        continue;
      }
      // Streamed text changes the turns many times a second: written when a message is added or a turn ends.
      if (w && w.meta === t.meta && w.length === t.chat.turns.length && w.busy === t.chat.busy && w.sessionId === t.chat.sessionId) continue;
      this.written.set(t.meta.id, { meta: t.meta, length: t.chat.turns.length, busy: t.chat.busy, sessionId: t.chat.sessionId });
      this.write(t);
      changed = true;
    }
    const open = JSON.stringify(threads.filter(isLoose).map((t) => t.meta.id));
    if (open !== (this.storage?.getItem(OPEN_KEY) ?? "[]")) this.set(OPEN_KEY, open);
    if (changed) this.publish();
  };

  private write(thread: Thread) {
    const { meta } = thread;
    const stored = packed(thread);
    this.records.set(meta.id, record(meta.id, stored));
    this.set(PREFIX + meta.id, JSON.stringify(stored));
  }

  /**
   * A full storage gives up the shown history of the oldest conversations, then a part of the longest ones, open or
   * not. They all still continue by their session.
   */
  private set(key: string, value: string) {
    if (!this.storage) return;
    const oldest = [...this.records.values()].sort((a, b) => a.at - b.at);
    for (;;) {
      try {
        return this.storage.setItem(key, value);
      } catch {
        const id = oldest.shift()?.id;
        if (!id) return void keepRoom(this.storage, key, value);
        const old = PREFIX + id === key || this.store.get(id) ? null : this.read(id);
        if (!old?.turns.length || !old.sessionId) continue;
        const at = lastAt(old.turns, old.meta.createdAt);
        try { this.storage.setItem(PREFIX + id, JSON.stringify({ ...old, turns: [], meta: { ...old.meta, createdAt: at } })); } catch { /* the next one may free enough */ }
      }
    }
  }

  private read(id: string): Stored | null {
    try {
      const v = JSON.parse(this.storage?.getItem(PREFIX + id) ?? "null") as Stored | null;
      return v?.meta && Array.isArray(v.turns) ? v : null;
    } catch {
      return null;
    }
  }

  private openIds(): string[] {
    try {
      const v: unknown = JSON.parse(this.storage?.getItem(OPEN_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((id) => typeof id === "string") : [];
    } catch {
      return [];
    }
  }

  private load() {
    for (let i = 0; i < (this.storage?.length ?? 0); i++) {
      const key = this.storage!.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const id = key.slice(PREFIX.length);
      const stored = this.read(id);
      if (stored) this.records.set(id, record(id, stored));
    }
    this.publish();
  }

  private publish() {
    this.snap = [...this.records.values()].filter((r) => !r.tile).sort((a, b) => b.at - a.at);
    this.listeners.forEach((l) => l());
  }
}

function packed({ meta, chat }: Thread): Stored {
  const kept = Object.fromEntries(META_KEYS.map((k) => [k, meta[k]])) as unknown as Stored["meta"];
  return { meta: kept, sessionId: chat.sessionId, usage: chat.usage, turns: keptTurns(chat.turns) };
}

function record(id: string, { meta, turns, sessionId }: Stored): KeptRecord {
  const agent = meta.autoModel ? "auto" : meta.selectedModel?.program === "agy" ? "agy" : threadModel(meta).agent;
  return { id, title: meta.title, projectName: meta.projectName, tile: meta.tile ?? null, sessionId, at: lastAt(turns, meta.createdAt), agent, ...(meta.managerMode && { manager: true }) };
}

export interface LooseRow {
  /** Chat id, or `session:<id>` for a conversation known only from its transcript. */
  id: string;
  title: string;
  projectName: string;
  sessionId: string | null;
  at: number;
  open: boolean;
  temporary: boolean;
}

export const TRANSCRIPT_ROW = "session:";

/** One list of Rozmowy: open tabs, conversations kept by Desk and those from the transcripts, each once, newest first. */
export function looseRows(threads: Thread[], records: KeptRecord[], transcripts: Pick<HistorySession, "id" | "title" | "modifiedMs">[]): LooseRow[] {
  const rows: LooseRow[] = threads.map(({ meta, chat }) => ({
    id: meta.id, title: meta.title, projectName: meta.projectName, sessionId: chat.sessionId,
    at: lastAt(chat.turns, meta.createdAt), open: true, temporary: !!meta.temporary,
  }));
  const ids = new Set(rows.map((r) => r.id));
  for (const r of records) if (!ids.has(r.id)) rows.push({ ...r, open: false, temporary: false });
  const sessions = new Set(rows.map((r) => r.sessionId));
  for (const t of transcripts) {
    if (!sessions.has(t.id)) rows.push({ id: TRANSCRIPT_ROW + t.id, title: t.title, projectName: "", sessionId: t.id, at: t.modifiedMs, open: false, temporary: false });
  }
  return rows.sort((a, b) => b.at - a.at);
}
