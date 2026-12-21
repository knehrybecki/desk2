// Global 4-slot voice & screen-click configuration (3 one-click presets + custom slots),
// synced across Start, Settings, Voice, Rozmowa, Bots, Freefall, and "Hej Desk".
import { useEffect, useState } from "react";
import { CLICK_MODELS } from "@/routes/glosModel";

export type DefaultVoiceAgent = "gemini" | "codex" | "claude" | "local";
export type MicTriggerMode = "ptt" | "live";
export type ClickGrounderMode = "hybrid" | "ax" | "subscription";
export type ClickApprovalMode = "ask" | "safe" | "dry-run";
export type TtsOutputMode = "auto" | "piper" | "reverb" | "off";
export type VoicePresetId = "hybrid" | "local" | "subscription" | "custom";

export const VOICE_AGENT_STORAGE_KEY = "desk2.voice.cliAgent";
export const CLICK_MODEL_STORAGE_KEY = "desk2.voice.clickModel";
export const MIC_MODE_STORAGE_KEY = "desk2.voice.micMode";
export const CLICK_GROUNDER_STORAGE_KEY = "desk2.voice.clickGrounder";
export const CLICK_APPROVAL_STORAGE_KEY = "desk2.voice.clickApproval";
export const TTS_MODE_STORAGE_KEY = "desk2.voice.ttsMode";
export const VOICE_DEFAULTS_EVENT = "desk2:voice-defaults-changed";

export interface VoicePipelineConfig {
  micMode: MicTriggerMode;
  voiceAgent: DefaultVoiceAgent;
  clickModelIdx: number;
  clickGrounder: ClickGrounderMode;
  clickApproval: ClickApprovalMode;
  ttsMode: TtsOutputMode;
}

export const VOICE_AGENT_OPTIONS: readonly { id: DefaultVoiceAgent; label: string; hint: string }[] = [
  { id: "gemini", label: "Antigravity", hint: "Natywny głos Google Live (subskrypcja, bez API)" },
  { id: "codex", label: "Codex", hint: "Natywny głos ChatGPT Voice (subskrypcja, bez API)" },
  { id: "claude", label: "Claude", hint: "Claude CLI w tle + szybki Piper PL (subskrypcja)" },
  { id: "local", label: "Lokalny", hint: "Wbudowany serwer Desk · Qwen3-VL-2B + Reverb (offline)" },
];

export const CLICK_MODEL_OPTIONS: readonly { idx: number; label: string; fullName: string }[] = [
  { idx: 0, label: "Claude", fullName: CLICK_MODELS[0] },
  { idx: 1, label: "GPT-6.3", fullName: CLICK_MODELS[1] },
  { idx: 2, label: "GPT-6.1", fullName: CLICK_MODELS[2] },
  { idx: 3, label: "Gemini", fullName: CLICK_MODELS[3] },
  { idx: 4, label: "Lokalny", fullName: CLICK_MODELS[4] },
];

export const MIC_MODE_OPTIONS: readonly { id: MicTriggerMode; label: string; hint: string }[] = [
  { id: "ptt", label: "Klik / Push-to-Talk", hint: "Najlepsze do polskiego — kliknij lub przytrzymaj mikrofon (zero echa)" },
  { id: "live", label: "Ciągły Live", hint: "Rozmowa bez klikania — najlepiej działa z Antigravity i Codex" },
];

export const CLICK_GROUNDER_OPTIONS: readonly { id: ClickGrounderMode; label: string; hint: string }[] = [
  { id: "hybrid", label: "AX + Lokalny 2B", hint: "Natywne AX (0 ms) + lokalny Qwen3-VL-2B (~150 ms, zero API)" },
  { id: "ax", label: "Tylko AX (0 ms)", hint: "Wyłącznie drzewko dostępności macOS bez modelu wizyjnego" },
  { id: "subscription", label: "AX + Subskrypcja", hint: "AX + analiza zrzutu ekranu przez wybranego agenta" },
];

