import { assertBrowserPreview } from "./runtime";
import type {
  VoiceDownloadEvent,
  VoiceEvents,
  VoiceFinalEvent,
  VoiceLevelEvent,
  VoiceModelInfo,
  VoiceModelStatus,
  VoicePartialEvent,
  VoiceShortcut,
  VoiceStartOptions,
} from "@desk2/protocol";

/** Browser stand-in for the voice backend: simulates `voice_*` commands and `voice://*` events outside Tauri. */
type Listener<T> = (e: T) => void;

const levelListeners = new Set<Listener<VoiceLevelEvent>>();
const partialListeners = new Set<Listener<VoicePartialEvent>>();
const finalListeners = new Set<Listener<VoiceFinalEvent>>();
const downloadListeners = new Set<Listener<VoiceDownloadEvent>>();
const stateListeners = new Set<Listener<VoiceEvents["voice://state"]>>();

const MB = 1024 * 1024;
const models: VoiceModelInfo[] = [
  { id: "parakeet", name: "Parakeet TDT v3", kind: "rozpoznawanie mowy", sizeBytes: 740 * MB, recommended: true, state: "ready", progress: 100, error: null },
  { id: "reverb", name: "Reverb-TTS", kind: "głos agentów", sizeBytes: 307 * MB, recommended: true, state: "ready", progress: 100, error: null },
  { id: "tiny", name: "Whisper Tiny", kind: "rozpoznawanie mowy", sizeBytes: 46 * MB, recommended: false, state: "missing", progress: 0, error: null },
  { id: "turbo", name: "Whisper Large v3 Turbo", kind: "rozpoznawanie mowy", sizeBytes: 886 * MB, recommended: false, state: "missing", progress: 0, error: null },
  { id: "mlx", name: "Mały model rozmowy (MLX, 4B)", kind: "odpowiedzi", sizeBytes: Math.round(2.4 * 1024 * MB), recommended: false, state: "missing", progress: 0, error: null },
];

let running = false;
let levelTimer: number | null = null;
const speechTimers: number[] = [];
const dlTimers = new Map<string, number>();

function subscribe<T>(set: Set<Listener<T>>, cb: Listener<T>): () => void {
  const own: Listener<T> = (e) => cb(e); // a Set would merge duplicate callbacks under React StrictMode
  set.add(own);
  return () => {
    set.delete(own);
  };
}

export const voiceFixtureListenLevel = (cb: Listener<VoiceLevelEvent>) => (assertBrowserPreview(), subscribe(levelListeners, cb));
export const voiceFixtureListenPartial = (cb: Listener<VoicePartialEvent>) => (assertBrowserPreview(), subscribe(partialListeners, cb));
export const voiceFixtureListenFinal = (cb: Listener<VoiceFinalEvent>) => (assertBrowserPreview(), subscribe(finalListeners, cb));
export const voiceFixtureListenState = (cb: Listener<VoiceEvents["voice://state"]>) => (assertBrowserPreview(), subscribe(stateListeners, cb));
export const voiceFixtureListenDownload = (cb: Listener<VoiceDownloadEvent>) => (assertBrowserPreview(), subscribe(downloadListeners, cb));

export function voiceFixtureModelStatus(): VoiceModelStatus {
  assertBrowserPreview();
  return {
    models: models.map((m) => ({ ...m })),
    activeSttId: "parakeet",
    activeTtsId: "reverb",
    running,
  };
}

