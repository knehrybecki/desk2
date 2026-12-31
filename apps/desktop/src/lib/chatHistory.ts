import { api } from "./api";
import { isTauriRuntime } from "./runtime";
import type { ChatUsage, Turn } from "./chatModel";
import type { SessionOwner } from "./chatStore";

export type StoredKind = "loose" | "tile" | "bot" | "closed";

export interface RecoveredState {
  sessionId: string;
  byteOffset: number;
  complete: boolean;
  transcriptPath?: string | null;
  agent?: string | null;
}

export interface StoredConversation {
  version: number;
  id: string;
  kind: StoredKind;
  meta: Record<string, unknown>;
  sessionId: string | null;
  usage: ChatUsage | null;
  turns: Turn[];
  owner?: SessionOwner;
  carryOver?: boolean;
  moveFrom?: { from: string | undefined };
  cwd?: string;
  recovered?: RecoveredState;
  updatedAt: number;
}

export interface ChatHistoryIndexEntry {
  id: string;
  kind: StoredKind;
  meta: Record<string, unknown>;
  sessionId: string | null;
  usage: ChatUsage | null;
  at: number;
  turnCount: number;
  firstTurnAt?: number;
  owner?: SessionOwner;
  carryOver?: boolean;
  moveFrom?: { from: string | undefined };
  cwd?: string;
  recoveredComplete?: boolean;
  hasMoreInTranscript?: boolean;
  byteSize: number;
  updatedAt: number;
}

export interface ChatHistoryPage {
  id: string;
  kind: StoredKind;
  meta: Record<string, unknown>;
  sessionId: string | null;
  usage: ChatUsage | null;
  turns: Turn[];
  owner?: SessionOwner;
  carryOver?: boolean;
  moveFrom?: { from: string | undefined };
  cwd?: string;
  startOffset: number;
  totalTurns: number;
  hasMore: boolean;
  hasMoreInTranscript: boolean;
  recoveredComplete: boolean;
  updatedAt: number;
  /** Path to a damaged history file/folder when part of this conversation could not be read. */
  corruptPath?: string;
}

export interface MetaPatch {
  kind?: StoredKind;
  meta?: Record<string, unknown>;
  sessionId?: string | null;
  usage?: ChatUsage | null;
  owner?: SessionOwner | null;
  carryOver?: boolean;
  moveFrom?: { from: string | undefined } | null;
  cwd?: string;
}

export interface ChatHistoryStats {
  totalConversations: number;
  totalBytes: number;
  oldestAt: number | null;
  olderThan30dCount: number;
  olderThan30dBytes: number;
  olderThan90dCount: number;
  olderThan90dBytes: number;
  olderThan180dCount: number;
  olderThan180dBytes: number;
}

export interface RecoverRequest {
  id: string;
  agent: string;
  account?: string | null;
  cwd?: string | null;
  sessionId: string;
  olderChunk?: boolean;
  limit?: number;
  /** When true, bypasses prior completion markers, quarantines damaged files, and recovers from transcript. */
  repairCorrupt?: boolean;
  /** Settings of the conversation as this window knows them, for a record that has to be written anew. */
  meta?: Record<string, unknown>;
}

export interface RecoverResult {
  prependedTurns: Turn[];
  addedTotal: number;
  totalTurns: number;
  startOffset: number;
  hasMoreOnDisk: boolean;
  hasMoreInTranscript: boolean;
  complete: boolean;
  foundTranscript: boolean;
  /** Path to the preserved `.corrupt-*` backup when a damaged history file was quarantined during recovery. */
  quarantinedPath?: string;
}

export interface ChatHistoryBackend {
  list(): Promise<ChatHistoryIndexEntry[]>;
  read(id: string, opts?: { limit?: number; before?: number }): Promise<ChatHistoryPage | null>;
  write(
    record: StoredConversation,
    opts?: { keepPrefix?: number; baseFirstTurnId?: string; verify?: boolean; onlyIfLonger?: boolean },
  ): Promise<ChatHistoryIndexEntry>;
  patchMeta(id: string, patch: MetaPatch): Promise<ChatHistoryIndexEntry | null>;
  copy(fromId: string, toId: string, toKind: StoredKind, patch?: MetaPatch): Promise<ChatHistoryIndexEntry | null>;
  delete(id: string): Promise<boolean>;
  stats(): Promise<ChatHistoryStats | null>;
  recover?(request: RecoverRequest): Promise<RecoverResult | null>;
}

