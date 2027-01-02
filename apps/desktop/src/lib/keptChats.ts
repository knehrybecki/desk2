import type { FileChange, HistorySession } from "@desk2/protocol";
import {
  activeHistoryBackend,
  ChatHistoryWriter,
  clearHistoryWindow,
  corruptPathFromError,
  getHistoryWindow,
  INITIAL_DISK_WINDOW,
  LOAD_MORE_DISK_WINDOW,
  readLocalIndex,
  registerHistoryFlusher,
  registerOlderLoader,
  removeLocalIndex,
  setHistoryWindow,
  writeLocalIndex,
  type ChatHistoryBackend,
  type ChatHistoryIndexEntry,
  type StoredConversation,
} from "./chatHistory";
import { DEFAULT_CHAT } from "./chatCatalog";
import { isPersistentLabel } from "./chatTopic";
import { chatReducer, emptyChat, ended, type Block, type ChatState, type ChatUsage, type Turn } from "./chatModel";
import type { ChatStore, SessionOwner, Thread, ThreadMeta } from "./chatStore";
import { keepRoom } from "./keepRoom";
import { beganWithScreen, extractLiveSay, isLiveConversation, isVoiceConversation, liveSummaryFromTurns } from "./screenLive";
import { TalkTabs } from "./talkTabs";
import { threadModel, TILE_CHAT, tileChatId } from "./tileChat";

/** A conversation Desk keeps, on the screen or not. */
export interface KeptRecord {
  id: string;
  title: string;
  projectName: string;
  /** Slug of its Sesje tile; null: a conversation of Rozmowy, or one held by voice. */
  tile: string | null;
  sessionId: string | null;
  /** Last message, Unix ms. */
  at: number;
  agent: string;
  /** It was in Manager mode. */
  manager?: boolean;
  /** Short one-line summary of the last visible message (up to 120 chars). */
  preview?: string;
  /** Whether the last visible message was written by the owner. */
  byMe?: boolean;
  /** Held by voice: on the list in Głos, not in Rozmowy. */
  voice?: boolean;
  /** Conversation belongs to "Ekran na żywo", one kind of those held by voice. */
  screenLive?: boolean;
  /** First user command spoken/typed in an "Ekran na żywo" conversation. */
  liveCommand?: string;
  /** Duration of an "Ekran na żywo" conversation in milliseconds. */
  liveDurationMs?: number;
  /** Number of actions executed in an "Ekran na żywo" conversation. */
  liveActions?: number;
}

const META_KEYS = [
  "title", "titleSource", "modelIdx", "effort", "perm", "cwd", "projectPath", "projectName", "createdAt", "acpModel", "selectedModel",
  "autoModel", "managerMode", "availableAgents", "fastMode", "ultracode", "account", "disabledMcp", "tile", "tileAgent", "routeReason", "screen", "voice",
] as const satisfies readonly (keyof ThreadMeta)[];

interface IndexSummaryMeta {
  _preview?: string;
  _byMe?: boolean;
  _liveCommand?: string;
  _liveDurationMs?: number;
  _liveActions?: number;
  _liveBackfilled?: boolean;
  /** Its first message was looked at: it is no held-Fn question from before the mark `voice`. */
  _voiceChecked?: boolean;
}

interface Stored {
  meta: Pick<ThreadMeta, (typeof META_KEYS)[number]> & IndexSummaryMeta;
  sessionId: string | null;
  usage: ChatUsage | null;
  turns: Turn[];
  owner?: SessionOwner;
  carryOver?: boolean;
  moveFrom?: { from: string | undefined };
  /** Pointer to a full conversation file in `chat-history/` (used by closed/undo snapshots). */
  historyId?: string;
}

type KeptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export const LOOSE_STORAGE_PREFIX = "desk2.loose.";
const PREFIX = LOOSE_STORAGE_PREFIX;
const OPEN_KEY = "desk2.loose-open";
const MAX_OUTPUT = 4_000;
/** Characters of changed lines in one conversation. */
const MAX_CHANGES = 100_000;

/**
 * A chat that is neither a Sesje tile nor a bot's own chat or its part in the team channel. Those held by voice are kept
 * the same way; `looseRows` and `voiceRows` part the two lists.
 */
export const isLoose = (t: Thread) => !t.meta.tile && !t.meta.id.startsWith(TILE_CHAT) && !/^bot(-team)?:/.test(t.meta.id);
/** A tile's own chat, not a view of its terminal. */
const isTileChat = ({ meta }: Thread) => !!meta.tile && !meta.mirror && meta.id === tileChatId(meta.tile);

const lastAt = (turns: Turn[], fallback: number) => turns.at(-1)?.at ?? fallback;

/**
 * Prepares turns for persistent storage. All turns are kept (no 60-turn cap);
 * huge tool outputs keep a preview and changed file hunks stay in the newest
 * answers while older edits keep their line counts.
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
  return newestFirst(turns, (t) => (t.role === "agent" ? { ...t, blocks: newestFirst(t.blocks, slim) } : t));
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

let wantedVoice: string | null = null;
/** Głos shows this conversation on its list: now, or as soon as the person is there. */
export function showVoice(id: string) {
  wantedVoice = id;
  window.dispatchEvent(new Event(SHOW_VOICE));
}
export const SHOW_VOICE = "desk2:show-voice";
export const wantsVoice = () => wantedVoice !== null;
export function takeVoice(): string | null {
  const id = wantedVoice;
  wantedVoice = null;
  return id;
}

/** "/clear" of a conversation of Rozmowy or Głos: it stays on the list and an empty one with its settings takes the screen. */
export function startAfresh(store: Pick<ChatStore, "create" | "close">, { meta }: Thread) {
  (isVoiceConversation(meta) ? showVoice : showLoose)(store.create({ ...meta, id: undefined, title: "" }));
  void store.close(meta.id);
}

/** The model a chat works with and how hard it thinks. */
type Choice = Pick<ThreadMeta, "modelIdx" | "effort" | "selectedModel" | "fastMode" | "ultracode">;
/** Undefined: Auto chose for each message. */
const choiceOf = (meta: Partial<Stored["meta"]> | undefined): Choice | undefined => {
  if (!meta || meta.autoModel || meta.modelIdx === undefined || meta.effort === undefined) return undefined;
  const { modelIdx, effort, selectedModel, fastMode, ultracode } = meta;
  return { modelIdx, effort, selectedModel, fastMode, ultracode };
};

/** A conversation that a tile with this slug held, after its chat was forgotten. `choice`: what it was set to, for going back to it. */
export interface PastTile { slug: string; conversation: string; title: string; titleSource?: ThreadMeta["titleSource"]; since: number; choice?: Choice }
const PAST_KEY = "desk2.past-tiles";
const MAX_PAST = 300;

export function pastTiles(): PastTile[] {
  try {
    const found: unknown = JSON.parse(localStorage.getItem(PAST_KEY) ?? "[]");
    return Array.isArray(found) ? found : [];
  } catch {
    return [];
  }
}

const forgetters = new Set<(id: string) => void>();

/**
 * A new session has the slug of an earlier one, or the tile was closed: its chat starts empty. Which conversation it was
 * stays written down, so that a mention of that session still leads to it in the history. `name`: given by the person.
 */
export function forgetTileChat(slug: string, name?: string) {
  const id = tileChatId(slug);
  let sessionId: string | null = null;
  let meta: Partial<Stored["meta"]> | undefined;
  let firstTurnAt: number | undefined;
  try {
    const key = PREFIX + id;
    const stored = JSON.parse(localStorage.getItem(key) ?? "null") as Stored | null;
    localStorage.removeItem(key);
    if (stored) {
      sessionId = stored.sessionId ?? null;
      meta = stored.meta;
      firstTurnAt = stored.turns?.[0]?.at;
    }
    const indexed = readLocalIndex(localStorage).get(id);
    if (indexed) {
      if (!sessionId) sessionId = indexed.sessionId ?? null;
      if (!meta) meta = indexed.meta as unknown as Partial<Stored["meta"]>;
      if (!firstTurnAt) firstTurnAt = indexed.firstTurnAt;
      removeLocalIndex(localStorage, id);
    }
    if (sessionId) {
      const times = [meta?.createdAt, firstTurnAt].filter((t): t is number => !!t);
      const since = times.length ? Math.min(...times) : 0;
      const past: PastTile = { slug, conversation: sessionId, title: name || (meta?.title ?? ""), since, choice: choiceOf(meta) };
      if (name || meta?.titleSource) past.titleSource = name ? "manual" : meta?.titleSource;
      localStorage.setItem(PAST_KEY, JSON.stringify([...pastTiles().filter((p) => p.conversation !== past.conversation), past].slice(-MAX_PAST)));
    }
  } catch { /* no storage, or a full one: nothing is kept */ }
  forgetters.forEach((fn) => fn(id));
  void activeHistoryBackend()?.delete(id).catch(() => {});
}

export interface MoveTileChatOptions {
  /** Session id resumed by the newly opened terminal tile; never duplicated into the tile's chat thread. */
  terminalResume?: string;
}