export const CLICK_APPROVAL_OPTIONS: readonly { id: ClickApprovalMode; label: string; hint: string }[] = [
  { id: "ask", label: "Zawsze pytaj", hint: "Wskazuje cel na ekranie i klika dopiero po Twoim Enter / „kliknij”" },
  { id: "safe", label: "Pytaj przy wpisywaniu", hint: "Bezpieczne kliknięcia wykonuje od razu, wpisywanie potwierdzasz" },
  { id: "dry-run", label: "Tylko podgląd", hint: "Pokazuje kursorem gdzie kliknąć, ale sam nigdy nie klika" },
];

export const TTS_MODE_OPTIONS: readonly { id: TtsOutputMode; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Natywny głos subskrypcji, Reverb dla Lokalnego, Piper dla Claude" },
  { id: "piper", label: "Piper PL", hint: "Ultra-szybki lokalny polski głos (< 50 ms, MIT)" },
  { id: "reverb", label: "Reverb-TTS", hint: "Neuralny lokalny głos na Mac GPU" },
  { id: "off", label: "Tylko tekst", hint: "Bez odczytywania odpowiedzi głosem" },
];

export const VOICE_PRESETS: readonly {
  id: Exclude<VoicePresetId, "custom">;
  label: string;
  badge: string;
  desc: string;
  config: VoicePipelineConfig;
}[] = [
  {
    id: "hybrid",
    label: "Hybryda",
    badge: "Zalecane",
    desc: "Rozmowa przez Antigravity (subskrypcja), klikanie AX + Lokalny 2B, mikrofon Push-to-Talk.",
    config: {
      micMode: "ptt",
      voiceAgent: "gemini",
      clickModelIdx: 4,
      clickGrounder: "hybrid",
      clickApproval: "ask",
      ttsMode: "auto",
    },
  },
  {
    id: "local",
    label: "100% Lokalny",
    badge: "Offline",
    desc: "Whisper Turbo PL + Serwer Desk 2B + AX/2B + Reverb-TTS. Zero chmury i zero API.",
    config: {
      micMode: "ptt",
      voiceAgent: "local",
      clickModelIdx: 4,
      clickGrounder: "hybrid",
      clickApproval: "ask",
      ttsMode: "reverb",
    },
  },
  {
    id: "subscription",
    label: "Pełna Subskrypcja",
    badge: "Live",
    desc: "Ciągła rozmowa Antigravity Live + widzenie i klikanie przez subskrypcję (zero kluczy API).",
    config: {
      micMode: "live",
      voiceAgent: "gemini",
      clickModelIdx: 3,
      clickGrounder: "subscription",
      clickApproval: "ask",
      ttsMode: "auto",
    },
  },
];

function emitChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(VOICE_DEFAULTS_EVENT));
  }
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch { /* ignore */ }
  emitChanged();
}

export function getDefaultVoiceAgent(): DefaultVoiceAgent {
  const raw = readStorage(VOICE_AGENT_STORAGE_KEY);
  return raw === "gemini" || raw === "codex" || raw === "claude" || raw === "local" ? raw : "gemini";
}

export function setDefaultVoiceAgent(agent: DefaultVoiceAgent): void {
  writeStorage(VOICE_AGENT_STORAGE_KEY, agent);
}

export function getDefaultClickModelIdx(): number {
  const raw = readStorage(CLICK_MODEL_STORAGE_KEY);
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < CLICK_MODELS.length ? n : 4;
}

export function setDefaultClickModelIdx(idx: number): void {
  const safe = Math.max(0, Math.min(CLICK_MODELS.length - 1, Math.round(idx)));
  writeStorage(CLICK_MODEL_STORAGE_KEY, String(safe));
}

export function getMicTriggerMode(): MicTriggerMode {
  return readStorage(MIC_MODE_STORAGE_KEY) === "live" ? "live" : "ptt";
}

export function setMicTriggerMode(mode: MicTriggerMode): void {
  writeStorage(MIC_MODE_STORAGE_KEY, mode);
}

export function getClickGrounderMode(): ClickGrounderMode {
  const raw = readStorage(CLICK_GROUNDER_STORAGE_KEY);
  return raw === "ax" || raw === "subscription" || raw === "hybrid" ? raw : "hybrid";
}

export function setClickGrounderMode(mode: ClickGrounderMode): void {
  writeStorage(CLICK_GROUNDER_STORAGE_KEY, mode);
}

export function getClickApprovalMode(): ClickApprovalMode {
  const raw = readStorage(CLICK_APPROVAL_STORAGE_KEY);
  return raw === "safe" || raw === "dry-run" || raw === "ask" ? raw : "ask";
}

