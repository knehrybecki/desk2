import { useEffect, useRef, useState } from "react";
import type { AvatarState, VoiceModelInfo } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { api, isTauriRuntime } from "@/lib/api";
import { usePrefs } from "@/state/prefs";

const text = {
  pl: {
    contents: "Domyślny polski głos ZONOS3-Mini (Piotr, Marek, Anna, Kasia · ok. 1,1 GB). Działa lokalnie na macOS, Windows i Linux bez karty graficznej.",
    license: "Licencja Apache-2.0 / MIT — możesz używać tego głosu w pracy i dla klientów.",
    download: "Pobierz głos ZONOS3-Mini (1,1 GB)",
    resume: "Wznów pobieranie",
    pause: "Wstrzymaj pobieranie",
    ready: "Gotowy (ZONOS3-Mini · Piotr)",
    checking: "Sprawdzanie plików…",
    downloading: "Pobieranie głosu ZONOS3-Mini…",
    stopped: "Pobieranie wstrzymane",
    missing: "Nie pobrano (ok. 1,1 GB)",
    paused: "Przerwane pobieranie wznawia się od zapisanej części. Przed użyciem Desk sprawdzi sumę SHA-256.",
  },
  en: {
    contents: "Default Polish ZONOS3-Mini voice (Piotr, Marek, Anna, Kasia · about 1.1 GB). Runs locally on macOS, Windows, and Linux without a GPU.",
    license: "Apache-2.0 / MIT license — safe to use at work and for clients.",
    download: "Download ZONOS3-Mini voice (1.1 GB)",
    resume: "Resume download",
    pause: "Pause download",
    ready: "Ready (ZONOS3-Mini · Piotr)",
    checking: "Checking files…",
    downloading: "Downloading ZONOS3-Mini voice…",
    stopped: "Download paused",
    missing: "Not downloaded (about 1.1 GB)",
    paused: "An interrupted download resumes from valid partial bytes. Desk verifies full SHA-256 before use.",
  },
};

/** Shared by Głos, Settings, and onboarding: downloads only after an explicit click. */
export function Zonos3DownloadPanel({ initial, onReady }: { initial?: VoiceModelInfo; onReady?(): void }) {
  const { lang } = usePrefs();
  const copy = text[lang];
  const [model, setModel] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    if (initial) setModel(initial);
  }, [initial]);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const refresh = () =>
      api
        .voiceModelStatus()
        .then((status) => {
          if (active) setModel(status.models.find((m) => m.id === "zonos3"));
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    if (!initial) void refresh();
    const timer = initial ? undefined : setInterval(() => void refresh(), 2500);
    const events = api
      .onVoiceDownload((event) => {
        if (!active || event.modelId !== "zonos3") return;
        setModel((previous) =>
          previous
            ? {
                ...previous,
                progress: event.percent,
                state: event.error ? "error" : event.done ? "ready" : "downloading",
                error: event.error ?? null,
              }
            : previous,
        );
        if (event.done && !event.error) ready.current?.();
        if (event.done) void refresh();
      })
      .catch((e) => {
        if (active) setError(String(e));
        return () => {};
      });
    return () => {
      active = false;
      clearInterval(timer);
      void events.then((off) => off()).catch(() => {});
    };
  }, [Boolean(initial)]);

  const action = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (model?.state === "downloading") await api.voiceModelCancel("zonos3");
      else await api.voiceModelDownload("zonos3");
      const status = await api.voiceModelStatus();
      setModel(status.models.find((m) => m.id === "zonos3"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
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

  const avatarState: AvatarState = error || model?.error
    ? "error"
    : isReady
      ? "done"
      : isDownloading
        ? "background"
        : pct > 0
          ? "asleep"
          : "idle";

  return (
    <section className="reverb-panel stack" data-zonos3-download="true">
      <div className="reverb-copy">
        <p className="muted">{copy.contents}</p>
        <p className="caption muted">{copy.license}</p>
      </div>

      {model ? (
        <div
          className="reverb-progress-card"
          role="status"
          aria-live="polite"
          data-downloading={isDownloading ? "true" : "false"}
          data-ready={isReady ? "true" : "false"}
        >
          <div className="reverb-progress-row">
            <AgentAvatar id="bot-blob-teal" size="md" state={avatarState} />
            <div className="reverb-progress-body">
              <div className="between">
                <span className="row" style={{ gap: 8 }}>
                  <span
                    className={`dot ${isReady ? "dot--emerald" : isDownloading ? "dot--accent live-dot" : ""}`}
                    aria-hidden="true"
                  />
                  <span className={isReady ? "ui-strong t-emerald" : "ui-strong"}>{statusLabel}</span>
                </span>
                {!isReady && <span className="mono reverb-pct">{pct}%</span>}
              </div>
              {!isReady && (
                <>
                  <progress max={100} value={pct} aria-label="ZONOS3-Mini" className="reverb-sr-progress" />
                  <div className="reverb-track" aria-hidden="true">
                    <div className="reverb-fill" style={{ width: `${pct}%` }} />
                  </div>
                </>
              )}
            </div>
          </div>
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
