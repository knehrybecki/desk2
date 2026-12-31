import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "@/lib/api";
import { DcView } from "@/dc/logic";
import { usePrefs, useT } from "@/state/prefs";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { useCall } from "@/state/call";
import { useDeskLocked } from "@/components/lockContext";
import { agentCalls, defaultCallRules, type CallRules, type CallStatus } from "@/lib/agentCalls";
import { translate, type MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import { cycleCoffee, triggerDeskLock } from "@/gestures/deskActions";
import { useScreenLive } from "@/state/live";
import { useGestures } from "@/state/gestures";
import type { VoiceEvents, VoiceLiveEngineStatus, VoiceModelStatus, VoiceStartOptions } from "@desk2/protocol";
import { TranscriptionPanel } from "@/components/TranscriptionPanel";
import { VoiceTalks } from "@/components/VoiceTalks";
import { choiceName, showsChat } from "@/lib/sessionPrompt";
import { Component } from "./dc/glos.logic";
import { formatModelSize, normalizeSpeechLanguage, type SpeechLanguage } from "./glosModel";
import { useFlowRuns } from "./flow/flowData";
import { flowSessions } from "./flow/flowModel";
import { useTr } from "@/dc/useTr";
import { isPortable } from "@/i18n/platform";
import { isMac } from "@/lib/platform";
import template from "./dc/glos.tpl.html?raw";
import { VoiceEnginePanel } from "@/components/VoiceEnginePanel";
import { ReverbNonCommercialBanner } from "@/components/ReverbNonCommercialBanner";
import { useWake, WakeControls } from "@/state/wake";
import { getDefaultVoiceAgent, getLiveScreen, getTtsOutputMode, rememberLocalClickModel, setLiveScreen, setTtsOutputMode, setZonos3Voice } from "@/lib/voiceDefaults";
import { WAKE_TEXT } from "@/lib/wakeText";
import { voiceEngineView } from "@/lib/voiceEngine";
import {
  CALL_VOICE_STATUS_KEY,
  CALL_VOICE_TIMINGS_KEY,
  normalizeCallVoiceChoice,
  normalizeCallVoiceConsent,
  patchForCallVoiceChoice,
  patchForRevokeCallVoiceConsent,
  type CallVoiceChoice,
} from "@/lib/callVoice";

const GLOS_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("glos.") || k.startsWith("common.") || k.startsWith("agentCalls.")) GLOS_KEY_OF.set(v, k);
}

type VoiceTrialPhase = "idle" | "starting" | "listening";
interface VoiceTrial {
  captureId?: number;
  active: boolean;
  cancel(): void;
}
// A permission prompt can outlive a route. Do not start a second trial until the first is released.
let activeNativeTrial: VoiceTrial | null = null;