const movers = new Set<(from: string, to: string, account: string, opts?: MoveTileChatOptions) => void>();
const tileInspectors = new Set<(slug: string) => string | undefined>();
const tileReleasers = new Set<(slug: string) => Promise<void>>();
const earlier = new Map<string, string[]>();
/** The slugs a session had before its account was changed, oldest first, while this window runs. */
export const earlierSlugs = (slug: string): string[] => earlier.get(slug) ?? [];
/** Conversation id currently held by a tile's own chat thread, if any. */
export function tileChatSessionId(slug: string): string | undefined {
  for (const inspect of tileInspectors) {
    const id = inspect(slug);
    if (id) return id;
  }
  return undefined;
}
/** Releases the backend process of a tile's chat thread before the tile is restarted on another account. */
export async function releaseTileChat(slug: string): Promise<void> {
  await Promise.all([...tileReleasers].map((release) => release(slug)));
}
/** A tile's session goes on under another slug, at another account: what its chat showed goes with it. */
export function moveTileChat(from: string, to: string, account: string, opts?: MoveTileChatOptions) {
  earlier.set(to, [...earlierSlugs(from), from].filter((s) => s !== to));
  earlier.delete(from);
  movers.forEach((move) => move(from, to, account, opts));
}

type Known = Partial<Pick<ChatHistoryIndexEntry, "cwd" | "firstTurnAt" | "at">>;

/**
 * The settings of a kept conversation, with something in place of each one that a damaged record lost. The id of a
 * tile's chat says which tile it is of, so that it never passes for a conversation of Rozmowy.
 */
function wholeMeta(id: string, saved: Partial<Stored["meta"]> | null | undefined, known: Known = {}): Stored["meta"] {
  const meta = saved ?? {};
  const tile = meta.tile || (id.startsWith(TILE_CHAT) ? id.slice(TILE_CHAT.length) : null);
  const cwd = meta.cwd || known.cwd || meta.projectPath || "";
  return {
    ...meta,
    tile,
    cwd,
    title: meta.title ?? "",
    projectPath: meta.projectPath === undefined ? (tile && cwd) || null : meta.projectPath,
    projectName: meta.projectName ?? (tile ? cwd.split(/[\\/]/).filter(Boolean).pop() ?? "" : ""),
    modelIdx: meta.modelIdx ?? DEFAULT_CHAT.modelIdx,
    effort: meta.effort ?? DEFAULT_CHAT.effort,
    perm: meta.perm || DEFAULT_CHAT.perm,
    createdAt: meta.createdAt ?? known.firstTurnAt ?? known.at ?? 0,
  };
}

/** An entry as the index may hold it. `prev`: what is known already and must not give way to a record without settings. */
function wholeEntry(entry: ChatHistoryIndexEntry, prev?: ChatHistoryIndexEntry): ChatHistoryIndexEntry {
  const saved = entry.meta as Partial<Stored["meta"]> | null;
  const lost = !saved || saved.cwd === undefined || saved.createdAt === undefined || saved.modelIdx === undefined;
  const meta = wholeMeta(entry.id, lost ? { ...prev?.meta, ...saved } : saved, entry);
  return { ...entry, kind: meta.tile && entry.kind === "loose" ? "tile" : entry.kind, meta: meta as unknown as Record<string, unknown> };
}

function indexEntryToStored(entry: ChatHistoryIndexEntry): Stored {
  return {
    meta: wholeMeta(entry.id, entry.meta, entry),
    sessionId: entry.sessionId,
    usage: entry.usage,
    turns: [],
    ...(entry.owner && { owner: entry.owner }),
    ...(entry.carryOver && { carryOver: true }),
    ...(entry.moveFrom && { moveFrom: entry.moveFrom }),
  };
}

const MAX_PREVIEW = 120;
const LIVE_CMD_LINE = /^Użytkownik:\s*(.+)$/m;

/** Collapses whitespace and strips paired Markdown formatting without mangling filenames or math expressions. */
function cleanPreview(text: string): string {
  const flat = text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*/g, "$1")
    .replace(/(?<![\p{L}\p{N}_])__([^\s_](?:[^_]*?[^\s_])?)__(?![\p{L}\p{N}._])/gu, "$1")
    .replace(/~~([^\s~](?:[^~]*?[^\s~])?)~~/g, "$1")
    .replace(/(?<![\p{L}\p{N}])\*([^\s*](?:[^*]*?[^\s*])?)\*(?![\p{L}\p{N}])/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_])_([^\s_](?:[^_]*?[^\s_])?)_(?![\p{L}\p{N}._])/gu, "$1")
    .replace(/(^|\n)\s*(?:#{1,6}|>+|-|\*)\s+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > MAX_PREVIEW ? `${flat.slice(0, MAX_PREVIEW - 1)}…` : flat;
}

/** Extracts the last visible message preview and whether the owner wrote it. Ignores running agent turns so streaming does not churn the list. */
export function conversationPreview(turns: readonly Turn[], screenLive = false): { preview: string; byMe: boolean } {
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (t.role === "agent") {
      if (t.running) continue;
      if (screenLive) {
        const say = extractLiveSay(t);
        if (say) return { preview: cleanPreview(say), byMe: false };
      }
      const block = t.blocks.findLast((b) => b.kind === "text" && b.text.trim());
      if (block?.kind === "text") {
        const preview = cleanPreview(block.text);
        if (preview) return { preview, byMe: false };
      }
    } else if (t.role === "user") {
      if (!t.text.trim() || t.text.startsWith("[Desk:")) continue;
      if (screenLive) {
        const match = LIVE_CMD_LINE.exec(t.text);
        if (match?.[1]) {
          const preview = cleanPreview(match[1]);
          if (preview) return { preview, byMe: true };
        }
        continue;
      }
      const preview = cleanPreview(t.text);
      if (preview) return { preview, byMe: true };
    }
  }
  return { preview: "", byMe: false };
}

function entryToRecord(entry: ChatHistoryIndexEntry): KeptRecord {
  const meta = wholeMeta(entry.id, entry.meta, entry);
  const agent = meta.autoModel ? "auto" : meta.selectedModel?.program === "agy" ? "agy" : threadModel(meta).agent;
  const screenLive = isLiveConversation(meta.title, meta.screen);
  return {
    id: entry.id,
    title: isPersistentLabel(meta.title) ? "" : meta.title,
    projectName: meta.projectName,
    tile: meta.tile,
    sessionId: entry.sessionId,
    at: entry.at || meta.createdAt || entry.updatedAt,
    agent,
    ...(meta.managerMode && { manager: true }),
    ...(meta._preview ? { preview: meta._preview, byMe: !!meta._byMe } : {}),
    ...(isVoiceConversation(meta) ? { voice: true } : {}),
    ...(screenLive ? {
      screenLive: true,
      ...(meta._liveCommand ? { liveCommand: meta._liveCommand } : {}),
      ...(typeof meta._liveDurationMs === "number" ? { liveDurationMs: meta._liveDurationMs } : {}),
      ...(typeof meta._liveActions === "number" ? { liveActions: meta._liveActions } : {}),
    } : {}),
  };
}

function storedToIndexEntry(id: string, stored: Stored, turnCount: number, byteSize = 0): ChatHistoryIndexEntry {
  const tile = stored.meta.tile ?? null;
  const at = lastAt(stored.turns, stored.meta.createdAt);
  const firstTurnAt = stored.turns[0]?.at;
  return {
    id,
    kind: tile ? "tile" : "loose",
    meta: stored.meta as unknown as Record<string, unknown>,
    sessionId: stored.sessionId,
    usage: stored.usage,
    at,
    turnCount,
    ...(firstTurnAt !== undefined && { firstTurnAt }),
    ...(stored.owner && { owner: stored.owner }),
    ...(stored.carryOver && { carryOver: true }),
    ...(stored.moveFrom && { moveFrom: stored.moveFrom }),
    byteSize,
    updatedAt: Date.now(),
  };
}

/**
 * Keeps the conversations of Rozmowy and of the chats in Sesje tiles across a restart or a page reload:
 * full turns in per-conversation files (with a compact startup index in localStorage), settings, and
 * the agent session so the next message continues the same conversation. Temporary conversations are never written.
 */
export class KeptChats {
  private records = new Map<string, KeptRecord>();
  private index = new Map<string, ChatHistoryIndexEntry>();
  private written = new Map<string, { meta: ThreadMeta; length: number; busy: boolean; sessionId: string | null; carryOver: boolean; moveFrom: string; shellSig: string }>();
  private listeners = new Set<() => void>();
  private snap: KeptRecord[] = [];
  private restored = false;
  private writer: ChatHistoryWriter | null;
  /** Number of earlier turns stored on disk before `store.get(id).chat.turns[0]`. */
  private diskPrefix = new Map<string, number>();
  /** Ids currently hydrating their tail from disk (never overwrite disk with empty turns while in flight). */
  private hydrating = new Map<string, Promise<void>>();
  /** Ids currently running initial transcript recovery (deduplicated per conversation). */
  private recovering = new Map<string, Promise<void>>();
  /** Last session id for which initial transcript recovery already completed in this launch. */
  private recoveredSession = new Map<string, string>();
  /** Ids currently prepending recovered/older turns into `store` (never trigger a redundant disk write). */
  private applyingHistory = new Set<string>();
  /** Ids whose tail has been loaded from disk or created fresh during this session. */
  private loadedFromDisk = new Set<string>();
  /** Ids shown from the end of the agent's transcript, whose beginning nobody has read yet: the chat says that there is more. */
  private startUnread = new Set<string>();
  /** `store.clearCount(id)` captured when `id` was opened/written, so `/clear` cancels stale async loads. */
  private knownClear = new Map<string, number>();
  /** Dirty threads waiting for hydration to finish before scheduling a write. */
  private deferredWrite = new Set<string>();
  /** Copies for closed tiles being made, by slug. False: there is none. */
  private snapshots = new Map<string, Promise<boolean>>();
  /** Files of restored tiles on their way back. Until then the disk says that the conversation is empty. */
  private arriving = new Map<string, Promise<void>>();
  /** Pending undo snapshots for deleted conversations. */
  private undoFiles = new Map<string, string>();
  /** One-shot lazy backfill timer for older "Ekran na żywo" entries lacking command/duration/actions in the index. */
  private liveBackfillTimer: ReturnType<typeof setTimeout> | null = null;
  private liveBackfillJob: Promise<number> | null = null;
  private connected = false;
  /** The cards of Rozmowy: not the same as the conversations in memory. */
  readonly tabs: TalkTabs;

