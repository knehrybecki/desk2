// Global 4-slot voice & screen-click configuration (3 one-click presets + custom slots),
// synced across Start, Settings, Voice, Rozmowa, Bots, the bar over the system, and "Hej Desk".
import { useEffect, useState, useSyncExternalStore } from "react";
import { CHAT_MODELS } from "./chatCatalog";
import { SCREEN_MODEL } from "./screenLive";

export type DefaultVoiceAgent = "gemini" | "codex" | "claude" | "local";
export type MicTriggerMode = "ptt" | "live";
export type ClickGrounderMode = "hybrid" | "ax" | "subscription";
export type ClickApprovalMode = "ask" | "safe" | "free" | "dry-run";
export type TtsOutputMode = "auto" | "piper" | "reverb" | "off";
export type VoicePresetId = "claude" | "hybrid" | "local" | "subscription" | "custom";
export type DictationProvider = "claude" | "antigravity" | "codex" | "local";

export const VOICE_AGENT_STORAGE_KEY = "desk2.voice.cliAgent";
export const CLICK_MODEL_STORAGE_KEY = "desk2.voice.clickModel";
export const MIC_MODE_STORAGE_KEY = "desk2.voice.micMode";
export const CLICK_GROUNDER_STORAGE_KEY = "desk2.voice.clickGrounder";
export const CLICK_APPROVAL_STORAGE_KEY = "desk2.voice.clickApproval";
export const TTS_MODE_STORAGE_KEY = "desk2.voice.ttsMode";
export const GLOBAL_DICTATION_STORAGE_KEY = "desk2.voice.globalDictation";
export const DICTATION_PROVIDER_STORAGE_KEY = "desk2.voice.dictationProvider";
const LOCAL_AIM_STORAGE_KEY = "desk2.hybrid.grounder";
const START_SET_STORAGE_KEY = "desk2.voice.startSet";
export const VOICE_DEFAULTS_EVENT = "desk2:voice-defaults-changed";

export const DICTATION_PROVIDER_OPTIONS: readonly {
  id: DictationProvider;
  label: string;
  agentId: string;
  hint: string;
  requiresAnyAgent?: readonly string[];
}[] = [
  {
    id: "claude",
    label: "Claude (natywne /voice, zalecane)",
    agentId: "claude",
    hint: "Natywne dyktowanie Claude Code z Twojej subskrypcji (bez naszego czyszczenia, bez API)",
    requiresAnyAgent: ["claude"],
  },
  {
    id: "antigravity",
    label: "Antigravity (natywne /voice dictate)",
    agentId: "antigravity",
    hint: "Natywne dyktowanie Antigravity CLI z Twojej subskrypcji Google (bez naszego czyszczenia, bez API)",
    requiresAnyAgent: ["agy", "antigravity", "gemini"],
  },
  {
    id: "codex",
    label: "Codex (natywne dyktowanie)",
    agentId: "codex",
    hint: "Natywne dyktowanie Codex / ChatGPT z Twojej subskrypcji (bez naszego czyszczenia, bez API)",
    requiresAnyAgent: ["codex"],
  },
  {
    id: "local",
    label: "Lokalny (Whisper Turbo PL)",
    agentId: "local",
    hint: "Wbudowany Whisper Large-v3-Turbo PL offline na tym Macu. Szybki, ale gubi krótkie słowa, na przykład „tak”",
  },
];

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
  { id: "claude", label: "Claude", hint: "Rozmawia własnym głosem (subskrypcja, bez API)" },
  { id: "local", label: "Lokalny", hint: "Wbudowany serwer Desk · Qwen3-VL-2B + Reverb (offline)" },
];

const CLAUDE_CLICK_MODEL = 0;
const LOCAL_CLICK_MODEL = 4;

/** Only Claude gets a picture of the screen (see screenLive.ts), so 1 to 3, which were GPT and Gemini, could never click. */
export const CLICK_MODEL_OPTIONS: readonly { idx: number; label: string; fullName: string }[] = [
  { idx: CLAUDE_CLICK_MODEL, label: "Claude", fullName: `Claude ${CHAT_MODELS[SCREEN_MODEL].name}` },
  { idx: LOCAL_CLICK_MODEL, label: "Lokalny", fullName: "Lokalny (Serwer Desk) · ekran ogląda Claude" },
];

export const MIC_MODE_OPTIONS: readonly { id: MicTriggerMode; label: string; hint: string }[] = [
  { id: "live", label: "Ciągły (bez klikania)", hint: "Mikrofon włącza się sam po otwarciu rozmowy albo paska Desk, mówisz kiedy chcesz" },
  { id: "ptt", label: "Klik / Push-to-Talk", hint: "Mikrofon aktywny tylko po kliknięciu lub przytrzymaniu przycisku" },
];

