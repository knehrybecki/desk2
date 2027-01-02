import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ConflictNotice } from "@desk2/protocol";

export interface ConflictEntry {
  notice: ConflictNotice;
  ignored: boolean;
}

type Listener = () => void;

/** Normalize Desk session IDs so `seschat:<slug>`, `tile:<slug>`, and `<slug>` match each other. */
export function normalizeSessionKey(sessionId: string): string {
  if (sessionId.startsWith("seschat:")) return sessionId.slice("seschat:".length);
  if (sessionId.startsWith("tile:")) return sessionId.slice("tile:".length);
  return sessionId;
}

/** Normalize a file path for per-(session, file) deduplication. */
export function normalizeFileKey(filePath: string): string {
  return filePath
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .toLowerCase();
}

/**
 * Format a conflict file path as a clean project-relative path and a concise display label.
 * Strips `projectRoot` if an absolute path ever slips through, and compresses deep middle segments.
 */
export function formatConflictPath(
  filePath: string,
  projectRoot?: string,
): { relative: string; short: string } {
  let clean = filePath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (projectRoot) {
    const root = projectRoot.replaceAll("\\", "/").replace(/\/+$/, "");
    if (root) {
      const prefix = `${root}/`;
      if (clean.startsWith(prefix)) {
        clean = clean.slice(prefix.length);
      } else if (clean.toLowerCase().startsWith(prefix.toLowerCase())) {
        clean = clean.slice(prefix.length);
      }
    }
  }
  const parts = clean.split("/").filter(Boolean);
  if (parts.length <= 4) {
    return { relative: clean, short: clean };
  }
  // Keep top folder (if relative) and last two segments so it stays legible in a compact row
  const short = clean.startsWith("/")
    ? `…/${parts.slice(-3).join("/")}`
    : `${parts[0]}/…/${parts.slice(-2).join("/")}`;
  return { relative: clean, short };
}

function entryKey(n: Pick<ConflictNotice, "sessionId" | "filePath">): string {
  return `${normalizeSessionKey(n.sessionId)}\0${normalizeFileKey(n.filePath)}`;
}

const EMPTY_LIST: ConflictEntry[] = [];

export class ConflictStore {
  private entries = new Map<string, ConflictEntry>();
  private listeners = new Set<Listener>();
  private sessionCache = new Map<string, ConflictEntry[]>();

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit() {
    this.sessionCache.clear();
    for (const fn of this.listeners) fn();
  }

  /**
   * Insert or update a conflict notice, deduplicated by `(sessionId, filePath)`.
   * Never creates multiple stacked cards for the same file in the same session.
   */
  push(notice: ConflictNotice): void {
    const key = entryKey(notice);
    const prev = this.entries.get(key);
    const keepIgnored = Boolean(prev && prev.ignored && prev.notice.turnId === notice.turnId);
    this.entries.set(key, {
      notice,
      ignored: keepIgnored,
    });
    this.emit();
  }

  setIgnored(notice: ConflictNotice, ignored: boolean): void {
    const key = entryKey(notice);
    const prev = this.entries.get(key);
    if (!prev) return;
    if (prev.ignored === ignored) return;
    this.entries.set(key, { ...prev, ignored });
    this.emit();
  }

  ignoreAllForSession(sessionId: string): ConflictNotice[] {
    if (!sessionId) return [];
    const target = normalizeSessionKey(sessionId);
    const ignoredNotices: ConflictNotice[] = [];
    for (const [k, entry] of this.entries.entries()) {
      if (normalizeSessionKey(entry.notice.sessionId) === target && !entry.ignored) {
        this.entries.set(k, { ...entry, ignored: true });
        ignoredNotices.push(entry.notice);
      }
    }
    if (ignoredNotices.length > 0) this.emit();
    return ignoredNotices;
  }