  constructor(
    private store: ChatStore,
    private storage: KeptStorage | null,
    private history: ChatHistoryBackend | null = activeHistoryBackend(),
  ) {
    this.tabs = new TalkTabs(store, storage);
    this.writer = this.history ? new ChatHistoryWriter(this.history) : null;
  }

  /**
   * Restores the conversations that were in memory (what waits or reports in one finds it there) and starts following
   * the store. Returns the way to stop.
   */
  connect(): () => void {
    this.connected = true;
    if (!this.restored) {
      this.restored = true;
      this.load();
      for (const id of this.openIds()) this.open(id);
      // The one looked at last may no longer be among them, or it was held by voice and has no card here any more.
      const { active } = this.tabs.get();
      if (active && (active.startsWith(TILE_CHAT) || this.records.get(active)?.voice || !this.open(active))) this.tabs.close(active);
      if (this.history) void this.syncFromDisk();
      this.scheduleLiveBackfill();
    }
    this.onStore();
    movers.add(this.move);
    tileInspectors.add(this.inspectTile);
    tileReleasers.add(this.releaseTile);
    forgetters.add(this.onForgotten);
    const offFlusher = this.writer ? registerHistoryFlusher(() => this.flush()) : () => {};
    const off = this.store.subscribe(this.onStore);
    const offTabs = this.tabs.connect(this.latest);
    return () => {
      this.connected = false;
      if (this.liveBackfillTimer !== null) {
        clearTimeout(this.liveBackfillTimer);
        this.liveBackfillTimer = null;
      }
      movers.delete(this.move);
      tileInspectors.delete(this.inspectTile);
      tileReleasers.delete(this.releaseTile);
      forgetters.delete(this.onForgotten);
      offFlusher();
      this.writer?.dispose();
      off();
      offTabs();
    };
  }

  private scheduleLiveBackfill() {
    if (!this.history || !this.connected || this.liveBackfillTimer !== null || this.liveBackfillJob) return;
    if (!this.needsLiveBackfill().length) return;
    this.liveBackfillTimer = setTimeout(() => {
      this.liveBackfillTimer = null;
      if (!this.connected) return;
      void this.backfillLiveMetadata();
    }, 100);
  }

  private needsLiveBackfill(): string[] {
    const out: string[] = [];
    for (const [id, entry] of this.index) {
      if (entry.kind !== "loose") continue;
      const meta = entry.meta as unknown as Stored["meta"];
      if (lacksLiveWork(meta) || maybeVoice(meta)) out.push(id);
    }
    return out;
  }

  /**
   * Lazily backfills first command, duration and action count for legacy "Ekran na żywo" conversations without blocking
   * startup, and finds the held-Fn questions from before they had a mark.
   */
  async backfillLiveMetadata(): Promise<number> {
    if (!this.history) return 0;
    if (this.liveBackfillJob) return this.liveBackfillJob;
    const targets = this.needsLiveBackfill();
    if (!targets.length) return 0;
    let job: Promise<number>;
    job = (async () => {
      let updated = 0;
      for (const id of targets) {
        if (!this.connected) break;
        const entry = this.index.get(id);
        if (!entry || entry.kind !== "loose") continue;
        const meta = entry.meta as unknown as Stored["meta"];
        const unmarked = maybeVoice(meta);
        if (!unmarked && !lacksLiveWork(meta)) continue;
        const page = await this.history!.read(id, { limit: INITIAL_DISK_WINDOW }).catch(() => null);
        if (!this.connected || !this.index.has(id) || !page || page.corruptPath) continue;
        let turns = page.turns;
        if (page.startOffset > 0) {
          const head = await this.history!.read(id, { limit: 10, before: Math.min(10, page.startOffset) }).catch(() => null);
          if (head && !head.corruptPath && head.turns.length) turns = [...head.turns, ...page.turns];
        }
        if (unmarked) {
          const latest = this.index.get(id);
          if (!latest || !this.connected) continue;
          const voice = beganWithScreen(turns);
          const nextEntry: ChatHistoryIndexEntry = { ...latest, meta: { ...latest.meta, ...(voice ? { voice: true } : { _voiceChecked: true }) } };
          this.index.set(id, nextEntry);
          this.records.set(id, entryToRecord(nextEntry));
          updated++;
          void this.history!.patchMeta(id, { meta: nextEntry.meta }).catch(() => {});
          if (voice) {
            this.store.markVoice(id);
            this.tabs.close(id);
          }
          continue;
        }
        const live = turns.length ? liveSummaryFromTurns(turns, Number(meta.createdAt) || entry.at) : null;
        const pv = !meta._preview && page.turns.length ? conversationPreview(page.turns, true) : null;
        const latest = this.index.get(id);
        if (!latest || !this.connected) continue;
        const nextMeta: Record<string, unknown> = {
          ...latest.meta,
          screen: true,
          _liveBackfilled: true,
          ...(live?.command ? { _liveCommand: live.command } : {}),
          ...(live ? { _liveDurationMs: live.durationMs, _liveActions: live.actions } : {}),
          ...(pv?.preview ? { _preview: pv.preview, _byMe: pv.byMe } : {}),
        };
        const nextEntry: ChatHistoryIndexEntry = { ...latest, meta: nextMeta };
        this.index.set(id, nextEntry);
        this.records.set(id, entryToRecord(nextEntry));
        updated++;
        void this.history!.patchMeta(id, { meta: nextMeta }).catch(() => {});
      }
      if (updated > 0) {
        writeLocalIndex(this.storage, this.index);
        this.publish();
      }
      return updated;
    })().finally(() => {
      if (this.liveBackfillJob === job) this.liveBackfillJob = null;
    });
    this.liveBackfillJob = job;
    return job;
  }

  /** Incorporates a conversation entry migrated from localStorage into the active index. */
  ingestMigrated(migrated: ChatHistoryIndexEntry) {
    if (migrated.kind !== "loose" && migrated.kind !== "tile") return;
    const entry = wholeEntry(migrated, this.index.get(migrated.id));
    this.index.set(entry.id, entry);
    this.records.set(entry.id, entryToRecord(entry));
    this.publish();
    this.scheduleLiveBackfill();
    if (!this.history || !this.store.get(entry.id)) return;
    if (!this.loadedFromDisk.has(entry.id) && !this.hydrating.has(entry.id)) {
      void this.hydrate(entry.id);
    } else if (!entry.recoveredComplete && !this.hydrating.has(entry.id)) {
      void this.recoverIfNeeded(entry.id, {
        owner: entry.owner,
        sessionId: entry.sessionId,
        knownRecoveredComplete: entry.recoveredComplete,
      });
    }
  }

  /** Syncs metadata index from disk (recovers the list if WebKit cleared localStorage or another window wrote). */
  async syncFromDisk(): Promise<void> {
    if (!this.history) return;
    const entries = await this.history.list().catch(() => null);
    if (!entries) return;
    let changed = false;
    for (const entry of entries) {
      if (entry.kind !== "loose" && entry.kind !== "tile") continue;
      const prev = this.index.get(entry.id);
      if (
        !prev
        || entry.updatedAt > prev.updatedAt
        || entry.turnCount > prev.turnCount
        || (entry.recoveredComplete && !prev.recoveredComplete)
      ) {
        const whole = wholeEntry(entry, prev);
        this.index.set(entry.id, whole);
        this.records.set(entry.id, entryToRecord(whole));
        changed = true;
      }
      if (this.store.get(entry.id) && !entry.recoveredComplete && !this.hydrating.has(entry.id)) {
        void this.recoverIfNeeded(entry.id, {
          owner: entry.owner,
          sessionId: entry.sessionId,
          knownRecoveredComplete: entry.recoveredComplete,
        });
      }
    }
    if (changed) {
      writeLocalIndex(this.storage, this.index);
      this.publish();
    }
    this.scheduleLiveBackfill();
  }

  /** Flushes all pending debounced writes and active streaming threads to disk before quit, update, or sleep. */
  async flush(): Promise<void> {
    if (!this.writer) return;
    for (const t of this.store.getSnapshot()) {
      if (!(isLoose(t) || isTileChat(t)) || t.meta.temporary) continue;
      if (!t.chat.turns.length || this.hydrating.has(t.meta.id)) continue;
      // Busy turns stream text without tripping `onStore` on every token; capture their latest state on flush.
      if (t.chat.busy) {
        this.scheduleDiskWrite(t);
      }
    }
    await this.writer.flush();
  }