export const CHAT_INDEX_KEY = "desk2.chat-index";
export const INITIAL_DISK_WINDOW = 60;
export const LOAD_MORE_DISK_WINDOW = 60;
export const WRITE_DEBOUNCE_MS = 350;
export const WRITE_RETRY_BASE_MS = 1_000;
export const WRITE_RETRY_MAX_MS = 16_000;
export const WRITE_ERROR_NOTIFY_AFTER = 3;

export interface ChatHistoryWriteError {
  id: string;
  error: string;
  attempts: number;
}

const writeErrorListeners = new Set<(err: ChatHistoryWriteError) => void>();

export function onChatHistoryWriteError(fn: (err: ChatHistoryWriteError) => void): () => void {
  writeErrorListeners.add(fn);
  return () => {
    writeErrorListeners.delete(fn);
  };
}

export function emitChatHistoryWriteError(err: ChatHistoryWriteError) {
  writeErrorListeners.forEach((fn) => fn(err));
}

type IndexStorage = Pick<Storage, "getItem" | "setItem">;

const tauriBackend: ChatHistoryBackend = {
  list: () => api.chatHistoryList(),
  read: (id, opts) => api.chatHistoryRead(id, opts),
  write: (record, opts) => api.chatHistoryWrite(record, opts),
  patchMeta: (id, patch) => api.chatHistoryPatchMeta(id, patch),
  copy: (fromId, toId, toKind, patch) => api.chatHistoryCopy(fromId, toId, toKind, patch),
  delete: (id) => api.chatHistoryDelete(id),
  stats: () => api.chatHistoryStats(),
  recover: (request) => api.chatHistoryRecover(request),
};

let overrideBackend: ChatHistoryBackend | null | undefined;

/** Returns the active file-backed history backend (Tauri IPC in desktop, null in web/default unit tests). */
export function activeHistoryBackend(): ChatHistoryBackend | null {
  if (overrideBackend !== undefined) return overrideBackend;
  return isTauriRuntime() ? tauriBackend : null;
}

/** Test hook to inject or clear a custom file-history backend. */
export function setHistoryBackendForTest(backend: ChatHistoryBackend | null | undefined) {
  overrideBackend = backend;
}

/** Reads the compact startup index from `localStorage` (metadata only, zero turn bodies). */
export function readLocalIndex(storage: IndexStorage | null): Map<string, ChatHistoryIndexEntry> {
  const out = new Map<string, ChatHistoryIndexEntry>();
  if (!storage) return out;
  try {
    const raw = JSON.parse(storage.getItem(CHAT_INDEX_KEY) ?? "null") as Record<string, ChatHistoryIndexEntry> | null;
    if (!raw || typeof raw !== "object") return out;
    for (const [id, entry] of Object.entries(raw)) {
      if (entry && typeof entry === "object" && typeof entry.id === "string") {
        out.set(id, entry);
      }
    }
  } catch {
    /* ignore malformed index; disk index rebuilds it */
  }
  return out;
}

export function writeLocalIndex(storage: IndexStorage | null, entries: Map<string, ChatHistoryIndexEntry>) {
  if (!storage) return;
  try {
    const obj: Record<string, ChatHistoryIndexEntry> = {};
    for (const [id, entry] of entries) {
      if (entry.kind === "closed") continue;
      obj[id] = entry;
    }
    storage.setItem(CHAT_INDEX_KEY, JSON.stringify(obj));
  } catch {
    /* best effort: disk index.json is authoritative */
  }
}

export function upsertLocalIndex(storage: IndexStorage | null, entry: ChatHistoryIndexEntry) {
  if (!storage || entry.kind === "closed") return;
  const map = readLocalIndex(storage);
  map.set(entry.id, entry);
  writeLocalIndex(storage, map);
}

export function removeLocalIndex(storage: IndexStorage | null, id: string) {
  if (!storage) return;
  const map = readLocalIndex(storage);
  if (map.delete(id)) writeLocalIndex(storage, map);
}

