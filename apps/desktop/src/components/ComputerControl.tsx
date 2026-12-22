import { useEffect, useState, type MouseEvent } from "react";
import { X } from "lucide-react";
import { useTr } from "@/dc/useTr";
import { computer, computerGesture, idleComputer, type ComputerPermissions } from "@/lib/computer";
import type { PermissionStatus } from "@/lib/onboarding";
import { onboardingApi } from "@/lib/onboardingApi";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { useToast } from "./ui/toast";

const GUARD_DISMISS_KEY = "desk2.cc.dismissedGuard";

/** Never trusts content supplied by an agent as markup or as an approval. */
export function ComputerControl({ locked }: { locked: boolean }) {
  const tr = useTr(), toast = useToast();
  const { updateLayout } = useDesk();
  const [status, setStatus] = useState(idleComputer);
  const [busy, setBusy] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string | null>(() => {
    try { return localStorage.getItem(GUARD_DISMISS_KEY); } catch { return null; }
  });
  useEffect(() => {
    let alive = true, generation = 0;
    let off: (() => void) | undefined;
    const refresh = () => {
      const read = ++generation;
      void computer.status().then(s => {
        if (alive && read === generation) setStatus(s);
      }).catch(() => {});
    };
    void computer.subscribe(s => { generation++; if (alive) setStatus(s); }).then(f => {
      if (alive) { off = f; refresh(); } else f();
    }).catch(refresh);
    window.addEventListener("focus", refresh);
    return () => { alive = false; off?.(); window.removeEventListener("focus", refresh); };
  }, []);
  const p = status.pending[0];
  const stateKey = `${status.paused ? "p" : status.active ? "a" : "i"}:${status.guardError ?? ""}`;
  const isDevPassiveGuard = Boolean(import.meta.env.DEV && !p && !status.active && status.guardError);
  // Never hide an active approval request; silence passive dev guard nagging and remember dismissals.
  if (locked || !status.enabled || isDevPassiveGuard || (!p && dismissedKey === stateKey)) return null;
  const dismiss = () => {
    setDismissedKey(stateKey);
    try { localStorage.setItem(GUARD_DISMISS_KEY, stateKey); } catch { /* ignore */ }
  };
  const act = (f: () => Promise<void>) => { setBusy(true); void f().catch(e => toast(String(e))).finally(() => setBusy(false)); };
  const answer = (event: MouseEvent<HTMLButtonElement>, allow: boolean, remember = false) => {
    const gesture = computerGesture(event.nativeEvent);
    if (p && gesture) act(() => computer.answer(p.id, allow, remember, gesture));
  };
  const stopOrResume = (event: MouseEvent<HTMLButtonElement>) => {
    if (!status.paused) { void computer.pause().catch(e => toast(String(e))); return; }
    const gesture = computerGesture(event.nativeEvent);
    if (gesture) act(() => computer.resume(gesture));
  };
  const disableControl = () => {
    dismiss();
    void updateLayout({ computerUse: false }).catch(e => toast(String(e)));
  };
  return <section className="surface" role={p ? "alertdialog" : "status"} aria-label={tr("Sterowanie komputerem")} style={{ position: "fixed", zIndex: 90, right: 16, bottom: 16, width: "min(470px, calc(100vw - 32px))", padding: 16, border: "1px solid var(--amber)", borderRadius: 12, background: "var(--elevated)", boxShadow: "var(--shadow-2xl)" }}>
    <div className="between" style={{ gap: 8 }}>
      <strong>{tr(status.paused ? "Sterowanie wstrzymane" : status.active ? "Desk steruje komputerem" : "Sterowanie włączone")}</strong>
      <div className="row" style={{ gap: 6 }}>
        <span className="kbd">Esc Esc</span>
        {!p && (
          <button
            type="button"
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            title={tr("Zamknij")}
            aria-label={tr("Zamknij")}
            onClick={dismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
    {status.guardError && <p className="caption" role="alert" style={{ marginTop: 6 }}>{status.guardError}</p>}
    {p && <><p className="caption">{p.caller}</p><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "40vh", overflow: "auto" }}>{p.details}</pre>
      <p className="caption muted">{tr("Przeczytaj cel i treść. Zgoda dotyczy tylko tej czynności.")}</p>
      <div className="row wrap">
        <button className="btn-ghost" disabled={busy} onClick={event => answer(event, false)}>{tr("Odmów")}</button>
        <button className="btn-primary" disabled={busy} onClick={event => answer(event, true)}>{tr("Zezwól raz")}</button>
        {p.canRemember && <button className="btn-ghost" disabled={busy} onClick={event => answer(event, true, true)}>{tr("Zezwól na odczyt i przewijanie tej aplikacji")}</button>}
      </div></>}
    <div className="row wrap" style={{ marginTop: 10, gap: 8 }}>
      {status.guardError ? (
        <>
          <button type="button" className="btn-ghost btn-sm" onClick={() => void computer.settings("inputMonitoring").catch(e => toast(String(e)))}>
            {tr("Otwórz ustawienia macOS")}
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={disableControl}>
            {tr("Wyłącz sterowanie")}
          </button>
        </>
      ) : (
        <button className="btn-ghost" disabled={status.paused && busy} onClick={stopOrResume}>
          {tr(status.paused ? "Wznów ręcznie" : "Zatrzymaj wszystko")}
        </button>
      )}
    </div>
  </section>;
}

/** Optional, so it stands apart from what controlling the computer needs. */
export function FullDiskPanel() {
  const t = useT(), toast = useToast();
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const refresh = () => void onboardingApi.fullDisk().then(setStatus).catch(e => toast(String(e)));
  useEffect(() => { refresh(); window.addEventListener("focus", refresh); return () => window.removeEventListener("focus", refresh); }, []);
  if (!status || status === "unsupported") return null;
  const on = status === "granted";
  return <div className="surface card stack" style={{ gap: 12 }}>
    <h2 className="section">{t("onboard.fullDisk")}</h2>
    <p className="muted">{t("onboard.fullDiskHint")}</p>
    <div className="between wrap" style={{ gap: 8 }}>
      <span className="row" style={{ gap: 8 }}>
        <span className={`dot ${on ? "dot--emerald" : ""}`} aria-hidden="true" />
        <span className={on ? "t-emerald" : "muted"}>{t(`onboard.${status}`)}</span>
      </span>
      <button className="btn-ghost btn-sm" onClick={() => void onboardingApi.openPermission("fullDisk").catch(e => toast(String(e)))}>{t("onboard.openPermission")}</button>
    </div>
  </div>;
}

export function ComputerPermissionsPanel() {
  const tr = useTr(), toast = useToast();
  const [p, setP] = useState<ComputerPermissions | null>(null);
  const refresh = () => void computer.permissions().then(setP).catch(e => toast(String(e)));
  useEffect(() => { refresh(); window.addEventListener("focus", refresh); return () => window.removeEventListener("focus", refresh); }, []);
  return <div className="surface card stack" style={{ gap: 12 }}>
    <h2 className="section">{tr("Uprawnienia sterowania komputerem")}</h2>
    <p className="muted">{tr("Kliknięcie, wpisanie tekstu, uruchomienie aplikacji i zrzut zawsze wymagają osobnej zgody. W trybie aplikacji można zapamiętać zgodę na odczyt i przewijanie do pauzy lub zamknięcia Desk.")}</p>
    <p className="caption muted">{tr("Esc Esc zatrzymuje wszystkie czynności. Nakładka wskazuje element przed zmianą. Zawartość pól haseł nie jest odczytywana.")}</p>
    {p && !p.supported ? <p className="muted">{tr("Sterowanie jest dostępne w aplikacji Desk na macOS.")}</p> : ([['accessibility', 'Dostępność'], ['screenRecording', 'Nagrywanie ekranu']] as const).map(([key, name]) => <div className="between wrap" key={key} style={{ gap: 8 }}>
      <span className="row" style={{ gap: 8 }}>
        <span className={`dot ${p?.[key] ? "dot--emerald" : ""}`} aria-hidden="true" />
        <span>{tr(name)}: <span className={p?.[key] ? "t-emerald" : "muted"}>{tr(!p ? "Sprawdzanie…" : p[key] ? "Włączone" : "Wyłączone")}</span></span>
      </span>
      <button className="btn-ghost btn-sm" disabled={!p?.supported} onClick={() => void computer.settings(key).catch(e => toast(String(e)))}>{tr("Otwórz ustawienia macOS")}</button>
    </div>)}
    <div className="row wrap" style={{ gap: 8 }}>
      <button className="btn-ghost btn-sm" disabled={!p?.supported} onClick={() => void computer.settings("inputMonitoring").catch(e => toast(String(e)))}>{tr("Monitorowanie wprowadzania (Esc Esc i lokalna zgoda)")}</button>
      <button className="btn-ghost btn-sm" onClick={refresh}>{tr("Sprawdź ponownie")}</button>
    </div>
  </div>;
}