/** Głos, gesty i połączenia (Glos.dc.html) wired to voice_*, voice://*, coffeeSet, and lockDesk. */
export function GlosView() {
  const qc = useQueryClient();
  const toast = useToast();
  const t = useT();
  const { lang } = usePrefs();
  const { layout, wayland, updateLayout, persistent: persistentSessions, tmuxMissing, sessions, hiddenSessions } = useDesk();
  const { data: flowRuns } = useFlowRuns();
  const screenLive = useScreenLive();
  const seqRef = useRef(0);
  const [voicePartial, setVoicePartial] = useState<{ seq: number; text: string } | null>(null);
  const [voiceFinal, setVoiceFinal] = useState<{ seq: number; text: string } | null>(null);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceSpeaking, setVoiceSpeaking] = useState(false);
  const { live, camera, hands: liveHands, mode: gestureMode } = useGestures();
  const [transcriptionHost, setTranscriptionHost] = useState<Element | null>(null);
  const [talksHost, setTalksHost] = useState<Element | null>(null);
  const [wakeHost, setWakeHost] = useState<Element | null>(null);
  const [engineHost, setEngineHost] = useState<Element | null>(null);
  const { engine: callEngine, state: callState } = useCall();
  const [cloudLive, setCloudLive] = useState(false);
  const cloudEngineRef = useRef<VoiceLiveEngineStatus["active"]>("local");
  const locked = useDeskLocked();
  const wake = useWake();
  const native = isTauriRuntime();
  const [voiceTrialPhase, setVoiceTrialPhase] = useState<VoiceTrialPhase>("idle");
  const trial = useRef<VoiceTrial | null>(null);
  const trialMounted = useRef(false);
  const trialErrorId = useRef<number | null>(null);
  const voiceTrialDisabled = Boolean(wake?.state.enabled) || locked || voiceSpeaking || callState.phase === "active"
    || callState.phase === "ringing" || cloudLive || screenLive.state.phase !== "idle" || screenLive.fnHold;
  useEffect(() => {
    trialMounted.current = true;
    return () => {
      trialMounted.current = false;
      trial.current?.cancel();
    };
  }, []);
  useEffect(() => {
    if (voiceTrialDisabled) trial.current?.cancel();
  }, [voiceTrialDisabled]);
  const { data: callStatus } = useQuery({ queryKey: ["agent-calls"], queryFn: agentCalls.status, refetchInterval: 5000 });
  const callQueue = useRef(Promise.resolve());
  const saveCallRules = useCallback((patch: Partial<CallRules>) => {
    const current = qc.getQueryData<CallStatus>(["agent-calls"]);
    const rules = { ...(current?.rules ?? defaultCallRules()), ...patch };
    qc.setQueryData(["agent-calls"], { ...current, rules });
    callQueue.current = callQueue.current.catch(() => {}).then(() => agentCalls.save(rules)).catch((e) => {
      toast(t("toast.failed", {e: String(e)}));
      void qc.invalidateQueries({queryKey:["agent-calls"]});
    });
  }, [qc,toast,t]);

  const sharedTr = useTr();
  const tr = useCallback(
    (text: string): string => {
      if (lang === "pl" || ["Zwykły Mac", "Mac", "Na tym Macu"].includes(text) || (!isMac() && isPortable(text))) return sharedTr(text);
      const key = GLOS_KEY_OF.get(text);
      return key ? translate(lang, key) : sharedTr(text);
    },
    [lang, sharedTr],
  );

  // The window knows what each tile shows: its chat or its terminal. That one calls, and the list says which.
  const callView = useMemo(() => {
    if (!callStatus?.sessions) return callStatus;
    const flows = flowSessions(flowRuns ?? []);
    const known = new Map([...sessions, ...hiddenSessions].map((s) => [s.slug, s]));
    return { ...callStatus, sessions: callStatus.sessions.map((s) => {
      const session = known.get(s.slug) ?? s;
      const chat = showsChat(session, layout ?? {}, flows.has(s.slug));
      return { ...s, chat, name: choiceName(session, chat, sharedTr) };
    }) };
  }, [callStatus, flowRuns, sessions, hiddenSessions, layout, sharedTr]);

  const { data: voiceStatus = null } = useQuery<VoiceModelStatus>({
    queryKey: ["voice-models"],
    queryFn: () => api.voiceModelStatus(),
    refetchInterval: 2500,
  });
  const { data: engineStatus = null } = useQuery<VoiceLiveEngineStatus>({
    queryKey: ["voice-engine"],
    queryFn: () => api.voiceEngineStatus(),
  });
  const { data: voiceShortcut = null } = useQuery({
    queryKey: ["voice-shortcut"],
    queryFn: () => api.voiceShortcut(),
    staleTime: 15_000,
    retry: false,
  });
  const callVoiceChoice = normalizeCallVoiceChoice(layout?.callVoice);
  const callVoiceConsent = normalizeCallVoiceConsent(layout?.callVoiceConsent);
  const speechLanguage = normalizeSpeechLanguage(layout?.speechLanguage);
  const { data: callVoiceStatus } = useQuery({
    queryKey: [...CALL_VOICE_STATUS_KEY, callVoiceChoice, callVoiceConsent],
    queryFn: () => api.callVoiceStatus(false),
    staleTime: 60_000,
    retry: false,
  });
  const { data: callVoiceTimings } = useQuery({
    queryKey: CALL_VOICE_TIMINGS_KEY,
    queryFn: () => api.callVoiceTimings(),
    staleTime: 30_000,
    retry: false,
  });
  const { data: grounderStatus = null } = useQuery({
    queryKey: ["local-grounder"],
    queryFn: () => api.localGrounderStatus(),
    refetchInterval: (q) => (q.state.data?.pulling ? 1200 : 12_000),
  });
  useEffect(() => rememberLocalClickModel(grounderStatus), [grounderStatus]);
  const { data: installedAgents = [] } = useQuery({
    queryKey: ["voice-installed-agents"],
    queryFn: () => api.listAgents().catch(() => []),
    staleTime: 15_000,
  });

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

    track(
      api.onVoiceLevel((ev) => {
        if (alive) setVoiceLevel(ev.level);
      }),
    );
    const ownTranscript = (ev: { owner?: string | null; captureId?: number }) =>
      !native || (ev.owner == null && ev.captureId !== undefined && trial.current?.active && trial.current.captureId === ev.captureId);
    track(
      api.onVoicePartial((ev) => {
        if (!alive || !ownTranscript(ev)) return;
        seqRef.current += 1;
        setVoicePartial({ seq: seqRef.current, text: ev.text });
      }),
    );
    track(
      api.onVoiceFinal((ev) => {
        if (!alive) return;
        if (!ownTranscript(ev)) return;
        seqRef.current += 1;
        setVoiceFinal({ seq: seqRef.current, text: ev.text });
        if (native) trial.current?.cancel();
      }),
    );
    if (native) track(listen<VoiceEvents["voice://error"]>("voice://error", ({ payload }) => {
      if (!alive || payload.owner != null || payload.captureId === undefined
        || payload.captureId !== trialErrorId.current) return;
      trial.current?.cancel();
      toast(t("toast.failed", { e: payload.message }));
    }));
    track(
      api.onVoiceLive((ev) => {
        if (!alive) return;
        if (ev.kind === "fallback") {
          cloudEngineRef.current = "local";
          setCloudLive(false);
          // Never silently fall back to local Whisper when the user configured a subscription agent.
          toast(ev.text || t("glos.engineFallback"));
        }
        if (ev.kind === "stop") {
          cloudEngineRef.current = "local";
          setCloudLive(false);
        }
        void qc.invalidateQueries({ queryKey: ["voice-engine"] });
      }),
    );
    track(
      api.onVoiceSpeaking((ev) => {
        if (alive) setVoiceSpeaking(ev.state === "start");
      }),
    );
    track(
      api.onVoiceDownload((ev) => {
        if (!alive) return;
        const targetModel = qc
          .getQueryData<VoiceModelStatus>(["voice-models"])
          ?.models.find((m) => m.id === ev.modelId);
        qc.setQueryData<VoiceModelStatus>(["voice-models"], (prev) => {
          if (!prev) return prev;
          const models = prev.models.map((m) =>
            m.id !== ev.modelId
              ? m
              : {
                  ...m,
                  progress: ev.percent,
                  state: ev.error
                    ? ("error" as const)
                    : ev.done
                      ? ("ready" as const)
                      : ("downloading" as const),
                  error: ev.error,
                },
          );
          return { ...prev, models };
        });
        const displayName = tr(targetModel?.name ?? ev.modelId);
        if (ev.error) {
          toast(t("glos.dlErrToast", { name: displayName, e: ev.error }));
        } else if (ev.done) {
          toast(t("glos.downloadedToast", { name: displayName }));
        }
      }),
    );

    return () => {
      alive = false;
      for (const off of unlisteners) off();
    };
  }, [native, qc, t, toast, tr, callEngine]);

  const actions = useMemo(
    () => ({
      startVoice: async (opts?: VoiceStartOptions) => {
        if (!native) {
          try { await api.voiceStart(opts); }
          catch (e) { toast(t("toast.failed", { e: String(e) })); }
          return;
        }
        if (voiceTrialDisabled || activeNativeTrial) return;
        let invoked = false;
        let off: (() => void) | null = null;
        const finish = () => {
          off?.();
          off = null;
          if (activeNativeTrial === current) activeNativeTrial = null;
          if (trial.current !== current) return;
          trial.current = null;
          if (trialMounted.current) setVoiceTrialPhase("idle");
        };
        const current: VoiceTrial = {
          active: true,
          cancel: () => {
            current.active = false;
            if (current.captureId !== undefined) {
              // A newer call or wake stream can take over between a click and this command.
              void invoke("voice_stop", { captureId: current.captureId })
                .catch((e) => { if (trialMounted.current) toast(t("toast.failed", { e: String(e) })); });
              finish();
            } else if (!invoked) {
              finish();
            } else if (trialMounted.current) {
              setVoiceTrialPhase("idle");
            }
          },
        };
        activeNativeTrial = trial.current = current;
        trialErrorId.current = null;
        setVoiceTrialPhase("starting");
        try {
          off = await api.onVoiceState((event) => {
            if (!invoked || event.owner != null || event.captureId === undefined) return;
            if (current.captureId !== undefined && current.captureId !== event.captureId) return;
            trialErrorId.current = event.captureId;
            if (!event.listening) { finish(); return; }
            current.captureId = event.captureId;
            if (!current.active) current.cancel();
            else if (trialMounted.current) setVoiceTrialPhase("listening");
          });
          if (!current.active) { finish(); return; }
          invoked = true;
          await api.voiceStart({ language: speechLanguage === "en" ? "en-US" : "pl-PL" });
        } catch (e) {
          if (current.active && trialMounted.current) toast(t("toast.failed", { e: String(e) }));
          finish();
        }
      },
      stopVoice: async () => {
        if (native) { trial.current?.cancel(); return; }
        try {
          await api.voiceStop();
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
        }
      },
      speak: async (text: string) => {
        try {
          await api.voiceSpeak(text);
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
          throw e;
        }
      },
      stopSpeak: async () => {
        try {
          await api.voiceSpeakStop();
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
        }
      },
      setBargeIn: (enabled: boolean) => {
        callEngine.setBargeIn(enabled);
      },
      setEngine: async (choice: string) => {
        try {
          await api.voiceEngineSet(choice);
          await qc.invalidateQueries({ queryKey: ["voice-engine"] });
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
        }
      },
      setEngineKey: async (provider: string, key: string) => {
        try {
          if (key.trim()) await api.voiceEngineSetKey(provider, key);
          else await api.voiceEngineClearKey(provider);
          await qc.invalidateQueries({ queryKey: ["voice-engine"] });
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
        }
      },
      setLiveScreen: (on: boolean) => {
        setLiveScreen(on);
        callEngine.setScreenVision(on);
        // The tools of the other assistants are given at the start.
        if (cloudEngineRef.current !== "local") toast(tr("Zmiana zadziała od następnej rozmowy. Ta trwa jeszcze po staremu."));
      },
      startLiveCall: (wakeWord?: string) => {
        void (async () => {
          try {
            const chosenProvider = getDefaultVoiceAgent();

            // Strictly honor the configured agent: Antigravity, Codex, and Claude ALWAYS use their
            // own native live voice process (never silently falling back to local Whisper).
            if (chosenProvider !== "local") {
              if (!native) {
                toast("Natywna rozmowa na żywo wymaga aplikacji Desk.");
                return;
              }
              const liveSt = await api.voiceLiveStart(chosenProvider);
              if (liveSt.active === "openai" || liveSt.active === "gemini" || liveSt.active === "claude") {
                cloudEngineRef.current = liveSt.active;
                setCloudLive(true);
                return;
              }
              toast(`Nie udało się uruchomić natywnej rozmowy na żywo (${chosenProvider}).`);
              return;
            }

            // Only reaches here when the user explicitly selected `Lokalny` in Settings.
            const g = await api.localGrounderStatus().catch(() => null);
            if (g && !g.available) {
              if (!g.pulling) {
                const next = await api.localGrounderPull();
                qc.setQueryData(["local-grounder"], next);
                toast("Pobieram wbudowany serwer Desk + Qwen3-VL-2B (~1.5 GB) — zero Ollamy. Jak skończy, kliknij Rozpocznij rozmowę.");
              } else {
                toast(`${g.pullStatus || "Pobieram wbudowany serwer Desk"} (${g.pullPercent}%)…`);
              }
              return;
            }
            // Pre-warm Desk's built-in llama-server in the background so the first reply is instant.
            void api.localGrounderPull().catch(() => {});

            cloudEngineRef.current = "local";
            setCloudLive(false);
            await callEngine.startLive(
              {
                id: `live-${Date.now()}`,
                agent: "local",
                title: t("glos.tabLive"),
                subtitle: "Lokalny (Serwer Desk · Qwen3-VL-2B)",
                reason: "",
              },
              wakeWord,
              {
                model: null,
                account: null,
                screenVision: getLiveScreen(),
                greeting: wakeWord ? undefined : "Słucham.",
              },
            );
          } catch (e) {
            toast(String(e));
          }
        })();
      },
      endCall: () => {
        cloudEngineRef.current = "local";
        setCloudLive(false);
        void api.voiceLiveStop().catch(() => {});
        void api.voiceStop().catch(() => {});
        callEngine.end();
      },
      downloadModel: async (modelId: string, modelName: string) => {
        try {
          await api.voiceModelDownload(modelId);
        } catch (e) {
          toast(t("glos.dlErrToast", { name: modelName, e: String(e) }));
        }
      },
      removeLegacyModels: async () => {
        try {
          const freed = await api.voiceRemoveLegacyModels();
          await qc.invalidateQueries({ queryKey: ["voice-models"] });
          toast(tr("Usunięto stare modele (zwolniono {size}).").replace("{size}", formatModelSize(freed)));
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
        }
      },
      downloadRecommended: async () => {
        const cur = qc.getQueryData<VoiceModelStatus>(["voice-models"]);
        if (!cur) return;
        for (const m of cur.models) {
          if (m.recommended && (m.state === "missing" || m.state === "error")) {
            await api.voiceModelDownload(m.id).catch((e) => {
              toast(t("glos.dlErrToast", { name: tr(m.name), e: String(e) }));
            });
          }
        }
      },
      pullGrounder: async (model?: string) => {
        try {
          const next = await api.localGrounderPull(model);
          qc.setQueryData(["local-grounder"], next);
          toast(`Pobieram mały celownik ${model ?? next.recommendedModel} (${next.recommendedSize})…`);
        } catch (e) {
          toast(String(e));
        }
      },
      toggleCoffee: async () => {
        try {
          const st = await cycleCoffee(api.coffeeStatus, api.coffeeSet);
          const key: MessageKey = st.level === "awake" ? "toast.k1" : st.level === "lid" ? "toast.k2" : "toast.k0";
          toast(t(key));
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
        }
      },
      lockDesk: async () => {
        try {
          await triggerDeskLock(api.lockDesk);
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
        }
      },
    }),
    [native, qc, speechLanguage, t, toast, tr, voiceTrialDisabled, callEngine],
  );

  // Locked Desk: transcript lists and settings leave the query cache at once.
  useEffect(() => {
    if (locked) {
      qc.removeQueries({ queryKey: ["transcription-list"] });
      qc.removeQueries({ queryKey: ["transcription-settings"] });
    }
  }, [locked, qc]);

  return (
    <>
    <DcView
      template={template}
      logic={Component}
      props={{
        voiceStatus,
        installedAgents,
        engineLabel: voiceEngineView(voiceStatus?.tts, lang).label,
        voiceLevel,
        voiceSpeaking,
        cloudLive,
        cloudEngine: cloudLive ? cloudEngineRef.current : null,
        voicePartial,
        voiceFinal,
        wakeState: wake?.state,
        wakeCopy: WAKE_TEXT[lang],
        stopWake: () => { if (wake?.state.enabled) wake.configure({ enabled: false, phrase: wake.state.phrase }); },
        voiceTrialPhase,
        voiceTrialDisabled,
        callActive: callState.phase === "active" || cloudLive,
        engineStatus,
        voiceShortcut,
        grounderStatus,
        callBargeIn: callState.bargeInEnabled,
        callStatus: callView, persistentSessions, tmuxMissing,
        saveCallRules,
        callVoice: callVoiceChoice,
        callVoiceConsent,
        callVoiceStatus,
        callVoiceTimings,
        speechLanguage,
        setSpeechLanguage: (next: SpeechLanguage) => {
          void updateLayout({ speechLanguage: next })
            .then(() => qc.invalidateQueries({ queryKey: ["voice-models"] }))
            .catch((e) => toast(t("toast.failed", { e: String(e) })));
        },
        setCallVoice: (next: CallVoiceChoice) => {
          void updateLayout(patchForCallVoiceChoice(next, callVoiceConsent))
            .then(() => qc.invalidateQueries({ queryKey: CALL_VOICE_STATUS_KEY }))
            .catch((e) => toast(t("toast.failed", { e: String(e) })));
        },
        revokeCallVoiceConsent: () => {
          void updateLayout(patchForRevokeCallVoiceConsent(callVoiceChoice))
            .then(() => qc.invalidateQueries({ queryKey: CALL_VOICE_STATUS_KEY }))
            .catch((e) => toast(t("toast.failed", { e: String(e) })));
        },
        call: (slug: string) => {
          if (callStatus?.rules.destination && callStatus.rules.destination !== "mac") {
            toast(t("agentCalls.testWaiting"));
          }
          void agentCalls
            .test(slug, callView?.sessions.find((s) => s.slug === slug)?.chat)
            .then((res) => {
              if (res?.message) toast(tr(res.message));
              void qc.invalidateQueries({ queryKey: ["agent-calls"] });
            })
            .catch((e) => {
              toast(t("toast.failed", { e: String(e) }));
              void qc.invalidateQueries({ queryKey: ["agent-calls"] });
            });
        },
        actions,
        wayland,
        toast,
        tr,
        t,
        live,
        camera,
        liveHands,
        gestureMode,
        screenLive,
        onTranscriptionHost: setTranscriptionHost,
        onTalksHost: setTalksHost,
        onWakeHost: setWakeHost,
        onEngineHost: setEngineHost,
      }}
      tr={tr}
    />
    {wakeHost ? createPortal(<WakeControls />, wakeHost) : null}
    {engineHost ? createPortal(
      <div className="stack" style={{ gap: 12 }}>
        <ReverbNonCommercialBanner
          ttsMode={getTtsOutputMode()}
          activeEngine={voiceStatus?.tts?.engine}
          onSwitchToZonos3={() => {
            setTtsOutputMode("zonos3");
            setZonos3Voice("piotr");
            void updateLayout({ ttsEngine: "zonos3", ttsVoice: "piotr" })
              .then(() => {
                if (voiceStatus?.models.find((m) => m.id === "zonos3")?.state !== "ready") {
                  return api.voiceModelDownload("zonos3");
                }
              })
              .then(() => qc.invalidateQueries({ queryKey: ["voice-models"] }))
              .catch((e) => toast(t("toast.failed", { e: String(e) })));
          }}
        />
        <VoiceEnginePanel
          status={voiceStatus?.tts}
          model={voiceStatus?.models.find((m) => m.id === "reverb")}
          zonos3Model={voiceStatus?.models.find((m) => m.id === "zonos3")}
          refresh={() => qc.invalidateQueries({ queryKey: ["voice-models"] })}
        />
      </div>,
      engineHost,
    ) : null}
    {!locked && transcriptionHost ? createPortal(<TranscriptionPanel />, transcriptionHost) : null}
    {!locked && talksHost ? createPortal(<VoiceTalks />, talksHost) : null}
    </>
  );
}
