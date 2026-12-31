import React, { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { agentCalls } from "@/lib/agentCalls";
import { CallEngine } from "@/lib/callEngine";
import { CALL_HINT } from "@/lib/callHint";
import type { CallState } from "@/lib/callModel";
import { useChatsCore } from "./chats";
import { useDesk } from "./deskContext";
import { useEveningWords } from "./eveningWords";
import { useOptionalRemarks } from "./remarks";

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
  const remarks = useOptionalRemarks();
  const engine = useMemo(
    () =>
      new CallEngine(
        {
          create: (opts) => store.create({ ...opts, voice: true }),
          openBot: (id, greeting) => phone.openBotCall(id, greeting),
          send: (chatId, text, attachments, written, botCall) => store.send(chatId, text, attachments, false, written ? undefined : CALL_HINT, botCall),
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
          voiceWarm: () => api.voiceSpeak("", "zonos3"),
          voiceCallStart: api.voiceCallStart,
          callPendingDismiss: api.callPendingDismiss,
          botCallCheckRing: api.botCallCheckRing,
          agentCallAnswer: agentCalls.answer,
          agentCallSay: agentCalls.say,
          agentCallTalk: agentCalls.talk,
          agentCallMute: agentCalls.mute,
          agentCallEnd: agentCalls.end,
          agentCallFinish: agentCalls.finish,
          captureScreen: api.screenCapture,
          localChat: api.localLlmChat,
          evening,
          remarks: remarks ? { live: api.remarksLive, heard: api.remarksHeard, send: (chat) => remarks.send(chat) } : undefined,
        },
      ),
    [store, phone, evening, remarks],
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
    track(api.onVoiceBargeIn(engine.handleVoiceBargeIn));
    track(api.onVoiceError(engine.handleVoiceError));
    track(api.onChatEvent(engine.handleChatEvent));
    let lastBotRoute: object | undefined;
    const offStore = store.subscribe(() => {
      const snap = engine.getSnapshot();
      if (snap.phase !== "active" || !snap.chatId) {
        lastBotRoute = undefined;
        return;
      }
      const thread = store.get(snap.chatId);
      const route = thread?.meta.autoDecision;
      if (snap.call?.botId && route?.botCallNotice && route !== lastBotRoute) {
        lastBotRoute = route;
        engine.showBotCallNotice(route.botCallNotice);
      }
      const err = thread?.chat.error;
      if (err) engine.reportChatError(snap.chatId, err);
    });
    return () => {
      alive = false;
      offStore();
      for (const off of unlisteners) off();
      if (activeRef.current) engine.end();
    };
  }, [engine, store]);

  // "wyślij" and "koniec" said in a live conversation that was started from a session.
  useEffect(() => {
    if (!remarks) return;
    let off: (() => void) | undefined;
    let dead = false;
    void api.onRemarksCommand(({ chat, command }) => {
      if (command === "send") return void remarks.send(chat);
      // The engine sends them itself when its own conversation ends.
      if (engine.takesRemarksFor(chat)) return engine.end();
      void api.voiceLiveStop().catch(() => {}).then(() => remarks.send(chat));
    }).then((fn) => (dead ? fn() : (off = fn)));
    return () => {
      dead = true;
      off?.();
    };
  }, [engine, remarks]);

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
