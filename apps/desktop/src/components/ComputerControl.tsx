import { useEffect, useState, type MouseEvent } from "react";
import { X } from "lucide-react";
import { useTr } from "@/dc/useTr";
import { isMac } from "@/lib/platform";
import { computer, computerGesture, idleComputer, type ComputerUndoStep } from "@/lib/computer";
import { useDesk } from "@/state/deskContext";
import { useToast } from "./ui/toast";
import { ComputerUndoPanel } from "./ComputerUndoPanel";

const GUARD_DISMISS_KEY = "desk2.cc.dismissedGuard";

/** Never trusts content supplied by an agent as markup or as an approval. */
export function ComputerControl({ locked }: { locked: boolean }) {
  const tr = useTr(), toast = useToast();
  const { updateLayout } = useDesk();
  const [status, setStatus] = useState(idleComputer);
  const [undoSteps, setUndoSteps] = useState<ComputerUndoStep[]>([]);
  const [busy, setBusy] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string | null>(() => {
    try { return localStorage.getItem(GUARD_DISMISS_KEY); } catch { return null; }
  });
  useEffect(() => {
    let alive = true, generation = 0;
    let off: (() => void) | undefined;
    let offUndo: (() => void) | undefined;
    const refresh = () => {
      const read = ++generation;
      void computer.status().then(s => {
        if (alive && read === generation) setStatus(s);
      }).catch(() => {});
      void computer.undoList().then(steps => {
        if (alive) setUndoSteps(steps);
      }).catch(() => {});
    };
    void computer.subscribe(s => { generation++; if (alive) setStatus(s); }).then(f => {
      if (alive) { off = f; refresh(); } else f();
    }).catch(refresh);
    void computer.subscribeUndo(steps => { if (alive) setUndoSteps(steps); }).then(f => {
      if (alive) offUndo = f; else f();
    }).catch(() => {});
    window.addEventListener("focus", refresh);
    return () => { alive = false; off?.(); offUndo?.(); window.removeEventListener("focus", refresh); };
  }, []);
  const p = status.pending[0];
  const hasUndo = undoSteps.length > 0;
  const stateKey = `${status.paused ? "p" : status.active ? "a" : "i"}:${status.guardError ?? ""}`;
  const isDevPassiveGuard = Boolean(import.meta.env.DEV && !p && !status.active && !hasUndo && status.guardError);
  // Never hide an active approval request or recorded undo steps; silence passive dev guard nagging and remember dismissals.
  if (locked || (!status.enabled && !hasUndo) || isDevPassiveGuard || (!p && !hasUndo && dismissedKey === stateKey)) return null;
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
          {isMac() && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => void computer.settings("inputMonitoring").catch(e => toast(String(e)))}>
              {tr("Otwórz ustawienia macOS")}
            </button>
          )}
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
    <ComputerUndoPanel steps={undoSteps} onStepsChange={setUndoSteps} />
  </section>;
}
