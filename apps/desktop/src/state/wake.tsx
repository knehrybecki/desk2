import React, { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Mic } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { VoiceEvents } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { micLease } from "@/lib/micLease";
import type { CallEngine } from "@/lib/callEngine";
import { guideTo } from "@/lib/liveStage";
import { SCREEN_ROUTE, SCREENS } from "@/lib/nav";
import { loadWakeSettings, parseWakeSettingsEvent, WAKE_SETTINGS_KEY, WakeController, type WakeSettings, type WakeSnapshot } from "@/lib/wakeController";
import { WAKE_TEXT } from "@/lib/wakeText";
import { getDefaultVoiceAgent, getMicTriggerMode } from "@/lib/voiceDefaults";
import { LiveLookPicker } from "@/components/LiveLookPicker";
import { useToast } from "@/components/ui/toast";
import { useDesk } from "./deskContext";
import { useCall } from "./call";
import { speakAnswer, useEveningWords } from "./eveningWords";
import { useScreenLive } from "./live";
import { usePrefs } from "./prefs";
import "@/styles/wake.css";

const storage = (): Storage | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
};

/** Instant 120 ms WebAudio wake chime (zero Reverb-TTS lag, zero speech echo into mic). */
function playWakeChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.11, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    gain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.11);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.15);
    window.setTimeout(() => { void ctx.close().catch(() => {}); }, 250);
  } catch { /* ignore */ }
}

/**
 * The assistant the person has chosen, in a general conversation: the folder of ordinary chats, no project.
 * CallOverlay shows it. `question`: what was said together with the phrase.
 */
async function summonAssistant(engine: CallEngine, question?: string): Promise<void> {
  playWakeChime();
  if (getMicTriggerMode() === "ptt") {
    await api.freefallOpen(true);
    return;
  }
  // The conversation is drawn in Desk's window: called from another application, it must not start out of sight.
  await api.showDesk().catch(() => {});
  const chosen = getDefaultVoiceAgent();
  if (chosen === "local") {
    await engine.startLive(
      { id: `live-${Date.now().toString(36)}`, agent: "local", title: "Desk", subtitle: "", reason: "" },
      undefined,
      { model: null, account: null, greeting: question ? undefined : "Słucham." },
    );
    if (question) await engine.sendUserMessage(question);
    return;
  }
  const started = await api.voiceLiveStart(chosen, await api.chatDir());
  if (started.active === "local") throw new Error(`Nie udało się uruchomić rozmowy (${chosen}).`);
  // Waits in the queue of the conversation until the assistant is ready.
  if (question) await api.voiceLiveText(question);
}

/** What the listener does, for the bar at the bottom of the window, which is outside of the provider. */
const NOT_LISTENING: WakeSnapshot = { enabled: false, phrase: "hej desk", phase: "off", error: null, lastCommand: null };
let shown = NOT_LISTENING;
const watchers = new Set<() => void>();
const show = (next: WakeSnapshot) => {
  shown = next;
  watchers.forEach((fn) => fn());
};
const watch = (fn: () => void) => {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
};
const getShown = () => shown;

interface WakeValue {
  state: WakeSnapshot;
  native: boolean;
  configure(settings: WakeSettings): void;
}
const Ctx = createContext<WakeValue | null>(null);

