import React, { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { api, isTauriRuntime } from "@/lib/api";
import { ChatStore, type Thread } from "@/lib/chatStore";
import { seedFixtureThreads } from "@/lib/chatSeed";

interface ChatsValue {
  store: ChatStore;
  threads: Thread[];
}

const ChatsContext = createContext<ChatsValue | null>(null);

/** Chat threads of the app (Rozmowy and the chat view of Sesje tiles) and the `chat://event` subscription. */
export function ChatProvider({ children }: { children: React.ReactNode }) {
  const store = useMemo(
    () =>
      new ChatStore({
        start: api.chatStart,
        send: api.chatSend,
        interrupt: api.chatInterrupt,
        answer: api.chatAnswerPermission,
        close: api.chatClose,
      }, Date.now, {
        open: api.mirrorOpen,
        close: api.mirrorClose,
        send: api.mirrorSend,
        interrupt: api.mirrorInterrupt,
        answer: api.mirrorAnswer,
      }),
    [],
  );
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    void api.onChatEvent(store.handleEvent).then((fn) => (dead ? fn() : (off = fn)));
    if (!isTauriRuntime() && !store.getSnapshot().length) seedFixtureThreads(store);
    return () => {
      dead = true;
      off?.();
    };
  }, [store]);
  const threads = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const value = useMemo(() => ({ store, threads }), [store, threads]);
  return <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>;
}

export function useChats(): ChatsValue {
  const v = useContext(ChatsContext);
  if (!v) throw new Error("useChats outside ChatProvider");
  return v;
}