  /**
   * A conversation that `store.create` has just made from the agent's transcript. That is only its end, so it must not
   * pass for the whole: the rest is read once this part is on the disk.
   */
  continuePast(id: string) {
    if (!this.history?.recover || !this.store.get(id)?.chat.turns.length) return;
    this.markStartUnread(id);
  }

  private markStartUnread(id: string) {
    this.startUnread.add(id);
    registerOlderLoader(id, () => this.loadOlder(id));
    setHistoryWindow(id, { hasMoreTranscript: true, loading: false });
  }

  /** Awaits initial disk hydration and transcript recovery for `id` if in flight (used by phone bridge and update resume). */
  async ensureLoaded(id: string): Promise<void> {
    if (!this.history) return;
    const pending = this.hydrating.get(id);
    if (pending) {
      await pending;
    } else if (!this.loadedFromDisk.has(id) && this.index.has(id) && this.store.get(id)) {
      await this.hydrate(id);
    }
    if (this.startUnread.has(id)) await this.writer?.flushOne(id);
    const recovering = this.recovering.get(id);
    if (recovering) await recovering;
  }

  /** Loads the next older page of turns from disk (or the next transcript chunk) into `store`. */
  async loadOlder(id: string): Promise<number> {
    if (!this.history) return 0;
    const inflight = this.hydrating.get(id);
    if (inflight) await inflight;
    if (this.startUnread.has(id) && !this.diskPrefix.get(id)) {
      // The beginning is put before what the disk holds, so that has to be there first.
      await this.writer?.flushOne(id);
      await this.recoverIfNeeded(id);
      if (this.startUnread.has(id)) return 0;
    }
    const recovering = this.recovering.get(id);
    if (recovering) await recovering;
    const prefix = this.diskPrefix.get(id) ?? 0;
    const expectedClear = this.store.clearCount(id);
    if (prefix > 0) {
      setHistoryWindow(id, { loading: true });
      try {
        const page = await this.history.read(id, { limit: LOAD_MORE_DISK_WINDOW, before: prefix });
        if (!page || !this.store.get(id) || this.store.clearCount(id) !== expectedClear) {
          setHistoryWindow(id, { loading: false });
          return 0;
        }
        if (page.corruptPath) {
          const beforeLen = this.store.get(id)?.chat.turns.length ?? 0;
          await this.handleCorruptRead(id, page.corruptPath, expectedClear, page.owner, page.sessionId);
          const afterLen = this.store.get(id)?.chat.turns.length ?? 0;
          return Math.max(0, afterLen - beforeLen);
        }
        const older = reopened(id, page.turns).turns;
        this.diskPrefix.set(id, page.startOffset);
        setHistoryWindow(id, {
          diskPrefix: page.startOffset,
          hasMoreTranscript: page.hasMoreInTranscript || this.startUnread.has(id),
          loading: false,
        });
        if (older.length) {
          this.prependSilently(id, older);
        }
        return older.length;
      } catch (err) {
        const corruptPath = corruptPathFromError(err);
        if (corruptPath !== null) {
          const beforeLen = this.store.get(id)?.chat.turns.length ?? 0;
          await this.handleCorruptRead(id, corruptPath, expectedClear);
          const afterLen = this.store.get(id)?.chat.turns.length ?? 0;
          return Math.max(0, afterLen - beforeLen);
        }
        setHistoryWindow(id, { loading: false });
        return 0;
      }
    }
    const win = getHistoryWindow(id);
    const thread = this.store.get(id);
    const sessionId = thread?.chat.sessionId;
    if (!win.hasMoreTranscript || !sessionId || !this.history.recover) return 0;
    setHistoryWindow(id, { loading: true });
    try {
      const res = await this.history.recover({
        id,
        agent: recoveryAgentOf(thread.meta, this.store.sessionOwner(id)),
        account: this.store.sessionOwner(id)?.account ?? thread.meta.account ?? null,
        cwd: thread.meta.cwd || null,
        sessionId,
        olderChunk: true,
        limit: LOAD_MORE_DISK_WINDOW,
      });
      if (!res || !this.store.get(id) || this.store.clearCount(id) !== expectedClear) {
        setHistoryWindow(id, { loading: false });
        return 0;
      }
      this.diskPrefix.set(id, res.startOffset);
      setHistoryWindow(id, {
        diskPrefix: res.startOffset,
        hasMoreTranscript: res.hasMoreInTranscript,
        loading: false,
      });
      if (res.prependedTurns.length) {
        const older = reopened(id, res.prependedTurns).turns;
        this.prependSilently(id, older);
        return older.length;
      }
      return 0;
    } catch {
      setHistoryWindow(id, { loading: false });
      return 0;
    }
  }

  private prependSilently(id: string, turns: Turn[]) {
    if (!turns.length) return;
    this.applyingHistory.add(id);
    try {
      this.store.prependTurns(id, turns);
    } finally {
      this.applyingHistory.delete(id);
    }
    this.markWrittenSnapshot(id);
  }

  private recoverIfNeeded(
    id: string,
    opts?: { owner?: SessionOwner; sessionId?: string | null; knownRecoveredComplete?: boolean; knownStartOffset?: number },
  ): Promise<void> {
    if (!this.history?.recover) return Promise.resolve();
    const existing = this.recovering.get(id);
    if (existing) return existing;
    const cur = this.store.get(id);
    if (!cur || cur.meta.temporary || cur.meta.mirror) return Promise.resolve();
    const idx = this.index.get(id);
    const sessionId = opts?.sessionId ?? cur.chat.sessionId ?? idx?.sessionId ?? null;
    if (!sessionId) return Promise.resolve();
    if (opts?.knownRecoveredComplete ?? idx?.recoveredComplete) return Promise.resolve();
    const prefix = opts?.knownStartOffset ?? this.diskPrefix.get(id) ?? 0;
    if (prefix > 0) return Promise.resolve();
    if (this.recoveredSession.get(id) === sessionId) return Promise.resolve();

    const expectedClear = this.store.clearCount(id);
    this.knownClear.set(id, expectedClear);
    const owner = opts?.owner ?? this.store.sessionOwner(id) ?? idx?.owner;

    let job: Promise<void> | undefined;
    job = (async () => {
      try {
        const res = await this.history!.recover!({
          id,
          agent: recoveryAgentOf(cur.meta, owner),
          account: owner?.account ?? cur.meta.account ?? null,
          cwd: cur.meta.cwd || null,
          sessionId,
          olderChunk: false,
          limit: INITIAL_DISK_WINDOW,
          meta: keptMeta(cur) as unknown as Record<string, unknown>,
        }).catch(() => null);
        if (!this.store.get(id) || this.store.clearCount(id) !== expectedClear) return;
        // Not read, or the transcript a part was shown from is gone: the chat goes on saying that something is missing.
        if (!res || (!res.foundTranscript && this.startUnread.has(id))) return this.markStartUnread(id);
        this.startUnread.delete(id);
        this.recoveredSession.set(id, sessionId);
        this.diskPrefix.set(id, res.startOffset);
        registerOlderLoader(id, () => this.loadOlder(id));
        setHistoryWindow(id, {
          diskPrefix: res.startOffset,
          hasMoreTranscript: res.hasMoreInTranscript,
          loading: false,
        });
        if (res.prependedTurns.length) {
          this.prependSilently(id, reopened(id, res.prependedTurns).turns);
        }
        const latestIdx = this.index.get(id);
        if (latestIdx) {
          this.index.set(id, {
            ...latestIdx,
            turnCount: Math.max(latestIdx.turnCount, res.totalTurns),
            recoveredComplete: res.complete,
            hasMoreInTranscript: res.hasMoreInTranscript,
          });
          writeLocalIndex(this.storage, this.index);
        }
      } finally {
        if (this.recovering.get(id) === job) this.recovering.delete(id);
      }
    })();
    this.recovering.set(id, job);
    return job;
  }

  private async handleCorruptRead(
    id: string,
    corruptPath: string,
    expectedClear: number,
    pageOwner?: SessionOwner,
    pageSessionId?: string | null,
  ): Promise<void> {
    const cur = this.store.get(id);
    if (!cur || cur.meta.temporary || cur.meta.mirror || this.store.clearCount(id) !== expectedClear) return;
    const idx = this.index.get(id);
    const sessionId = pageSessionId ?? cur.chat.sessionId ?? idx?.sessionId ?? null;
    let noticePath = corruptPath;

    if (sessionId && this.history?.recover) {
      const owner = pageOwner ?? this.store.sessionOwner(id) ?? idx?.owner;
      const res = await this.history.recover({
        id,
        agent: recoveryAgentOf(cur.meta, owner),
        account: owner?.account ?? cur.meta.account ?? null,
        cwd: cur.meta.cwd || null,
        sessionId,
        olderChunk: false,
        limit: INITIAL_DISK_WINDOW,
        repairCorrupt: true,
        meta: keptMeta(cur) as unknown as Record<string, unknown>,
      }).catch(() => null);
      if (!this.store.get(id) || this.store.clearCount(id) !== expectedClear) return;
      if (res && res.foundTranscript && (res.addedTotal > 0 || res.prependedTurns.length > 0)) {
        if (res.quarantinedPath) noticePath = res.quarantinedPath;
        this.recoveredSession.set(id, sessionId);
        this.diskPrefix.set(id, res.startOffset);
        registerOlderLoader(id, () => this.loadOlder(id));
        if (res.prependedTurns.length) {
          this.prependSilently(id, reopened(id, res.prependedTurns).turns);
        }
        setHistoryWindow(id, {
          diskPrefix: res.startOffset,
          hasMoreTranscript: res.hasMoreInTranscript,
          loading: false,
          corruptNotice: { recovered: true, path: noticePath },
        });
        const now = packed(this.store.get(id)!, this.store);
        const entry: ChatHistoryIndexEntry = {
          ...(this.index.get(id) ?? storedToIndexEntry(id, now, res.totalTurns)),
          meta: now.meta as unknown as Record<string, unknown>,
          sessionId: now.sessionId ?? sessionId,
          turnCount: res.totalTurns,
          recoveredComplete: res.complete,
          hasMoreInTranscript: res.hasMoreInTranscript,
        };
        this.index.set(id, entry);
        this.records.set(id, entryToRecord(entry));
        writeLocalIndex(this.storage, this.index);
        this.publish();
        return;
      }
    }

    setHistoryWindow(id, {
      loading: false,
      corruptNotice: { recovered: false, path: noticePath },
    });
  }