/** One opt-in listener above all routes. Calls, dictation and screen assistance always have priority. */
export function WakeProvider({ children }: { children: React.ReactNode }) {
  const desk = useDesk();
  const { engine: callEngine, state: call } = useCall();
  const live = useScreenLive();
  const navigate = useNavigate();
  const toast = useToast();
  const { lang } = usePrefs();
  const native = isTauriRuntime();
  const evening = useEveningWords();
  const latest = useRef({ desk, navigate, toast, lang, callEngine, evening });
  latest.current = { desk, navigate, toast, lang, callEngine, evening };
  const ready = useRef(false);
  const settings = useRef(loadWakeSettings(storage()));
  const [speaking, setSpeaking] = useState(false);
  /** A native conversation is on: it has the microphone, but sends no microphone events. */
  const [talking, setTalking] = useState(false);
  const [starting, setStarting] = useState(false);
  const busy = useRef(false);
  busy.current = talking || starting;
  const summon = useRef(async (question?: string) => {
    if (busy.current || latest.current.desk.locked) return;
    busy.current = true;
    setStarting(true);
    try {
      const answer = question && latest.current.evening(question);
      if (answer) {
        const said = await answer;
        latest.current.toast(said);
        await speakAnswer(said).catch(() => {});
      } else await summonAssistant(latest.current.callEngine, question);
    }
    catch (e) { latest.current.toast(e instanceof Error ? e.message : String(e)); }
    finally { setStarting(false); }
  }).current;
  const [controller] = useState(() => new WakeController({
    start: (options) => invoke("voice_start", options as unknown as Record<string, unknown>),
    stop: (captureId) => invoke("voice_stop", { owner: "wake", captureId }),
    error: (message) => latest.current.toast(message),
    run: async (command) => {
      const { desk, navigate } = latest.current;
      if (desk.locked) return;
      if (command.type === "navigate") {
        desk.setPaletteOpen(false);
        await navigate({ to: SCREEN_ROUTE[command.screen] });
      } else if (command.type === "lock") {
        await api.lockDesk();
        desk.setLocked(true);
      } else if (command.type === "coffee") {
        const status = await api.coffeeStatus();
        await api.coffeeSet(status.level === "off" ? "awake" : "off");
      } else if (command.type === "new-project") {
        desk.setNewProjectName("");
        desk.setNewProjectOpen(true);
      } else if (command.type === "stop") {
        settings.current = { ...settings.current, enabled: false };
        try { storage()?.setItem(WAKE_SETTINGS_KEY, JSON.stringify(settings.current)); }
        catch { latest.current.toast(WAKE_TEXT[latest.current.lang].saved); }
      } else if (command.type === "freefall") {
        void summon();
      } else if (command.type === "ask") {
        void summon(command.text);
      }
    },
  }, micLease));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => {
    show(state);
    return () => show(NOT_LISTENING);
  }, [state]);
  // The conversation cannot be seen or ended behind the lock, so its microphone must not stay on there.
  useEffect(() => {
    if (desk.locked && talking) void api.voiceLiveStop().catch(() => {});
  }, [desk.locked, talking]);
  const blocked = desk.locked || talking || starting || speaking || call.phase === "active" || call.phase === "ringing" || live.state.phase !== "idle" || live.fnHold;
  useEffect(() => controller.setBlocked(blocked), [blocked, controller]);

  useEffect(() => {
    if (!native) return;
    let active = true;
    let tail: ReturnType<typeof setTimeout> | null = null;
    let asked = 0;
    let target: string | undefined;
    try { target = getCurrentWebview().label; } catch { target = undefined; }
    const listenOpts = target ? { target } : undefined;
    const subscriptions = [
      listen<VoiceEvents["voice://state"]>("voice://state", ({ payload }) => controller.handleState(payload), listenOpts),
      listen<VoiceEvents["voice://agent"]>("voice://agent", ({ payload }) => controller.handleCommand(payload), listenOpts),
      listen("voice://wake", () => void summon(), listenOpts),
      api.onVoiceLive(({ kind }) => {
        if (!active) return;
        if (kind === "start") setTalking(true);
        else if (kind === "stop" || kind === "fallback") setTalking(false);
      }),
      // The assistant switches Desk's screens with its tool open_screen.
      api.onOpenScreen((name) => {
        const { desk, navigate } = latest.current;
        const screen = SCREENS.find((s) => s === name);
        if (!active || !screen || desk.locked) return;
        const turn = ++asked;
        void guideTo(screen).then(() => {
          // Meanwhile Desk was locked, or the assistant wants another screen already.
          if (!active || turn !== asked || latest.current.desk.locked) return;
          desk.setPaletteOpen(false);
          void navigate({ to: SCREEN_ROUTE[screen] });
        });
      }),
      listen<VoiceEvents["voice://error"]>("voice://error", ({ payload }) => controller.handleError(payload), listenOpts),
      listen<VoiceEvents["voice://speaking"]>("voice://speaking", ({ payload }) => {
        if (tail !== null) clearTimeout(tail);
        if (payload.state === "start") setSpeaking(true);
        else tail = setTimeout(() => { if (active) setSpeaking(false); }, 800);
      }, listenOpts),
    ];
    void Promise.all(subscriptions).then(() => {
      if (!active) return;
      ready.current = true;
      controller.configure(settings.current);
    }).catch((error) => { if (active) latest.current.toast(String(error)); });
    return () => {
      active = false;
      ready.current = false;
      if (tail !== null) clearTimeout(tail);
      controller.dispose();
      subscriptions.forEach((subscription) => { void subscription.then((off) => off()).catch(() => {}); });
    };
  }, [controller, native, summon]);

  const configure = useCallback((next: WakeSettings) => {
    settings.current = next;
    try { storage()?.setItem(WAKE_SETTINGS_KEY, JSON.stringify(next)); }
    catch { latest.current.toast(WAKE_TEXT[latest.current.lang].saved); }
    if (ready.current) controller.configure(next);
  }, [controller]);
  useEffect(() => {
    if (!native) return;
    const changed = (event: Event) => {
      const next = parseWakeSettingsEvent((event as CustomEvent<unknown>).detail);
      if (next) configure(next);
    };
    window.addEventListener("desk2:voice-wake-settings", changed);
    return () => window.removeEventListener("desk2:voice-wake-settings", changed);
  }, [configure, native]);
  return <Ctx.Provider value={{ state, native, configure }}>{children}</Ctx.Provider>;
}

