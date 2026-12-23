import type { ChatStore, ThreadMeta } from "./chatStore";

/** Tells the core which conversations stopped being and which became a Manager with YOLO. */
export type TellManagers = (on: string[], off: string[], fresh: boolean) => Promise<void>;

/** A Manager with YOLO: both are choices of the owner in this window or on the phone. A mirrored terminal is none. */
export const isManagerYolo = (m: ThreadMeta) => !!m.tile && !m.mirror && !!m.managerMode && m.perm === "yolo";

/**
 * The core lets a Manager with YOLO look after its own sessions without a card (`mcp/manager.rs`), so it has to hear of
 * a change at once and not with the next process of the agent.
 */
export function watchManagers(store: Pick<ChatStore, "getSnapshot" | "subscribe">, tell: TellManagers): () => void {
  let known = new Set<string>();
  let fresh = true;
  const check = () => {
    const now = new Set(store.getSnapshot().filter((t) => isManagerYolo(t.meta)).map((t) => t.meta.id));
    const on = [...now].filter((id) => !known.has(id));
    const off = [...known].filter((id) => !now.has(id));
    if (!fresh && !on.length && !off.length) return;
    known = now;
    void tell(on, off, fresh).catch((e) => console.error("manager_chats", e));
    fresh = false;
  };
  check();
  return store.subscribe(check);
}