  restoreAllForSession(sessionId: string): void {
    if (!sessionId) return;
    const target = normalizeSessionKey(sessionId);
    let changed = false;
    for (const [k, entry] of this.entries.entries()) {
      if (normalizeSessionKey(entry.notice.sessionId) === target && entry.ignored) {
        this.entries.set(k, { ...entry, ignored: false });
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  dismissIgnoredForSession(sessionId: string): void {
    if (!sessionId) return;
    const target = normalizeSessionKey(sessionId);
    let changed = false;
    for (const [k, entry] of this.entries.entries()) {
      if (normalizeSessionKey(entry.notice.sessionId) === target && entry.ignored) {
        this.entries.delete(k);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  /** Clear warnings from previous turns of `sessionId` (or all turns if `keepTurnId` is omitted). */
  clearTurn(sessionId: string, keepTurnId?: string): void {
    if (!sessionId) return;
    const target = normalizeSessionKey(sessionId);
    let changed = false;
    for (const [k, entry] of this.entries.entries()) {
      if (
        normalizeSessionKey(entry.notice.sessionId) === target &&
        (!keepTurnId || entry.notice.turnId !== keepTurnId)
      ) {
        this.entries.delete(k);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  forSession(sessionId: string): ConflictEntry[] {
    if (!sessionId) return EMPTY_LIST;
    const target = normalizeSessionKey(sessionId);
    const cached = this.sessionCache.get(target);
    if (cached) return cached;
    const out: ConflictEntry[] = [];
    for (const entry of this.entries.values()) {
      if (normalizeSessionKey(entry.notice.sessionId) === target) {
        out.push(entry);
      }
    }
    const result = out.length === 0 ? EMPTY_LIST : out;
    this.sessionCache.set(target, result);
    return result;
  }

  activeCountForSession(sessionId: string): number {
    if (!sessionId) return 0;
    const target = normalizeSessionKey(sessionId);
    let count = 0;
    for (const entry of this.entries.values()) {
      if (normalizeSessionKey(entry.notice.sessionId) === target && !entry.ignored) {
        count += 1;
      }
    }
    return count;
  }

  clearSession(sessionId: string): void {
    if (!sessionId) return;
    const target = normalizeSessionKey(sessionId);
    let changed = false;
    for (const [k, v] of this.entries.entries()) {
      if (normalizeSessionKey(v.notice.sessionId) === target) {
        this.entries.delete(k);
        changed = true;
      }
    }
    if (changed) this.emit();
  }
}

export const conflictStore = new ConflictStore();

let listenerStarted = false;

/** Subscribe once to Tauri `conflict_notice` and `conflict_clear` events. */
export function startConflictListener(): void {
  if (listenerStarted) return;
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  listenerStarted = true;
  void Promise.all([
    listen<ConflictNotice>("conflict_notice", (event) => {
      if (event.payload) {
        conflictStore.push(event.payload);
      }
    }),
    listen<{ sessionId?: string }>("conflict_clear", (event) => {
      if (event.payload?.sessionId) {
        conflictStore.clearSession(event.payload.sessionId);
      }
    }),
  ]).catch(() => {
    listenerStarted = false;
  });
}

async function persistIgnore(notice: ConflictNotice): Promise<void> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  try {
    await invoke("conflict_ignore_in_turn", {
      sessionId: notice.sessionId,
      turnId: notice.turnId,
      filePath: notice.filePath,
    });
  } catch {
    // Keep UI dismissed even if runtime file write failed
  }
}

/** Ignore a single conflict warning for the current turn (updates UI + persists in Rust). */
export async function ignoreConflictInTurn(
  notice: ConflictNotice,
  store: ConflictStore = conflictStore,
): Promise<void> {
  store.setIgnored(notice, true);
  await persistIgnore(notice);
}

/** Ignore all active conflict warnings for a session in the current turn. */
export async function ignoreAllConflictsInTurn(
  sessionId: string,
  store: ConflictStore = conflictStore,
): Promise<void> {
  const notices = store.ignoreAllForSession(sessionId);
  await Promise.all(notices.map((n) => persistIgnore(n)));
}

export function useSessionConflicts(
  sessionId: string,
  store: ConflictStore = conflictStore,
): ConflictEntry[] {
  return useSyncExternalStore(
    store.subscribe,
    () => store.forSession(sessionId),
    () => EMPTY_LIST,
  );
}

export function useSessionConflictCount(
  sessionId: string,
  store: ConflictStore = conflictStore,
): number {
  return useSyncExternalStore(
    store.subscribe,
    () => store.activeCountForSession(sessionId),
    () => 0,
  );
}
