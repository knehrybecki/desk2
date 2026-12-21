import { useEffect, useState, type MouseEvent } from "react";
import { useTr } from "@/dc/useTr";
import { computer, computerGesture, idleComputer, type ComputerPermissions } from "@/lib/computer";
import { useToast } from "./ui/toast";

/** Never trusts content supplied by an agent as markup or as an approval. */
export function ComputerControl({ locked }: { locked: boolean }) {
  const tr = useTr(), toast = useToast();
  const [status, setStatus] = useState(idleComputer);
  const [busy, setBusy] = useState(false);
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
  if (locked || !status.enabled) return null;
  const p = status.pending[0];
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
  return <section className="surface" role={p ? "alertdialog" : "status"} aria-label={tr("Sterowanie komputerem")} style={{ position: "fixed", zIndex: 90, right: 16, bottom: 16, width: "min(470px, calc(100vw - 32px))", padding: 16, border: "1px solid var(--amber)", borderRadius: 12, background: "var(--elevated)", boxShadow: "var(--shadow-2xl)" }}>
    <div className="between"><strong>{tr(status.paused ? "Sterowanie wstrzymane" : status.active ? "Desk steruje komputerem" : "Sterowanie włączone")}</strong><span className="kbd">Esc Esc</span></div>
    {status.guardError && <p className="caption" role="alert">{status.guardError}</p>}
    {p && <><p className="caption">{p.caller}</p><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "40vh", overflow: "auto" }}>{p.details}</pre>
      <p className="caption muted">{tr("Przeczytaj cel i treść. Zgoda dotyczy tylko tej czynności.")}</p>
      <div className="row wrap">
        <button className="btn-ghost" disabled={busy} onClick={event => answer(event, false)}>{tr("Odmów")}</button>
        <button className="btn-primary" disabled={busy} onClick={event => answer(event, true)}>{tr("Zezwól raz")}</button>
        {p.canRemember && <button className="btn-ghost" disabled={busy} onClick={event => answer(event, true, true)}>{tr("Zezwól na odczyt i przewijanie tej aplikacji")}</button>}
      </div></>}
    <div className="row" style={{ marginTop: 10 }}><button className="btn-ghost" disabled={status.paused && (busy || !!status.guardError)} onClick={stopOrResume}>{tr(status.paused ? "Wznów ręcznie" : "Zatrzymaj wszystko")}</button></div>
  </section>;
}

export function ComputerPermissionsPanel() {
  const tr = useTr(), toast = useToast();
  const [p, setP] = useState<ComputerPermissions | null>(null);
  const refresh = () => void computer.permissions().then(setP).catch(e => toast(String(e)));
  useEffect(() => { refresh(); window.addEventListener("focus", refresh); return () => window.removeEventListener("focus", refresh); }, []);
  return <div className="surface stack" style={{ padding: 16, marginTop: 16 }}>
    <strong>{tr("Uprawnienia sterowania komputerem")}</strong>
    <p>{tr("Kliknięcie, wpisanie tekstu, uruchomienie aplikacji i zrzut zawsze wymagają osobnej zgody. W trybie aplikacji można zapamiętać zgodę na odczyt i przewijanie do pauzy lub zamknięcia Desk.")}</p>
    <p className="caption">{tr("Esc Esc zatrzymuje wszystkie czynności. Nakładka wskazuje element przed zmianą. Zawartość pól haseł nie jest odczytywana.")}</p>
    {p && !p.supported ? <p>{tr("Sterowanie jest dostępne w aplikacji Desk na macOS.")}</p> : ([['accessibility', 'Dostępność'], ['screenRecording', 'Nagrywanie ekranu']] as const).map(([key, name]) => <div className="between" key={key}>
      <span>{tr(name)}: {tr(!p ? "Sprawdzanie…" : p[key] ? "Włączone" : "Wyłączone")}</span>
      <button className="btn-ghost" disabled={!p?.supported} onClick={() => void computer.settings(key).catch(e => toast(String(e)))}>{tr("Otwórz ustawienia macOS")}</button>
    </div>)}
    <button className="btn-ghost" disabled={!p?.supported} onClick={() => void computer.settings("inputMonitoring").catch(e => toast(String(e)))}>{tr("Monitorowanie wprowadzania (Esc Esc i lokalna zgoda)")}</button>
    <button className="btn-ghost" onClick={refresh}>{tr("Sprawdź ponownie")}</button>
  </div>;
}