export interface ProducedHistoryWrite {
  record: StoredConversation;
  keepPrefix: number;
  baseFirstTurnId?: string;
}

interface PendingWrite {
  produce: () => ProducedHistoryWrite | null;
  timer: ReturnType<typeof setTimeout> | null;
  onSaved?: (entry: ChatHistoryIndexEntry) => void;
  attempts: number;
}

export interface ChatHistoryWriterOptions {
  debounceMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  notifyAfterAttempts?: number;
  onError?: (err: ChatHistoryWriteError) => void;
}

/**
 * Debounced per-conversation file writer: coalesces rapid state transitions so
 * streaming never blocks the UI, keeps failed writes queued with exponential
 * backoff retries (never silently dropping turns), alerts the owner after
 * repeated failures, and flushes every dirty conversation on quit/update/sleep.
 */
export class ChatHistoryWriter {
  private pending = new Map<string, PendingWrite>();
  private inFlight = new Map<string, Promise<void>>();
  private failures = new Map<string, number>();
  private disposed = false;
  private readonly debounceMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly notifyAfterAttempts: number;
  private readonly onError?: (err: ChatHistoryWriteError) => void;

  constructor(
    private backend: ChatHistoryBackend,
    debounceOrOpts: number | ChatHistoryWriterOptions = WRITE_DEBOUNCE_MS,
  ) {
    if (typeof debounceOrOpts === "number") {
      this.debounceMs = debounceOrOpts;
      this.retryBaseMs = WRITE_RETRY_BASE_MS;
      this.retryMaxMs = WRITE_RETRY_MAX_MS;
      this.notifyAfterAttempts = WRITE_ERROR_NOTIFY_AFTER;
    } else {
      this.debounceMs = debounceOrOpts.debounceMs ?? WRITE_DEBOUNCE_MS;
      this.retryBaseMs = debounceOrOpts.retryBaseMs ?? WRITE_RETRY_BASE_MS;
      this.retryMaxMs = debounceOrOpts.retryMaxMs ?? WRITE_RETRY_MAX_MS;
      this.notifyAfterAttempts = debounceOrOpts.notifyAfterAttempts ?? WRITE_ERROR_NOTIFY_AFTER;
      this.onError = debounceOrOpts.onError;
    }
  }

