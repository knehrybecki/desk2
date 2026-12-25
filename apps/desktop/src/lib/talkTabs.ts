import type { ChatStore } from "./chatStore";

/** The conversation last looked at; "" when the owner closed every card. */
const LAST_KEY = "desk2.talk-last";

export interface Cards {
  ids: string[];
  /** The conversation on the screen; "": none. */
  active: string;
}

/**
 * The cards of Rozmowy: the conversations the owner opened and has not closed. A conversation in memory gets none by
 * itself. Over a restart only the one last looked at comes back.
 */
export class TalkTabs {
  private cards: Cards;
  private noted: string | null;
  private listeners = new Set<() => void>();
  /** Cards whose conversation was in memory: one that leaves it takes its card along. */
  private seen = new Set<string>();

  constructor(private store: Pick<ChatStore, "get" | "subscribe">, private storage: Pick<Storage, "getItem" | "setItem"> | null) {
    this.noted = storage?.getItem(LAST_KEY) ?? null;
    this.cards = { ids: this.noted ? [this.noted] : [], active: this.noted ?? "" };
  }

  /**
   * Follows the store. `latest` is shown when nothing was noted yet: the first start after an update from a version
   * that had a card for every conversation. Returns the way to stop.
   */
  connect(latest: () => string): () => void {
    if (this.noted === null && !this.cards.active) this.show(latest());
    this.follow();
    return this.store.subscribe(this.follow);
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };

  get = (): Cards => this.cards;

  /** Opens the card of a conversation, or goes to the one it has. `first`: a new conversation goes in front. */
  show = (id: string, first = false) => {
    const { ids } = this.cards;
    this.set(!id || ids.includes(id) ? ids : first ? [id, ...ids] : [...ids, id], id);
  };

  close = (id: string) => {
    const { ids, active } = this.cards;
    const at = ids.indexOf(id);
    if (at < 0) return;
    const rest = ids.filter((x) => x !== id);
    this.seen.delete(id);
    // It must not come back after a restart, also when the one beside it is not noted (new or temporary).
    if (this.noted === id) this.write("");
    this.set(rest, active === id ? rest[Math.min(at, rest.length - 1)] ?? "" : active);
  };

  private set(ids: string[], active: string) {
    this.cards = { ids, active };
    for (const id of ids) if (this.store.get(id)) this.seen.add(id);
    this.note();
    this.listeners.forEach((l) => l());
  }

  private follow = () => {
    for (const id of this.cards.ids) {
      if (this.store.get(id)) this.seen.add(id);
      else if (this.seen.has(id)) this.close(id);
    }
    this.note();
  };

  /** For the restart, only what can come back: not a temporary or a still empty conversation. */
  private note() {
    const { active } = this.cards;
    const thread = active ? this.store.get(active) : undefined;
    if (!active) this.write("");
    else if (thread && !thread.meta.temporary && thread.chat.turns.length) this.write(active);
  }

  private write(id: string) {
    if (this.noted === id) return;
    this.noted = id;
    try {
      this.storage?.setItem(LAST_KEY, id);
    } catch { /* full storage: after a restart the one noted before comes back */ }
  }
}
