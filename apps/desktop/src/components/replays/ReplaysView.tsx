// Zakładka „Powtórki” („Pokaż raz, Desk powtórzy” — docs/mockups/pokaz-raz, docs/UI.md, docs/LAYOUT.md).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentAvatar, type ToastTone } from "@desk2/ui";
import type { ScreenPermissions } from "@desk2/protocol";
import { api } from "@/lib/api";
import { computer } from "@/lib/computer";
import type { KeyMap } from "@/lib/keys";
import { isMac } from "@/lib/platform";
import {
  deleteReplayRunMeta,
  draftToSteps,
  formatLastRun,
  formatShortcutFromKeyEvent,
  formatStepCount,
  makeReplayId,
  matchesReplayShortcut,
  moveStep,
  readReplayRunMeta,
  replayApi,
  REPLAY_VERSION,
  saveReplayRunMeta,
  stepPrimaryName,
  stepTargetSummary,
  validateReplayShortcut,
  validateReplayVoice,
  type PlayStatus,
  type RecordState,
  type Replay,
  type ReplayRunMeta,
  type ReplayStep,
  type Tr,
} from "@/lib/replay";
import { BeforeStartDialog, DeleteReplayDialog, RecordIntroDialog } from "./ReplayDialogs";
import { IconBack, IconDone, IconEdit, IconGlobe, IconLost, IconPlay, IconRec } from "./ReplayIcons";
import { PlaybackLiveCard, RecordingLiveCard } from "./ReplayLiveBanner";
import { ReplayStepRow } from "./ReplayStepRow";

export type ReplayClient = typeof replayApi;

export interface ReplaysViewProps {
  tr: Tr;
  toast: (text: string, actLabel?: string, run?: () => void, more?: undefined, tone?: ToastTone) => void;
  deskKeys?: KeyMap;
  mac?: boolean;
  client?: ReplayClient;
  loadPermissions?: () => Promise<ScreenPermissions>;
  openPermissionSettings?: (pane: "accessibility" | "screenRecording" | "inputMonitoring") => Promise<void>;
  onAskAgent?: (replay: Replay, stepIndex: number, prompt: string) => void;
  onCountChange?: (count: number) => void;
  /** Incrementing counter from parent header's "Nagraj kroki" button. */
  recordTrigger?: number;
}

const IDLE_RECORD: RecordState = { active: false, stepCount: 0, steps: [] };

