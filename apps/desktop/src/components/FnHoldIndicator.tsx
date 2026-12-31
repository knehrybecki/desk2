import { useEffect, useState, type CSSProperties } from "react";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { useDeskLocked } from "@/components/lockContext";
import { useScreenLive } from "@/state/live";

/**
 * Non-focus-stealing in-window pill shown across every Desk screen while Fn
 * (or ⌥⇧D global dictation) is active, showing live voice level and transcript.
 */
export function FnHoldIndicator() {
  const { fnState } = useScreenLive();
  const locked = useDeskLocked();
  const tr = useTr();
  const [level, setLevel] = useState(0);
  const listening = !locked && fnState?.phase === "listening";

  useEffect(() => {
    if (!listening) {
      setLevel(0);
      return;
    }
    let alive = true;
    let off: (() => void) | undefined;
    void api
      .onVoiceLevel((ev) => {
        if (!alive) return;
        setLevel(ev.muted ? 0 : Math.max(0, Math.min(1, ev.level)));
      })
      .then((fn) => {
        if (alive) off = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      off?.();
    };
  }, [listening]);

  if (locked || !fnState) return null;

  const isQuestion = fnState.kind === "question";
  const isRecognizing = fnState.phase === "recognizing";
  const modeLabel = tr(isQuestion ? "Zapytaj Desk" : "Dyktowanie");
  const busyText = tr(isQuestion ? "Wysyłam pytanie" : "Rozpoznaję mowę");
  const headline = fnState.heard
    || (isRecognizing ? busyText : tr(isQuestion ? "Słucham i widzę ekran" : "Słucham"));
  const actionHint = isRecognizing
    ? (fnState.heard ? busyText : "")
    : fnState.toggle
      ? tr("Naciśnij {x}, żeby zakończyć").replace("{x}", fnState.toggleKey || "⌥⇧D")
      : tr(isQuestion ? "Puść Fn, żeby wysłać" : "Puść Fn, żeby wpisać");
  const subtitle = actionHint ? `${modeLabel} · ${actionHint}` : modeLabel;

  return (
    <div
      className="fn-hold-pill surface"
      role="status"
      aria-live="polite"
      aria-label={modeLabel}
      data-fn-hold=""
      data-phase={fnState.phase}
      style={{ "--fn-level": level.toFixed(3) } as CSSProperties}
    >
      <span className="fn-hold-wave" aria-hidden="true">
        <i /><i /><i /><i /><i />
      </span>
      <span className="fn-hold-body">
        <span className="fn-hold-text">{headline}</span>
        <span className="fn-hold-hint">{subtitle}</span>
      </span>
    </div>
  );
}
