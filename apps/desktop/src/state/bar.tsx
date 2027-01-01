// The bar over the whole system, seen from Desk's window: lib/barHost.ts wired to the session, the microphone, the
// voice and the settings. What the bar looks like is in its own page.
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useDeskLocked } from "@/components/lockContext";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api, isTauriRuntime } from "@/lib/api";
import { parseOrder } from "@/lib/bar";
import { BarHost } from "@/lib/barHost";
import { BarSpeech } from "@/lib/barSpeech";
import { BarTalk } from "@/lib/barTalk";
import { computer } from "@/lib/computer";
import { computerPolicy } from "@/lib/computerPolicy";
import { SettledWords } from "@/lib/eveningWords";
import { displayCombo } from "@/lib/keys";
import { nextCaption } from "@/lib/liveStage";
import { SCREEN_ROUTE } from "@/lib/nav";
import { onboardingApi } from "@/lib/onboardingApi";
import { setHoldInBar } from "@/lib/holdPlace";
import { isMac } from "@/lib/platform";
import { getDefaultVoiceAgent, rememberAsking, resolveTtsEngineForAgent, setClickSpeechMode, useVoiceDefaults } from "@/lib/voiceDefaults";
import { useDesk } from "./deskContext";
import { useEveningWords } from "./eveningWords";
import { useScreenLive } from "./live";
import { usePrefs } from "./prefs";

const ignore = () => {};

/** The keys that open the bar, as the person reads them. */
function useBarKeys(): string {
  const { layout } = useDesk();
  const tr = useTr();
  return displayCombo("freefall", layout?.keys).replace("Spacja", tr("Spacja"));
}

/** For a button in Desk's window that opens the bar (macOS panel; Windows/Linux always-on-top window). */
export function useBarButton(): { keys: string; open: () => void } | undefined {
  const keys = useBarKeys();
  const toast = useToast();
  if (!isTauriRuntime()) return undefined;
  return { keys, open: () => void api.freefallOpen().catch((e) => toast(String(e))) };
}