  private markWrittenSnapshot(id: string) {
    const t = this.store.get(id);
    if (!t) return;
    const carryOver = this.store.needsCarryOver(id);
    const pendingMove = this.store.pendingMove(id);
    const moveFrom = pendingMove ? `1:${pendingMove.from ?? ""}` : "0";
    this.written.set(id, {
      meta: t.meta,
      length: t.chat.turns.length,
      busy: t.chat.busy,
      sessionId: t.chat.sessionId,
      carryOver,
      moveFrom,
      shellSig: shellSignature(t.chat.turns),
    });
  }

  private hydrate(id: string): Promise<void> {
    if (!this.history) return Promise.resolve();
    const existing = this.hydrating.get(id);
    if (existing) return existing;
    const expectedClear = this.store.clearCount(id);
    this.knownClear.set(id, expectedClear);
    let job: Promise<void> | undefined;
    job = (async () => {
      try {
        const arriving = this.arriving.get(id);
        if (arriving) await arriving;
        const page = await this.history!.read(id, { limit: INITIAL_DISK_WINDOW });
        if (!this.store.get(id) || this.store.clearCount(id) !== expectedClear) return;
        this.loadedFromDisk.add(id);
        if (page) {
          this.startUnread.delete(id);
          if (page.corruptPath) {
            if (page.turns.length) {
              this.prependSilently(id, reopened(id, page.turns).turns);
            }
            await this.handleCorruptRead(id, page.corruptPath, expectedClear, page.owner, page.sessionId);
            return;
          }
          this.diskPrefix.set(id, page.startOffset);
          setHistoryWindow(id, {
            diskPrefix: page.startOffset,
            hasMoreTranscript: page.hasMoreInTranscript,
            loading: false,
          });
          registerOlderLoader(id, () => this.loadOlder(id));
          // Closed or restarted before its beginning was read: messages older than the conversation came from a transcript.
          // What the disk holds is shown first, `loadOlder` reads the rest.
          const first = this.index.get(id)?.firstTurnAt;
          if (page.startOffset > 0 && !page.recoveredComplete && !page.hasMoreInTranscript && this.history!.recover
            && page.sessionId && first && first < Number(page.meta.createdAt)) this.markStartUnread(id);
          if (page.turns.length) {
            this.prependSilently(id, reopened(id, page.turns).turns);
          }
          await this.recoverIfNeeded(id, {
            owner: page.owner,
            sessionId: page.sessionId,
            knownRecoveredComplete: page.recoveredComplete,
            knownStartOffset: page.startOffset,
          });
        }
      } catch (err) {
        const corruptPath = corruptPathFromError(err);
        if (corruptPath !== null && this.store.get(id) && this.store.clearCount(id) === expectedClear) {
          this.loadedFromDisk.add(id);
          await this.handleCorruptRead(id, corruptPath, expectedClear);
        }
      } finally {
        if (this.hydrating.get(id) === job) this.hydrating.delete(id);
        if (this.deferredWrite.delete(id)) {
          const cur = this.store.get(id);
          if (cur && cur.chat.turns.length && !cur.meta.temporary && this.store.clearCount(id) === expectedClear) {
            this.scheduleDiskWrite(cur);
          }
        }
      }
    })();
    this.hydrating.set(id, job);
    return job;
  }

  private onForgotten = (id: string) => {
    this.writer?.cancel(id);
    this.hydrating.delete(id);
    this.recovering.delete(id);
    this.recoveredSession.delete(id);
    this.startUnread.delete(id);
    this.deferredWrite.delete(id);
    this.loadedFromDisk.delete(id);
    this.diskPrefix.delete(id);
    clearHistoryWindow(id);
    this.index.delete(id);
    this.records.delete(id);
    this.written.delete(id);
    this.publish();
  };

  private inspectTile = (slug: string): string | undefined => {
    const id = tileChatId(slug);
    const thread = this.store.get(id);
    if (thread && isTileChat(thread)) return thread.chat.sessionId ?? undefined;
    return this.read(id)?.sessionId ?? undefined;
  };

  private releaseTile = async (slug: string): Promise<void> => {
    await this.store.release(tileChatId(slug));
  };

  private move = (from: string, to: string, account: string, opts?: MoveTileChatOptions) => {
    const fromId = tileChatId(from);
    const toId = tileChatId(to);
    const raw = this.pack(from);
    if (!raw) return;
    const prefix = this.diskPrefix.get(fromId) ?? 0;
    const hadDisk = this.history && (this.index.has(fromId) || prefix > 0);
    const stored = JSON.parse(raw) as Stored;
    const sameAsTerminal = !!opts?.terminalResume && stored.sessionId === opts.terminalResume;
    const nextMeta = { ...stored.meta, tile: to, account };
    const nextSessionId = sameAsTerminal ? null : stored.sessionId;
    const nextOwner = stored.owner && !sameAsTerminal ? { ...stored.owner, account } : undefined;
    if (this.history && hadDisk && from !== to) {
      void this.writer?.flushOne(fromId).then(async () => {
        await this.history!.copy(fromId, toId, "tile", {
          meta: nextMeta as unknown as Record<string, unknown>,
          sessionId: nextSessionId,
          owner: nextOwner ?? null,
        });
        await this.history!.delete(fromId);
      }).catch(() => {});
    }
    if (from !== to) this.remove(fromId);
    if (prefix > 0) {
      this.diskPrefix.set(toId, prefix);
      setHistoryWindow(toId, { diskPrefix: prefix });
      registerOlderLoader(toId, () => this.loadOlder(toId));
    }
    this.seed(toId, {
      ...stored,
      sessionId: nextSessionId,
      meta: nextMeta,
      ...(nextOwner ? { owner: nextOwner } : { owner: undefined }),
    });
    if (this.history && !stored.turns.length && hadDisk) {
      void this.hydrate(toId);
    } else if (this.history) {
      this.loadedFromDisk.add(toId);
    }
  };

  /** The conversation of Rozmowy with the latest message, of those in memory. */
  private latest = () => this.loose().find((r) => !r.voice && this.store.get(r.id))?.id ?? "";

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  /** The conversations of Rozmowy and those held by voice (`voice`), newest first. */
  loose = (): KeptRecord[] => this.snap;

  /** Everything Desk keeps or kept since it started, also of tiles closed meanwhile. */
  all = (): KeptRecord[] => [...this.records.values()];

  /** Names of the chats in tiles, by slug, also of those that nobody opened since Desk started. */
  tileNames = (): Map<string, string> =>
    // The record of a forgotten chat stays: its slug may belong to a new session now.
    new Map(
      this.all().flatMap((r) =>
        r.tile && r.title && (this.index.has(r.id) || this.storage?.getItem(PREFIX + r.id))
          ? [[r.tile, r.title] as const]
          : [],
      ),
    );

  /** The conversation that continues this agent session, in Rozmowy or in a tile. */
  find(sessionId: string): KeptRecord | undefined {
    return [...this.records.values()].find((r) => r.sessionId === sessionId && this.read(r.id));
  }

  /** The name and the settings a conversation had here, also after its tile was closed. A model of another agent does not count. */
  before(sessionId: string, agent: string): Pick<PastTile, "title" | "titleSource" | "choice"> | undefined {
    const record = this.find(sessionId);
    const meta = record && this.read(record.id)?.meta;
    const past = record ? { title: record.title, titleSource: meta?.titleSource, choice: choiceOf(meta) } : pastTiles().find((p) => p.conversation === sessionId);
    if (!past) return undefined;
    return { title: past.title, titleSource: past.titleSource, choice: past.choice && threadModel(past.choice).agent === agent ? past.choice : undefined };
  }

  /** Puts a kept conversation back on the screen. False when it is not kept here. */
  open(id: string): boolean {
    if (this.store.get(id)) {
      if (this.history && !this.loadedFromDisk.has(id) && !this.hydrating.has(id) && this.index.has(id)) {
        void this.hydrate(id);
      } else if (this.history && !this.hydrating.has(id) && this.index.has(id)) {
        void this.recoverIfNeeded(id);
      }
      return true;
    }
    const legacy = this.readLegacy(id);
    if (legacy) {
      this.seed(id, legacy);
      if (this.history && this.index.has(id)) void this.hydrate(id);
      else if (this.history) this.loadedFromDisk.add(id);
      return true;
    }
    const entry = this.index.get(id);
    if (entry) {
      this.seed(id, indexEntryToStored(entry));
      if (this.history) void this.hydrate(id);
      return true;
    }
    return false;
  }

