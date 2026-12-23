import { useSyncExternalStore } from "react";

/** What is on screen now, by id. The same one may be shown twice. */
class OnScreen {
  private entries: { id: string }[] = [];
  private ids: ReadonlySet<string> = new Set();
  private listeners = new Set<() => void>();

  private set(next: { id: string }[]) {
    this.entries = next;
    this.ids = new Set(next.map((e) => e.id));
    this.listeners.forEach((fn) => fn());
  }

  add(id: string): () => void {
    const entry = { id };
    this.set([...this.entries, entry]);
    return () => this.set(this.entries.filter((e) => e !== entry));
  }

  get = () => this.ids;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /** A pane counts while at least half of it is seen: one scrolled away or covered by a layout does not. */
  watch(pane: Element, id: string): () => void {
    let leave: (() => void) | null = null;
    const see = (seen: boolean) => {
      if (seen) leave ??= this.add(id);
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
}

/** The conversations: their questions need no card on top, and pages their agents open show beside them. */
const chats = new OnScreen();
/** The terminals by slug. Apart from the chats: a question in a terminal still has its card. */
const terminals = new OnScreen();

export const registerVisibleChat = (chat: string) => chats.add(chat);
export const visibleChats = chats.get;
export const useVisibleChats = () => useSyncExternalStore(chats.subscribe, chats.get);
export const watchVisibleChat = (pane: Element, chat: string) => chats.watch(pane, chat);

export const watchVisibleTerminal = (pane: Element, slug: string) => terminals.watch(pane, slug);
export const visibleTerminals = terminals.get;
export function onScreenChange(fn: () => void): () => void {
  const off = [chats.subscribe(fn), terminals.subscribe(fn)];
  return () => off.forEach((f) => f());
}
