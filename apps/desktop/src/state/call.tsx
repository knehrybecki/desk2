import React, { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { agentCalls } from "@/lib/agentCalls";
import { CallEngine } from "@/lib/callEngine";
import type { CallState } from "@/lib/callModel";
import { useChatsCore } from "./chats";
import { useDesk } from "./deskContext";
import { useEveningWords } from "./eveningWords";

interface CallContextValue {
  engine: CallEngine;
  state: CallState;
}

const CallContext = createContext<CallContextValue | null>(null);

/** Owns the live voice call lifecycle and bridges `call://incoming`, `voice://*`, and `chat://event`. */
export function CallProvider({ children }: { children: React.ReactNode }) {
  const { store, phone } = useChatsCore();
  const { home } = useDesk();
  const homeRef = useRef(home);
  homeRef.current = home;
  const evening = useEveningWords();
  const engine = useMemo(
    () =>
      new CallEngine(
        {
          create: (opts) => store.create(opts),
          openBot: (id, greeting) => phone.openBotCall(id, greeting),
          send: (chatId, text, attachments) => store.send(chatId, text, attachments),
          interrupt: (chatId) => store.interrupt(chatId),
          flush: () => store.flush(),
          isBusy: (chatId) => Boolean(store.get(chatId)?.chat.busy),
        },
        {
          homeDir: async () => homeRef.current || (await api.bootstrap()).home,
          voiceStart: api.voiceStart,
          voiceStop: api.voiceStop,
          voiceSpeak: api.voiceSpeak,
          voiceSpeakStop: api.voiceSpeakStop,
          voiceWarm: () => api.voiceSpeak("", "reverb"),
          voiceCallStart: api.voiceCallStart,
          callPendingDismiss: api.callPendingDismiss,
          agentCallAnswer: agentCalls.answer,
          agentCallSay: agentCalls.say,
          agentCallTalk: agentCalls.talk,
          agentCallMute: agentCalls.mute,
          agentCallEnd: agentCalls.end,
          agentCallFinish: agentCalls.finish,
          captureScreen: api.screenCapture,
          localChat: api.localLlmChat,
          evening,
        },
      ),
    [store, phone, evening],
  );

  const state = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const activeRef = useRef(false);
  activeRef.current = state.phase === "active";

  useEffect(() => {
    let alive = true;
    const unlisteners: (() => void)[] = [];
    const track = (p: Promise<() => void>) => {
      void p
        .then((off) => {
          if (alive) unlisteners.push(off);
          else off();
        })
        .catch(() => {});
    };
    track(api.onCallIncoming(engine.handleIncoming));
    track(
      api.onCallRemoteHandled((id) => {
        engine.remoteHandled(id);
      }),
    );
    track(agentCalls.onTalk(engine.handleAgentTalk));
    track(api.onVoiceState(engine.handleVoiceState));
    track(api.onVoiceFinal(engine.handleVoiceFinal));
    track(api.onVoiceLevel(engine.handleVoiceLevel));
    track(api.onVoiceSpeaking(engine.handleVoiceSpeaking));
    track(api.onVoiceError(engine.handleVoiceError));
    track(api.onChatEvent(engine.handleChatEvent));
    const offStore = store.subscribe(() => {
      const snap = engine.getSnapshot();
      if (snap.phase !== "active" || !snap.chatId) return;
      const err = store.get(snap.chatId)?.chat.error;
      if (err) engine.reportChatError(snap.chatId, err);
    });
    return () => {
      alive = false;
      offStore();
      for (const off of unlisteners) off();
      if (activeRef.current) engine.end();
    };
  }, [engine, store]);

  useEffect(() => {
    if (state.phase !== "active") return;
    const id = window.setInterval(() => engine.tick(), 1000);
    return () => window.clearInterval(id);
  }, [engine, state.phase]);

  const value = useMemo(() => ({ engine, state }), [engine, state]);
  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

export function useCall(): CallContextValue {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCall outside CallProvider");
  return ctx;
}

export function useOptionalCall(): CallContextValue | null {
  return useContext(CallContext);
}