  /** The chat of a tile that opens again and may get another slug: call the result with that slug. */
  carry(slug: string): (to: string) => void {
    const fromId = tileChatId(slug);
    const stored = this.read(fromId);
    const hadDisk = !!this.history && this.index.has(fromId);
    return (to) => {
      if (!stored) return;
      const toId = tileChatId(to);
      if (this.history && hadDisk && to !== slug) {
        void this.history.copy(fromId, toId, "tile", {
          meta: { ...stored.meta, tile: to } as unknown as Record<string, unknown>,
        }).then((entry) => {
          if (entry) {
            this.index.set(toId, entry);
            writeLocalIndex(this.storage, this.index);
          }
          if (!stored.turns.length) void this.hydrate(toId);
        }).catch(() => {});
      }
      this.seed(toId, { ...stored, meta: { ...stored.meta, tile: to } });
      if (this.history && hadDisk && to === slug && !stored.turns.length) {
        void this.hydrate(toId);
      }
    };
  }

  /** What is kept of a tile's chat, with the answer being written now and settings chosen before the first message. */
  pack(slug: string): string | null {
    const id = tileChatId(slug);
    const thread = this.store.get(id);
    if (thread && isTileChat(thread) && !thread.meta.temporary) {
      const p = packed(thread, this.store);
      const hasDisk = !!this.history && (this.index.has(id) || (this.diskPrefix.get(id) ?? 0) > 0);
      return JSON.stringify(hasDisk ? { ...p, historyId: id } : p);
    }
    const legacy = this.storage?.getItem(PREFIX + id);
    if (legacy) return legacy;
    const entry = this.index.get(id);
    if (entry) return JSON.stringify({ ...indexEntryToStored(entry), historyId: id });
    return null;
  }

  /**
   * Snapshots a tile's full conversation file under a closed-record id so `localStorage["desk2.closed"]`
   * only stores compact metadata + `historyId` instead of megabytes of turn JSON. The copy is made only after this
   * returns: wait for `snapshotSaved` before the session ends, because that deletes the file it is made from.
   */
  snapshotForClose(slug: string, recordId: string): string | null {
    if (!this.history) return this.pack(slug);
    const id = tileChatId(slug);
    const closedId = `closed:${recordId}:${slug}`;
    const thread = this.store.get(id);
    if (thread && isTileChat(thread) && !thread.meta.temporary) {
      const p = packed(thread, this.store);
      const prefix = this.diskPrefix.get(id) ?? 0;
      const stored = buildStoredConversation(id, "tile", p);
      // Persist latest turns to `id` (preserving prefix), then copy full file to `closedId`.
      this.snapshots.set(slug, this.writer!.writeNow(id, stored, { keepPrefix: prefix, baseFirstTurnId: stored.turns[0]?.id })
        // The beginning may be on its way to that file: written after the session is gone, it would make the file anew.
        .then(() => this.recovering.get(id))
        .then(() => this.history!.copy(id, closedId, "closed")).then(Boolean, () => false));
      return JSON.stringify({ ...p, turns: [], historyId: closedId });
    }
    const entry = this.index.get(id);
    if (entry) {
      this.snapshots.set(slug, this.history.copy(id, closedId, "closed").then(Boolean, () => false));
      return JSON.stringify({ ...indexEntryToStored(entry), historyId: closedId });
    }
    const legacy = this.readLegacy(id);
    if (legacy) {
      this.snapshots.set(slug, this.history.write(buildStoredConversation(closedId, "closed", legacy)).then(Boolean, () => false));
      return JSON.stringify({ ...legacy, turns: [], historyId: closedId });
    }
    return null;
  }

  /** Null: the copy from `snapshotForClose` is on the disk. Else what is to be kept in its place, with the messages in it. */
  async snapshotSaved(slug: string): Promise<string | null> {
    const saved = await this.snapshots.get(slug);
    this.snapshots.delete(slug);
    const raw = saved === false ? this.pack(slug) : null;
    // The file that `pack` points to is deleted with the session.
    return raw && JSON.stringify({ ...JSON.parse(raw), historyId: undefined });
  }

  /** Waits for the file that `unpack` puts back. False: it could not be, and its closed copy must stay. */
  async unpacked(slug: string): Promise<boolean> {
    const id = tileChatId(slug);
    await this.arriving.get(id);
    return !this.notBack.delete(id);
  }
  private notBack = new Set<string>();

  /** Keeps what `pack` or `snapshotForClose` gave for the session that has this slug now; `revive` shows it once its tile is there. */
  unpack(slug: string, raw: string) {
    try {
      const stored = JSON.parse(raw) as Stored;
      const id = tileChatId(slug);
      const nextMeta = { ...stored.meta, tile: slug };
      if (this.history) {
        this.writer?.cancel(id);
        this.loadedFromDisk.delete(id);
        this.diskPrefix.delete(id);
        const nextEntry = storedToIndexEntry(
          id,
          { ...stored, meta: nextMeta },
          stored.turns?.length || this.index.get(id)?.turnCount || 0,
        );
        this.index.set(id, nextEntry);
        this.records.set(id, entryToRecord(nextEntry));
        writeLocalIndex(this.storage, this.index);
        this.publish();
        if (stored.historyId && stored.historyId !== id) {
          this.notBack.delete(id);
          const job: Promise<void> = this.history.copy(stored.historyId, id, "tile", {
            meta: nextMeta as unknown as Record<string, unknown>,
            sessionId: stored.sessionId,
            usage: stored.usage,
            owner: stored.owner ?? null,
            carryOver: stored.carryOver,
            moveFrom: stored.moveFrom ?? null,
          }).then((entry) => {
            if (entry) {
              this.index.set(id, entry);
              this.records.set(id, entryToRecord(entry));
              writeLocalIndex(this.storage, this.index);
              this.publish();
            }
            if (this.store.get(id) && !this.store.get(id)!.chat.turns.length) void this.hydrate(id);
          }).catch(() => void this.notBack.add(id)).finally(() => {
            if (this.arriving.get(id) === job) this.arriving.delete(id);
          });
          this.arriving.set(id, job);
        } else if (stored.turns?.length) {
          void this.writer!.writeNow(id, buildStoredConversation(id, "tile", { ...stored, meta: nextMeta })).then((entry) => {
            if (entry) {
              this.index.set(id, entry);
              writeLocalIndex(this.storage, this.index);
            }
          });
        } else {
          // Sleeping an unopened tile: update metadata/sessionId without wiping turns on disk.
          void this.history.patchMeta(id, {
            meta: nextMeta as unknown as Record<string, unknown>,
            sessionId: stored.sessionId,
          }).catch(() => {});
        }
        return;
      }
      this.set(PREFIX + id, JSON.stringify({ ...stored, meta: nextMeta }));
    } catch { /* a damaged record: the session opens with an empty chat */ }
  }

  revive(slug: string) {
    const id = tileChatId(slug);
    const now = this.store.get(id)?.chat;
    if (now?.turns.length || now?.sessionId) {
      if (this.history && !this.hydrating.has(id) && this.index.has(id)) void this.recoverIfNeeded(id);
      return;
    }
    const stored = this.read(id);
    if (!stored) return;
    this.seed(id, stored);
    if (this.history && !stored.turns.length && this.index.has(id)) void this.hydrate(id);
    else if (this.history && this.index.has(id)) void this.recoverIfNeeded(id);
  }

  /** Takes a conversation off the list (and deletes its disk file). Returns the way back. */
  remove(id: string): () => void {
    const raw = this.storage?.getItem(PREFIX + id);
    const prevEntry = this.index.get(id);
    const undoId = `undo:${Date.now().toString(36)}:${id}`;
    const hadDisk = !!this.history && !!prevEntry;
    if (hadDisk) {
      const prevUndo = this.undoFiles.get(id);
      if (prevUndo) void this.history!.delete(prevUndo).catch(() => {});
      this.undoFiles.set(id, undoId);
      void this.writer!.flushOne(id)
        .then(() => this.history!.copy(id, undoId, "closed"))
        .then(() => this.history!.delete(id))
        .catch(() => {});
    } else {
      this.writer?.cancel(id);
      void this.history?.delete(id).catch(() => {});
    }
    void this.store.close(id);
    this.storage?.removeItem(PREFIX + id);
    this.hydrating.delete(id);
    this.recovering.delete(id);
    this.recoveredSession.delete(id);
    this.startUnread.delete(id);
    this.deferredWrite.delete(id);
    this.loadedFromDisk.delete(id);
    this.diskPrefix.delete(id);
    clearHistoryWindow(id);
    this.index.delete(id);
    writeLocalIndex(this.storage, this.index);
    this.records.delete(id);
    this.written.delete(id);
    this.publish();
    return () => {
      if (hadDisk && prevEntry) {
        this.index.set(id, prevEntry);
        this.records.set(id, entryToRecord(prevEntry));
        writeLocalIndex(this.storage, this.index);
        this.publish();
        const kind = prevEntry.kind === "tile" ? "tile" : "loose";
        void this.history!.copy(undoId, id, kind)
          .then(() => this.history!.delete(undoId))
          .catch(() => {});
        return;
      }
      if (!raw) return;
      this.set(PREFIX + id, raw);
      this.load();
    };
  }

