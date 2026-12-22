import { useSyncExternalStore } from "react";

/** The conversations on screen now: their questions need no card on top, and pages their agents open show beside them. */
let entries: { chat: string }[] = [];
let ids: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function set(next: typeof entries) {
  entries = next;
  ids = new Set(entries.map((e) => e.chat));
  listeners.forEach((fn) => fn());
}

export function registerVisibleChat(chat: string): () => void {
  const entry = { chat };
  set([...entries, entry]);
  return () => set(entries.filter((e) => e !== entry));
}

export const visibleChats = () => ids;
export const useVisibleChats = () =>
  useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, visibleChats);

/** A chat pane counts while at least half of it is seen: one scrolled away or covered by a layout does not. */
export function watchVisibleChat(pane: Element, chat: string): () => void {
  let leave: (() => void) | null = null;
  const see = (seen: boolean) => {
    if (seen) leave ??= registerVisibleChat(chat);
    else {
      leave?.();
      leave = null;
    }
  };
  if (typeof IntersectionObserver === "undefined") {
    see(true);
    return () => see(false);
  }
  const observer = new IntersectionObserver((list) => see((list[list.length - 1]?.intersectionRatio ?? 0) >= 0.5), { threshold: [0, 0.5] });
  observer.observe(pane);
  return () => {
    observer.disconnect();
    see(false);
  };
}
