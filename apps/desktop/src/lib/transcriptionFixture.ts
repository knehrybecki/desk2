import { assertBrowserPreview } from "./runtime";
import { canRunSummary, normalizeSearch } from "./transcriptionModel";
import type {
  McpPlanItem,
  TranscriptionAnswer,
  TranscriptionAudioSource,
  TranscriptionListItem,
  TranscriptionLiveStatus,
  TranscriptionRecord,
  TranscriptionSettings,
  TranscriptionSummaryAgent,
  TranscriptionTaskStatus,
} from "@desk2/protocol";

/** Browser-only fixture for live transcription preview outside Tauri. */
type Listener = (status: TranscriptionLiveStatus) => void;
const listeners = new Set<Listener>();

let settings: TranscriptionSettings = {
  privacyAccepted: false,
  retentionDays: 30,
  saveAudio: false,
  diarize: true,
  defaultSource: "micAndSystem",
  defaultProjectPath: null,
};

let records: TranscriptionRecord[] = [
  {
    id: "tr-demo-1",
    title: "Planowanie wydania 2.0",
    createdMs: Date.now() - 2 * 3600_000,
    durationMs: 184_000,
    source: "micAndSystem",
    projectPath: null,
    markdownPath: "~/.desk/transcriptions/tr-demo-1.md",
    audioPath: null,
    speakers: { me: "Ja", speaker_1: "Anna" },
    segments: [
      { id: 1, startMs: 0, endMs: 12_000, speakerId: "me", channel: "mic", text: "Ustaliliśmy, że transkrypcja zostaje domyślnie offline." },
      { id: 2, startMs: 13_000, endMs: 28_000, speakerId: "speaker_1", channel: "system", text: "Czy musimy też zapisywać plik audio? Nie, sam Markdown wystarczy." },
      { id: 3, startMs: 30_000, endMs: 46_000, speakerId: "speaker_1", channel: "system", text: "Trzeba przygotować testy diarizacji do piątku." },
    ],
    summary: {
      overview: "Ustalono zasady działania lokalnej transkrypcji offline bez domyślnego zapisu plików audio.",
      decisions: ["Transkrypcja działa domyślnie lokalnie i zapisuje wyłącznie Markdown."],
      tasks: [
        { id: "task-1", owner: "Anna", title: "Przygotować testy diarizacji do piątku.", due: "piątek", status: "open" },
      ],
      openQuestions: ["Czy musimy też zapisywać plik audio?"],
      modelUsed: "local-extractive (offline)",
      generatedMs: Date.now() - 110 * 60_000,
    },
    saved: true,
  },
];

let status: TranscriptionLiveStatus = {
  phase: "idle",
  sessionId: null,
  title: "",
  source: "micAndSystem",
  diarize: true,
  saveAudio: false,
  projectPath: null,
  startedMs: 0,
  elapsedMs: 0,
  paused: false,
  partialText: "",
  partialChannel: "",
  segments: [],
  speakers: {},
  chunkCount: 0,
  droppedChunks: 0,
  audioWarning: null,
  lastRecordId: "tr-demo-1",
  systemAudio: {
    supported: true,
    backend: "ScreenCaptureKit (podgląd WWW)",
    note: "Podgląd w przeglądarce: dźwięk systemu jest symulowany.",
  },
};

let timer: number | null = null;

function emit(): void {
  const snap = { ...status, segments: [...status.segments], speakers: { ...status.speakers } };
  listeners.forEach((cb) => cb(snap));
}

export function trFixtureListen(cb: Listener): () => void {
  assertBrowserPreview();
  const own: Listener = (s) => cb(s);
  listeners.add(own);
  return () => {
    listeners.delete(own);
  };
}

export function trFixtureStatus(): TranscriptionLiveStatus {
  assertBrowserPreview();
  return { ...status, segments: [...status.segments], speakers: { ...status.speakers } };
}

export function trFixtureSettings(): TranscriptionSettings {
  assertBrowserPreview();
  return { ...settings };
}

export function trFixtureSetSettings(next: TranscriptionSettings): TranscriptionSettings {
  assertBrowserPreview();
  settings = { ...next };
  return { ...settings };
}

let startConsent = false;

