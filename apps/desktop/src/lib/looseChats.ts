import { chatReducer, emptyChat, type Block, type ChatUsage, type Turn } from "./chatModel";
import type { ChatStore, Thread, ThreadMeta } from "./chatStore";

/** A conversation held in Rozmowy, as listed: open in a tab or not. */
export interface LooseRecord {
  id: string;
  title: string;
  projectName: string;
  sessionId: string | null;
  /** Last message, Unix ms. */
  at: number;
}

const META_KEYS = [
  "title", "modelIdx", "effort", "perm", "cwd", "projectPath", "projectName", "createdAt", "acpModel", "selectedModel",
  "autoModel", "managerMode", "availableAgents", "fastMode", "ultracode", "account", "disabledMcp",
] as const satisfies readonly (keyof ThreadMeta)[];

interface Stored {
  meta: Pick<ThreadMeta, (typeof META_KEYS)[number]>;
  sessionId: string | null;
  usage: ChatUsage | null;
  turns: Turn[];
}

type LooseStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "desk2.loose.";
const OPEN_KEY = "desk2.loose-open";
const MAX_TURNS = 60;
const MAX_OUTPUT = 4_000;

/** Rozmowy holds every chat that is neither a Sesje tile nor a bot's own chat. */
export const isLoose = (t: Thread) => !t.meta.tile && !t.meta.id.startsWith("bot:");

const lastAt = (turns: Turn[], fallback: number) => turns.at(-1)?.at ?? fallback;

/** Tool output is only a preview in a reopened conversation; the agent keeps its own full transcript. */
const slim = (blocks: Block[]): Block[] =>
  blocks.map((b) => {
    if (b.kind === "subagent") return { ...b, children: slim(b.children) };
    if (b.kind === "tool" && (b.output?.length ?? 0) > MAX_OUTPUT) return { ...b, output: b.output!.slice(0, MAX_OUTPUT) + "\n…" };
    return b;
  });

/**
 * Keeps the conversations of Rozmowy across a restart or a page reload: the last turns, the settings and the agent
 * session, so the next message continues the same conversation. Temporary conversations are never written.
 */
export class LooseChats {
  private records = new Map<string, LooseRecord>();
  private written = new Map<string, { meta: ThreadMeta; length: number; busy: boolean; sessionId: string | null }>();
  private listeners = new Set<() => void>();
  private snap: LooseRecord[] = [];
  private restored = false;

  constructor(private store: ChatStore, private storage: LooseStorage | null) {}

  /** Restores the open tabs and starts following the store. Returns the way to stop. */
  connect(): () => void {
    if (!this.restored) {
      this.restored = true;
      this.load();
      for (const id of this.openIds()) this.open(id);
    }
    this.onStore();
    return this.store.subscribe(this.onStore);
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  /** Every kept conversation, newest first. */
  list = (): LooseRecord[] => this.snap;

  /** Puts a kept conversation back into a tab. False when it is not kept here. */
  open(id: string): boolean {
    if (this.store.get(id)) return true;
    const stored = this.read(id);
    if (!stored) return false;
    const last = stored.turns.at(-1);
    const chat = { ...emptyChat(), turns: stored.turns, usage: stored.usage };
    this.store.seed(
      { ...stored.meta, id, started: false, tile: null, mirror: false },
      {
        // The app ended while the agent was answering: that answer will not go on.
        ...(last?.role === "agent" && last.running
          ? chatReducer(chat, { type: "event", event: { chatId: id, type: "turn_end", sessionId: null, interrupted: true }, at: last.at })
          : chat),
        sessionId: stored.sessionId,
      },
    );
    return true;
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

  private onStore = () => {
    const threads = this.store.getSnapshot().filter((t) => isLoose(t) && !t.meta.temporary);
    let changed = false;
    for (const t of threads) {
      if (!t.chat.turns.length) continue;
      const w = this.written.get(t.meta.id);
      // Streamed text changes the turns many times a second: written when a message is added or a turn ends.
      if (w && w.meta === t.meta && w.length === t.chat.turns.length && w.busy === t.chat.busy && w.sessionId === t.chat.sessionId) continue;
      this.written.set(t.meta.id, { meta: t.meta, length: t.chat.turns.length, busy: t.chat.busy, sessionId: t.chat.sessionId });
      this.write(t);
      changed = true;
    }
    const open = JSON.stringify(threads.map((t) => t.meta.id));
    if (open !== (this.storage?.getItem(OPEN_KEY) ?? "[]")) this.set(OPEN_KEY, open);
    if (changed) this.publish();
  };

  private write({ meta, chat }: Thread) {
    const kept = Object.fromEntries(META_KEYS.map((k) => [k, meta[k]])) as unknown as Stored["meta"];
    const turns = chat.turns.slice(-MAX_TURNS).map((t) => (t.role === "agent" ? { ...t, blocks: slim(t.blocks) } : t));
    const stored: Stored = { meta: kept, sessionId: chat.sessionId, usage: chat.usage, turns };
    this.records.set(meta.id, record(meta.id, stored));
    this.set(PREFIX + meta.id, JSON.stringify(stored));
  }

  /** A full storage gives up the shown history of the oldest conversations; they still continue by their session. */
  private set(key: string, value: string) {
    if (!this.storage) return;
    const oldest = [...this.records.values()].sort((a, b) => a.at - b.at);
    for (;;) {
      try {
        return this.storage.setItem(key, value);
      } catch {
        const id = oldest.shift()?.id;
        if (!id) return;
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
    this.snap = [...this.records.values()].sort((a, b) => b.at - a.at);
    this.listeners.forEach((l) => l());
  }
}

function record(id: string, s: Stored): LooseRecord {
  return { id, title: s.meta.title, projectName: s.meta.projectName, sessionId: s.sessionId, at: lastAt(s.turns, s.meta.createdAt) };
}

/** A conversation started in a terminal in the folder of loose conversations. */
export interface LooseTranscript { id: string; title: string; at: number }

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

/** One list of Rozmowy: open tabs, conversations kept by Desk and those from the terminal, each once, newest first. */
export function looseRows(threads: Thread[], records: LooseRecord[], transcripts: LooseTranscript[]): LooseRow[] {
  const rows: LooseRow[] = threads.map(({ meta, chat }) => ({
    id: meta.id, title: meta.title, projectName: meta.projectName, sessionId: chat.sessionId,
    at: lastAt(chat.turns, meta.createdAt), open: true, temporary: !!meta.temporary,
  }));
  const ids = new Set(rows.map((r) => r.id));
  for (const r of records) if (!ids.has(r.id)) rows.push({ ...r, open: false, temporary: false });
  const sessions = new Set(rows.map((r) => r.sessionId));
  for (const t of transcripts) {
    if (!sessions.has(t.id)) rows.push({ id: TRANSCRIPT_ROW + t.id, title: t.title, projectName: "", sessionId: t.id, at: t.at, open: false, temporary: false });
  }
  return rows.sort((a, b) => b.at - a.at);
}