export const CLICK_GROUNDER_OPTIONS: readonly { id: ClickGrounderMode; label: string; hint: string; recommended?: true }[] = [
  { id: "hybrid", label: "AX + Lokalny 2B", hint: "Mały model lokalny poprawia miejsce kliknięcia. Zawodny: w próbie trafił 1 raz na 8, około 1,2 s na kliknięcie" },
  { id: "ax", label: "Tylko AX (0 ms)", hint: "Wyłącznie drzewko dostępności macOS bez modelu wizyjnego" },
  { id: "subscription", label: "AX + Subskrypcja", hint: "Miejsce kliknięcia wskazuje Claude. W próbie trafił 6 razy na 6, około 1,5 s na krok", recommended: true },
];

export const CLICK_APPROVAL_OPTIONS: readonly { id: ClickApprovalMode; label: string; hint: string }[] = [
  { id: "ask", label: "Zawsze pytaj", hint: "Mówi, co chce kliknąć lub wpisać, i robi to dopiero po Twojej zgodzie: przyciskiem albo głosem" },
  { id: "safe", label: "Pytaj przy wpisywaniu", hint: "Bezpieczne kliknięcia wykonuje od razu, wpisywanie potwierdzasz" },
  { id: "free", label: "Bez pytania", hint: "Klika, pisze i otwiera aplikacje od razu. Zatrzymasz go przyciskiem Stop albo dwa razy Esc" },
  { id: "dry-run", label: "Tylko podgląd", hint: "Pokazuje kursorem gdzie kliknąć, ale sam nigdy nie klika" },
];

export const TTS_MODE_OPTIONS: readonly { id: TtsOutputMode; label: string; hint: string; recommended?: true }[] = [
  { id: "auto", label: "Auto", hint: "W rozmowie własny głos Claude, Codexa i Antigravity, a Reverb, gdy dzwoni agent, i dla Lokalnego. Resztę czyta Piper", recommended: true },
  { id: "piper", label: "Piper PL", hint: "Ultra-szybki lokalny polski głos (< 50 ms, MIT)" },
  { id: "reverb", label: "Reverb-TTS", hint: "Neuralny lokalny głos na Mac GPU. Po dłuższej ciszy potrzebuje około 7 s, żeby zacząć mówić" },
  { id: "off", label: "Tylko tekst", hint: "Bez odczytywania odpowiedzi głosem" },
];

