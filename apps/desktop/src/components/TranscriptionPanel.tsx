import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  TranscriptionAnswer,
  TranscriptionAudioSource,
  TranscriptionLiveStatus,
  TranscriptionRecord,
  TranscriptionSettings,
  TranscriptionSummaryAgent,
  TranscriptionTask,
  TranscriptionTaskStatus,
} from "@desk2/protocol";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { plural } from "@/lib/answerParts";
import { showLoose } from "@/lib/keptChats";
import { SCREEN_ROUTE } from "@/lib/nav";
import {
  buildTaskSessionPrompt,
  canRunSummary,
  formatDateShort,
  formatTimestamp,
  isCloudAgent,
  RETENTION_OPTIONS,
  speakerColor,
  speakerDisplayName,
  SUMMARY_AGENTS,
  taskStatusLabel,
} from "@/lib/transcriptionModel";
import { useChatsCore } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { useToast } from "./ui/toast";

const DEFAULT_SETTINGS: TranscriptionSettings = {
  privacyAccepted: false,
  retentionDays: null,
  saveAudio: false,
  diarize: true,
  defaultSource: "mic",
  defaultProjectPath: null,
};

/**
 * Full live transcription workspace inside Głos:
 * - Privacy reminder modal on every start (participants must be informed)
 * - Source selector (mic vs mic + system audio)
 * - Chunked local TinyASR STT with live timestamps, pause/resume & speaker renaming
 * - Local-first summary with explicit consent gate for cloud agents
 * - "Co z tym robimy?" action screen (session / workflow / plan task / note / skip / phone / delete)
 * - Searchable archive with re-summarize & transcript Q&A
 */