export function voiceFixtureStart(opts?: VoiceStartOptions): void {
  assertBrowserPreview();
  voiceFixtureStop();
  running = true;
  const language = opts?.language ?? "pl-PL";
  const wake = opts?.wakeWord?.trim() || "desk";
  const phrase = `${wake}, napisz nowego maila do Ani`;
  const words = phrase.split(" ");

  let tick = 0;
  levelTimer = window.setInterval(() => {
    tick++;
    const level = Math.min(1, Math.max(0.08, 0.25 + 0.55 * Math.abs(Math.sin(tick * 0.7))));
    const ev: VoiceLevelEvent = { level, rms: +(level * 0.08).toFixed(4), muted: false };
    levelListeners.forEach((l) => l(ev));
  }, 120);

  words.forEach((_, i) => {
    const partialText = words.slice(0, i + 1).join(" ");
    speechTimers.push(
      window.setTimeout(() => {
        if (!running) return;
        const ev: VoicePartialEvent = { text: partialText, language };
        partialListeners.forEach((l) => l(ev));
      }, 350 + i * 260),
    );
  });

  speechTimers.push(
    window.setTimeout(() => {
      if (!running) return;
      const ev: VoiceFinalEvent = { text: phrase, language, durationMs: 350 + words.length * 260 };
      finalListeners.forEach((l) => l(ev));
      voiceFixtureStop();
    }, 350 + words.length * 260 + 420),
  );
}

export function voiceFixtureStop(): void {
  assertBrowserPreview();
  running = false;
  if (levelTimer !== null) {
    window.clearInterval(levelTimer);
    levelTimer = null;
  }
  while (speechTimers.length > 0) {
    const id = speechTimers.pop();
    if (id !== undefined) window.clearTimeout(id);
  }
}

export function voiceFixtureModelDownload(modelId: string): void {
  assertBrowserPreview();
  const model = models.find((m) => m.id === modelId);
  if (!model || model.state === "ready" || dlTimers.has(modelId)) return;
  model.state = "downloading";
  model.progress = 0;
  model.error = null;
  const emit = (done: boolean) => {
    const ev: VoiceDownloadEvent = {
      modelId: model.id,
      downloadedBytes: Math.round((model.sizeBytes * model.progress) / 100),
      totalBytes: model.sizeBytes,
      percent: model.progress,
      done,
      error: null,
    };
    downloadListeners.forEach((l) => l(ev));
  };
  emit(false);
  const timer = window.setInterval(() => {
    model.progress = Math.min(100, model.progress + 12);
    const done = model.progress >= 100;
    if (done) {
      model.state = "ready";
      window.clearInterval(timer);
      dlTimers.delete(modelId);
    }
    emit(done);
  }, 380);
  dlTimers.set(modelId, timer);
}

export function voiceFixtureModelCancel(modelId?: string): void {
  assertBrowserPreview();
  for (const [id, timer] of dlTimers) {
    if (modelId !== undefined && id !== modelId) continue;
    window.clearInterval(timer);
    dlTimers.delete(id);
    const model = models.find((m) => m.id === id);
    if (model) {
      model.state = "missing";
      model.progress = 0;
      const ev: VoiceDownloadEvent = {
        modelId: id,
        downloadedBytes: 0,
        totalBytes: model.sizeBytes,
        percent: 0,
        done: true,
        error: "Pobieranie przerwano",
      };
      downloadListeners.forEach((l) => l(ev));
    }
  }
}

let shortcut = "auto";

const activeShortcut = (): string | null => (shortcut === "off" ? null : shortcut === "auto" ? "Fn" : shortcut);

export function voiceFixtureShortcut(): VoiceShortcut {
  assertBrowserPreview();
  return { shortcut, active: activeShortcut() };
}

export function voiceFixtureSetShortcut(next: string): VoiceShortcut {
  assertBrowserPreview();
  shortcut = next.trim() || "auto";
  return voiceFixtureShortcut();
}

let fixtureHoldId = 0;

/** Simulates holding Fn: `voice://state` held on press, and on release a final for the question. */
export function voiceFixtureHold(down: boolean): void {
  assertBrowserPreview();
  const holdId = down ? ++fixtureHoldId : fixtureHoldId;
  stateListeners.forEach((l) => l({ listening: down, held: true, holdId, owner: "hold" }));
  if (down) return;
  const text = "Dlaczego ten test nie przechodzi?";
  window.setTimeout(() => finalListeners.forEach((l) => l({ text, language: "pl", durationMs: 1800, holdId, owner: "hold" })), 400);
}
