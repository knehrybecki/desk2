import {invoke} from "@tauri-apps/api/core";
import {chooseAuto} from "@/lib/chatChoices";
import React, { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { ChatStore, type Thread } from "@/lib/chatStore";
import { useDesk } from "./deskContext";
import { seedFixtureThreads } from "@/lib/chatSeed";
import { apiBotCommand, apiBotsSnapshot } from "@/routes/apiBotsApi";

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
        resolveAuto:(prompt,options)=>chooseAuto(invoke,prompt,options),
        send: api.chatSend,
        interrupt: api.chatInterrupt,
        answer: api.chatAnswerPermission,
        answerQuestion: api.chatAnswerQuestion,
        close: api.chatClose,
      }, Date.now, {
        open: api.mirrorOpen,
        close: api.mirrorClose,
        send: api.mirrorSend,
        interrupt: api.mirrorInterrupt,
        answer: api.mirrorAnswer,
        setMcp: api.mirrorSetMcp,
      }, {
        // The Claude API fallback the owner set up in Konta → Boty API ("Zapas dla konta Claude").
        target: async () => {
          if (!isTauriRuntime()) return null;
          const p = (await apiBotsSnapshot()).profiles.find((p) => p.enabled && p.provider === "anthropic" && p.fallbackFrom);
          return p?.fallbackFrom ? { profileId: p.id, name: p.name, sourceAccount: p.fallbackFrom } : null;
        },
        // The owner consented when saving the fallback profile; the backend caps each answer's cost.
        resume: (t, project, session, prompt) =>
          apiBotCommand<string>("api_bots_fallback", { profileId: t.profileId, sourceAccount: t.sourceAccount, project, resume: session, prompt, confirm: true }),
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
  const { sessions, hiddenSessions } = useDesk();
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const live = new Set([...sessions, ...hiddenSessions].map((s) => s.slug));
    for (const { meta } of store.getSnapshot()) {
      if (meta.tile && !live.has(meta.tile)) void store.close(meta.id);
    }
  }, [sessions, hiddenSessions, store]);
  const threads = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const qc = useQueryClient();
  useEffect(() => {
    let offFocus: (() => void) | undefined;
    let offProjects: (() => void) | undefined;
    void api.onFocusSession((ev) => {
      try { sessionStorage.setItem("desk.focusSlug", ev.slug); } catch { /* ignore */ }
      void qc.refetchQueries({ queryKey: ["sessions"] });
      window.dispatchEvent(new CustomEvent("desk2:focus-session", { detail: ev }));
      const targetHash = `#${SCREEN_ROUTE.sesje}?view=chat`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }).then((fn) => { offFocus = fn; });
    void api.onProjectsChanged(() => {
      void qc.invalidateQueries({ queryKey: ["bootstrap"] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    }).then((fn) => { offProjects = fn; });
    return () => {
      offFocus?.();
      offProjects?.();
    };
  }, [qc]);
  const value = useMemo(() => ({ store, threads }), [store, threads]);
  return <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>;
}

export function useChats(): ChatsValue {
  const v = useContext(ChatsContext);
  if (!v) throw new Error("useChats outside ChatProvider");
  return v;
}
