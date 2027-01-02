import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ConflictNotice } from "@desk2/protocol";

export interface ConflictEntry {
  notice: ConflictNotice;
  ignored: boolean;
}

type Listener = () => void;

function entryKey(n: Pick<ConflictNotice, "sessionId" | "turnId" | "filePath" | "otherSessionId">): string {
  return `${n.sessionId}\0${n.turnId}\0${n.filePath}\0${n.otherSessionId}`;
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

  push(notice: ConflictNotice): void {
    const key = entryKey(notice);
    const prev = this.entries.get(key);
    this.entries.set(key, {
      notice,
      ignored: prev ? prev.ignored : false,
    });
    this.emit();
  }

  setIgnored(notice: ConflictNotice, ignored: boolean): void {
    const key = entryKey(notice);
    const prev = this.entries.get(key);
    if (!prev) return;
    this.entries.set(key, { ...prev, ignored });
    this.emit();
  }

  forSession(sessionId: string): ConflictEntry[] {
    if (!sessionId) return EMPTY_LIST;
    const cached = this.sessionCache.get(sessionId);
    if (cached) return cached;
    const out: ConflictEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.notice.sessionId === sessionId) {
        out.push(entry);
      }
    }
    const result = out.length === 0 ? EMPTY_LIST : out;
    this.sessionCache.set(sessionId, result);
    return result;
  }

  activeCountForSession(sessionId: string): number {
    if (!sessionId) return 0;
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.notice.sessionId === sessionId && !entry.ignored) {
        count += 1;
      }
    }
    return count;
  }

  clearSession(sessionId: string): void {
    let changed = false;
    for (const [k, v] of this.entries.entries()) {
      if (v.notice.sessionId === sessionId) {
        this.entries.delete(k);
        changed = true;
      }
    }
    if (changed) this.emit();
  }
}

export const conflictStore = new ConflictStore();

let listenerStarted = false;

/** Subscribe once to Tauri `conflict_notice` events and feed them into `conflictStore`. */
export function startConflictListener(): void {
  if (listenerStarted) return;
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  listenerStarted = true;
  void listen<ConflictNotice>("conflict_notice", (event) => {
    if (event.payload) {
      conflictStore.push(event.payload);
    }
  }).catch(() => {
    listenerStarted = false;
  });
}

/** Ignore a conflict warning for the current turn (updates UI + persists in Rust). */
export async function ignoreConflictInTurn(notice: ConflictNotice): Promise<void> {
  conflictStore.setIgnored(notice, true);
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    try {
      await invoke("conflict_ignore_in_turn", {
        sessionId: notice.sessionId,
        turnId: notice.turnId,
        filePath: notice.filePath,
      });
    } catch {
      // Keep UI collapsed even if runtime file write failed
    }
  }
}

export function useSessionConflicts(sessionId: string): ConflictEntry[] {
  return useSyncExternalStore(
    conflictStore.subscribe,
    () => conflictStore.forSession(sessionId),
    () => EMPTY_LIST,
  );
}

export function useSessionConflictCount(sessionId: string): number {
  return useSyncExternalStore(
    conflictStore.subscribe,
    () => conflictStore.activeCountForSession(sessionId),
    () => 0,
  );
}