  private retryDelayMs(attempts: number): number {
    const exp = Math.max(0, attempts - 1);
    return Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** exp);
  }

  private scheduleRetry(
    id: string,
    produce: () => ProducedHistoryWrite | null,
    onSaved: ((entry: ChatHistoryIndexEntry) => void) | undefined,
    error: unknown,
  ) {
    if (this.disposed) return;
    const attempts = (this.failures.get(id) ?? 0) + 1;
    this.failures.set(id, attempts);
    const detail = error instanceof Error ? error.message : String(error);
    if (attempts >= this.notifyAfterAttempts) {
      const payload: ChatHistoryWriteError = { id, error: detail, attempts };
      this.onError?.(payload);
      emitChatHistoryWriteError(payload);
    }
    // If a newer `schedule(id, ...)` arrived while this attempt was in flight, keep the newer producer.
    const existing = this.pending.get(id);
    if (existing) {
      existing.attempts = attempts;
      return;
    }
    const delay = this.retryDelayMs(attempts);
    const timer = setTimeout(() => {
      void this.flushOne(id);
    }, delay);
    this.pending.set(id, { produce, timer, onSaved, attempts });
  }

  schedule(
    id: string,
    produce: () => ProducedHistoryWrite | null,
    onSaved?: (entry: ChatHistoryIndexEntry) => void,
  ) {
    if (this.disposed) return;
    const existing = this.pending.get(id);
    if (existing?.timer !== null && existing?.timer !== undefined) {
      clearTimeout(existing.timer);
    }
    const timer = setTimeout(() => {
      void this.flushOne(id);
    }, this.debounceMs);
    this.pending.set(id, { produce, timer, onSaved, attempts: existing?.attempts ?? this.failures.get(id) ?? 0 });
  }

  cancel(id: string) {
    const existing = this.pending.get(id);
    if (existing?.timer !== null && existing?.timer !== undefined) {
      clearTimeout(existing.timer);
    }
    this.pending.delete(id);
    this.failures.delete(id);
  }

  /** Number of pending (dirty or waiting-for-retry) conversations in this writer. */
  pendingCount(): number {
    return this.pending.size;
  }

  writeNow(
    id: string,
    record: StoredConversation,
    opts?: { keepPrefix?: number; baseFirstTurnId?: string; verify?: boolean; onlyIfLonger?: boolean; retryOnError?: boolean },
    onSaved?: (entry: ChatHistoryIndexEntry) => void,
  ): Promise<ChatHistoryIndexEntry | null> {
    const existing = this.pending.get(id);
    if (existing?.timer !== null && existing?.timer !== undefined) {
      clearTimeout(existing.timer);
    }
    this.pending.delete(id);
    const retryOnError = opts?.retryOnError ?? true;
    const prev = this.inFlight.get(id) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        const entry = await this.backend.write(record, {
          keepPrefix: opts?.keepPrefix,
          baseFirstTurnId: opts?.baseFirstTurnId ?? record.turns[0]?.id,
          verify: opts?.verify,
          onlyIfLonger: opts?.onlyIfLonger,
        });
        this.failures.delete(id);
        onSaved?.(entry);
        return entry;
      })
      .catch((err) => {
        if (retryOnError) {
          this.scheduleRetry(
            id,
            () => ({ record, keepPrefix: opts?.keepPrefix ?? 0, baseFirstTurnId: opts?.baseFirstTurnId }),
            onSaved,
            err,
          );
        }
        return null;
      });
    const tracked = run.then(
      () => {},
      () => {},
    );
    this.inFlight.set(id, tracked);
    void tracked.finally(() => {
      if (this.inFlight.get(id) === tracked) this.inFlight.delete(id);
    });
    return run;
  }

  flushOne(id: string): Promise<void> {
    const item = this.pending.get(id);
    if (!item) return this.inFlight.get(id) ?? Promise.resolve();
    if (item.timer !== null) clearTimeout(item.timer);
    this.pending.delete(id);
    const produced = item.produce();
    if (!produced) return this.inFlight.get(id) ?? Promise.resolve();
    const prev = this.inFlight.get(id) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        try {
          const entry = await this.backend.write(produced.record, {
            keepPrefix: produced.keepPrefix,
            baseFirstTurnId: produced.baseFirstTurnId ?? produced.record.turns[0]?.id,
          });
          this.failures.delete(id);
          item.onSaved?.(entry);
        } catch (err) {
          this.scheduleRetry(id, item.produce, item.onSaved, err);
        }
      });
    this.inFlight.set(id, run);
    void run.finally(() => {
      if (this.inFlight.get(id) === run) this.inFlight.delete(id);
    });
    return run;
  }

  async flush(): Promise<void> {
    const ids = [...this.pending.keys()];
    await Promise.all(ids.map((id) => this.flushOne(id)));
    await Promise.all([...this.inFlight.values()]);
  }

  dispose() {
    this.disposed = true;
    for (const item of this.pending.values()) {
      if (item.timer !== null) clearTimeout(item.timer);
    }
    this.pending.clear();
    this.failures.clear();
  }
}

const flushers = new Set<() => Promise<void>>();

export function registerHistoryFlusher(fn: () => Promise<void>): () => void {
  flushers.add(fn);
  return () => {
    flushers.delete(fn);
  };
}

/** Flushes every active conversation history writer (tiles, Rozmowy, bots) to disk. */
export async function flushAllChatHistory(): Promise<void> {
  await Promise.all([...flushers].map((fn) => fn().catch(() => {})));
}

export interface CorruptHistoryNotice {
  /** True when Desk recovered the conversation from the agent's transcript; false when it could not be recovered. */
  recovered: boolean;
  /** Path to the preserved damaged file (or quarantined backup) for the "Show file" button. */
  path: string;
}

