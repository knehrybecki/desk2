import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, isTauriRuntime } from "@/lib/api";
import { useDeskLocked } from "@/components/lockContext";
import { useToast } from "@/components/ui/toast";
import { cycleCoffee, triggerDeskLock } from "@/gestures/deskActions";
import { LiveGestures } from "@/gestures/live";
import { loadGlosMode, saveGlosMode, UI_MODE, type CameraStatus } from "@/gestures/liveModel";
import { setPrefs, usePrefs, useT } from "./prefs";
import "@/gestures/indicator.css";

type GestureValue = {
  live: Pick<LiveGestures, "setMode" | "mountPreview" | "startTuning" | "retry">;
  camera: CameraStatus;
  hands: number;
  mode: { seq: number; mode: number };
  sleeping: boolean;
  environmentError: boolean;
  enabled: boolean;
  setEnabled(enabled: boolean): void;
  openSettings(): void;
  retry(): void;
};
const Context = createContext<GestureValue | null>(null);
const storage = () => { try { return localStorage; } catch { return null; } };

/** One engine for the lifetime of the app, not for the lifetime of a screen. */
export function GestureProvider({ children }: { children: ReactNode }) {
  const { gesturesEnabled } = usePrefs();
  const locked = useDeskLocked();
  const toast = useToast();
  const t = useT();
  const [camera, setCamera] = useState<CameraStatus>("off");
  const [hands, setHands] = useState(0);
  const [mode, setModeState] = useState(() => ({ seq: 0, mode: loadGlosMode(storage()) || UI_MODE.listen }));
  // Fail closed until native sleep state is known. A delayed snapshot cannot undo a newer event.
  const [environment, setEnvironment] = useState({ sleeping: isTauriRuntime(), revision: -1 });
  const [environmentError, setEnvironmentError] = useState(false);
  const [environmentAttempt, setEnvironmentAttempt] = useState(0);
  const environmentRef = useRef(environment);
  const allowed = useRef(false);
  allowed.current = gesturesEnabled && !locked && !environment.sleeping && camera === "running";
  const callbacks = useRef({ toast, t }); callbacks.current = { toast, t };
  const changeMode = useCallback((next: number) => {
    const value = next === UI_MODE.listen || next === UI_MODE.desk ? next : UI_MODE.mac;
    saveGlosMode(storage(), value);
    setModeState(prev => ({ seq: prev.seq + 1, mode: value }));
    setPrefs({ gesturesEnabled: value !== UI_MODE.mac });
  }, []);
  const live = useMemo(() => new LiveGestures({
    status: setCamera, hands: setHands, mode: changeMode,
    notice: text => callbacks.current.toast(text),
    coffee: async () => {
      if (!allowed.current) return;
      try {
        // Check again after the asynchronous read, so locking cannot dispatch a queued action.
        const status = await cycleCoffee(api.coffeeStatus, level => allowed.current ? api.coffeeSet(level) : api.coffeeStatus());
        if (allowed.current) callbacks.current.toast(callbacks.current.t(status.level === "awake" ? "toast.k1" : status.level === "lid" ? "toast.k2" : "toast.k0"));
      } catch (error) { callbacks.current.toast(String(error)); }
    },
    lock: async () => {
      if (!allowed.current) return;
      // Stop capture before waiting for native lock completion.
      live.setLocked(true);
      allowed.current = false;
      try { await triggerDeskLock(api.lockDesk); }
      catch (error) { callbacks.current.toast(String(error)); live.setLocked(false); }
    },
  }), [changeMode]);
  useEffect(() => {
    live.setSleeping(environmentRef.current.sleeping);
    live.attach();
    return () => live.detach();
  }, [live]);
  useEffect(() => {
    let active = true;
    let off: (() => void) | undefined;
    const apply = (value: { sleeping: boolean; revision: number }) => {
      if (!active || value.revision < environmentRef.current.revision) return;
      setEnvironmentError(false);
      environmentRef.current = value;
      live.setSleeping(value.sleeping);
      setEnvironment(value);
    };
    void api.onGestureEnvironment(apply).then(unlisten => {
      if (!active) return unlisten();
      off = unlisten;
      return api.gestureEnvironment().then(apply);
    }).catch(() => {
      if (!active) return;
      environmentRef.current = { ...environmentRef.current, sleeping: true };
      live.setSleeping(true);
      setEnvironment(environmentRef.current);
      setEnvironmentError(true);
    });
    return () => { active = false; off?.(); };
  }, [live, environmentAttempt]);
  useEffect(() => { live.setLocked(locked); }, [live, locked]);
  useEffect(() => {
    live.setMode(gesturesEnabled ? mode.mode || UI_MODE.listen : UI_MODE.mac);
  }, [live, gesturesEnabled, mode.mode]);
  const setEnabled = useCallback((enabled: boolean) => changeMode(enabled ? mode.mode || UI_MODE.listen : UI_MODE.mac), [changeMode, mode.mode]);
  const value = useMemo<GestureValue>(() => ({
    live: { setMode: changeMode, mountPreview: host => live.mountPreview(host), startTuning: () => live.startTuning(), retry: () => live.retry() },
    camera, hands, mode: { seq: mode.seq, mode: gesturesEnabled ? mode.mode || UI_MODE.listen : UI_MODE.mac },
    sleeping: environment.sleeping, environmentError, enabled: gesturesEnabled, setEnabled,
    openSettings: () => { void api.openCameraSettings().catch(error => callbacks.current.toast(String(error))); },
    retry: () => { if (environmentError) setEnvironmentAttempt(value => value + 1); else live.retry(); },
  }), [live, changeMode, camera, hands, mode, gesturesEnabled, environment.sleeping, environmentError, setEnabled]);
  return <Context.Provider value={value}>{children}<GestureIndicator /></Context.Provider>;
}

export function useGestures(): GestureValue {
  const value = useContext(Context);
  if (!value) throw new Error("useGestures outside GestureProvider");
  return value;
}

function GestureIndicator() {
  const { camera, enabled, sleeping, environmentError, openSettings, setEnabled, retry } = useGestures();
  const locked = useDeskLocked();
  const t = useT();
  if (!enabled || locked || (!environmentError && (sleeping || camera === "off"))) return null;
  const failed = environmentError || camera === "denied" || camera === "none" || camera === "error";
  const label = environmentError ? "gestures.environmentError" : camera === "running" ? "gestures.cameraOn" : camera === "denied" ? "gestures.denied" : camera === "none" ? "glos.camNone" : camera === "error" ? "glos.camError" : "glos.camStarting";
  return <aside className="gesture-indicator surface" style={{ zIndex: 92 }} aria-label={t("gestures.privacy")} data-camera={camera}>
    <span role="status" className="row"><i className={`dot ${failed ? "dot--rose" : camera === "running" ? "dot--emerald" : "dot--amber"}`} />{t(label)}</span>
    {failed && <>{!environmentError && <button type="button" className="sbtn" onClick={openSettings}>{t("gestures.settings")}</button>}<button type="button" className="sbtn" onClick={retry}>{t("gestures.retry")}</button></>}
    <button type="button" className="sbtn" onClick={() => setEnabled(false)}>{t("gestures.stop")}</button>
    <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} aria-label={t("common.close")} title={t("common.close")} onClick={() => setEnabled(false)}>✕</button>
  </aside>;
}
