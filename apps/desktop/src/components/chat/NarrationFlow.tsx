import { useState } from "react";
import {
  AppWindow,
  Info,
  Mic,
  Monitor,
  RotateCcw,
  Settings,
  ShieldCheck,
  Square,
  TriangleAlert,
  Video,
  X,
} from "lucide-react";
import { Button, Dialog, DialogFoot, DialogHead, Textarea } from "@desk2/ui";
import {
  formatNarrationClock,
  type NarrationDraft,
  type NarrationFrame,
  type NarrationLiveStatus,
  type NarrationSources,
} from "@/lib/narration";
import "./narration.css";

const idTr = (text: string, vars?: Record<string, string | number>) =>
  vars ? text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`)) : text;

export interface NarrationPickDialogProps {
  open: boolean;
  loading: boolean;
  starting: boolean;
  error: string;
  data: NarrationSources | null;
  tr?: (text: string, vars?: Record<string, string | number>) => string;
  onClose: () => void;
  onRefresh: () => void;
  onOpenScreenSettings: () => void;
  onOpenMicSettings: () => void;
  onStart: (opts: { sourceId: string; sourceLabel: string; micId: string; maxFrames: number }) => void;
}

export function NarrationPickDialog({
  open,
  loading,
  starting,
  error,
  data,
  tr = idTr,
  onClose,
  onRefresh,
  onOpenScreenSettings,
  onOpenMicSettings,
  onStart,
}: NarrationPickDialogProps) {
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [selectedMicId, setSelectedMicId] = useState("");
  const [maxFrames, setMaxFrames] = useState(8);

  if (!open) return null;

  const sources = data?.sources ?? [];
  const activeSource = sources.find((s) => s.id === selectedSourceId) ?? sources[0];
  const mics = data?.microphones ?? [];
  const activeMic = mics.find((m) => m.id === selectedMicId) ?? mics.find((m) => m.isDefault) ?? mics[0];

  const missingScreen = !!data && !data.canCaptureScreen && !data.waylandMode;
  const missingMic = !!data && (data.micDenied || !data.sttReady);
  const canStart = !!data && !loading && !starting && !missingScreen && !missingMic && !!activeSource;

  return (
    <Dialog onClose={onClose}>
      <DialogHead
        title={tr("Nagraj ekran i opowiedz")}
        icon={<Video size={18} strokeWidth={1.8} aria-hidden="true" />}
        onClose={onClose}
      />
      <div className="nar-body">
        <p className="nar-sub">
          {tr("Agent dostanie Twój głos jako tekst (TinyASR), listę kliknięć i zdjęcia ważnych chwil — bez wideo.")}
        </p>

        {error ? (
          <div className="nar-banner is-rose" role="alert">
            <TriangleAlert size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
            <div className="nar-banner-text">{error}</div>
          </div>
        ) : null}

        {loading && !data ? (
          <div className="nar-loading" role="status">
            {tr("Sprawdzam okna, mikrofony i uprawnienia…")}
          </div>
        ) : null}

        {data?.waylandMode ? (
          <div className="nar-banner is-amber" role="status">
            <Info size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
            <div className="nar-banner-text">
              <strong>{tr("Wykryto sesję Linux Wayland:")}</strong>{" "}
              {tr("Wayland nie udostępnia kliknięć w innych oknach. Nagranie zapisze Twój głos (TinyASR) i zdjęcia zmian ekranu — bez listy kliknięć.")}
            </div>
          </div>
        ) : null}

        {missingScreen ? (
          <div className="nar-banner is-rose" role="alert">
            <TriangleAlert size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
            <div className="nar-banner-text">
              <strong>{tr("Brak zgody na Nagrywanie ekranu.")}</strong>{" "}
              {tr("Włącz Nagrywanie ekranu dla Desk w ustawieniach prywatności systemu, aby zapisywać zdjęcia ważnych chwil.")}
              <div className="nar-banner-actions">
                <Button variant="ghost" onClick={onOpenScreenSettings}>
                  <Settings size={14} aria-hidden="true" />
                  {tr("Otwórz Ustawienia systemowe")}
                </Button>
                <Button variant="quiet" onClick={onRefresh}>
                  <RotateCcw size={14} aria-hidden="true" />
                  {tr("Sprawdź ponownie")}
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {missingMic ? (
          <div className="nar-banner is-rose" role="alert">
            <TriangleAlert size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
            <div className="nar-banner-text">
              <strong>{data?.micDenied ? tr("Brak dostępu do mikrofonu.") : tr("Lokalny model mowy TinyASR nie jest gotowy.")}</strong>{" "}
              {data?.sttError ?? tr("Włącz mikrofon w ustawieniach prywatności systemu.")}
              {data?.micDenied ? (
                <div className="nar-banner-actions">
                  <Button variant="ghost" onClick={onOpenMicSettings}>
                    <Settings size={14} aria-hidden="true" />
                    {tr("Ustawienia mikrofonu")}
                  </Button>
                  <Button variant="quiet" onClick={onRefresh}>
                    <RotateCcw size={14} aria-hidden="true" />
                    {tr("Sprawdź ponownie")}
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {data && !data.waylandMode && !data.canCaptureClicks && !missingScreen ? (
          <div className="nar-banner is-amber" role="status">
            <Info size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
            <div className="nar-banner-text">
              <strong>{tr("Tryb bez listy kliknięć:")}</strong>{" "}
              {tr("Brak uprawnień Dostępności lub Monitorowania wprowadzania. Nagranie zapisze głos i zdjęcia zmian ekranu.")}
            </div>
          </div>
        ) : null}

        {data ? (
          <>
            <div className="nar-section">
              <div className="nar-label-row">
                <span className="nar-label">{tr("Wybierz okno albo ekran")}</span>
                <span className="nar-pill is-emerald">{tr("Zalecane: jedno okno")}</span>
              </div>
              <div className="nar-sources" role="radiogroup" aria-label={tr("Źródło obrazu")}>
                {sources.map((src) => {
                  const chosen = activeSource?.id === src.id;
                  return (
                    <button
                      key={src.id}
                      type="button"
                      className="nar-source-card"
                      role="radio"
                      aria-checked={chosen}
                      onClick={() => setSelectedSourceId(src.id)}
                    >
                      <span className="nar-source-icon" aria-hidden="true">
                        {src.kind === "window" ? <AppWindow size={16} strokeWidth={1.75} /> : <Monitor size={16} strokeWidth={1.75} />}
                      </span>
                      <span className="nar-source-meta">
                        <span className="nar-source-name">{src.name}</span>
                        <span className="nar-source-detail">{src.detail || (src.kind === "window" ? tr("Okno") : tr("Ekran"))}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="nar-row-fields">
              <label className="nar-field-col">
                <span className="nar-label">{tr("Mikrofon (lokalny TinyASR)")}</span>
                <select
                  className="nar-select"
                  value={activeMic?.id ?? ""}
                  onChange={(e) => setSelectedMicId(e.target.value)}
                >
                  {mics.length === 0 ? (
                    <option value="">{tr("Domyślny mikrofon systemu")}</option>
                  ) : (
                    mics.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label className="nar-field-col is-limit">
                <span className="nar-label">{tr("Limit zdjęć")}</span>
                <select
                  className="nar-select tabular"
                  value={maxFrames}
                  onChange={(e) => setMaxFrames(Number(e.target.value))}
                >
                  <option value={6}>{tr("Maks. 6 zdjęć")}</option>
                  <option value={8}>{tr("Maks. 8 zdjęć (domyślnie)")}</option>
                  <option value={10}>{tr("Maks. 10 zdjęć")}</option>
                </select>
              </label>
            </div>

            <div className="nar-banner is-accent">
              <ShieldCheck size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
              <div className="nar-banner-text">
                {tr("7 strażników prywatności pomija hasła, karty, IBAN, PESEL i menedżery haseł. Przed wysłaniem zobaczysz podgląd i usuniesz zbędne zdjęcia.")}
              </div>
            </div>
          </>
        ) : null}
      </div>
      <DialogFoot>
        <Button variant="quiet" onClick={onClose} disabled={starting}>
          {tr("Anuluj")}
        </Button>
        <Button
          variant="primary"
          disabled={!canStart}
          data-busy={starting ? "true" : undefined}
          onClick={() => {
            if (!activeSource) return;
            onStart({
              sourceId: activeSource.id,
              sourceLabel: activeSource.name,
              micId: activeMic?.id ?? "",
              maxFrames,
            });
          }}
        >
          <Video size={14} strokeWidth={1.9} aria-hidden="true" />
          {data?.waylandMode
            ? tr("Nagraj (głos + zdjęcia)")
            : tr("Rozpocznij nagrywanie")}
        </Button>
      </DialogFoot>
    </Dialog>
  );
}

export interface NarrationLiveBarProps {
  status: NarrationLiveStatus;
  liveText: string;
  level: number;
  stopping: boolean;
  tr?: (text: string, vars?: Record<string, string | number>) => string;
  onStop: () => void;
  onCancel: () => void;
}

export function NarrationLiveBar({
  status,
  liveText,
  level,
  stopping,
  tr = idTr,
  onStop,
  onCancel,
}: NarrationLiveBarProps) {
  const clampedLevel = Math.max(0.08, Math.min(1, level));
  return (
    <div className="nar-live-bar" role="status" aria-live="polite">
      <div className="nar-live-row">
        <span className="nar-rec-dot" aria-hidden="true" />
        <span className="nar-rec-time mono tabular">{formatNarrationClock(status.elapsedMs)}</span>
        <span className="nar-rec-source">{status.sourceLabel}</span>
        <span className="nar-level-meter" aria-hidden="true">
          <span className="nar-level-fill" style={{ transform: `scaleX(${clampedLevel.toFixed(2)})` }} />
        </span>
        <div className="nar-live-pills tabular">
          <span className="nar-pill">
            {tr("Klatki: {n} / {max}", { n: status.frameCount, max: status.maxFrames })}
          </span>
          {status.clicksEnabled ? (
            <span className="nar-pill">
              {tr("Kliknięcia: {n}", { n: status.clickCount })}
            </span>
          ) : (
            <span className="nar-pill is-amber">
              {status.waylandMode ? tr("Wayland · bez kliknięć") : tr("Bez kliknięć")}
            </span>
          )}
        </div>
      </div>

      <div className="nar-live-caption-row">
        <Mic size={14} strokeWidth={1.8} className="nar-mic-ico" aria-hidden="true" />
        <span className="nar-live-text">
          {liveText.trim() || status.notice || tr("Mów i klikaj na ekranie — TinyASR zapisuje słowa lokalnie…")}
        </span>
        <div className="nar-live-actions">
          <Button variant="quiet" onClick={onCancel} disabled={stopping}>
            {tr("Anuluj")}
          </Button>
          <Button variant="primary" onClick={onStop} disabled={stopping} data-busy={stopping ? "true" : undefined}>
            <Square size={12} fill="currentColor" aria-hidden="true" />
            {tr("Stop i podgląd")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export interface NarrationPreviewDialogProps {
  open: boolean;
  draft: NarrationDraft | null;
  transcript: string;
  frames: NarrationFrame[];
  supportsImages: boolean;
  tr?: (text: string, vars?: Record<string, string | number>) => string;
  onTranscriptChange: (next: string) => void;
  onRemoveFrame: (frameId: string) => void;
  onDiscard: () => void;
  onSend: () => void;
}

export function NarrationPreviewDialog({
  open,
  draft,
  transcript,
  frames,
  supportsImages,
  tr = idTr,
  onTranscriptChange,
  onRemoveFrame,
  onDiscard,
  onSend,
}: NarrationPreviewDialogProps) {
  if (!open || !draft) return null;

  const canSend = transcript.trim().length > 0 || frames.length > 0 || draft.steps.length > 0;
  const imageWord = tr("Obraz");

  return (
    <Dialog onClose={onDiscard}>
      <DialogHead
        title={tr("Podgląd przed wysłaniem do agenta")}
        icon={<Video size={18} strokeWidth={1.8} aria-hidden="true" />}
        onClose={onDiscard}
      />
      <div className="nar-body">
        <div className="nar-meta-line tabular">
          <span>{tr("Czas: {clock}", { clock: formatNarrationClock(draft.durationMs) })}</span>
          <span>·</span>
          <span>{draft.sourceLabel}</span>
          <span>·</span>
          <span>{tr("Zdjęcia: {n} / {max}", { n: frames.length, max: draft.maxFrames })}</span>
          {draft.clicksEnabled ? (
            <>
              <span>·</span>
              <span>{tr("Kliknięcia: {n}", { n: draft.steps.length })}</span>
            </>
          ) : null}
        </div>

        {draft.overflowed && draft.droppedCount > 0 ? (
          <div className="nar-banner is-amber" role="status">
            <Info size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
            <div className="nar-banner-text">
              <strong>{tr("Osiągnięto limit {max} zdjęć:", { max: draft.maxFrames })}</strong>{" "}
              {tr("uchwycono {total} chwil — zachowano {kept} najważniejszych, a {dropped} podobnych pominięto.", {
                total: draft.totalCaptured,
                kept: draft.frames.length,
                dropped: draft.droppedCount,
              })}
            </div>
          </div>
        ) : null}

        {!supportsImages ? (
          <div className="nar-banner is-amber" role="status">
            <Info size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
            <div className="nar-banner-text">
              {tr("Ten tryb rozmowy nie przyjmuje obrazów bezpośrednio — agent dostanie transkrypt, kroki i lokalne ścieżki zdjęć.")}
            </div>
          </div>
        ) : null}

        <div className="nar-banner is-amber">
          <TriangleAlert size={16} strokeWidth={1.8} className="nar-ico" aria-hidden="true" />
          <div className="nar-banner-text">
            <strong>{tr("Sprawdź zrzuty przed wysłaniem:")}</strong>{" "}
            {tr("zrzut ekranu może zawierać widoczne w tle dane klientów (np. adresy, maile, faktury). Usuń pojedyncze klatki przyciskiem ×.")}
          </div>
        </div>

        <label className="nar-section">
          <span className="nar-label-row">
            <span className="nar-label">{tr("Twoje słowa (TinyASR · możesz poprawić przed wysłaniem)")}</span>
            <span className="nar-pill is-emerald">{tr("Lokalnie")}</span>
          </span>
          <Textarea
            rows={3}
            value={transcript}
            placeholder={tr("Dopisz krótki opis problemu lub popraw rozpoznany tekst…")}
            onChange={(e) => onTranscriptChange(e.target.value)}
          />
        </label>

        <div className="nar-section">
          <div className="nar-label-row">
            <span className="nar-label tabular">
              {tr("Wybrane chwile i kliknięcia ({n} z maks. {max})", { n: frames.length, max: draft.maxFrames })}
            </span>
          </div>

          {frames.length === 0 ? (
            <div className="nar-empty-frames">
              {tr("Brak zdjęć do wysłania. Możesz wysłać sam transkrypt i listę kliknięć albo wyrzucić nagranie.")}
            </div>
          ) : (
            <div className="nar-frames-grid">
              {frames.map((frame, i) => (
                <article key={frame.id} className="nar-frame-card">
                  <div className="nar-frame-thumb">
                    <img src={frame.previewDataUrl} alt={`${imageWord} #${i + 1}: ${frame.actionLabel}`} />
                    <span className="nar-frame-badge tabular">
                      [{imageWord} #{i + 1}]
                    </span>
                    <button
                      type="button"
                      className="nar-frame-remove"
                      aria-label={tr("Usuń zdjęcie #{n}", { n: i + 1 })}
                      title={tr("Usuń to zdjęcie")}
                      onClick={() => onRemoveFrame(frame.id)}
                    >
                      <X size={12} strokeWidth={2.4} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="nar-frame-meta">
                    <div className="nar-frame-top">
                      <span className="nar-frame-act" title={frame.actionLabel}>
                        {frame.actionLabel}
                      </span>
                      <span className="nar-frame-ts mono tabular">{formatNarrationClock(frame.timestampMs)}</span>
                    </div>
                    {frame.app ? <span className="nar-frame-app">{frame.app}</span> : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
      <DialogFoot>
        <span className="nar-foot-note">{tr("Zapis lokalny · auto-usuwanie po 7 dniach")}</span>
        <div className="nar-foot-actions">
          <Button variant="ghost" className="nar-discard-btn" onClick={onDiscard}>
            {tr("Wyrzuć")}
          </Button>
          <Button variant="primary" disabled={!canSend} onClick={onSend}>
            {frames.length > 0
              ? tr("Wyślij do agenta ({n})", { n: frames.length })
              : tr("Wyślij sam tekst")}
          </Button>
        </div>
      </DialogFoot>
    </Dialog>
  );
}