/** Returns the damaged file path (or `""` if unknown) when `err` is a corrupt-history read error, or `null` otherwise. */
export function corruptPathFromError(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (!/^corrupt history\b/i.test(msg)) return null;
  const match = /^corrupt history (?:chunk|meta|file|directory)\s+(.+?):\s/i.exec(msg);
  return match?.[1]?.trim() ?? "";
}

export interface HistoryWindowInfo {
  /** Number of earlier turns stored in the disk file before the currently loaded turns. */
  diskPrefix: number;
  /** True when the agent's own transcript still has unimported earlier chunks. */
  hasMoreTranscript: boolean;
  /** True while an older chunk is being loaded. */
  loading: boolean;
  /** Set when part of this conversation's history file could not be read. */
  corruptNotice?: CorruptHistoryNotice | null;
}

const EMPTY_WINDOW: HistoryWindowInfo = { diskPrefix: 0, hasMoreTranscript: false, loading: false, corruptNotice: null };
const windowInfo = new Map<string, HistoryWindowInfo>();
const olderLoaders = new Map<string, () => Promise<number>>();
const windowListeners = new Set<() => void>();

function emitWindowChange() {
  windowListeners.forEach((fn) => fn());
}

export function getHistoryWindow(id: string): HistoryWindowInfo {
  return windowInfo.get(id) ?? EMPTY_WINDOW;
}

export function setHistoryWindow(id: string, next: Partial<HistoryWindowInfo>) {
  const prev = windowInfo.get(id) ?? EMPTY_WINDOW;
  const corruptNotice = next.corruptNotice !== undefined ? next.corruptNotice : (prev.corruptNotice ?? null);
  const merged: HistoryWindowInfo = {
    diskPrefix: next.diskPrefix ?? prev.diskPrefix,
    hasMoreTranscript: next.hasMoreTranscript ?? prev.hasMoreTranscript,
    loading: next.loading ?? prev.loading,
    corruptNotice,
  };
  const sameNotice =
    merged.corruptNotice === prev.corruptNotice
    || (
      merged.corruptNotice !== null
      && prev.corruptNotice !== null
      && merged.corruptNotice !== undefined
      && prev.corruptNotice !== undefined
      && merged.corruptNotice.recovered === prev.corruptNotice.recovered
      && merged.corruptNotice.path === prev.corruptNotice.path
    );
  if (
    merged.diskPrefix === prev.diskPrefix
    && merged.hasMoreTranscript === prev.hasMoreTranscript
    && merged.loading === prev.loading
    && sameNotice
  ) {
    return;
  }
  if (!merged.diskPrefix && !merged.hasMoreTranscript && !merged.loading && !merged.corruptNotice) windowInfo.delete(id);
  else windowInfo.set(id, merged);
  emitWindowChange();
}

export function clearHistoryWindow(id: string) {
  olderLoaders.delete(id);
  if (windowInfo.delete(id)) emitWindowChange();
}

export function registerOlderLoader(id: string, loader: () => Promise<number>) {
  olderLoaders.set(id, loader);
}

export function loadOlderHistory(id: string): Promise<number> {
  return olderLoaders.get(id)?.() ?? Promise.resolve(0);
}

/** How long to wait for a page that somebody else is loading. */
const LOADING_WAIT_MS = 5_000;

function pageLoaded(id: string): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); off(); resolve(); };
    const off = subscribeHistoryWindow(() => { if (!getHistoryWindow(id).loading) done(); });
    const timer = setTimeout(done, LOADING_WAIT_MS);
  });
}

/** Loads every earlier page of a conversation. False: a part of it could not be read. */
export async function loadWholeHistory(id: string): Promise<boolean> {
  for (;;) {
    if (getHistoryWindow(id).loading) await pageLoaded(id);
    const before = getHistoryWindow(id);
    if (before.loading) return false;
    if (!before.diskPrefix && !before.hasMoreTranscript) return true;
    const added = await loadOlderHistory(id);
    const after = getHistoryWindow(id);
    // Nothing came and nothing moved: the next try would end the same.
    if (!added && after.diskPrefix === before.diskPrefix && after.hasMoreTranscript === before.hasMoreTranscript) return false;
  }
}

export function subscribeHistoryWindow(fn: () => void): () => void {
  windowListeners.add(fn);
  return () => {
    windowListeners.delete(fn);
  };
}