  private seed(id: string, { meta: saved, turns, usage, sessionId, owner, carryOver, moveFrom }: Stored) {
    const meta = wholeMeta(id, saved, { at: turns[0]?.at });
    this.knownClear.set(id, this.store.clearCount(id));
    const { _preview: _p, _byMe: _b, _liveCommand: _lc, _liveDurationMs: _ld, _liveActions: _la, _liveBackfilled: _lb, _voiceChecked: _vc, ...cleanMeta } = meta;
    this.store.seed(
      // Marked from now on: an older one is told apart only by its name, which the person can change.
      { ...cleanMeta, id, started: false, mirror: false, ...(isVoiceConversation(meta) && { voice: true }) },
      { ...reopened(id, turns), usage, sessionId },
      owner,
      carryOver || moveFrom ? { ...(carryOver && { carryOver: true }), ...(moveFrom && { moveFrom }) } : undefined,
    );
  }

  private scheduleDiskWrite(thread: Thread) {
    if (!this.writer) return;
    const id = thread.meta.id;
    const kind = isTileChat(thread) ? "tile" : "loose";
    this.writer.schedule(
      id,
      () => {
        const cur = this.store.get(id);
        if (!cur || cur.meta.temporary || !cur.chat.turns.length) return null;
        const p = packed(cur, this.store);
        const legacy = this.readLegacy(id);
        // Race guard: if legacy localStorage still holds unmigrated earlier turns while this chat is
        // already writing a new turn, merge them ahead of the live turns so nothing is ever lost.
        const mergedTurns = legacy?.turns.length ? mergeLegacyPrefix(keptTurns(legacy.turns), p.turns) : p.turns;
        const record = buildStoredConversation(id, kind, { ...p, turns: mergedTurns });
        return {
          record,
          keepPrefix: this.diskPrefix.get(id) ?? 0,
          baseFirstTurnId: record.turns[0]?.id,
        };
      },
      (entry) => {
        this.index.set(id, entry);
        this.records.set(id, entryToRecord(entry));
        writeLocalIndex(this.storage, this.index);
        // Once verified on disk with all turns merged, legacy localStorage copy is safely retired.
        let retiredLegacy = false;
        try {
          if (this.storage?.getItem(PREFIX + id) !== null && entry.turnCount >= (this.readLegacy(id)?.turns.length ?? 0)) {
            this.storage?.removeItem(PREFIX + id);
            retiredLegacy = true;
          }
        } catch { /* ignore */ }
        // If a live message beat background migration and retired the legacy key, still recover any truncated start once.
        // So does a conversation that began here with the end of a transcript.
        if ((retiredLegacy || this.startUnread.has(id)) && !entry.recoveredComplete) {
          void this.recoverIfNeeded(id, {
            owner: entry.owner,
            sessionId: entry.sessionId,
            knownRecoveredComplete: entry.recoveredComplete,
          });
        }
      },
    );
  }

  private onStore = () => {
    const threads = this.store.getSnapshot().filter((t) => (isLoose(t) || isTileChat(t)) && !t.meta.temporary);
    let changed = false;
    for (const t of threads) {
      const id = t.meta.id;
      const w = this.written.get(id);
      const curClear = this.store.clearCount(id);
      const wasCleared = curClear !== (this.knownClear.get(id) ?? 0);
      if (wasCleared) {
        this.knownClear.set(id, curClear);
        this.writer?.cancel(id);
        this.hydrating.delete(id);
        this.recovering.delete(id);
        this.recoveredSession.delete(id);
        this.startUnread.delete(id);
        this.deferredWrite.delete(id);
        this.diskPrefix.delete(id);
        this.loadedFromDisk.add(id);
        clearHistoryWindow(id);
        this.storage?.removeItem(PREFIX + id);
        this.index.delete(id);
        writeLocalIndex(this.storage, this.index);
        this.records.delete(id);
        this.written.delete(id);
        void this.history?.delete(id).catch(() => {});
        changed = true;
      }
      if (this.applyingHistory.has(id)) {
        this.markWrittenSnapshot(id);
        continue;
      }
      if (!t.chat.turns.length) {
        // Still hydrating from disk: never delete or overwrite with empty turns.
        if (this.hydrating.has(id)) continue;
        // Nothing was said here yet, or "/clear" ended what is written: the old conversation must not come back.
        if (!w || t.chat.sessionId) continue;
        this.writer?.cancel(id);
        this.diskPrefix.delete(id);
        clearHistoryWindow(id);
        this.storage?.removeItem(PREFIX + id);
        this.index.delete(id);
        writeLocalIndex(this.storage, this.index);
        this.records.delete(id);
        this.written.delete(id);
        void this.history?.delete(id).catch(() => {});
        changed = true;
        continue;
      }
      // Streamed text changes the turns many times a second: written when a message is added, a turn ends, or a shell command finishes/delivers.
      const carryOver = this.store.needsCarryOver(id);
      const pendingMove = this.store.pendingMove(id);
      const moveFrom = pendingMove ? `1:${pendingMove.from ?? ""}` : "0";
      const shellSig = shellSignature(t.chat.turns);
      if (w && w.meta === t.meta && w.length === t.chat.turns.length && w.busy === t.chat.busy && w.sessionId === t.chat.sessionId && w.carryOver === carryOver && w.moveFrom === moveFrom && w.shellSig === shellSig) continue;
      this.written.set(id, { meta: t.meta, length: t.chat.turns.length, busy: t.chat.busy, sessionId: t.chat.sessionId, carryOver, moveFrom, shellSig });
      this.write(t);
      changed = true;
    }
    const open = JSON.stringify(threads.filter(isLoose).map((t) => t.meta.id));
    if (open !== (this.storage?.getItem(OPEN_KEY) ?? "[]")) this.set(OPEN_KEY, open);
    if (changed) this.publish();
  };