export function useWake(): WakeValue | null { return useContext(Ctx); }

/** In the bar at the bottom, only while listening is turned on. Głos, where it leads, has the switch. */
export function WakeChip() {
  const { enabled, phase, phrase, error } = useSyncExternalStore(watch, getShown, getShown);
  const navigate = useNavigate();
  const { lang } = usePrefs();
  if (!enabled) return null;
  const says = `${WAKE_TEXT[lang][phase]} · ${phrase}`;
  return <button type="button" className="sbar-btn desk-wake-chip" data-phase={phase} title={error ? `${says}\n${error}` : says}
    aria-label={says} onClick={() => void navigate({ to: "/glos" })}>
    <Mic size={11} aria-hidden="true" />{phrase}
  </button>;
}

/** Used by the voice screen and settings; no microphone starts merely by opening either page. */
export function WakeControls() {
  const wake = useWake();
  const { lang } = usePrefs();
  const copy = WAKE_TEXT[lang];
  const [phrase, setPhrase] = useState(wake?.state.phrase ?? "hej desk");
  useEffect(() => setPhrase(wake?.state.phrase ?? "hej desk"), [wake?.state.phrase]);
  if (!wake) return null;
  return <section className="desk-wake-controls surface" aria-label={copy.title}>
    <h3>{copy.title}</h3>
    <label className="desk-wake-toggle"><input type="checkbox" checked={wake.state.enabled} disabled={!wake.native}
      onChange={(event) => wake.configure({ phrase: wake.state.phrase, enabled: event.currentTarget.checked })} />{copy.enable}</label>
    <p>{wake.native ? copy.privacy : copy.preview}</p>
    <form onSubmit={(event) => { event.preventDefault(); wake.configure({ enabled: wake.state.enabled, phrase }); }}>
      <label>{copy.phrase}<input value={phrase} maxLength={64} required disabled={!wake.native} onChange={(event) => setPhrase(event.currentTarget.value)} /></label>
      <button type="submit" className="btn-ghost btn-sm" disabled={!wake.native}>{copy.save}</button>
    </form>
    <p>{copy.commands}</p>
    <h3>{copy.look}</h3>
    <LiveLookPicker />
    <p role="status">{copy[wake.state.phase]}</p>
    {wake.state.error ? <div role="alert"><p>{wake.state.error}</p><button type="button" className="btn-ghost btn-sm"
      onClick={() => wake.configure({ enabled: true, phrase: wake.state.phrase })}>{copy.retry}</button></div> : null}
  </section>;
}
