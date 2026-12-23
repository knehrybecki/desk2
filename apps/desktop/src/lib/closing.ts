import { useSyncExternalStore } from "react";

/** What the person wants to close: a whole project (its root folder) or one session. */
export type CloseRequest =
  | { kind: "project"; path: string; name: string; /** Also takes the project off the list of Desk. */ remove?: boolean }
  | { kind: "session"; slug: string; /** Asks also about a session that does nothing (⌘⇧Q). */ ask?: boolean };

let request: CloseRequest | null = null;
let restore: ((id?: string) => Promise<void>) | null = null;
const listeners = new Set<() => void>();
const set = (next: CloseRequest | null) => {
  request = next;
  listeners.forEach((fn) => fn());
};

/** Every way of closing goes through here: `ClosingHost` asks when there is something to lose, then closes. */
export const askClose = (next: CloseRequest) => {
  // One question at a time: a second ✕ must not change what the open one is about.
  if (!request) set(next);
};
export const clearClose = () => {
  if (request) set(null);
};
export const useClosing = () =>
  useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, () => request);

/** Opens what was closed or put off the screen last, or the record with this id. */
export const restoreClosed = (id?: string): void => void restore?.(id);
export function connectRestore(fn: (id?: string) => Promise<void>): () => void {
  restore = fn;
  return () => {
    if (restore === fn) restore = null;
  };
}

/** What closing would interrupt or lose in one session. */
export interface CloseView {
  slug: string;
  title: string;
  parent?: string;
  working: boolean;
  manager: boolean;
  /** The person's messages that no agent has read. */
  queued: number;
}

export interface CloseFacts {
  sessions: number;
  working: string[];
  /** Managers, with the number of their sessions that are open now. */
  managers: { title: string; children: number }[];
  queued: number;
}

export function closeFacts(slugs: string[], all: CloseView[]): CloseFacts {
  const own = all.filter((s) => slugs.includes(s.slug));
  return {
    sessions: own.length,
    working: own.filter((s) => s.working).map((s) => s.title),
    managers: own.filter((s) => s.manager).map((s) => ({ title: s.title, children: all.filter((c) => c.parent === s.slug && c.slug !== s.slug).length })),
    queued: own.reduce((n, s) => n + s.queued, 0),
  };
}

/** A project is closed without a question only when it has no session; one session when it has nothing to lose. */
export function needsQuestion(req: CloseRequest, facts: CloseFacts): boolean {
  if (req.kind === "project") return facts.sessions > 0;
  return !!req.ask || facts.working.length > 0 || facts.queued > 0 || facts.managers.some((m) => m.children > 0);
}
