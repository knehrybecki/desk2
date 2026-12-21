import { useEffect, useRef, useState } from "react";
import type { VoiceModelInfo } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { usePrefs } from "@/state/prefs";

const text = {
  pl: {
    license: "Reverb-TTS: CC BY-NC 4.0, wyłącznie do użytku niekomercyjnego. Dekoder audio podlega także warunkom Higgs Audio 2. Pobranie nie zmienia tych licencji.",
    contents: "Pełny lokalny model i dekoder audio (około 1 GB). Pliki pobiera Desk; nie trzeba nic instalować ręcznie.",
    download: "Pobierz pełny model Reverb", resume: "Wznów pobieranie", pause: "Wstrzymaj pobieranie", ready: "Gotowy", checking: "Sprawdzanie plików…",
    downloading: "Pobieranie modelu Reverb-TTS…", stopped: "Pobieranie wstrzymane", missing: "Nie pobrano",
    paused: "Przerwane pobieranie zachowuje poprawną część pliku. Desk sprawdzi całą sumę SHA-256 przed użyciem.",
  },
  en: {
    license: "Reverb-TTS: CC BY-NC 4.0, for non-commercial use only. The audio decoder is also subject to Higgs Audio 2 terms. Downloading does not change these licenses.",
    contents: "Complete local model and audio decoder (about 1 GB). Desk downloads the files; no manual installation is needed.",
    download: "Download the complete Reverb model", resume: "Resume download", pause: "Pause download", ready: "Ready", checking: "Checking files…",
    downloading: "Downloading Reverb-TTS model…", stopped: "Download paused", missing: "Not downloaded",
    paused: "An interrupted download keeps valid partial bytes. Desk verifies the full SHA-256 before use.",
  },
};

/** Shared by Głos and the first-run wizard: no download runs before a click. */
export function ReverbDownloadPanel({ initial, onReady }: { initial?: VoiceModelInfo; onReady?(): void }) {
  const { lang } = usePrefs();
  const copy = text[lang];
  const [model, setModel] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ready = useRef(onReady); ready.current = onReady;
  useEffect(() => { if (initial) setModel(initial); }, [initial]);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const refresh = () => api.voiceModelStatus().then((status) => {
      if (active) setModel(status.models.find((m) => m.id === "reverb"));
    }).catch((e) => { if (active) setError(String(e)); });
    if (!initial) void refresh();
    const timer = initial ? undefined : setInterval(() => void refresh(), 2500);
    const events = api.onVoiceDownload((event) => {
      if (!active || event.modelId !== "reverb") return;
      setModel((previous) => previous ? { ...previous, progress: event.percent,
        state: event.error ? "error" : event.done ? "ready" : "downloading", error: event.error ?? null } : previous);
      if (event.done && !event.error) ready.current?.();
      if (event.done) void refresh();
    }).catch((e) => { if (active) setError(String(e)); return () => {}; });
    return () => { active = false; clearInterval(timer); void events.then((off) => off()).catch(() => {}); };
  }, [Boolean(initial)]);
  const action = async () => {
    setBusy(true); setError(undefined);
    try {
      if (model?.state === "downloading") await api.voiceModelCancel("reverb");
      else await api.voiceModelDownload("reverb");
      const status = await api.voiceModelStatus();
      setModel(status.models.find((m) => m.id === "reverb"));
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };

  const pct = Math.max(0, Math.min(100, Math.round(model?.progress ?? 0)));
  const isDownloading = model?.state === "downloading";
  const isReady = model?.state === "ready";
  const statusLabel = isReady
    ? copy.ready
    : isDownloading
      ? copy.downloading
      : pct > 0
        ? copy.stopped
        : copy.missing;

  return (
    <section className="reverb-panel stack" data-reverb-download="true">
      <div className="reverb-copy">
        <p className="muted">{copy.contents}</p>
        <p className="caption muted">{copy.license}</p>
      </div>

      {model ? (
        <div className="reverb-progress-card" role="status" aria-live="polite" data-downloading={isDownloading ? "true" : "false"} data-ready={isReady ? "true" : "false"}>
          <div className="between">
            <span className="row" style={{ gap: 8 }}>
              <span className={`dot ${isReady ? "dot--emerald" : isDownloading ? "dot--accent live-dot" : ""}`} aria-hidden="true" />
              <span className={isReady ? "ui-strong t-emerald" : "ui-strong"}>{statusLabel}</span>
            </span>
            {!isReady && <span className="mono reverb-pct">{pct}%</span>}
          </div>
          {!isReady && (
            <>
              <progress max={100} value={pct} aria-label="Reverb-TTS" className="reverb-sr-progress" />
              <div className="reverb-track" aria-hidden="true">
                <div className="reverb-fill" style={{ width: `${pct}%` }} />
              </div>
            </>
          )}
        </div>
      ) : (
        <span className="caption muted">{copy.checking}</span>
      )}

      {!isReady && (
        <div className="reverb-actions">
          <button
            type="button"
            className={isDownloading ? "btn-ghost btn-sm" : "btn-primary btn-sm"}
            disabled={busy || !model}
            onClick={() => void action()}
          >
            {isDownloading ? copy.pause : model && pct > 0 ? copy.resume : copy.download}
          </button>
          <small className="caption muted">{copy.paused}</small>
        </div>
      )}

      {(error || model?.error) && (
        <p className="caption t-rose" role="alert" style={{ margin: 0 }}>
          {error || model?.error}
        </p>
      )}
    </section>
  );
}