export function trFixtureAcceptPrivacy(): TranscriptionSettings {
  assertBrowserPreview();
  settings = { ...settings, privacyAccepted: true };
  startConsent = true;
  return { ...settings };
}

export function trFixtureStart(opts?: {
  title?: string;
  source?: TranscriptionAudioSource;
  diarize?: boolean;
  saveAudio?: boolean;
  projectPath?: string | null;
}): TranscriptionLiveStatus {
  assertBrowserPreview();
  const consent = startConsent;
  startConsent = false;
  if (!consent) {
    throw new Error("Najpierw zaakceptuj przypomnienie o prywatności.");
  }
  const now = Date.now();
  const id = `tr-live-${now}`;
  status = {
    ...status,
    phase: "recording",
    sessionId: id,
    title: opts?.title?.trim() || "Spotkanie na żywo",
    source: opts?.source ?? settings.defaultSource,
    diarize: opts?.diarize ?? settings.diarize,
    saveAudio: opts?.saveAudio ?? settings.saveAudio,
    projectPath: opts?.projectPath ?? settings.defaultProjectPath,
    startedMs: now,
    elapsedMs: 0,
    paused: false,
    partialText: "Słucham rozmowy…",
    partialChannel: "mic",
    segments: [],
    speakers: { me: "Ja" },
    chunkCount: 0,
    droppedChunks: 0,
    audioWarning: null,
  };
  if (timer !== null) window.clearInterval(timer);
  timer = window.setInterval(() => {
    if (status.phase !== "recording") return;
    status.elapsedMs += 1000;
    if (status.elapsedMs === 3000) {
      status.segments = [
        ...status.segments,
        { id: 1, startMs: 0, endMs: 3000, speakerId: "me", channel: "mic", text: "Sprawdzamy nowy tryb transkrypcji na żywo." },
      ];
      status.chunkCount = 1;
      status.partialText = "";
    }
    emit();
  }, 1000);
  emit();
  return trFixtureStatus();
}

export function trFixturePause(): TranscriptionLiveStatus {
  assertBrowserPreview();
  if (status.phase === "recording") {
    status.phase = "paused";
    status.paused = true;
    emit();
  }
  return trFixtureStatus();
}

export function trFixtureResume(): TranscriptionLiveStatus {
  assertBrowserPreview();
  if (status.phase === "paused") {
    status.phase = "recording";
    status.paused = false;
    emit();
  }
  return trFixtureStatus();
}

export function trFixtureStop(): TranscriptionRecord {
  assertBrowserPreview();
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
  const rec: TranscriptionRecord = {
    id: status.sessionId || `tr-${Date.now()}`,
    title: status.title || "Transkrypcja",
    createdMs: status.startedMs || Date.now(),
    durationMs: status.elapsedMs,
    source: status.source,
    projectPath: status.projectPath,
    markdownPath: `~/.desk/transcriptions/${status.sessionId || "demo"}.md`,
    audioPath: status.saveAudio ? `~/.desk/transcriptions/${status.sessionId || "demo"}.wav` : null,
    speakers: { ...status.speakers },
    segments: [...status.segments],
    summary: {
      overview: status.segments[0]?.text || "Brak rozpoznanej mowy.",
      decisions: [],
      tasks: [],
      openQuestions: [],
      modelUsed: "local-extractive (offline)",
      generatedMs: Date.now(),
    },
    saved: false,
  };
  records = [rec, ...records];
  status = {
    ...status,
    phase: "idle",
    sessionId: null,
    paused: false,
    partialText: "",
    lastRecordId: rec.id,
  };
  emit();
  return rec;
}

export function trFixtureList(query?: string): TranscriptionListItem[] {
  assertBrowserPreview();
  const q = normalizeSearch(query ?? "");
  return records
    .filter((r) => {
      if (!q) return true;
      const hay = normalizeSearch(
        [r.title, r.summary?.overview ?? "", ...r.segments.map((s) => s.text)].join(" "),
      );
      return hay.includes(q);
    })
    .map((r) => ({
      id: r.id,
      title: r.title,
      createdMs: r.createdMs,
      durationMs: r.durationMs,
      source: r.source,
      projectPath: r.projectPath,
      segmentCount: r.segments.length,
      speakerCount: Object.keys(r.speakers).length,
      hasSummary: Boolean(r.summary),
      taskCount: r.summary?.tasks.length ?? 0,
      snippet: r.summary?.overview || r.segments[0]?.text || "",
    }));
}