export function TranscriptionPanel() {
  const tr = useTr();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const desk = useDesk();
  const { store: chatStore } = useChatsCore();

  const [live, setLive] = useState<TranscriptionLiveStatus | null>(null);
  const [titleInput, setTitleInput] = useState("");
  const [source, setSource] = useState<TranscriptionAudioSource>("mic");
  const [diarize, setDiarize] = useState(true);
  const [saveAudio, setSaveAudio] = useState(false);
  const [projectPath, setProjectPath] = useState("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<TranscriptionRecord | null>(null);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [privacyChecked, setPrivacyChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [summaryAgent, setSummaryAgent] = useState<TranscriptionSummaryAgent>("local");
  const [allowCloud, setAllowCloud] = useState(false);
  const [askInput, setAskInput] = useState("");
  const [askResult, setAskResult] = useState<TranscriptionAnswer | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const settingsSyncedRef = useRef(false);
  const autoSelectedRef = useRef<string | null>(null);
  const loadSequence = useRef(0);

  const { data: settings = DEFAULT_SETTINGS } = useQuery<TranscriptionSettings>({
    queryKey: ["transcription-settings"],
    queryFn: () => api.transcriptionSettings(),
  });

  const { data: list = [], refetch: refetchList } = useQuery({
    queryKey: ["transcription-list", search],
    queryFn: () => api.transcriptionList(search),
  });

  useEffect(() => {
    if (settingsSyncedRef.current) return;
    if (settings === DEFAULT_SETTINGS) return;
    settingsSyncedRef.current = true;
    setSource(settings.defaultSource);
    setDiarize(settings.diarize);
    setSaveAudio(settings.saveAudio);
    setProjectPath(settings.defaultProjectPath ?? "");
  }, [settings]);

  const loadRecord = useCallback(
    async (id: string) => {
      const sequence = ++loadSequence.current;
      try {
        const rec = await api.transcriptionGet(id);
        if (sequence !== loadSequence.current) return;
        setSelectedId(id);
        setSelected(rec);
        setAskResult(null);
        setConfirmDeleteId(null);
      } catch (e) {
        toast(`Nie udało się wczytać transkrypcji: ${String(e)}`);
      }
    },
    [toast],
  );

  useEffect(() => {
    let alive = true;
    let updated = false;
    let off: (() => void) | undefined;
    void api
      .transcriptionStatus()
      .then((s) => {
        if (!alive || updated) return;
        setLive(s);
        if (s.lastRecordId && !autoSelectedRef.current) {
          autoSelectedRef.current = s.lastRecordId;
          void loadRecord(s.lastRecordId);
        }
      })
      .catch(() => {});
    void api
      .onTranscriptionUpdate((s) => {
        if (!alive) return;
        updated = true;
        setLive(s);
        if (s.phase === "idle" && s.lastRecordId && s.lastRecordId !== autoSelectedRef.current) {
          autoSelectedRef.current = s.lastRecordId;
          void refetchList();
          void loadRecord(s.lastRecordId);
        }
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
  }, [loadRecord, refetchList, tr]);

  const isRecording = live?.phase === "recording";
  const isPaused = live?.phase === "paused";
  const isSummarizing = live?.phase === "summarizing";
  const isActive = Boolean(live && live.phase !== "idle");
  const missingSystemAudio = live?.systemAudio.supported === false;
  const sourceUnavailable = source === "micAndSystem" && missingSystemAudio;
  const sourceLabel = (value: TranscriptionAudioSource) =>
    value === "micAndSystem" ? tr("Mikrofon + dźwięk systemu") : tr("Mikrofon");

  const checkOutput = async () => {
    setBusy(true);
    try {
      const { systemAudio } = await api.transcriptionStatus();
      setLive((current) => current?.phase === "idle" ? { ...current, systemAudio } : current);
    } catch (e) {
      toast(String(e));
    } finally {
      setBusy(false);
    }
  };

  const persistSettings = async (patch: Partial<TranscriptionSettings>) => {
    const next: TranscriptionSettings = { ...settings, ...patch };
    try {
      const saved = await api.transcriptionSetSettings(next);
      qc.setQueryData(["transcription-settings"], saved);
      void refetchList();
    } catch (e) {
      toast(`Nie udało się zapisać ustawień: ${String(e)}`);
    }
  };

  const actuallyStart = async () => {
    setBusy(true);
    try {
      const started = await api.transcriptionStart({
        title: titleInput.trim() || undefined,
        source,
        diarize,
        saveAudio,
        projectPath: projectPath || null,
      });
      setLive(started);
      setTitleInput("");
      if (started.audioWarning) {
        toast(started.audioWarning);
      } else {
        toast("Transkrypcja uruchomiona (lokalnie, offline).");
      }
    } catch (e) {
      toast(`${tr("Nie udało się uruchomić transkrypcji.")} ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleStartClick = () => {
    setPrivacyChecked(false);
    setPrivacyOpen(true);
  };

  useEffect(() => {
    const request = () => {
      window.sessionStorage.removeItem("desk.transcriptionConsentRequested");
      setPrivacyChecked(false);
      setPrivacyOpen(true);
    };
    if (window.sessionStorage.getItem("desk.transcriptionConsentRequested") === "1") request();
    window.addEventListener("desk-transcription-consent", request);
    return () => window.removeEventListener("desk-transcription-consent", request);
  }, []);

  useEffect(() => { setAllowCloud(false); }, [selectedId]);

  const handleAcceptPrivacy = async () => {
    if (!privacyChecked) return;
    setBusy(true);
    try {
      const saved = await api.transcriptionAcceptPrivacy();
      qc.setQueryData(["transcription-settings"], saved);
      setPrivacyOpen(false);
      await actuallyStart();
    } catch (e) {
      toast(`Nie udało się: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handlePauseToggle = async () => {
    setBusy(true);
    try {
      const next = isPaused ? await api.transcriptionResume() : await api.transcriptionPause();
      setLive(next);
    } catch (e) {
      toast(`Nie udało się: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    try {
      const rec = await api.transcriptionStop();
      autoSelectedRef.current = rec.id;
      setSelectedId(rec.id);
      setSelected(rec);
      setAskResult(null);
      void refetchList();
      toast("Transkrypcja zakończona i zapisana jako Markdown.");
    } catch (e) {
      toast(`Nie udało się zakończyć: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSummarize = async () => {
    if (busy || !selected) return;
    if (!canRunSummary(summaryAgent, allowCloud)) {
      toast("Zaznacz zgodę na wysłanie tekstu do modelu w chmurze.");
      return;
    }
    setBusy(true);
    try {
      const updated = await api.transcriptionSummarize(selected.id, summaryAgent, allowCloud);
      setSelected((current) => current?.id === updated.id ? updated : current);
      void refetchList();
      toast(`Podsumowanie gotowe (${updated.summary?.modelUsed ?? summaryAgent}).`);
    } catch (e) {
      toast(`Błąd podsumowania: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAsk = async () => {
    if (busy || !selected || !askInput.trim()) return;
    if (!canRunSummary(summaryAgent, allowCloud)) {
      toast("Zaznacz zgodę na wysłanie tekstu do modelu w chmurze.");
      return;
    }
    setBusy(true);
    const sequence = loadSequence.current;
    try {
      const ans = await api.transcriptionAsk(selected.id, askInput.trim(), summaryAgent, allowCloud);
      if (sequence === loadSequence.current) setAskResult(ans);
    } catch (e) {
      toast(`Błąd odpowiedzi: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSubmit = async (targetId: string, speakerId: string) => {
    const name = renameValue.trim();
    setRenamingId(null);
    if (!name) return;
    try {
      const updated = await api.transcriptionRenameSpeaker(targetId, speakerId, name);
      if (selected?.id === targetId) setSelected(updated);
      if (live?.sessionId === targetId) {
        setLive({ ...live, speakers: updated.speakers });
      }
      void refetchList();
    } catch (e) {
      toast(`Nie udało się zmienić nazwy mówcy: ${String(e)}`);
    }
  };

  const activeProjectForAction = useMemo(() => {
    return (
      selected?.projectPath ||
      projectPath ||
      ""
    );
  }, [projectPath, selected?.projectPath]);

  const setTaskStatus = async (taskId: string, status: TranscriptionTaskStatus) => {
    if (!selected) return;
    try {
      const updated = await api.transcriptionSetTaskStatus(selected.id, taskId, status);
      setSelected(updated);
      void refetchList();
    } catch (e) {
      toast(`Nie udało się zapisać statusu: ${String(e)}`);
    }
  };

  const handleTaskSession = async (task: TranscriptionTask) => {
    if (!selected) return;
    const prompt = buildTaskSessionPrompt(selected, task);
    try {
      if (activeProjectForAction) {
        await desk.openProjectSession(activeProjectForAction, "claude", { input: prompt });
        await setTaskStatus(task.id, "session");
        toast("Utworzono sesję z zadaniem.");
        void navigate({ to: SCREEN_ROUTE.sesje });
      } else {
        const chatId = chatStore.create({
          cwd: desk.home,
          projectPath: null,
          projectName: "",
          perm: desk.layout?.permDefault === "yolo" ? "yolo" : "ask",
          title: task.title.slice(0, 60),
        });
        await chatStore.send(chatId, prompt);
        await setTaskStatus(task.id, "session");
        toast("Wysłano zadanie do nowej rozmowy.");
        showLoose(chatId);
        void navigate({ to: SCREEN_ROUTE.rozmowa });
      }
    } catch (e) {
      toast(`Nie udało się uruchomić sesji: ${String(e)}`);
    }
  };

  const handleTaskWorkflow = async (task: TranscriptionTask) => {
    if (!selected) return;
    try {
      if (!navigator.clipboard) throw new Error("Brak dostępu do schowka.");
      await navigator.clipboard.writeText(buildTaskSessionPrompt(selected, task));
      toast("Skopiowano opis. Utwórz workflow i wklej go ręcznie. Workflow nie został jeszcze uruchomiony.");
      void navigate({ to: SCREEN_ROUTE.workflow });
    } catch (e) {
      toast("Nie skopiowano opisu: " + String(e));
    }
  };

  const handleTaskPlan = async (task: TranscriptionTask) => {
    if (!selected) return;
    if (!activeProjectForAction) {
      toast("Wybierz projekt, aby dodać zadanie do planu.");
      return;
    }
    try {
      await api.transcriptionCreatePlanTask(selected.id, task.id, activeProjectForAction);
      await loadRecord(selected.id);
      void refetchList();
      toast("Dodano zadanie do planu Desk (widoczne przez MCP desk.read_plan).");
    } catch (e) {
      toast(`Nie udało się utworzyć zadania: ${String(e)}`);
    }
  };

  const handleTaskNote = async (task: TranscriptionTask) => {
    if (!selected) return;
    if (!activeProjectForAction) {
      toast("Wybierz projekt, aby dopisać notatkę.");
      return;
    }
    try {
      const path = await api.transcriptionAppendNote(selected.id, task.id, activeProjectForAction);
      await loadRecord(selected.id);
      void refetchList();
      toast(`Dopisano do notatek: ${path}`);
    } catch (e) {
      toast(`Nie udało się dopisać notatki: ${String(e)}`);
    }
  };

  const handleSaveToProject = async () => {
    if (!selected) return;
    if (!activeProjectForAction) {
      toast("Wybierz projekt w polu powyżej.");
      return;
    }
    try {
      const updated = await api.transcriptionSaveToProject(selected.id, activeProjectForAction);
      setSelected(updated);
      void refetchList();
      toast(`Zapisano kopię Markdown w projekcie.`);
    } catch (e) {
      toast(`Nie udało się zapisać: ${String(e)}`);
    }
  };

  const handleSendPhone = async () => {
    if (!selected) return;
    try {
      await api.transcriptionSendPhone(selected.id);
      toast("Dodano skrót do kolejki sparowanych telefonów.");
    } catch (e) {
      toast(`Nie udało się wysłać na telefon: ${String(e)}`);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.transcriptionDelete(id);
      if (selectedId === id) {
        setSelectedId(null);
        setSelected(null);
      }
      setConfirmDeleteId(null);
      void refetchList();
      toast("Usunięto transkrypcję.");
    } catch (e) {
      toast(`Nie udało się usunąć: ${String(e)}`);
    }
  };

  const displayedSpeakers = isActive ? live?.speakers ?? {} : selected?.speakers ?? {};
  const speakerOwnerId = isActive ? live?.sessionId ?? null : selected?.id ?? null;

  return (
    <section className="stack tr-root" style={{ gap: 16 }}>
      {/* Live recorder & settings */}
      <div className="surface card stack dv-block">
        <div className="between wrap" style={{ gap: 12 }}>
          <div>
            <h2 className="heading">Transkrypcja na żywo</h2>
            <p className="muted" style={{ marginTop: 4 }}>
              Powiedz <span className="mono">„hej desk, transkrypcja”</span> albo kliknij Start.
              Kończy <span className="mono">„desk, koniec transkrypcji”</span> lub przycisk Stop.
            </p>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            {!isActive ? (
              <button
                type="button"
                className="btn-primary"
                disabled={busy || sourceUnavailable}
                onClick={handleStartClick}
              >
                {tr("Rozpocznij transkrypcję")}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={busy || isSummarizing}
                  onClick={() => void handlePauseToggle()}
                >
                  {isPaused ? "Wznów" : "Pauza"}
                </button>
                <button
                  type="button"
                  className="tr-stop-btn"
                  disabled={busy || isSummarizing}
                  onClick={() => void handleStop()}
                >
                  {isSummarizing ? "Podsumowuję…" : "Zakończ i podsumuj"}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Active recording indicator banner */}
        {isActive && live && (
          <div className={`tr-live-bar${isPaused ? " is-paused" : ""}`} role="status" aria-live="polite">
            <span className={`tr-rec-dot${isPaused ? " is-paused" : ""}`} aria-hidden="true" />
            <b className="mono">{formatTimestamp(live.elapsedMs)}</b>
            <span>
              {isSummarizing
                ? "Finalizuję i przygotowuję podsumowanie…"
                : isPaused
                  ? "Wstrzymano nagrywanie"
                  : "Nagrywam lokalnie (offline)"}
            </span>
            <span className="muted caption">
              {sourceLabel(live.source)} · {live.chunkCount} {tr("fragm.")}
              {live.droppedChunks > 0 ? ` · pominięto: ${live.droppedChunks}` : ""}
            </span>
          </div>
        )}

        {live?.audioWarning && (
          <div className="tr-warn">{live.audioWarning}</div>
        )}

        {/* Controls */}
        <div className="tr-controls">
          <label className="lbl">
            Tytuł (opcjonalnie)
            <input
              className="field"
              value={titleInput}
              disabled={isActive}
              maxLength={120}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder="np. Weekly produktowy"
            />
          </label>
          <label className="lbl">
            {tr("Źródło dźwięku")}
            <select
              className="field"
              value={isActive && live ? live.source : source}
              disabled={isActive}
              onChange={(e) => {
                const next = e.target.value as TranscriptionAudioSource;
                setSource(next);
                void persistSettings({ defaultSource: next });
              }}
            >
              <option value="mic">{tr("Mikrofon (rozmowa w pokoju)")}</option>
              <option value="micAndSystem" disabled={missingSystemAudio}>
                {tr("Mikrofon + dźwięk systemu (spotkanie online)")}
              </option>
            </select>
          </label>
          <label className="lbl">
            Projekt (zapis i zadania)
            <select
              className="field"
              value={projectPath}
              onChange={(e) => {
                const next = e.target.value;
                setProjectPath(next);
                void persistSettings({ defaultProjectPath: next || null });
              }}
            >
              <option value="">Katalog Desk (lokalnie)</option>
              {desk.projects.map((p) => (
                <option key={p.path} value={p.path}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="lbl">
            Automatyczne usuwanie
            <select
              className="field"
              value={settings.retentionDays ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                void persistSettings({ retentionDays: raw ? Number(raw) : null });
              }}
            >
              {RETENTION_OPTIONS.map((o) => (
                <option key={o.label} value={o.value ?? ""}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="row wrap" style={{ gap: 20 }}>
          <label className="row caption" style={{ gap: 8, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={diarize}
              disabled={isActive}
              onChange={(e) => {
                const next = e.target.checked;
                setDiarize(next);
                void persistSettings({ diarize: next });
              }}
            />
            Przybliżony podział mówców (beta, sprawdź przypisania)
          </label>
          <label className="row caption" style={{ gap: 8, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={saveAudio}
              disabled={isActive}
              onChange={(e) => {
                const next = e.target.checked;
                setSaveAudio(next);
                void persistSettings({ saveAudio: next });
              }}
            />
            {tr("Zapisuj mikrofon do WAV (bez dźwięku systemowego, domyślnie tylko tekst)")}
          </label>
        </div>

        {live?.systemAudio && (
          <p className="muted caption" role="status">
            <b>{tr("Dźwięk systemu")} · {live.systemAudio.backend}</b>{" "}
            {tr(live.systemAudio.note)}
            {missingSystemAudio && !isActive && (
              <button type="button" className="btn-quiet" disabled={busy} onClick={() => void checkOutput()}>
                {tr("Sprawdź ponownie")}
              </button>
            )}
          </p>
        )}

        {isPaused && (
          <p className="muted caption">
            W pauzie Desk nie rozpoznaje poleceń głosowych. Kliknij „Wznów”, aby znów spisywać rozmowę.
          </p>
        )}

        {/* Live transcript feed while recording */}
        {isActive && live && (
          <div className="stack" style={{ gap: 10 }}>
            {Object.keys(displayedSpeakers).length > 0 && speakerOwnerId && (
              <div className="row wrap" style={{ gap: 6 }}>
                <span className="muted caption">Mówcy (kliknij, aby nazwać):</span>
                {Object.entries(displayedSpeakers).map(([id, name]) => (
                  renamingId === id ? (
                    <input
                      key={id}
                      className="field tr-rename-input"
                      autoFocus
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={() => void handleRenameSubmit(speakerOwnerId, id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void handleRenameSubmit(speakerOwnerId, id);
                        if (e.key === "Escape") setRenamingId(null);
                      }}
                    />
                  ) : (
                    <button
                      key={id}
                      type="button"
                      className="chip"
                      onClick={() => {
                        setRenamingId(id);
                        setRenameValue(name);
                      }}
                    >
                      <i className="dot" style={{ background: speakerColor(id) }} />
                      {name}
                    </button>
                  )
                ))}
              </div>
            )}
            <div className="tr-feed" aria-live="polite">
              {live.segments.length === 0 && !live.partialText && (
                <p className="muted caption">Czekam na pierwszą wypowiedź… Przetwarzanie w kawałkach przez TinyASR.</p>
              )}
              {live.segments.map((seg) => (
                <div key={seg.id} className="tr-seg">
                  <span className="mono subtle tr-ts">{formatTimestamp(seg.startMs)}</span>
                  <span className="tr-speaker" style={{ color: speakerColor(seg.speakerId) }}>
                    {speakerDisplayName(live.speakers, seg.speakerId)}
                  </span>
                  <span className="tr-text">{seg.text}</span>
                </div>
              ))}
              {live.partialText && (
                <div className="tr-seg tr-seg-partial">
                  <span className="mono subtle tr-ts">{formatTimestamp(live.elapsedMs)}</span>
                  <span className="muted">{live.partialText}</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Main split: searchable list + selected transcript / "Co z tym robimy?" */}
      <div className="tr-grid">
        {/* Searchable list */}
        <div className="surface card stack" style={{ gap: 12 }}>
          <div className="between">
            <h3 className="subheading">Zapisane transkrypcje</h3>
            <span className="mono muted caption">{list.length}</span>
          </div>
          <input
            className="field"
            type="search"
            autoCorrect="off"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Szukaj w tytułach, tekście, decyzjach…"
          />
          <div className="stack tr-list">
            {list.length === 0 && (
              <p className="muted caption">Brak zapisanych transkrypcji pasujących do filtra.</p>
            )}
            {list.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`tr-list-item${selectedId === item.id ? " is-active" : ""}`}
                onClick={() => void loadRecord(item.id)}
              >
                <div className="between" style={{ gap: 8 }}>
                  <b className="tr-item-title">{item.title}</b>
                  <span className="mono muted caption">{formatTimestamp(item.durationMs)}</span>
                </div>
                <div className="row wrap caption subtle" style={{ gap: 8 }}>
                  <span>{formatDateShort(item.createdMs)}</span>
                  <span>{item.source === "micAndSystem" ? tr("mik+system") : tr("mik")}</span>
                  <span>{item.speakerCount} {plural(item.speakerCount, "mówca", "mówców", "mówców")}</span>
                  {item.taskCount > 0 && <span className="t-accent">{item.taskCount} {plural(item.taskCount, "zadanie", "zadania", "zadań")}</span>}
                </div>
                {item.snippet && <p className="muted caption tr-snippet">{item.snippet}</p>}
              </button>
            ))}
          </div>
        </div>

        {/* Selected record: "Co z tym robimy?", summary, Q&A, transcript */}
        <div className="surface card stack" style={{ gap: 16 }}>
          {!selected ? (
            <div className="muted caption" style={{ padding: "16px 0" }}>
              Wybierz transkrypcję z listy po lewej albo nagraj nową, aby zobaczyć podsumowanie i ekran „Co z tym robimy?”.
            </div>
          ) : (
            <>
              <div className="between wrap" style={{ gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <h3 className="heading">{selected.title}</h3>
                  <div className="row wrap caption muted" style={{ gap: 8, marginTop: 2 }}>
                    <span>{formatDateShort(selected.createdMs)}</span>
                    <span className="mono">{formatTimestamp(selected.durationMs)}</span>
                    <span>{sourceLabel(selected.source)}</span>
                    <span>{selected.audioPath ? "Markdown + WAV" : "tylko Markdown"}</span>
                  </div>
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void handleSaveToProject()}>
                    Zapisz w projekcie
                  </button>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void handleSendPhone()}>
                    Wyślij skrót na sparowane telefony
                  </button>
                  {confirmDeleteId === selected.id ? (
                    <>
                      <button
                        type="button"
                        className="tr-stop-btn"
                        style={{ padding: "4px 10px", fontSize: 12 }}
                        onClick={() => void handleDelete(selected.id)}
                      >
                        Potwierdź usunięcie
                      </button>
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Anuluj
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      style={{ color: "var(--rose)" }}
                      onClick={() => setConfirmDeleteId(selected.id)}
                    >
                      Usuń
                    </button>
                  )}
                </div>
              </div>

              <div className="subtle caption mono tr-path">{selected.markdownPath}</div>

              {/* Speakers rename bar */}
              {Object.keys(selected.speakers).length > 0 && (
                <div className="row wrap" style={{ gap: 6 }}>
                  <span className="muted caption">Mówcy:</span>
                  {Object.entries(selected.speakers).map(([id, name]) => (
                    renamingId === `rec-${id}` ? (
                      <input
                        key={id}
                        className="field tr-rename-input"
                        autoFocus
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onBlur={() => void handleRenameSubmit(selected.id, id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void handleRenameSubmit(selected.id, id);
                          if (e.key === "Escape") setRenamingId(null);
                        }}
                      />
                    ) : (
                      <button
                        key={id}
                        type="button"
                        className="chip"
                        title="Kliknij, aby nadać imię"
                        onClick={() => {
                          setRenamingId(`rec-${id}`);
                          setRenameValue(name);
                        }}
                      >
                        <i className="dot" style={{ background: speakerColor(id) }} />
                        {name}
                      </button>
                    )
                  ))}
                </div>
              )}

              {/* Summary model & consent gate */}
              <div className="tr-sum-bar">
                <div className="row wrap" style={{ gap: 8 }}>
                  <label className="caption muted" htmlFor="tr-sum-agent">Model podsumowania:</label>
                  <select
                    id="tr-sum-agent"
                    className="field tr-agent-select"
                    value={summaryAgent}
                    disabled={busy}
                    onChange={(e) => {
                      const agent = SUMMARY_AGENTS.find((option) => option.id === e.target.value);
                      if (agent) {
                        setSummaryAgent(agent.id);
                        setAllowCloud(false);
                      }
                    }}
                  >
                    {SUMMARY_AGENTS.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={busy || !canRunSummary(summaryAgent, allowCloud)}
                    onClick={() => void handleSummarize()}
                  >
                    {selected.summary ? "Podsumuj ponownie" : "Podsumuj"}
                  </button>
                </div>
                {isCloudAgent(summaryAgent) && (
                  <label className="row caption t-amber" style={{ gap: 6, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={allowCloud}
                      disabled={busy}
                      onChange={(e) => setAllowCloud(e.target.checked)}
                    />
                    Zgadzam się na wysłanie treści transkrypcji do wybranego agenta w chmurze
                  </label>
                )}
              </div>

              {/* "Co z tym robimy?" */}
              {selected.summary && (
                <div className="stack tr-summary" style={{ gap: 12}}>
                  <div className="between wrap">
                    <h4 className="subheading">Co z tym robimy?</h4>
                    <span className="badge mono">{selected.summary.modelUsed}</span>
                  </div>

                  <div>
                    <div className="section">O czym była rozmowa</div>
                    <p className="muted" style={{ marginTop: 4 }}>{selected.summary.overview}</p>
                  </div>

                  {selected.summary.decisions.length > 0 && (
                    <div>
                      <div className="section">Decyzje</div>
                      <ul className="tr-bullets">
                        {selected.summary.decisions.map((d, i) => (
                          <li key={i}>{d}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div>
                    <div className="section">Zadania (kto, co, do kiedy)</div>
                    {selected.summary.tasks.length === 0 ? (
                      <p className="muted caption" style={{ marginTop: 4 }}>Nie wykryto konkretnych zadań.</p>
                    ) : (
                      <div className="stack" style={{ gap: 8, marginTop: 6 }}>
                        {selected.summary.tasks.map((task) => (
                          <div key={task.id} className={`tr-task${task.status === "skipped" ? " is-skipped" : ""}`}>
                            <div className="between wrap" style={{ gap: 6 }}>
                              <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                                <b>{task.title}</b>
                                <span className="caption muted">
                                  {task.owner ? `Kto: ${task.owner}` : "Kto: —"}
                                  {task.due ? ` · Do: ${task.due}` : ""}
                                </span>
                              </div>
                              <span className="badge">{taskStatusLabel(task.status)}</span>
                            </div>
                            <div className="row wrap" style={{ gap: 6 }}>
                              <button
                                type="button"
                                className="btn-primary btn-sm"
                                onClick={() => void handleTaskSession(task)}
                              >
                                Nowa sesja
                              </button>
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => void handleTaskWorkflow(task)}
                              >
                                Workflow
                              </button>
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => void handleTaskPlan(task)}
                              >
                                Utwórz zadanie
                              </button>
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => void handleTaskNote(task)}
                              >
                                Dopisz do notatek
                              </button>
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => void setTaskStatus(task.id, "skipped")}
                              >
                                Pomiń
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    <p className="subtle caption" style={{ marginTop: 6 }}>
                      „Nowa sesja” wysyła wybrane zadanie do agenta Claude w chmurze. „Utwórz zadanie” zapisuje je wyłącznie w lokalnym planie Desk. Integracje GitHub, Linear i CRM wymagają osobnego działania.
                    </p>
                  </div>

                  {selected.summary.openQuestions.length > 0 && (
                    <div>
                      <div className="section">Otwarte pytania</div>
                      <ul className="tr-bullets">
                        {selected.summary.openQuestions.map((q, i) => (
                          <li key={i}>{q}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* Ask a question about the transcript */}
              <div className="stack" style={{ gap: 8 }}>
                <div className="section">Zadaj pytanie o tę rozmowę</div>
                <div className="row" style={{ gap: 8 }}>
                  <input
                    className="field grow"
                    value={askInput}
                    onChange={(e) => setAskInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleAsk();
                    }}
                    placeholder="np. Co ustaliliśmy w sprawie terminu?"
                  />
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={busy || !askInput.trim() || !canRunSummary(summaryAgent, allowCloud)}
                    onClick={() => void handleAsk()}
                  >
                    Zapytaj
                  </button>
                </div>
                {askResult && (
                  <div className="tr-answer">
                    <div className="between caption muted" style={{ marginBottom: 4 }}>
                      <span>Odpowiedź</span>
                      <span className="mono">{askResult.modelUsed}</span>
                    </div>
                    <pre className="tr-answer-text">{askResult.answer}</pre>
                  </div>
                )}
              </div>

              {/* Timestamped transcript */}
              <div className="stack" style={{ gap: 6 }}>
                <div className="section">Pełny zapis ({selected.segments.length})</div>
                <div className="tr-feed">
                  {selected.segments.length === 0 ? (
                    <p className="muted caption">Brak rozpoznanych wypowiedzi.</p>
                  ) : (
                    selected.segments.map((seg) => (
                      <div key={seg.id} className="tr-seg">
                        <span className="mono subtle tr-ts">{formatTimestamp(seg.startMs)}</span>
                        <span className="tr-speaker" style={{ color: speakerColor(seg.speakerId) }}>
                          {speakerDisplayName(selected.speakers, seg.speakerId)}
                        </span>
                        <span className="tr-text">{seg.text}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Privacy reminder for this recording */}
      {privacyOpen && (
        <div className="scrim" onClick={() => setPrivacyOpen(false)}>
          <section
            className="dialog glass"
            role="dialog"
            aria-modal="true"
            aria-label="Przypomnienie o prywatności"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="between">
              <h2 className="heading">Prywatność przed rozpoczęciem</h2>
              <button type="button" className="icon-btn" onClick={() => setPrivacyOpen(false)} aria-label="Zamknij">
                ✕
              </button>
            </div>
            <p>
              Przed włączeniem transkrypcji upewnij się, że <b>wszyscy uczestnicy rozmowy wiedzą</b>, że rozmowa jest spisywana.
            </p>
            <ul className="stack muted" style={{ gap: 6, paddingLeft: 16, listStyle: "disc" }}>
              <li>Rozpoznawanie mowy (TinyASR) działa lokalnie i bez internetu.</li>
              <li>Domyślnie zapisywany jest wyłącznie tekst Markdown - nagranie audio jest wyłączone.</li>
              <li>Nic nie opuszcza komputera bez Twojej wyraźnej zgody (podsumowanie w chmurze wymaga zaznaczenia zgody).</li>
              <li>Możesz usuwać archiwum automatycznie po wybranej liczbie dni. Kopie wyeksportowane do projektu zostają.</li>
            </ul>
            <label className="row caption" style={{ gap: 8, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={privacyChecked}
                onChange={(e) => setPrivacyChecked(e.target.checked)}
              />
              Rozumiem i uprzedzę rozmówców o spisywaniu rozmowy.
            </label>
            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn-ghost" onClick={() => setPrivacyOpen(false)}>
                Anuluj
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!privacyChecked || busy || sourceUnavailable}
                onClick={() => void handleAcceptPrivacy()}
              >
                Rozumiem i rozpocznij
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