export function setClickApprovalMode(mode: ClickApprovalMode): void {
  writeStorage(CLICK_APPROVAL_STORAGE_KEY, mode);
}

export function getTtsOutputMode(): TtsOutputMode {
  const raw = readStorage(TTS_MODE_STORAGE_KEY);
  return raw === "piper" || raw === "reverb" || raw === "off" || raw === "auto" ? raw : "auto";
}

export function setTtsOutputMode(mode: TtsOutputMode): void {
  writeStorage(TTS_MODE_STORAGE_KEY, mode);
}

export function resolveTtsEngineForAgent(agent: string): "reverb" | "piper" | null {
  const mode = getTtsOutputMode();
  if (mode === "off") return null;
  if (mode === "piper") return "piper";
  if (mode === "reverb") return "reverb";
  return agent === "local" ? "reverb" : "piper";
}

export function getVoicePipelineConfig(): VoicePipelineConfig {
  return {
    micMode: getMicTriggerMode(),
    voiceAgent: getDefaultVoiceAgent(),
    clickModelIdx: getDefaultClickModelIdx(),
    clickGrounder: getClickGrounderMode(),
    clickApproval: getClickApprovalMode(),
    ttsMode: getTtsOutputMode(),
  };
}

export function detectVoicePreset(cfg: VoicePipelineConfig): VoicePresetId {
  for (const p of VOICE_PRESETS) {
    const c = p.config;
    if (
      cfg.micMode === c.micMode &&
      cfg.voiceAgent === c.voiceAgent &&
      cfg.clickModelIdx === c.clickModelIdx &&
      cfg.clickGrounder === c.clickGrounder &&
      cfg.ttsMode === c.ttsMode
    ) {
      return p.id;
    }
  }
  return "custom";
}

export function applyVoicePreset(presetId: Exclude<VoicePresetId, "custom">): void {
  const preset = VOICE_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  const c = preset.config;
  try {
    localStorage.setItem(MIC_MODE_STORAGE_KEY, c.micMode);
    localStorage.setItem(VOICE_AGENT_STORAGE_KEY, c.voiceAgent);
    localStorage.setItem(CLICK_MODEL_STORAGE_KEY, String(c.clickModelIdx));
    localStorage.setItem(CLICK_GROUNDER_STORAGE_KEY, c.clickGrounder);
    localStorage.setItem(CLICK_APPROVAL_STORAGE_KEY, c.clickApproval);
    localStorage.setItem(TTS_MODE_STORAGE_KEY, c.ttsMode);
    localStorage.setItem("desk2.hybrid.grounder", c.clickGrounder === "hybrid" ? "1" : "0");
  } catch { /* ignore */ }
  emitChanged();
}

export function useVoiceDefaults() {
  const [config, setConfig] = useState<VoicePipelineConfig>(getVoicePipelineConfig);

  useEffect(() => {
    const sync = () => setConfig(getVoicePipelineConfig());
    window.addEventListener(VOICE_DEFAULTS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(VOICE_DEFAULTS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return {
    ...config,
    preset: detectVoicePreset(config),
    applyPreset: (id: Exclude<VoicePresetId, "custom">) => {
      applyVoicePreset(id);
      setConfig(getVoicePipelineConfig());
    },
    setVoiceAgent: (next: DefaultVoiceAgent) => {
      setDefaultVoiceAgent(next);
      setConfig(getVoicePipelineConfig());
    },
    setClickModelIdx: (next: number) => {
      setDefaultClickModelIdx(next);
      setConfig(getVoicePipelineConfig());
    },
    setMicMode: (next: MicTriggerMode) => {
      setMicTriggerMode(next);
      setConfig(getVoicePipelineConfig());
    },
    setClickGrounder: (next: ClickGrounderMode) => {
      setClickGrounderMode(next);
      setConfig(getVoicePipelineConfig());
    },
    setClickApproval: (next: ClickApprovalMode) => {
      setClickApprovalMode(next);
      setConfig(getVoicePipelineConfig());
    },
    setTtsMode: (next: TtsOutputMode) => {
      setTtsOutputMode(next);
      setConfig(getVoicePipelineConfig());
    },
  };
}
