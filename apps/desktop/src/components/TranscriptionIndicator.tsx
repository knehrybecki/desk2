import { useEffect, useState } from "react";
import type { TranscriptionLiveStatus } from "@desk2/protocol";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { formatTimestamp } from "@/lib/transcriptionModel";
import { useToast } from "./ui/toast";

interface TranscriptionIndicatorProps {
  locked: boolean;
  onOpen: () => void;
}

/**
 * Persistent recording pill shown across all Desk screens while live
 * transcription is active (recording, paused, or finalizing summary).
 */
export function TranscriptionIndicator({ locked, onOpen }: TranscriptionIndicatorProps) {
  const toast = useToast();
  const tr = useTr();
  const [status, setStatus] = useState<TranscriptionLiveStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    let off: (() => void) | undefined;
    void api
      .transcriptionStatus()
      .then((s) => {
        if (alive) setStatus(s);
      })
      .catch(() => {});
    void api
      .onTranscriptionUpdate((s) => {
        if (alive) setStatus(s);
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
  }, []);

  if (locked || !status || status.phase === "idle") return null;

  const isPaused = status.phase === "paused";
  const isSummarizing = status.phase === "summarizing";
  const sourceLabel = status.source === "micAndSystem" ? tr("Mikrofon + system") : tr("Mikrofon");

  const togglePause = () => {
    setBusy(true);
    const req = isPaused ? api.transcriptionResume() : api.transcriptionPause();
    void req
      .then((s) => setStatus(s))
      .catch((e) => toast(`Nie udało się: ${String(e)}`))
      .finally(() => setBusy(false));
  };

  const stopNow = () => {
    setBusy(true);
    void api
      .transcriptionStop()
      .then((rec) => {
        toast(`Zapisano transkrypcję: ${rec.title}`);
        onOpen();
      })
      .catch((e) => toast(`Nie udało się: ${String(e)}`))
      .finally(() => setBusy(false));
  };

  return (
    <div
      className={`tr-pill glass${isPaused ? " is-paused" : ""}`}
      role="status"
      aria-live="polite"
      aria-label="Stan transkrypcji na żywo"
    >
      <button type="button" className="tr-pill-open" onClick={onOpen} title="Otwórz ekran transkrypcji">
        <span className={`tr-rec-dot${isPaused ? " is-paused" : ""}`} aria-hidden="true" />
        <span className="mono tr-pill-time">{formatTimestamp(status.elapsedMs)}</span>
        <span className="tr-pill-label">
          {isSummarizing ? "Podsumowuję…" : isPaused ? "Pauza" : "REC"}
        </span>
        <span className="subtle caption">{sourceLabel}</span>
      </button>
      {!isSummarizing && (
        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={busy}
            onClick={togglePause}
          >
            {isPaused ? "Wznów" : "Pauza"}
          </button>
          <button
            type="button"
            className="tr-pill-stop"
            disabled={busy}
            onClick={stopNow}
          >
            Stop
          </button>
        </div>
      )}
    </div>
  );
}