export function ReplaysView({
  tr,
  toast,
  deskKeys,
  mac = isMac(),
  client = replayApi,
  loadPermissions = api.screenPermissions,
  openPermissionSettings = computer.settings,
  onAskAgent,
  onCountChange,
  recordTrigger = 0,
}: ReplaysViewProps) {
  const [recordings, setRecordings] = useState<Replay[]>([]);
  const [broken, setBroken] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const [editStepIdx, setEditStepIdx] = useState<number | null>(null);
  const [repickStepIdx, setRepickStepIdx] = useState<number | null>(null);
  const [editingField, setEditingField] = useState<"name" | "keys" | "voice" | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [voiceDraft, setVoiceDraft] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [freshSaved, setFreshSaved] = useState(false);

  const [dialog, setDialog] = useState<"intro" | "before" | "delete" | null>(null);
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [rerecordId, setRerecordId] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<ScreenPermissions | undefined>(undefined);

  const [recordState, setRecordState] = useState<RecordState>(IDLE_RECORD);
  const [playStatus, setPlayStatus] = useState<PlayStatus | null>(null);
  const [runMeta, setRunMeta] = useState<Record<string, ReplayRunMeta>>(() => readReplayRunMeta());

  const prevTriggerRef = useRef(recordTrigger);
  const recordingsRef = useRef(recordings);
  recordingsRef.current = recordings;

  const selected = useMemo(
    () => recordings.find((r) => r.id === selectedId) ?? recordings[0] ?? null,
    [recordings, selectedId],
  );

  const refreshList = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await client.list();
      setRecordings(res.recordings);
      setBroken(res.broken);
      onCountChange?.(res.recordings.length);
      setSelectedId((prev) =>
        prev && res.recordings.some((r) => r.id === prev) ? prev : (res.recordings[0]?.id ?? null),
      );
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setLoading(false);
    }
  }, [client, onCountChange]);

  useEffect(() => {
    void refreshList();
    void client
      .recordState()
      .then((s) => {
        if (s.active) setRecordState(s);
      })
      .catch(() => {});
  }, [client, refreshList]);

  // Subscribe to live Tauri events (`replay://state` and `replay://play`).
  useEffect(() => {
    let alive = true;
    const unsubs: (() => void)[] = [];
    void client
      .onRecordState((state) => {
        if (!alive) return;
        setRecordState(state);
      })
      .then((off) => {
        if (alive) unsubs.push(off);
        else off();
      });
    void client
      .onPlayStatus((status) => {
        if (!alive) return;
        setPlayStatus(status);
        if (status.turn.turn === "done") {
          setRunMeta(saveReplayRunMeta(status.id, { lastAt: Date.now(), ok: true }));
        } else if (status.turn.turn === "stop") {
          setRunMeta(
            saveReplayRunMeta(status.id, {
              lastAt: Date.now(),
              ok: false,
              failedStep: status.at,
              why: status.turn.why,
            }),
          );
        }
      })
      .then((off) => {
        if (alive) unsubs.push(off);
        else off();
      });
    return () => {
      alive = false;
      for (const off of unsubs) off();
    };
  }, [client]);

  const openRecordIntro = useCallback(
    (forReplayId: string | null) => {
      setRerecordId(forReplayId);
      setDialogError("");
      setDialog("intro");
      void loadPermissions()
        .then((p) => setPermissions(p))
        .catch(() => {});
    },
    [loadPermissions],
  );

  // Triggered from parent header button ("Nagraj kroki").
  useEffect(() => {
    if (recordTrigger !== prevTriggerRef.current) {
      prevTriggerRef.current = recordTrigger;
      openRecordIntro(null);
    }
  }, [recordTrigger, openRecordIntro]);

  const persistRecording = useCallback(
    async (next: Replay, { silent = false }: { silent?: boolean } = {}) => {
      await client.save(next);
      setRecordings((prev) => {
        const exists = prev.some((r) => r.id === next.id);
        const list = exists ? prev.map((r) => (r.id === next.id ? next : r)) : [next, ...prev];
        const sorted = [...list].sort(
          (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id),
        );
        onCountChange?.(sorted.length);
        return sorted;
      });
      if (!silent) toast(tr("Zapisano powtórkę"));
    },
    [client, onCountChange, toast, tr],
  );

  const runPlayback = useCallback(
    async (replay: Replay, given?: Record<number, string>) => {
      setBusy(true);
      setDialogError("");
      try {
        // Persist updated default hints for `ask: true` steps when provided,
        // EXCEPT empty PII-redacted browser fields so customer data entered at runtime is never persisted.
        if (given && Object.keys(given).length > 0) {
          let changed = false;
          const updatedSteps = replay.steps.map((step, i) => {
            if (!(i in given)) return step;
            if (step.do === "type" && step.ask && given[i] !== step.text) {
              if (replay.engine === "browser" && !step.text) return step;
              changed = true;
              return { ...step, text: given[i] };
            }
            if (step.do === "select" && step.ask && given[i] !== step.value) {
              changed = true;
              return { ...step, value: given[i] };
            }
            return step;
          });
          if (changed) {
            await persistRecording({ ...replay, steps: updatedSteps }, { silent: true });
          }
        }
        setDialog(null);
        setPlayStatus({ id: replay.id, at: 0, total: replay.steps.length, turn: { turn: "next" } });
        const status = await client.playStart(replay.id, given);
        setPlayStatus(status);
        if (status.turn.turn === "done") {
          setRunMeta(saveReplayRunMeta(replay.id, { lastAt: Date.now(), ok: true }));
        } else if (status.turn.turn === "stop") {
          setRunMeta(
            saveReplayRunMeta(replay.id, {
              lastAt: Date.now(),
              ok: false,
              failedStep: status.at,
              why: status.turn.why,
            }),
          );
        }
      } catch (e) {
        const msg = String(e);
        setPlayStatus(null);
        setDialogError(msg);
        toast(msg, undefined, undefined, undefined, "bad");
      } finally {
        setBusy(false);
      }
    },
    [client, persistRecording, toast],
  );

  const startReplay = useCallback(
    (replay: Replay) => {
      if (recordState.active || !replay.steps.length) return;
      setSelectedId(replay.id);
      setMobileDetailOpen(true);
      setEditStepIdx(null);
      setEditingField(null);
      setFieldError("");
      if (replay.steps.some((s) => (s.do === "type" || s.do === "select") && s.ask)) {
        setDialogError("");
        setDialog("before");
      } else {
        void runPlayback(replay);
      }
    },
    [recordState.active, runPlayback],
  );

  // Listen for saved replay shortcuts while the tab is open (ignoring focused inputs/textareas).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || dialog || editingField === "keys" || recordState.active) return;
      const el = e.target as Element | null;
      if (el?.closest?.("input, textarea, select, [contenteditable]")) return;
      const hit = recordingsRef.current.find((r) => matchesReplayShortcut(e, r.keys, mac));
      if (!hit) return;
      e.preventDefault();
      startReplay(hit);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, editingField, mac, recordState.active, startReplay]);

  const handleRecordStart = async () => {
    setBusy(true);
    setDialogError("");
    try {
      const state = await client.recordStart();
      setRecordState(state);
      setDialog(null);
      setFreshSaved(false);
    } catch (e) {
      setDialogError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRecordStop = async (cancel: boolean) => {
    setBusy(true);
    try {
      const draft = await client.recordStop(cancel);
      setRecordState(IDLE_RECORD);
      if (cancel) {
        setRerecordId(null);
        toast(tr("Nagrywanie anulowane"));
        return;
      }
      const { steps, skippedCount } = draftToSteps(draft);
      if (steps.length === 0) {
        setRerecordId(null);
        toast(tr("Nic nie nagrano, bo w programie nic się nie wydarzyło"));
        return;
      }
      const existing = rerecordId ? recordings.find((r) => r.id === rerecordId) : undefined;
      if (existing) {
        const updated: Replay = { ...existing, steps };
        await persistRecording(updated, { silent: true });
        setSelectedId(updated.id);
        setMobileDetailOpen(true);
        setFreshSaved(true);
      } else {
        const firstStep = steps.find((s) => s.do === "press" || s.do === "open") ?? steps[0];
        const defaultName = firstStep
          ? tr("Powtórka: {name}").replace("{name}", stepPrimaryName(firstStep, tr))
          : tr("Nowa powtórka");
        const id = makeReplayId(defaultName, recordings.map((r) => r.id));
        const created: Replay = { version: REPLAY_VERSION, id, name: defaultName, steps };
        await persistRecording(created, { silent: true });
        setSelectedId(created.id);
        setMobileDetailOpen(true);
        setFreshSaved(true);
        setEditingField("name");
        setNameDraft(created.name);
      }
      setRerecordId(null);
      if (skippedCount > 0) {
        toast(
          tr("Pominięto {n} kroków bez jednoznacznego celu.").replace("{n}", String(skippedCount)),
        );
      }
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
    } finally {
      setBusy(false);
    }
  };

  const handlePlayContinue = async (opts: { agree?: boolean; didIt?: boolean }) => {
    setBusy(true);
    try {
      const status = await client.playContinue(opts);
      setPlayStatus(status);
      if (status.turn.turn === "done") {
        setRunMeta(saveReplayRunMeta(status.id, { lastAt: Date.now(), ok: true }));
      } else if (status.turn.turn === "stop") {
        setRunMeta(
          saveReplayRunMeta(status.id, {
            lastAt: Date.now(),
            ok: false,
            failedStep: status.at,
            why: status.turn.why,
          }),
        );
      }
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
    } finally {
      setBusy(false);
    }
  };

  const handlePlayStop = async () => {
    setBusy(true);
    try {
      await client.playStop();
      if (playStatus) {
        setRunMeta(
          saveReplayRunMeta(playStatus.id, {
            lastAt: Date.now(),
            ok: false,
            failedStep: playStatus.at,
            why: "user",
          }),
        );
      }
      setPlayStatus(null);
      toast(tr("Powtórka zatrzymana"));
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveName = async () => {
    if (!selected) return;
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setEditingField(null);
      return;
    }
    try {
      await persistRecording({ ...selected, name: trimmed }, { silent: true });
      setEditingField(null);
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
    }
  };

  const handleShortcutKeyDown = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!selected) return;
    if (e.key === "Tab") return;
    e.preventDefault();
    if (e.key === "Escape") {
      setEditingField(null);
      setFieldError("");
      return;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      const { keys: _cleared, ...rest } = selected;
      try {
        await persistRecording(rest, { silent: true });
        setEditingField(null);
        setFieldError("");
      } catch (err) {
        setFieldError(String(err));
      }
      return;
    }
    const combo = formatShortcutFromKeyEvent(e, mac);
    if (!combo) return;
    const err = validateReplayShortcut(combo, selected.id, recordings, deskKeys, mac, tr);
    if (err) {
      setFieldError(err);
      return;
    }
    try {
      await persistRecording({ ...selected, keys: combo }, { silent: true });
      setEditingField(null);
      setFieldError("");
    } catch (saveErr) {
      setFieldError(String(saveErr));
    }
  };

  const handleSaveVoice = async () => {
    if (!selected) return;
    const trimmed = voiceDraft.trim();
    const err = validateReplayVoice(trimmed, selected.id, recordings, tr);
    if (err) {
      setFieldError(err);
      return;
    }
    const next: Replay = trimmed
      ? { ...selected, voice: trimmed.toLocaleLowerCase("pl") }
      : (({ voice: _drop, ...rest }) => rest)(selected);
    try {
      await persistRecording(next, { silent: true });
      setEditingField(null);
      setFieldError("");
    } catch (saveErr) {
      setFieldError(String(saveErr));
    }
  };

  const handleUpdateStep = async (index: number, nextStep: ReplayStep) => {
    if (!selected) return;
    const nextSteps = selected.steps.map((s, i) => (i === index ? nextStep : s));
    try {
      await persistRecording({ ...selected, steps: nextSteps }, { silent: true });
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
    }
  };

  const handleMoveStep = async (from: number, to: number) => {
    if (!selected) return;
    const nextSteps = moveStep(selected.steps, from, to);
    try {
      await persistRecording({ ...selected, steps: nextSteps }, { silent: true });
      if (editStepIdx === from) setEditStepIdx(to);
      else if (editStepIdx === to) setEditStepIdx(from);
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
    }
  };

  const handleDeleteStep = async (index: number) => {
    if (!selected) return;
    if (selected.steps.length <= 1) {
      toast(tr("Powtórka musi mieć co najmniej jeden krok. Usuń całą powtórkę albo nagraj ją od nowa."));
      return;
    }
    const previous = selected;
    const nextSteps = selected.steps.filter((_, i) => i !== index);
    try {
      await persistRecording({ ...selected, steps: nextSteps }, { silent: true });
      setEditStepIdx(null);
      setRepickStepIdx(null);
      toast(
        tr("Usunięto krok {n}").replace("{n}", String(index + 1)),
        tr("Cofnij"),
        () => void persistRecording(previous, { silent: true }),
      );
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
    }
  };

  const handleConfirmDelete = async () => {
    if (!selected) return;
    setBusy(true);
    setDialogError("");
    const removed = selected;
    try {
      await client.delete(removed.id);
      setRunMeta(deleteReplayRunMeta(removed.id));
      const remaining = recordings.filter((r) => r.id !== removed.id);
      setRecordings(remaining);
      onCountChange?.(remaining.length);
      setSelectedId(remaining[0]?.id ?? null);
      setMobileDetailOpen(false);
      setDialog(null);
      toast(
        tr("Usunięto powtórkę"),
        tr("Cofnij"),
        () => {
          void persistRecording(removed, { silent: true }).then(() => {
            setSelectedId(removed.id);
          });
        },
      );
    } catch (e) {
      setDialogError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRepickFromStop = (stepIndex: number) => {
    if (!playStatus) return;
    setSelectedId(playStatus.id);
    setMobileDetailOpen(true);
    setEditStepIdx(stepIndex);
    setRepickStepIdx(stepIndex);
  };

  const handleAskAgentFromStop = async (stepIndex: number) => {
    const targetReplay = recordings.find((r) => r.id === playStatus?.id) ?? selected;
    if (!targetReplay) return;
    const step = targetReplay.steps[stepIndex];
    if (!step) return;
    // Privacy rule: pass ONLY this single step's target description + (for browser) control names without field values or passwords.
    let prompt = tr("Pomóż znaleźć nowy element dla kroku powtórki: {summary}")
      .replace("{summary}", stepTargetSummary(step, tr));
    if (targetReplay.engine === "browser" && client.browserControls) {
      try {
        const site =
          step.do === "press" || step.do === "type" || step.do === "select"
            ? (step.target.site && typeof step.target.site === "object" && "at" in step.target.site ? step.target.site.at : undefined)
            : undefined;
        const snap = await client.browserControls(site);
        const names = snap.controls
          .filter((c) => !c.disabled && c.name)
          .slice(0, 25)
          .map((c) => c.name);
        if (names.length > 0) {
          prompt += `\n${tr("Dostępne elementy na stronie ({url}): {list}")
            .replace("{url}", snap.url || site || "")
            .replace("{list}", names.join(", "))}`;
        }
      } catch {
        // Proceed with the single-step summary alone if the browser tab is not open.
      }
    }
    if (onAskAgent) {
      onAskAgent(targetReplay, stepIndex, prompt);
    } else {
      toast(tr("Przekaż agentowi opis tylko tego jednego kroku (bez pozostałych kroków i haseł)."));
    }
  };

  const handleOpenBrowserTab = async () => {
    try {
      await client.openBrowserTab?.();
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
    }
  };

  const activePlaybackReplay = playStatus
    ? recordings.find((r) => r.id === playStatus.id)
    : undefined;

  return (
    <div className="pw-body">
      {recordState.active && (
        <RecordingLiveCard
          state={recordState}
          busy={busy}
          tr={tr}
          onFinish={() => void handleRecordStop(false)}
          onCancel={() => void handleRecordStop(true)}
        />
      )}

      {playStatus && (
        <PlaybackLiveCard
          status={playStatus}
          replay={activePlaybackReplay}
          busy={busy}
          tr={tr}
          onAgree={() => void handlePlayContinue({ agree: true })}
          onDidIt={() => void handlePlayContinue({ didIt: true })}
          onStop={() => void handlePlayStop()}
          onRetry={() => {
            if (activePlaybackReplay) startReplay(activePlaybackReplay);
          }}
          onRepick={handleRepickFromStop}
          onAskAgent={(idx) => void handleAskAgentFromStop(idx)}
          onOpenBrowserTab={() => void handleOpenBrowserTab()}
          onDismiss={() => setPlayStatus(null)}
        />
      )}

      {broken.length > 0 && (
        <p className="pw-warn" role="status">
          <IconLost size={15} />
          <span>
            {tr("Nie udało się wczytać uszkodzonych plików powtórek: {list}").replace("{list}", broken.join(", "))}
          </span>
        </p>
      )}

      {loading && <p role="status" className="muted">{tr("Wczytuję powtórki…")}</p>}

      {!loading && loadError && (
        <div className="card surface stack" role="alert">
          <p>{tr("Nie udało się wczytać powtórek.")}</p>
          <p className="muted">{loadError}</p>
          <button type="button" className="btn-ghost" onClick={() => void refreshList()}>
            {tr("Spróbuj ponownie")}
          </button>
        </div>
      )}

      {!loading && !loadError && recordings.length === 0 && (
        <div className="pw-empty">
          <AgentAvatar id="bot-blob-blue" size={48} state="asleep" />
          <h2>{tr("Pokaż raz, Desk powtórzy")}</h2>
          <p className="muted">
            {tr(
              "Nagraj coś, co klikasz co tydzień: eksport, formularz, raport. Potem uruchomisz to skrótem albo głosem, bez agenta i bez zużywania limitu.",
            )}
          </p>
          <button
            type="button"
            className="btn-primary"
            disabled={recordState.active}
            onClick={() => openRecordIntro(null)}
          >
            <IconRec />
            {tr("Nagraj nową powtórkę")}
          </button>
        </div>
      )}

      {!loading && !loadError && recordings.length > 0 && (
        <div className="pw-cols" data-open={mobileDetailOpen ? "true" : "false"}>
          <div className="pw-list-col">
            <ul className="pw-list" aria-label={tr("Powtórki")}>
              {recordings.map((item) => {
                const isSelected = selected?.id === item.id;
                const last = formatLastRun(runMeta[item.id], tr);
                return (
                  <li key={item.id} className="pw-item" data-on={isSelected ? "true" : undefined}>
                    <button
                      type="button"
                      className="pw-open"
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => {
                        setSelectedId(item.id);
                        setMobileDetailOpen(true);
                        setEditStepIdx(null);
                        setRepickStepIdx(null);
                        setEditingField(null);
                        setFieldError("");
                        setFreshSaved(false);
                      }}
                    >
                      <b>{item.name}</b>
                      <span className="pw-item-meta">
                        {item.origin?.kind === "agent" ? (
                          <span className="badge badge--accent">
                            <IconGlobe size={11} />
                            {tr("Z agenta")}
                          </span>
                        ) : (
                          <span className="badge">{tr("Nagrane ręcznie")}</span>
                        )}
                        <span>
                          {formatStepCount(item.steps.length, tr)} ·{" "}
                          <span className={last.isRose ? "t-rose" : undefined}>{last.text}</span>
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={recordState.active || item.steps.length === 0}
                      aria-label={tr("Uruchom: {name}").replace("{name}", item.name)}
                      title={tr("Uruchom")}
                      onClick={() => startReplay(item)}
                    >
                      <IconPlay />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {selected && (
            <section className="pw-detail" aria-label={selected.name}>
              {mobileDetailOpen && (
                <button
                  type="button"
                  className="btn-quiet pw-back"
                  onClick={() => setMobileDetailOpen(false)}
                >
                  <IconBack />
                  {tr("Wróć do listy")}
                </button>
              )}

              <header className="pw-head">
                <div>
                  {editingField === "name" ? (
                    <div className="pw-name">
                      <input
                        className="field"
                        autoFocus
                        value={nameDraft}
                        aria-label={tr("Nazwa powtórki")}
                        onChange={(e) => setNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleSaveName();
                          } else if (e.key === "Escape") {
                            setEditingField(null);
                          }
                        }}
                      />
                      <button type="button" className="btn-ghost" onClick={() => void handleSaveName()}>
                        {tr("Zapisz")}
                      </button>
                    </div>
                  ) : (
                    <div className="pw-name">
                      <h2>{selected.name}</h2>
                      {selected.origin?.kind === "agent" && (
                        <span className="badge badge--accent">
                          <IconGlobe size={12} />
                          {selected.origin.agent
                            ? tr("Z agenta · {agent}").replace("{agent}", selected.origin.agent)
                            : tr("Z agenta")}
                        </span>
                      )}
                      {selected.engine === "browser" && (
                        <span className="badge">{tr("Przeglądarka (bez modelu)")}</span>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={tr("Zmień nazwę")}
                        title={tr("Zmień nazwę")}
                        onClick={() => {
                          setNameDraft(selected.name);
                          setEditingField("name");
                          setFieldError("");
                        }}
                      >
                        <IconEdit />
                      </button>
                    </div>
                  )}
                  <p className="muted">
                    {formatStepCount(selected.steps.length, tr)} ·{" "}
                    <span className={formatLastRun(runMeta[selected.id], tr).isRose ? "t-rose" : undefined}>
                      {formatLastRun(runMeta[selected.id], tr).text}
                    </span>
                  </p>
                </div>

                <div className="pw-acts">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={recordState.active || selected.steps.length === 0}
                    onClick={() => startReplay(selected)}
                  >
                    <IconPlay />
                    {tr("Uruchom")}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={recordState.active}
                    onClick={() => openRecordIntro(selected.id)}
                  >
                    <IconRec />
                    {tr("Nagraj od nowa")}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost danger"
                    disabled={recordState.active}
                    onClick={() => {
                      setDialogError("");
                      setDialog("delete");
                    }}
                  >
                    {tr("Usuń")}
                  </button>
                </div>
              </header>

              {freshSaved && (
                <p className="pw-fresh" role="status">
                  <IconDone size={15} strokeWidth={2} />
                  <span>
                    {tr("Nagrane. Nadaj nazwę i sprawdź kroki. Haseł i kliknięć w samym Desku nie ma w nagraniu.")}
                  </span>
                </p>
              )}

              <div className="pw-launch">
                <div>
                  <span className="pw-lab">{tr("Skrót")}</span>
                  {editingField === "keys" ? (
                    <>
                      <input
                        className="field"
                        readOnly
                        autoFocus
                        value=""
                        placeholder={tr("Naciśnij skrót…")}
                        aria-label={tr("Skrót")}
                        aria-invalid={fieldError ? "true" : undefined}
                        aria-describedby={fieldError ? "pw-launch-err" : undefined}
                        onKeyDown={(e) => void handleShortcutKeyDown(e)}
                      />
                      <button
                        type="button"
                        className="btn-quiet"
                        onClick={() => {
                          setEditingField(null);
                          setFieldError("");
                        }}
                      >
                        {tr("Anuluj")}
                      </button>
                    </>
                  ) : (
                    <>
                      {selected.keys ? (
                        <kbd className="kbd">{selected.keys}</kbd>
                      ) : (
                        <span className="muted">{tr("brak")}</span>
                      )}
                      <button
                        type="button"
                        className="btn-quiet"
                        aria-label={tr("Zmień skrót")}
                        onClick={() => {
                          setEditingField("keys");
                          setFieldError("");
                        }}
                      >
                        {selected.keys ? tr("Zmień") : tr("Dodaj")}
                      </button>
                    </>
                  )}
                </div>

                <div>
                  <span className="pw-lab">{tr("Głosem")}</span>
                  {editingField === "voice" ? (
                    <>
                      <input
                        className="field"
                        autoFocus
                        value={voiceDraft}
                        placeholder={tr("na przykład: zrób raport")}
                        aria-label={tr("Komenda głosowa")}
                        aria-invalid={fieldError ? "true" : undefined}
                        aria-describedby={fieldError ? "pw-launch-err" : undefined}
                        onChange={(e) => {
                          setVoiceDraft(e.target.value);
                          setFieldError("");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleSaveVoice();
                          } else if (e.key === "Escape") {
                            setEditingField(null);
                            setFieldError("");
                          }
                        }}
                      />
                      <button type="button" className="btn-ghost" onClick={() => void handleSaveVoice()}>
                        {tr("Zapisz")}
                      </button>
                    </>
                  ) : (
                    <>
                      {selected.voice ? (
                        <span className="pw-say">„{selected.voice}”</span>
                      ) : (
                        <span className="muted">{tr("brak")}</span>
                      )}
                      <button
                        type="button"
                        className="btn-quiet"
                        aria-label={tr("Zmień komendę głosową")}
                        onClick={() => {
                          setVoiceDraft(selected.voice ?? "");
                          setEditingField("voice");
                          setFieldError("");
                        }}
                      >
                        {selected.voice ? tr("Zmień") : tr("Dodaj")}
                      </button>
                    </>
                  )}
                </div>

                {fieldError && (
                  <p className="field-err" id="pw-launch-err" role="alert">
                    <IconLost size={14} />
                    {fieldError}
                  </p>
                )}
              </div>

              <h3>{tr("Kroki")}</h3>

              {selected.steps.length === 0 ? (
                <p className="pw-none muted">
                  {tr("Nie ma już żadnego kroku. Nagraj je od nowa albo usuń powtórkę.")}
                </p>
              ) : (
                <ol className="pw-steps">
                  {selected.steps.map((step, i) => {
                    const meta = runMeta[selected.id];
                    const failed =
                      Boolean(meta && !meta.ok && meta.why && meta.why !== "user" && meta.failedStep === i) ||
                      Boolean(
                        playStatus &&
                          playStatus.id === selected.id &&
                          playStatus.turn.turn === "stop" &&
                          playStatus.at === i,
                      );
                    const active = Boolean(
                      playStatus &&
                        playStatus.id === selected.id &&
                        playStatus.turn.turn !== "done" &&
                        playStatus.turn.turn !== "stop" &&
                        playStatus.at === i,
                    );
                    return (
                      <ReplayStepRow
                        key={`${selected.id}-${i}`}
                        step={step}
                        index={i}
                        total={selected.steps.length}
                        open={editStepIdx === i}
                        repickOpen={repickStepIdx === i}
                        failed={failed}
                        active={active}
                        disabled={recordState.active}
                        tr={tr}
                        onToggleOpen={() => {
                          setEditStepIdx((prev) => (prev === i ? null : i));
                          if (editStepIdx === i) setRepickStepIdx(null);
                        }}
                        onToggleRepick={(next) => setRepickStepIdx(next ? i : null)}
                        onUpdate={(nextStep) => void handleUpdateStep(i, nextStep)}
                        onMoveUp={() => void handleMoveStep(i, i - 1)}
                        onMoveDown={() => void handleMoveStep(i, i + 1)}
                        onDelete={() => void handleDeleteStep(i)}
                        loadBrowserControls={
                          selected.engine === "browser" && client.browserControls
                            ? async (site) => (await client.browserControls(site)).controls
                            : undefined
                        }
                      />
                    );
                  })}
                </ol>
              )}
            </section>
          )}
        </div>
      )}

      {dialog === "intro" && (
        <RecordIntroDialog
          permissions={permissions}
          busy={busy}
          error={dialogError}
          tr={tr}
          onOpenSettings={(pane) => {
            void openPermissionSettings(pane)
              .then(() => loadPermissions().then(setPermissions))
              .catch((e) => setDialogError(String(e)));
          }}
          onStart={() => void handleRecordStart()}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog === "before" && selected && (
        <BeforeStartDialog
          replay={selected}
          busy={busy}
          error={dialogError}
          tr={tr}
          onRun={(given) => void runPlayback(selected, given)}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog === "delete" && selected && (
        <DeleteReplayDialog
          replay={selected}
          busy={busy}
          error={dialogError}
          tr={tr}
          onConfirm={() => void handleConfirmDelete()}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
