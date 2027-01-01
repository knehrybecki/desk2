import { assertBrowserPreview } from "./runtime";
import type {
  VoiceDownloadEvent,
  VoiceEvents,
  VoiceFinalEvent,
  VoiceLevelEvent,
  VoiceLiveEngineStatus,
  VoiceLiveEvent,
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
  { id: "tinyasr", name: "TinyASR Polski (pl/cs/sk)", kind: "rozpoznawanie mowy · PL/CS/SK · GPL-3.0", sizeBytes: 34 * MB, recommended: true, state: "ready", progress: 100, error: null },
  { id: "tinyasr-en", name: "TinyASR English (en/es/it/pt)", kind: "rozpoznawanie mowy · EN/ES/IT/PT · GPL-3.0", sizeBytes: 34 * MB, recommended: false, state: "missing", progress: 0, error: null },
  { id: "zonos3", name: "ZONOS3-Mini", kind: "głos agentów · Apache-2.0", sizeBytes: 1_115_817_280, recommended: true, state: "ready", progress: 100, error: null },
  { id: "piper-pl", name: "Piper PL (Gosia)", kind: "głos agentów · MIT", sizeBytes: 67_211_182, recommended: false, state: "missing", progress: 0, error: null },
  { id: "reverb", name: "Reverb-TTS", kind: "głos agentów", sizeBytes: 1_001_636_896, recommended: false, state: "ready", progress: 100, error: null },
];

const liveListeners = new Set<Listener<VoiceLiveEvent>>();
let engineStatus: VoiceLiveEngineStatus = {
  choice: "auto",
  active: "local",
  openaiKey: false,
  geminiKey: false,
  claudeKey: false,
  costUsd: 0,
  computerControl: false,
};
const fixtureKeys = { openai: false, gemini: false, claude: false };

function refreshEngine(): VoiceLiveEngineStatus {
  const online = true;
  let active: VoiceLiveEngineStatus["active"] = "local";
  if (engineStatus.choice === "local") active = "local";
  else if (engineStatus.choice === "openai" && fixtureKeys.openai && online) active = "openai";
  else if (engineStatus.choice === "gemini" && fixtureKeys.gemini && online) active = "gemini";
  else if (engineStatus.choice === "claude" && fixtureKeys.claude && online) active = "claude";
  else if (engineStatus.choice === "auto") {
    if (fixtureKeys.openai) active = "openai";
    else if (fixtureKeys.gemini) active = "gemini";
    else if (fixtureKeys.claude) active = "claude";
  }
  engineStatus = {
    ...engineStatus,
    active,
    openaiKey: fixtureKeys.openai,
    geminiKey: fixtureKeys.gemini,
    claudeKey: fixtureKeys.claude,
  };
  return { ...engineStatus };
}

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
export const voiceFixtureListenLive = (cb: Listener<VoiceLiveEvent>) => (assertBrowserPreview(), subscribe(liveListeners, cb));

export function voiceFixtureEngineStatus(): VoiceLiveEngineStatus {
  assertBrowserPreview();
  return refreshEngine();
}

export function voiceFixtureEngineSet(choice: string): VoiceLiveEngineStatus {
  assertBrowserPreview();
  if (choice === "auto" || choice === "local" || choice === "openai" || choice === "gemini" || choice === "claude") {
    engineStatus = { ...engineStatus, choice };
  }
  return refreshEngine();
}

export function voiceFixtureEngineSetKey(provider: string, key: string): VoiceLiveEngineStatus {
  assertBrowserPreview();
  if (provider === "openai" || provider === "gemini" || provider === "claude") {
    fixtureKeys[provider] = key.trim().length > 0;
  }
  return refreshEngine();
}

export function voiceFixtureEngineClearKey(provider: string): VoiceLiveEngineStatus {
  assertBrowserPreview();
  if (provider === "openai" || provider === "gemini" || provider === "claude") {
    fixtureKeys[provider] = false;
  }
  return refreshEngine();
}

export function voiceFixtureLiveStart(): VoiceLiveEngineStatus {
  assertBrowserPreview();
  const st = refreshEngine();
  for (const cb of liveListeners) cb({ kind: "start", engine: st.active, choice: st.choice });
  return st;
}

export function voiceFixtureLiveStop(): void {
  assertBrowserPreview();
  for (const cb of liveListeners) cb({ kind: "stop" });
}

export function voiceFixtureLiveText(text: string): string {
  assertBrowserPreview();
  return text;
}

export function voiceFixtureModelStatus(): VoiceModelStatus {
  assertBrowserPreview();
  return {
    models: models.map((m) => ({ ...m })),
    activeSttId: "tinyasr",
    activeTtsId: "zonos3",
    tts: { engine: "zonos3", reason: null, zonos3: true, reverb: true, voice: "piotr" },
    stt: { configured: "tinyasr", language: "pl", active: "tinyasr", helperAvailable: true, disabled: false, failures: 0, reason: null },
    legacyModelsBytes: 0,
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
  window.setTimeout(() => finalListeners.forEach((l) => l({ text, language: "pl", durationMs: 1800, holdId, owner: "hold", last: true })), 400);
}
