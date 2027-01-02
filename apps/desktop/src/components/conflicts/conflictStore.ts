import type { ConflictNotice } from "@desk2/protocol";

export interface ConflictEntry {
  notice: ConflictNotice;
  ignored: boolean;
}

type Listener = () => void;

function entryKey(n: Pick<ConflictNotice, "sessionId" | "turnId" | "filePath" | "otherSessionId">): string {
  return `${n.sessionId}\0${n.turnId}\0${n.filePath}\0${n.otherSessionId}`;
}

export class ConflictStore {
  private entries = new Map<string, ConflictEntry>();
  private listeners = new Set<Listener>();

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit() {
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
    const out: ConflictEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.notice.sessionId === sessionId) {
        out.push(entry);
      }
    }
    return out;
  }

  activeCountForSession(sessionId: string): number {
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