export function SystemBar() {
  const live = useScreenLive();
  const { session, mic, muted } = live;
  const { layout } = useDesk();
  const locked = useDeskLocked();
  const navigate = useNavigate();
  const tr = useTr();
  const { clickApproval, micMode, clickSpeech } = useVoiceDefaults();
  const { enabled, preview } = computerPolicy(layout, clickApproval);
  const shortcut = useBarKeys();
  const { lang } = usePrefs();
  const evening = useEveningWords();
  const toast = useToast();

  const now = { live, navigate, tr, toast, settings: { enabled, preview, listens: micMode === "live", shortcut, lang, speech: clickSpeech } };
  const latest = useRef(now);
  latest.current = now;
  const host = useRef<BarHost | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const speech = new BarSpeech(async (words) => {
      const engine = resolveTtsEngineForAgent("claude");
      if (!engine) throw new Error("text only");
      await api.voiceSpeak(words, engine);
    }, api.voiceSpeakStop);
    // One after another: what is taken away must not come back after a slower drawing.
    let drawing = Promise.resolve();
    const talk = new BarTalk({
      chosen: () => getDefaultVoiceAgent() === "claude",
      start: async () => {
        const { active } = await api.voiceLiveStart("claude");
        if (active !== "claude") throw new Error("no conversation");
      },
      stop: () => void api.voiceLiveStop().catch(ignore),
      say: (text) => void api.voiceLiveText(text).catch(ignore),
      shown: (on) => void window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: on })),
    });
    const bar = new BarHost({
      session,
      mic,
      talk,
      start: () => {
        const { ask, takeover, draw } = session.getState().options;
        latest.current.live.start({ ask, takeover, draw, mic: false });
      },
      stop: () => latest.current.live.stop(true),
      remember: rememberAsking,
      rememberSpeech: setClickSpeechMode,
      muted: () => latest.current.live.isMuted(),
      mute: (on) => latest.current.live.setMuted(on),
      front: async () => (await api.screenFront()).app,
      permissions: async () => {
        const { screenRecording, accessibility } = await api.screenPermissions();
        return { screen: screenRecording, accessibility };
      },
      openPermission: (id) => void onboardingApi.openPermission(id).catch(ignore),
      openOptions: (tab) => {
        void api.showDesk().catch(ignore);
        void latest.current.navigate({ to: SCREEN_ROUTE.opcje, search: { tab } as never });
      },
      speak: (text) => speech.speak(text),
      hush: () => speech.hush(),
      show: (view) => void api.freefallShow(view).catch(ignore),
      draw: (marks) => {
        drawing = drawing.then(() => api.freefallDraw(marks)).catch(ignore);
      },
      close: () => void api.freefallClose().catch(ignore),
      // Where the bar does not come, the overlay stays in Desk's window.
      appear: () => void api.freefallAppear().catch(() => setHoldInBar(false)),
      dictation: { shown: setHoldInBar, act: (act) => latest.current.live.dictationAct(act) },
      evening,
      quick: {
        plan: api.screenQuickPlan,
        run: api.screenQuickRun,
        numbers: api.screenQuickNumbers,
        pick: api.screenQuickPick,
        window: async () => {
          const { app, id } = await api.screenFront();
          return `${app} ${id}`;
        },
        guard: api.liveGuard,
      },
      settings: () => latest.current.settings,
      tr: (text, vars = {}) => latest.current.tr(text).replace(/\{(\w+)\}/g, (slot, name) => String(vars[name] ?? slot)),
    });
    host.current = bar;
    if (latest.current.live.fnState) bar.setHold(latest.current.live.fnState);

    // A conversation in which the agent hears by itself, in the bar or in Desk's window.
    const heard = new SettledWords((text) => {
      if (bar.heard(text)) return;
      const answer = evening(text);
      if (!answer) return;
      void api.voiceLiveStop().catch(ignore);
      void answer.then((said) => {
        latest.current.toast(said);
        return speech.speak(said);
      });
    });
    const hear = (ev: { kind?: string; mode?: string; text?: string }) => {
      if (ev.kind === "stop" || ev.kind === "fallback") return heard.drop();
      const said = nextCaption(null, ev);
      if (said?.role === "u") heard.hear(said.text);
    };

    // One reading after another: the orders must be carried out as they were given.
    let reading = Promise.resolve();
    const read = () => {
      reading = reading.then(async () => {
        for (const text of await api.freefallOrders()) {
          const order = parseOrder(text);
          if (order) bar.handle(order);
        }
      }).catch(ignore);
    };
    const offs = [
      api.onFreefallOrders(read),
      api.onVoiceQuick((phase) => bar.quickKey(phase)),
      api.onLiveStop(() => bar.escape()),
      api.onVoiceLive((ev) => {
        talk.handle(ev as Parameters<BarTalk["handle"]>[0]);
        hear(ev as Parameters<typeof hear>[0]);
      }),
      api.onVoiceSpeaking((ev) => speech.handleSpeaking(ev)),
      ...(api.onVoiceBargeIn ? [api.onVoiceBargeIn(() => speech.hush())] : []),
      api.onVoiceError((ev) => speech.handleError(ev)),
    ];
    read();
    return () => {
      host.current = null;
      setHoldInBar(false);
      heard.drop();
      bar.dispose();
      offs.forEach((off) => void off.then((stop) => stop()).catch(ignore));
    };
  }, [session, mic, evening]);

  useEffect(() => host.current?.refresh(), [enabled, muted, shortcut, tr, clickSpeech]);
  useEffect(() => host.current?.setHold(live.fnState ?? null), [live.fnState]);
  useEffect(() => {
    if (locked) host.current?.lock();
  }, [locked]);
  return enabled ? <QuickAccess /> : null;
}

/** Right ⌘ is silent when macOS keeps the keys from Desk, so Desk's window says it: nothing else could. */
function QuickAccess() {
  const tr = useTr();
  const [missing, setMissing] = useState(false);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (!isTauriRuntime() || !isMac()) return;
    let alive = true;
    const look = () => void api.screenPermissions().then((p) => alive && setMissing(p.supported && p.inputMonitoring === false)).catch(ignore);
    look();
    window.addEventListener("focus", look);
    return () => {
      alive = false;
      window.removeEventListener("focus", look);
    };
  }, []);
  if (!missing || closed) return null;
  return (
    <div className="toast-stack" style={{ left: 16, right: "auto", maxWidth: 560 }}><div className="toast surface" role="status" data-quick-access>
      <span>{tr("Prawy ⌘ nie działa: macOS nie pozwala Deskowi słyszeć klawiszy. Włącz Desk w „Monitorowanie wprowadzania”. Jeśli już jest włączony, usuń go minusem i dodaj jeszcze raz. Potem otwórz Desk ponownie.")}</span>
      <button type="button" className="btn-ghost btn-sm" onClick={() => void computer.settings("inputMonitoring").catch(ignore)}>{tr("Otwórz ustawienia")}</button>
      <button type="button" className="btn-ghost btn-sm" onClick={() => setClosed(true)}>{tr("Zamknij")}</button>
    </div></div>
  );
}