  private write(thread: Thread) {
    const { meta } = thread;
    const id = meta.id;
    const stored = packed(thread, this.store);
    this.records.set(id, record(id, stored));
    if (this.history) {
      const existing = this.index.get(id);
      const prefix = this.diskPrefix.get(id) ?? 0;
      const entry = storedToIndexEntry(id, stored, prefix + stored.turns.length, existing?.byteSize ?? 0);
      this.index.set(id, entry);
      writeLocalIndex(this.storage, this.index);
      if (this.hydrating.has(id)) {
        // Wait for disk hydration before writing so unloaded earlier turns are never lost.
        this.deferredWrite.add(id);
        return;
      }
      if (this.arriving.has(id) || (!this.loadedFromDisk.has(id) && existing && existing.turnCount > stored.turns.length)) {
        // Seeded externally (e.g. update resume) with fewer turns than disk holds: hydrate first.
        this.deferredWrite.add(id);
        void this.hydrate(id);
        return;
      }
      this.loadedFromDisk.add(id);
      this.scheduleDiskWrite(thread);
      return;
    }
    this.set(PREFIX + id, JSON.stringify(stored));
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
        const old = PREFIX + id === key || this.store.get(id) ? null : this.readLegacy(id);
        if (!old?.turns.length || !old.sessionId) continue;
        const at = lastAt(old.turns, old.meta.createdAt);
        try { this.storage.setItem(PREFIX + id, JSON.stringify({ ...old, turns: [], meta: { ...old.meta, createdAt: at } })); } catch { /* the next one may free enough */ }
      }
    }
  }

  private readLegacy(id: string): Stored | null {
    try {
      const v = JSON.parse(this.storage?.getItem(PREFIX + id) ?? "null") as Stored | null;
      return v?.meta && Array.isArray(v.turns) ? { ...v, meta: wholeMeta(id, v.meta, { at: v.turns[0]?.at }) } : null;
    } catch {
      return null;
    }
  }

  private read(id: string): Stored | null {
    const legacy = this.readLegacy(id);
    if (legacy) return legacy;
    const entry = this.index.get(id);
    return entry ? indexEntryToStored(entry) : null;
  }

  private openIds(): string[] {
    try {
      const v: unknown = JSON.parse(this.storage?.getItem(OPEN_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((id) => typeof id === "string" && !id.startsWith(TILE_CHAT)) : [];
    } catch {
      return [];
    }
  }

  private load() {
    // 1. Fast path: compact metadata index (no turn bodies parsed at startup).
    if (this.history) {
      for (const [id, saved] of readLocalIndex(this.storage)) {
        if (saved.kind !== "loose" && saved.kind !== "tile") continue;
        const entry = wholeEntry(saved);
        this.index.set(id, entry);
        this.records.set(id, entryToRecord(entry));
      }
    }
    // 2. Legacy keys still in localStorage (before migration finishes, or when no file backend is active).
    for (let i = 0; i < (this.storage?.length ?? 0); i++) {
      const key = this.storage!.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const id = key.slice(PREFIX.length);
      if (this.records.has(id)) continue;
      const stored = this.readLegacy(id);
      if (stored) this.records.set(id, record(id, stored));
    }
    this.publish();
  }

  private publish() {
    this.snap = [...this.records.values()].filter((r) => !r.tile).sort((a, b) => b.at - a.at);
    this.listeners.forEach((l) => l());
  }
}

/** An older session of Ekran na żywo, of which the list does not know yet what was done in it. */
const lacksLiveWork = (meta: Stored["meta"]) =>
  isLiveConversation(meta.title, meta.screen) && !meta._liveBackfilled && !meta._liveCommand && typeof meta._liveActions !== "number";

/** Set as a held-Fn question is: without tools, a project and a folder. A talk begun on the phone may be too, so its first message decides. */
const maybeVoice = (meta: Stored["meta"]) =>
  !isVoiceConversation(meta) && !meta._voiceChecked && meta.perm === "read" && !meta.cwd && !meta.projectPath;

function recoveryAgentOf(meta: ThreadMeta, owner?: SessionOwner): string {
  if (owner?.program === "agy") return "agy";
  if (owner?.agent) return owner.agent;
  if (meta.selectedModel?.program === "agy") return "agy";
  if (meta.autoModel) return "auto";
  return threadModel(meta).agent;
}

function shellSignature(turns: readonly Turn[]): string {
  return turns
    .filter((turn) => turn.role === "shell")
    .map((turn) => (turn.status === "running" ? `${turn.id}:r` : `${turn.id}:${turn.status}:${turn.delivered ? 1 : 0}:${turn.endedAt ?? 0}`))
    .join(",");
}

function mergeLegacyPrefix(legacyTurns: Turn[], liveTurns: Turn[]): Turn[] {
  if (!legacyTurns.length) return liveTurns;
  if (!liveTurns.length) return legacyTurns;
  const liveIds = new Set(liveTurns.map((t) => t.id).filter(Boolean));
  const missing = legacyTurns.filter((t) => !t.id || !liveIds.has(t.id));
  if (!missing.length) return liveTurns;
  return [...missing, ...liveTurns];
}

function buildStoredConversation(id: string, kind: "loose" | "tile" | "closed", stored: Stored): StoredConversation {
  return {
    version: 1,
    id,
    kind,
    meta: stored.meta as unknown as Record<string, unknown>,
    sessionId: stored.sessionId,
    usage: stored.usage,
    turns: stored.turns,
    ...(stored.owner && { owner: stored.owner }),
    ...(stored.carryOver && { carryOver: true }),
    ...(stored.moveFrom && { moveFrom: stored.moveFrom }),
    updatedAt: Date.now(),
  };
}

/** The settings of a conversation as they are written, with the few words that the list shows of it. */
function keptMeta({ meta, chat }: Thread): Stored["meta"] {
  const kept = Object.fromEntries(META_KEYS.map((k) => [k, meta[k]])) as unknown as Stored["meta"];
  const screenLive = isLiveConversation(meta.title, meta.screen);
  const { preview, byMe } = conversationPreview(chat.turns, screenLive);
  if (preview) {
    kept._preview = preview;
    kept._byMe = byMe;
  }
  if (screenLive && chat.turns.length) {
    const live = liveSummaryFromTurns(chat.turns, meta.createdAt);
    if (live.command) kept._liveCommand = live.command;
    kept._liveDurationMs = live.durationMs;
    kept._liveActions = live.actions;
  }
  return kept;
}

function packed(thread: Thread, store?: Pick<ChatStore, "sessionOwner" | "needsCarryOver" | "pendingMove">): Stored {
  const { meta, chat } = thread;
  const owner = store?.sessionOwner(meta.id);
  const carryOver = store?.needsCarryOver(meta.id) || false;
  const moveFrom = store?.pendingMove(meta.id);
  return {
    meta: keptMeta(thread),
    sessionId: chat.sessionId,
    usage: chat.usage,
    turns: keptTurns(chat.turns),
    ...(owner && { owner }),
    ...(carryOver && { carryOver: true }),
    ...(moveFrom && { moveFrom }),
  };
}

function record(id: string, { meta, turns, sessionId }: Stored): KeptRecord {
  const agent = meta.autoModel ? "auto" : meta.selectedModel?.program === "agy" ? "agy" : threadModel(meta).agent;
  const screenLive = isLiveConversation(meta.title, meta.screen);
  const fromTurns = turns.length ? conversationPreview(turns, screenLive) : null;
  const preview = fromTurns?.preview || meta._preview || "";
  const byMe = fromTurns?.preview ? fromTurns.byMe : !!meta._byMe;
  const live = screenLive && turns.length ? liveSummaryFromTurns(turns, meta.createdAt) : null;
  const liveCommand = live?.command || meta._liveCommand || "";
  const liveDurationMs = live ? live.durationMs : meta._liveDurationMs;
  const liveActions = live ? live.actions : meta._liveActions;
  return {
    id,
    title: meta.title,
    projectName: meta.projectName,
    tile: meta.tile ?? null,
    sessionId,
    at: lastAt(turns, meta.createdAt),
    agent,
    ...(meta.managerMode && { manager: true }),
    ...(preview ? { preview, byMe } : {}),
    ...(isVoiceConversation(meta) ? { voice: true } : {}),
    ...(screenLive ? {
      screenLive: true,
      ...(liveCommand ? { liveCommand } : {}),
      ...(typeof liveDurationMs === "number" ? { liveDurationMs } : {}),
      ...(typeof liveActions === "number" ? { liveActions } : {}),
    } : {}),
  };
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
  /** Agent identifier for the conversation's Stworek face (same source as card `tb.av`). */
  agent?: string;
  /** Short one-line summary of the last visible message (up to 120 chars). */
  preview?: string;
  /** Whether the last visible message was written by the owner. */
  byMe?: boolean;
  /** Held by voice: only on the list in Głos. */
  voice?: boolean;
  /** True when the conversation belongs to "Ekran na żywo". */
  screenLive?: boolean;
  /** First user command spoken/typed in an "Ekran na żywo" conversation. */
  liveCommand?: string;
  /** Duration of an "Ekran na żywo" conversation in milliseconds. */
  liveDurationMs?: number;
  /** Number of actions executed in an "Ekran na żywo" conversation. */
  liveActions?: number;
}

export const TRANSCRIPT_ROW = "session:";

type TranscriptRow = Pick<HistorySession, "id" | "title" | "modifiedMs" | "voice"> & { agent?: string };

/** One list of Rozmowy: open tabs, conversations kept by Desk and those from the transcripts, each once, newest first. None held by voice. */
export const looseRows = (threads: Thread[], records: KeptRecord[], transcripts: TranscriptRow[]): LooseRow[] =>
  allRows(threads, records, transcripts).filter((r) => !r.voice);

/** The list in Głos: the same conversations, but only those held by voice. */
export const voiceRows = (threads: Thread[], records: KeptRecord[], transcripts: TranscriptRow[]): LooseRow[] =>
  allRows(threads, records, transcripts).filter((r) => r.voice);

/** Both lists together: a conversation left out of one before this would come back there as the row of its transcript. */
function allRows(threads: Thread[], records: KeptRecord[], transcripts: TranscriptRow[]): LooseRow[] {
  const byRecordId = new Map(records.map((r) => [r.id, r]));
  const rows: LooseRow[] = threads.map(({ meta, chat }) => {
    const rec = byRecordId.get(meta.id);
    const screenLive = isLiveConversation(meta.title, meta.screen) || !!rec?.screenLive;
    const fromTurns = chat.turns.length ? conversationPreview(chat.turns, screenLive) : null;
    const preview = fromTurns?.preview || rec?.preview || "";
    const byMe = fromTurns?.preview ? fromTurns.byMe : !!rec?.byMe;
    const live = screenLive && chat.turns.length ? liveSummaryFromTurns(chat.turns, meta.createdAt) : null;
    const liveCommand = live?.command || rec?.liveCommand || "";
    const liveDurationMs = live ? live.durationMs : rec?.liveDurationMs;
    const liveActions = live ? live.actions : rec?.liveActions;
    return {
      id: meta.id, title: meta.title, projectName: meta.projectName, sessionId: chat.sessionId,
      at: lastAt(chat.turns, meta.createdAt), open: true, temporary: !!meta.temporary,
      agent: meta.autoModel ? "auto" : meta.selectedModel?.program === "agy" ? "agy" : threadModel(meta).agent,
      ...(preview ? { preview, byMe } : {}),
      ...(isVoiceConversation(meta) || rec?.voice ? { voice: true } : {}),
      ...(screenLive ? {
        screenLive: true,
        ...(liveCommand ? { liveCommand } : {}),
        ...(typeof liveDurationMs === "number" ? { liveDurationMs } : {}),
        ...(typeof liveActions === "number" ? { liveActions } : {}),
      } : {}),
    };
  });
  const ids = new Set(rows.map((r) => r.id));
  for (const r of records) if (!ids.has(r.id)) rows.push({ ...r, open: false, temporary: false });
  const sessions = new Set(rows.map((r) => r.sessionId));
  for (const t of transcripts) {
    if (!sessions.has(t.id)) {
      const screenLive = isLiveConversation(t.title);
      rows.push({
        id: TRANSCRIPT_ROW + t.id, title: t.title, projectName: "", sessionId: t.id, at: t.modifiedMs, open: false, temporary: false, agent: t.agent ?? "claude",
        ...(t.voice || isVoiceConversation({ title: t.title }) ? { voice: true } : {}),
        ...(screenLive ? { screenLive: true } : {}),
      });
    }
  }
  return rows.sort((a, b) => b.at - a.at);
}
