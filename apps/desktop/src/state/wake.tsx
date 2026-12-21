import React, { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { VoiceEvents } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { micLease } from "@/lib/micLease";
import { SCREEN_ROUTE } from "@/lib/nav";
import { loadWakeSettings, parseWakeSettingsEvent, WAKE_SETTINGS_KEY, WakeController, type WakeSettings, type WakeSnapshot } from "@/lib/wakeController";
import { WAKE_TEXT } from "@/lib/wakeText";
import { useToast } from "@/components/ui/toast";
import { useDesk } from "./deskContext";
import { useCall } from "./call";
import { useScreenLive } from "./live";
import { usePrefs } from "./prefs";
import "@/styles/wake.css";

const storage = (): Storage | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
};
interface WakeValue {
  state: WakeSnapshot;
  native: boolean;
  configure(settings: WakeSettings): void;
}
const Ctx = createContext<WakeValue | null>(null);

/** One opt-in listener above all routes. Calls, dictation and screen assistance always have priority. */
export function WakeProvider({ children }: { children: React.ReactNode }) {
  const desk = useDesk();
  const { state: call } = useCall();
  const live = useScreenLive();
  const navigate = useNavigate();
  const toast = useToast();
  const { lang } = usePrefs();
  const native = isTauriRuntime();
  const latest = useRef({ desk, navigate, toast, lang });
  latest.current = { desk, navigate, toast, lang };
  const ready = useRef(false);
  const settings = useRef(loadWakeSettings(storage()));
  const [speaking, setSpeaking] = useState(false);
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
      }
    },
  }, micLease));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const blocked = desk.locked || speaking || call.phase === "active" || call.phase === "ringing" || live.state.phase !== "idle" || live.fnHold;
  useEffect(() => controller.setBlocked(blocked), [blocked, controller]);

  useEffect(() => {
    if (!native) return;
    let active = true;
    let tail: ReturnType<typeof setTimeout> | null = null;
    const subscriptions = [
      listen<VoiceEvents["voice://state"]>("voice://state", ({ payload }) => controller.handleState(payload)),
      listen<VoiceEvents["voice://agent"]>("voice://agent", ({ payload }) => controller.handleCommand(payload)),
      listen<VoiceEvents["voice://error"]>("voice://error", ({ payload }) => controller.handleError(payload)),
      listen<VoiceEvents["voice://speaking"]>("voice://speaking", ({ payload }) => {
        if (tail !== null) clearTimeout(tail);
        if (payload.state === "start") setSpeaking(true);
        else tail = setTimeout(() => { if (active) setSpeaking(false); }, 800);
      }),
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
  }, [controller, native]);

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
  return <Ctx.Provider value={{ state, native, configure }}>{children}<WakeIndicator /></Ctx.Provider>;
}

export function useWake(): WakeValue | null { return useContext(Ctx); }

function WakeIndicator() {
  const wake = useWake();
  const navigate = useNavigate();
  const { lang } = usePrefs();
  const copy = WAKE_TEXT[lang];
  if (!wake?.state.enabled) return null;
  return <div className="desk-wake-indicator" data-phase={wake.state.phase}>
    <button type="button" className="btn-ghost btn-sm" title={copy.settings} onClick={() => void navigate({ to: "/glos" })}>
      <span className="desk-wake-light" aria-hidden="true" />
      <span role="status">{copy[wake.state.phase]} · {wake.state.phrase}</span>
    </button>
    <button type="button" className="btn-ghost btn-sm" aria-label={copy.stop} onClick={() => wake.configure({ ...wake.state, enabled: false })}>×</button>
  </div>;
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
    <p role="status">{copy[wake.state.phase]}</p>
    {wake.state.error ? <div role="alert"><p>{wake.state.error}</p><button type="button" className="btn-ghost btn-sm"
      onClick={() => wake.configure({ enabled: true, phrase: wake.state.phrase })}>{copy.retry}</button></div> : null}
  </section>;
}
