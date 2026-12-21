import { useEffect, useRef, useState } from "react";
import type { VoiceModelInfo } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { usePrefs } from "@/state/prefs";

const text = {
  pl: {
    license: "Reverb-TTS: CC BY-NC 4.0, wyłącznie do użytku niekomercyjnego. Dekoder audio podlega także warunkom Higgs Audio 2. Pobranie nie zmienia tych licencji.",
    contents: "Pełny lokalny model i dekoder audio (około 1 GB). Pliki pobiera Desk; nie trzeba nic instalować ręcznie.",
    download: "Pobierz pełny model Reverb", resume: "Wznów pobieranie", pause: "Wstrzymaj pobieranie", ready: "Gotowy", checking: "Sprawdzanie plików…",
    paused: "Przerwane pobieranie zachowuje poprawną część pliku. Desk sprawdzi całą sumę SHA-256 przed użyciem.",
  },
  en: {
    license: "Reverb-TTS: CC BY-NC 4.0, for non-commercial use only. The audio decoder is also subject to Higgs Audio 2 terms. Downloading does not change these licenses.",
    contents: "Complete local model and audio decoder (about 1 GB). Desk downloads the files; no manual installation is needed.",
    download: "Download the complete Reverb model", resume: "Resume download", pause: "Pause download", ready: "Ready", checking: "Checking files…",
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
  return <section className="stack" data-reverb-download="true">
    <p className="muted">{copy.contents}</p>
    <p className="muted">{copy.license}</p>
    {model ? <div role="status" aria-live="polite">
      {model.state === "ready" ? copy.ready : <><progress max={100} value={model.progress} aria-label="Reverb-TTS" /> {model.progress}%</>}
    </div> : <span className="muted">{copy.checking}</span>}
    {model?.state !== "ready" && <>
      <button className="btn-ghost" disabled={busy || !model} onClick={() => void action()}>
        {model?.state === "downloading" ? copy.pause : model && model.progress > 0 ? copy.resume : copy.download}
      </button>
      <small className="muted">{copy.paused}</small>
    </>}
    {(error || model?.error) && <p role="alert">{error || model?.error}</p>}
  </section>;
}