export function trFixtureGet(id: string): TranscriptionRecord {
  assertBrowserPreview();
  const found = records.find((r) => r.id === id);
  if (!found) throw new Error(`Nie znaleziono: ${id}`);
  return found;
}

export function trFixtureRenameSpeaker(id: string, speakerId: string, name: string): TranscriptionRecord {
  assertBrowserPreview();
  const rec = trFixtureGet(id);
  rec.speakers = { ...rec.speakers, [speakerId]: name.trim() };
  if (status.sessionId === id) {
    status.speakers = { ...rec.speakers };
    emit();
  }
  return { ...rec };
}

export function trFixtureUpdateTitle(id: string, title: string): TranscriptionRecord {
  assertBrowserPreview();
  const rec = trFixtureGet(id);
  rec.title = title.trim();
  return { ...rec };
}

export function trFixtureSetTaskStatus(id: string, taskId: string, next: TranscriptionTaskStatus): TranscriptionRecord {
  assertBrowserPreview();
  const rec = trFixtureGet(id);
  if (rec.summary) {
    rec.summary = {
      ...rec.summary,
      tasks: rec.summary.tasks.map((t) => (t.id === taskId ? { ...t, status: next } : t)),
    };
  }
  return { ...rec };
}

export function trFixtureSummarize(id: string, agent: TranscriptionSummaryAgent, allowCloud: boolean): TranscriptionRecord {
  assertBrowserPreview();
  if (!canRunSummary(agent, allowCloud)) {
    throw new Error("Podsumowanie przez model w chmurze wymaga wyraźnej zgody.");
  }
  const rec = trFixtureGet(id);
  rec.summary = {
    overview: rec.segments.map((s) => s.text).join(" ") || "Brak mowy.",
    decisions: ["Ustalono lokalny zapis transkrypcji."],
    tasks: rec.summary?.tasks ?? [],
    openQuestions: rec.summary?.openQuestions ?? [],
    modelUsed: agent === "local" ? "local-extractive (offline)" : `${agent} (podgląd)`,
    generatedMs: Date.now(),
  };
  return { ...rec };
}

export function trFixtureAsk(id: string, question: string, agent: TranscriptionSummaryAgent, allowCloud: boolean): TranscriptionAnswer {
  assertBrowserPreview();
  if (!canRunSummary(agent, allowCloud)) {
    throw new Error("Pytanie do modelu w chmurze wymaga wyraźnej zgody.");
  }
  const rec = trFixtureGet(id);
  const first = rec.segments[0];
  return {
    answer: first ? `[00:00] ${first.text}` : `Brak odpowiedzi dla: ${question}`,
    modelUsed: agent === "local" ? "local-extractive (offline)" : `${agent} (podgląd)`,
    citations: first ? ["00:00"] : [],
  };
}

export function trFixtureSaveToProject(id: string, projectPath: string): TranscriptionRecord {
  assertBrowserPreview();
  const rec = trFixtureGet(id);
  rec.projectPath = projectPath;
  rec.saved = true;
  return { ...rec };
}

export function trFixtureAppendNote(id: string, taskId: string, projectPath: string): string {
  assertBrowserPreview();
  trFixtureSetTaskStatus(id, taskId, "notes");
  return `${projectPath}/.desk/notes.md`;
}

export function trFixtureCreatePlanTask(id: string, taskId: string, projectPath: string): McpPlanItem {
  assertBrowserPreview();
  const rec = trFixtureGet(id);
  const task = rec.summary?.tasks.find((t) => t.id === taskId);
  trFixtureSetTaskStatus(id, taskId, "task");
  return {
    id: `plan-demo-${Date.now()}`,
    projectPath,
    title: task?.title ?? "Zadanie",
    notes: `Z transkrypcji: ${rec.title}`,
    status: "open",
    createdBy: "transcription",
    createdMs: Date.now(),
  };
}

export function trFixtureDelete(id: string): void {
  assertBrowserPreview();
  records = records.filter((r) => r.id !== id);
}
