import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { DcView } from "@/dc/logic";
import { usePrefs, useT } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { useDeskLocked } from "@/components/lockContext";
import { useCall } from "@/state/call";
import { newSimulatedCall } from "@/lib/callModel";
import { translate, type MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import { cycleCoffee, triggerDeskLock } from "@/gestures/deskActions";
import { LiveGestures } from "@/gestures/live";
import { useScreenLive } from "@/state/live";
import type { CameraStatus } from "@/gestures/liveModel";
import type { VoiceModelStatus, VoiceStartOptions } from "@desk2/protocol";
import { Component } from "./dc/glos.logic";
import template from "./dc/glos.tpl.html?raw";

const GLOS_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("glos.") || k.startsWith("common.")) GLOS_KEY_OF.set(v, k);
}

/** Głos, gesty i połączenia (Glos.dc.html) wired to voice_*, voice://*, coffeeSet, and lockDesk. */
export function GlosView() {
  const qc = useQueryClient();
  const toast = useToast();
  const t = useT();
  const { lang } = usePrefs();
  const screenLive = useScreenLive();
  const seqRef = useRef(0);
  const [voicePartial, setVoicePartial] = useState<{ seq: number; text: string } | null>(null);
  const [voiceFinal, setVoiceFinal] = useState<{ seq: number; text: string } | null>(null);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceSpeaking, setVoiceSpeaking] = useState(false);
  const [camera, setCamera] = useState<CameraStatus>("off");
  const [liveHands, setLiveHands] = useState(0);
  const [gestureMode, setGestureMode] = useState<{ seq: number; mode: number } | null>(null);
  const { engine: callEngine, state: callState } = useCall();

  const tr = useCallback(
    (text: string): string => {
      if (lang === "pl") return text;
      const key = GLOS_KEY_OF.get(text);
      return key ? translate(lang, key) : text;
    },
    [lang],
  );

  const { data: voiceStatus = null } = useQuery<VoiceModelStatus>({
    queryKey: ["voice-models"],
    queryFn: () => api.voiceModelStatus(),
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
    track(
      api.onVoicePartial((ev) => {
        if (!alive) return;
        seqRef.current += 1;
        setVoicePartial({ seq: seqRef.current, text: ev.text });
      }),
    );
    track(
      api.onVoiceFinal((ev) => {
        if (!alive) return;
        seqRef.current += 1;
        setVoiceFinal({ seq: seqRef.current, text: ev.text });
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
  }, [qc, t, toast, tr]);

  const actions = useMemo(
    () => ({
      startVoice: async (opts?: VoiceStartOptions) => {
        try {
          await api.voiceStart(opts);
        } catch (e) {
          toast(t("toast.failed", { e: String(e) }));
        }
      },
      stopVoice: async () => {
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
      startLiveCall: (wakeWord?: string) => {
        void callEngine.startLive(
          {
            id: `live-${Date.now()}`,
            agent: "claude",
            title: t("glos.tabLive"),
            subtitle: t("call.sub"),
            reason: "",
          },
          wakeWord,
        );
      },
      endCall: () => {
        callEngine.end();
      },
      downloadModel: async (modelId: string, modelName: string) => {
        try {
          await api.voiceModelDownload(modelId);
        } catch (e) {
          toast(t("glos.dlErrToast", { name: modelName, e: String(e) }));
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
    [qc, t, toast, tr],
  );

  // Live gesture engine: starts in Nasłuch / Tryb desk only (the screen pushes its mode), see gestures/live.ts.
  const hooksRef = useRef({ actions, toast, t });
  hooksRef.current = { actions, toast, t };
  const live = useMemo(
    () =>
      new LiveGestures({
        status: setCamera,
        mode: (mode) => {
          seqRef.current += 1;
          setGestureMode({ seq: seqRef.current, mode });
        },
        coffee: () => void hooksRef.current.actions.toggleCoffee(),
        lock: () => void hooksRef.current.actions.lockDesk(),
        hands: setLiveHands,
        notice: (text) => hooksRef.current.toast(text),
      }),
    [],
  );
  useEffect(() => {
    live.attach();
    return () => live.detach();
  }, [live]);
  // Locked Desk: camera and gestures stop at once (the lock screen only covers this view).
  const locked = useDeskLocked();
  useEffect(() => {
    live.setLocked(locked);
  }, [live, locked]);

  return (
    <DcView
      template={template}
      logic={Component}
      props={{
        voiceStatus,
        voiceLevel,
        voiceSpeaking,
        voicePartial,
        voiceFinal,
        callActive: callState.phase === "active",
        callBargeIn: callState.bargeInEnabled,
        call: () => void callEngine.triggerIncoming(newSimulatedCall()),
        actions,
        toast,
        tr,
        t,
        live,
        camera,
        liveHands,
        gestureMode,
        screenLive,
      }}
      tr={tr}
    />
  );
}