export const VOICE_PRESETS: readonly {
  id: Exclude<VoicePresetId, "custom">;
  label: string;
  badge: string;
  desc: string;
  config: Omit<VoicePipelineConfig, "clickApproval">;
  /** Only when the set depends on it. */
  dictation?: DictationProvider;
}[] = [
  {
    id: "claude",
    label: "Claude",
    badge: "Zalecane",
    desc: "Claude rozmawia własnym głosem, patrzy na ekran i klika. W próbach klikał najcelniej.",
    config: {
      micMode: "live",
      voiceAgent: "claude",
      clickModelIdx: CLAUDE_CLICK_MODEL,
      clickGrounder: "subscription",
      ttsMode: "auto",
    },
    dictation: "claude",
  },
  {
    id: "hybrid",
    label: "Hybryda",
    badge: "Mieszany",
    desc: "Ciągły nasłuch bez klikania + Antigravity (subskrypcja) + klikanie AX i Lokalny 2B, który często nie trafia.",
    config: {
      micMode: "live",
      voiceAgent: "gemini",
      clickModelIdx: LOCAL_CLICK_MODEL,
      clickGrounder: "hybrid",
      ttsMode: "auto",
    },
  },
  {
    id: "local",
    label: "100% Lokalny",
    badge: "Offline",
    desc: "Ciągły Whisper Turbo PL + Serwer Desk 2B + AX/2B + Reverb-TTS. Rozmowa bez chmury; ekran przy klikaniu ogląda Claude.",
    config: {
      micMode: "live",
      voiceAgent: "local",
      clickModelIdx: LOCAL_CLICK_MODEL,
      clickGrounder: "hybrid",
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
      clickModelIdx: CLAUDE_CLICK_MODEL,
      clickGrounder: "subscription",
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

/** The set for everything the person has not chosen: the recommended one, or one that works where there is no Claude. */
function startSet() {
  const id = readStorage(START_SET_STORAGE_KEY);
  return VOICE_PRESETS.find((p) => p.id === id) ?? VOICE_PRESETS[0];
}

/** Stored, because the bar and the first moments after the start do not have the list of agents. */
export function rememberInstalledAgents(agents: readonly { id: string; installed: boolean }[] | undefined): void {
  if (!agents?.length) return;
  const has = (...ids: string[]) => agents.some((a) => a.installed && ids.includes(a.id));
  const id: VoicePresetId = has("claude") ? "claude" : has("agy", "antigravity", "gemini") ? "hybrid" : "local";
  if (id !== startSet().id) writeStorage(START_SET_STORAGE_KEY, id);
}

export function getDefaultVoiceAgent(): DefaultVoiceAgent {
  const raw = readStorage(VOICE_AGENT_STORAGE_KEY);
  return raw === "gemini" || raw === "codex" || raw === "claude" || raw === "local" ? raw : startSet().config.voiceAgent;
}

export function setDefaultVoiceAgent(agent: DefaultVoiceAgent): void {
  writeStorage(VOICE_AGENT_STORAGE_KEY, agent);
}

export function getDefaultClickModelIdx(): number {
  const raw = readStorage(CLICK_MODEL_STORAGE_KEY);
  if (raw === null) return startSet().config.clickModelIdx;
  return raw === String(LOCAL_CLICK_MODEL) ? LOCAL_CLICK_MODEL : CLAUDE_CLICK_MODEL;
}

export function setDefaultClickModelIdx(idx: number): void {
  writeStorage(CLICK_MODEL_STORAGE_KEY, String(idx));
}

export function getMicTriggerMode(): MicTriggerMode {
  return readStorage(MIC_MODE_STORAGE_KEY) === "ptt" ? "ptt" : "live";
}

export function setMicTriggerMode(mode: MicTriggerMode): void {
  writeStorage(MIC_MODE_STORAGE_KEY, mode);
}

export function getClickGrounderMode(): ClickGrounderMode {
  const raw = readStorage(CLICK_GROUNDER_STORAGE_KEY);
  return raw === "ax" || raw === "subscription" || raw === "hybrid" ? raw : startSet().config.clickGrounder;
}

export function setClickGrounderMode(mode: ClickGrounderMode): void {
  writeStorage(CLICK_GROUNDER_STORAGE_KEY, mode);
  writeStorage(LOCAL_AIM_STORAGE_KEY, mode === "hybrid" ? "1" : "0");
}

/** The small local model corrects the place of a click; what the switch in Głos and the choice in Options come to. */
export function aimsLocally(): boolean {
  const chosen = readStorage(LOCAL_AIM_STORAGE_KEY);
  return chosen === null ? getClickGrounderMode() === "hybrid" : chosen !== "0";
}

export function getClickApprovalMode(): ClickApprovalMode {
  const raw = readStorage(CLICK_APPROVAL_STORAGE_KEY);
  return raw === "safe" || raw === "free" || raw === "dry-run" || raw === "ask" ? raw : "ask";
}

export function setClickApprovalMode(mode: ClickApprovalMode): void {
  writeStorage(CLICK_APPROVAL_STORAGE_KEY, mode);
}

/** The switch "ask before clicking and typing" in the bar and in Ekran na żywo. Finer choices from Options stay. */
export function rememberAsking(ask: boolean): void {
  const mode = getClickApprovalMode();
  if (ask && mode === "free") setClickApprovalMode("ask");
  else if (!ask && mode !== "dry-run") setClickApprovalMode("free");
}

export function getTtsOutputMode(): TtsOutputMode {
  const raw = readStorage(TTS_MODE_STORAGE_KEY);
  return raw === "piper" || raw === "reverb" || raw === "off" || raw === "auto" ? raw : startSet().config.ttsMode;
}

export function setTtsOutputMode(mode: TtsOutputMode): void {
  writeStorage(TTS_MODE_STORAGE_KEY, mode);
}

/** The model of the Claude session behind a live conversation. The voice on a call is a separate model, which this does not change. */
export const LIVE_MODEL_STORAGE_KEY = "desk2.voice.liveModel";
export const LIVE_MODEL_OPTIONS: readonly { id: string; label: string }[] = CHAT_MODELS
  .filter((m) => m.agent === "claude")
  .map((m) => ({ id: m.id, label: m.name }));

export function getLiveModel(): string {
  const raw = readStorage(LIVE_MODEL_STORAGE_KEY);
  return LIVE_MODEL_OPTIONS.find((o) => o.id === raw)?.id ?? LIVE_MODEL_OPTIONS[0].id;
}

export function setLiveModel(model: string): void {
  writeStorage(LIVE_MODEL_STORAGE_KEY, model);
}

/** How a live conversation looks over the window (livePaint.ts). */
export type LiveLook = "zorza" | "kula" | "fala";
export const LIVE_LOOK_STORAGE_KEY = "desk2.voice.liveLook";

export const LIVE_LOOK_OPTIONS: readonly { id: LiveLook; label: string; hint: string }[] = [
  { id: "zorza", label: "Zorza", hint: "Światło biegnie wokół okna. Najmniej zasłania" },
  { id: "kula", label: "Kula", hint: "Żywa kropla światła na dole okna" },
  { id: "fala", label: "Fala", hint: "Pasma światła nad dolną belką. Najspokojniejsza" },
];

export function getLiveLook(): LiveLook {
  const raw = readStorage(LIVE_LOOK_STORAGE_KEY);
  return raw === "kula" || raw === "fala" ? raw : "zorza";
}

export function setLiveLook(look: LiveLook): void {
  writeStorage(LIVE_LOOK_STORAGE_KEY, look);
}

const watchDefaults = (fn: () => void) => {
  window.addEventListener(VOICE_DEFAULTS_EVENT, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(VOICE_DEFAULTS_EVENT, fn);
    window.removeEventListener("storage", fn);
  };
};

export function useLiveLook(): LiveLook {
  return useSyncExternalStore(watchDefaults, getLiveLook, getLiveLook);
}

export function useLiveModel(): string {
  return useSyncExternalStore(watchDefaults, getLiveModel, getLiveModel);
}

export function getGlobalDictationEnabled(): boolean {
  return readStorage(GLOBAL_DICTATION_STORAGE_KEY) !== "0";
}

export function setGlobalDictationEnabled(enabled: boolean): void {
  writeStorage(GLOBAL_DICTATION_STORAGE_KEY, enabled ? "1" : "0");
}

const isDictationProvider = (raw: unknown): raw is DictationProvider =>
  DICTATION_PROVIDER_OPTIONS.some((o) => o.id === raw);

export function getDictationProvider(): DictationProvider {
  const raw = readStorage(DICTATION_PROVIDER_STORAGE_KEY);
  return isDictationProvider(raw) ? raw : startSet().dictation ?? "local";
}

/** The choice is also in the settings of Desk: a window that has forgotten it (another build) takes it from there. */
export function adoptDictationProvider(saved: string | undefined): void {
  if (isDictationProvider(saved) && !isDictationProvider(readStorage(DICTATION_PROVIDER_STORAGE_KEY))) setDictationProvider(saved);
}

export function setDictationProvider(provider: DictationProvider): void {
  writeStorage(DICTATION_PROVIDER_STORAGE_KEY, provider);
}

/** `agentCalled`: the agent called the person; the ringing gives Reverb the time that it needs to start. */
export function resolveTtsEngineForAgent(agent: string, agentCalled = false): "reverb" | "piper" | null {
  const mode = getTtsOutputMode();
  if (mode === "off") return null;
  if (mode === "piper") return "piper";
  if (mode === "reverb") return "reverb";
  return agentCalled || agent === "local" ? "reverb" : "piper";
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
    localStorage.setItem(TTS_MODE_STORAGE_KEY, c.ttsMode);
    if (preset.dictation) localStorage.setItem(DICTATION_PROVIDER_STORAGE_KEY, preset.dictation);
    localStorage.setItem(LOCAL_AIM_STORAGE_KEY, c.clickGrounder === "hybrid" ? "1" : "0");
  } catch { /* ignore */ }
  emitChanged();
}

export function useVoiceDefaults() {
  const [config, setConfig] = useState<VoicePipelineConfig>(getVoicePipelineConfig);
  const [globalDictation, setGlobalDictationState] = useState<boolean>(getGlobalDictationEnabled);
  const [dictationProvider, setDictationProviderState] = useState<DictationProvider>(getDictationProvider);

  useEffect(() => {
    const sync = () => {
      setConfig(getVoicePipelineConfig());
      setGlobalDictationState(getGlobalDictationEnabled());
      setDictationProviderState(getDictationProvider());
    };
    window.addEventListener(VOICE_DEFAULTS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(VOICE_DEFAULTS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return {
    ...config,
    globalDictation,
    dictationProvider,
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
    setGlobalDictation: (next: boolean) => {
      setGlobalDictationEnabled(next);
      setGlobalDictationState(next);
    },
    setDictationProvider: (next: DictationProvider) => {
      setDictationProvider(next);
      setDictationProviderState(next);
    },
  };
}
