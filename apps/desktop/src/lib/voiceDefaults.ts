// Global 4-slot voice & screen-click configuration (3 one-click presets + custom slots),
// synced across Start, Settings, Voice, Rozmowa, Bots, the bar over the system, and "Hej Desk".
import { useEffect, useState, useSyncExternalStore } from "react";
import { CHAT_MODELS } from "./chatCatalog";
import { isMac } from "./platform";
import { SCREEN_MODEL } from "./screenLive";

export type DefaultVoiceAgent = "gemini" | "codex" | "claude" | "local";
export type MicTriggerMode = "ptt" | "live";
export type ClickGrounderMode = "ax" | "subscription";
export type ClickApprovalMode = "ask" | "safe" | "free" | "dry-run";
export type TtsOutputMode = "auto" | "zonos3" | "piper" | "reverb" | "off";
export type Zonos3VoiceId = "piotr" | "marek" | "anna" | "kasia";
/** When Desk speaks aloud during screen control (bar and Live screen). Does not affect voice calls or phone. */
export type ClickSpeechMode = "needed" | "always" | "muted";
export type ClickSpeechReason = "consent" | "answer" | "trouble" | "status";
export type VoicePresetId = "claude" | "local" | "subscription" | "custom";
export type DictationProvider = "claude" | "antigravity" | "codex" | "local";

export const VOICE_AGENT_STORAGE_KEY = "desk2.voice.cliAgent";
export const CLICK_MODEL_STORAGE_KEY = "desk2.voice.clickModel";
export const MIC_MODE_STORAGE_KEY = "desk2.voice.micMode";
export const CLICK_GROUNDER_STORAGE_KEY = "desk2.voice.clickGrounder";
export const CLICK_APPROVAL_STORAGE_KEY = "desk2.voice.clickApproval";
export const CLICK_SPEECH_STORAGE_KEY = "desk2.voice.clickSpeech";
export const TTS_MODE_STORAGE_KEY = "desk2.voice.ttsMode";
export const ZONOS3_VOICE_STORAGE_KEY = "desk2.voice.zonos3Voice";
export const REVERB_NON_COMMERCIAL_NOTICE_KEY = "desk2.voice.reverbNonCommercialNoticeSeen";
export const GLOBAL_DICTATION_STORAGE_KEY = "desk2.voice.globalDictation";
export const DICTATION_ENTER_STORAGE_KEY = "desk2.voice.dictationEnter";
export const DICTATION_COPY_STORAGE_KEY = "desk2.voice.dictationCopy";
export const DICTATION_PROVIDER_STORAGE_KEY = "desk2.voice.dictationProvider";
const START_SET_STORAGE_KEY = "desk2.voice.startSet";
const LOCAL_CLICK_READY_STORAGE_KEY = "desk2.voice.localClickReady";
export const VOICE_DEFAULTS_EVENT = "desk2:voice-defaults-changed";

export const DICTATION_PROVIDER_OPTIONS: readonly {
  id: DictationProvider;
  label: string;
  agentId: string;
  hint: string;
  requiresAnyAgent?: readonly string[];
}[] = [
  {
    id: "local",
    label: "Lokalny (TinyASR, zalecane)",
    agentId: "local",
    hint: isMac()
      ? "Wbudowany TinyASR offline (34 MB, ~60 ms) na tym Macu — działa lokalnie bez internetu"
      : "Wbudowany TinyASR offline (34 MB, ~60 ms) na tym komputerze — działa lokalnie bez internetu",
  },
  {
    id: "claude",
    label: "Claude (natywne /voice)",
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
];

export interface VoicePipelineConfig {
  micMode: MicTriggerMode;
  voiceAgent: DefaultVoiceAgent;
  clickModelIdx: number;
  clickGrounder: ClickGrounderMode;
  clickApproval: ClickApprovalMode;
  ttsMode: TtsOutputMode;
}

/** Reverb needs the helper that only the macOS build has. Elsewhere the local voice is Piper (L-12). */
const localVoice = (mac: boolean) => (mac ? "Reverb" : "Piper");

export const voiceAgentOptions = (mac: boolean): readonly { id: DefaultVoiceAgent; label: string; hint: string }[] => [
  { id: "gemini", label: "Antigravity", hint: "Natywny głos Google Live (subskrypcja, bez API)" },
  { id: "codex", label: "Codex", hint: "Natywny głos ChatGPT Voice (subskrypcja, bez API)" },
  { id: "claude", label: "Claude", hint: "Rozmawia własnym głosem (subskrypcja, bez API)" },
  { id: "local", label: "Lokalny", hint: `Wbudowany serwer Desk · Qwen3-VL-2B + ${localVoice(mac)} (offline)` },
];
export const VOICE_AGENT_OPTIONS = voiceAgentOptions(isMac());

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
  { id: "ax", label: "Tylko AX (0 ms)", hint: "Wyłącznie drzewko dostępności macOS bez modelu wizyjnego" },
  { id: "subscription", label: "AX + Subskrypcja", hint: "Miejsce kliknięcia wskazuje Claude. W próbie trafił 6 razy na 6, około 1,5 s na krok", recommended: true },
];

export const CLICK_APPROVAL_OPTIONS: readonly { id: ClickApprovalMode; label: string; hint: string }[] = [
  { id: "ask", label: "Zawsze pytaj", hint: "Mówi, co chce kliknąć lub wpisać, i robi to dopiero po Twojej zgodzie: przyciskiem albo głosem" },
  { id: "safe", label: "Pytaj przy wpisywaniu", hint: "Bezpieczne kliknięcia wykonuje od razu, wpisywanie potwierdzasz" },
  { id: "free", label: "Bez pytania", hint: "Klika, pisze i otwiera aplikacje od razu. Zatrzymasz go przyciskiem Stop albo dwa razy Esc" },
  { id: "dry-run", label: "Tylko podgląd", hint: "Pokazuje kursorem gdzie kliknąć, ale sam nigdy nie klika" },
];

export const ZONOS3_VOICE_OPTIONS: readonly {
  id: Zonos3VoiceId;
  label: string;
  hint: string;
  recommended?: true;
}[] = [
  { id: "piotr", label: "Piotr", hint: "Domyślny głos męski (głębszy, wyraźny)", recommended: true },
  { id: "marek", label: "Marek", hint: "Spokojny, neutralny głos męski" },
  { id: "anna", label: "Anna", hint: "Wyraźny, neutralny głos żeński" },
  { id: "kasia", label: "Kasia", hint: "Cieplejszy, niższy głos żeński" },
];

export function normalizeZonos3Voice(raw?: string | null): Zonos3VoiceId {
  const v = raw?.trim().toLowerCase();
  if (v === "marek" || v === "anna" || v === "kasia") return v;
  return "piotr";
}

type TtsModeOption = {
  id: TtsOutputMode;
  label: string;
  hint: string;
  recommended?: true;
  nonCommercial?: true;
};
export const ttsModeOptions = (mac: boolean): readonly TtsModeOption[] => [
  {
    id: "auto",
    label: "Auto",
    hint: "Domyślny lokalny głos ZONOS3-Mini (Piotr) na macOS, Windows i Linux; w rozmowie z agentami własny głos, gdy dostępny",
    recommended: true,
  },
  {
    id: "zonos3",
    label: "ZONOS3-Mini",
    hint: "Domyślny lokalny polski głos (Piotr, Marek, Anna, Kasia · Apache-2.0, ok. 1,1 GB)",
  },
  { id: "piper", label: "Piper PL", hint: "Lekki lokalny polski głos (< 50 ms, MIT)" },
  ...(mac
    ? [
        {
          id: "reverb",
          label: "Reverb-TTS",
          hint: "Nie używaj tego głosu w pracy ani dla klientów. Do pracy wybierz ZONOS3-Mini.",
          nonCommercial: true,
        } as const,
      ]
    : []),
  { id: "off", label: "Tylko tekst", hint: "Bez odczytywania odpowiedzi głosem" },
];
export const TTS_MODE_OPTIONS = ttsModeOptions(isMac());

interface VoicePreset {
  id: Exclude<VoicePresetId, "custom">;
  label: string;
  badge: string;
  desc: string;
  config: Omit<VoicePipelineConfig, "clickApproval">;
  /** Only when the set depends on it. */
  dictation?: DictationProvider;
}
export const voicePresets = (mac: boolean): readonly VoicePreset[] => [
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
  },
  {
    id: "local",
    label: "100% Lokalny",
    badge: "Offline",
    desc: `Ciągły TinyASR + Serwer Desk 2B + ZONOS3-Mini. Rozmowa bez chmury; ekran przy klikaniu ogląda Claude.`,
    config: {
      micMode: "live",
      voiceAgent: "local",
      clickModelIdx: LOCAL_CLICK_MODEL,
      clickGrounder: "subscription",
      ttsMode: "zonos3",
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
export const VOICE_PRESETS = voicePresets(isMac());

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
  const id: VoicePresetId = has("claude") ? "claude" : has("agy", "antigravity", "gemini") ? "subscription" : "local";
  if (id !== startSet().id) writeStorage(START_SET_STORAGE_KEY, id);
}

export function getDefaultVoiceAgent(): DefaultVoiceAgent {
  const raw = readStorage(VOICE_AGENT_STORAGE_KEY);
  return raw === "gemini" || raw === "codex" || raw === "claude" || raw === "local" ? raw : startSet().config.voiceAgent;
}

/** The small model leads the conversation although this computer has an agent that understands more. */
export const hasSmarterVoiceAgent = (): boolean => startSet().id !== "local";

export function setDefaultVoiceAgent(agent: DefaultVoiceAgent): void {
  writeStorage(VOICE_AGENT_STORAGE_KEY, agent);
}

export interface LocalClickModelStatus {
  available: boolean;
  activeModel?: string | null;
  pulling?: boolean;
  error?: string | null;
}

/** True only when a local vision model is installed and ready on a supported machine (never starts a download). */
export function isLocalClickModelReady(status: LocalClickModelStatus | null | undefined): boolean {
  return Boolean(status?.available && status.activeModel && !status.pulling && !status.error);
}

function localClickModelReady(): boolean {
  return readStorage(LOCAL_CLICK_READY_STORAGE_KEY) === "1";
}

/** Stored alongside installed agents so Start, Settings and the bar know immediately whether local clicking is ready. */
export function rememberLocalClickModel(status: LocalClickModelStatus | null | undefined): void {
  if (!status) return;
  const next = isLocalClickModelReady(status) ? "1" : "0";
  if (readStorage(LOCAL_CLICK_READY_STORAGE_KEY) !== next) writeStorage(LOCAL_CLICK_READY_STORAGE_KEY, next);
}

function defaultClickModelIdx(): number {
  return localClickModelReady() ? LOCAL_CLICK_MODEL : CLAUDE_CLICK_MODEL;
}

export function getDefaultClickModelIdx(): number {
  const raw = readStorage(CLICK_MODEL_STORAGE_KEY);
  if (raw === null) return defaultClickModelIdx();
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
  // "hybrid", the small model that moved clicks and mostly missed, is gone: Claude points for those who had it.
  return raw === "ax" || raw === "subscription" ? raw : "subscription";
}

export function setClickGrounderMode(mode: ClickGrounderMode): void {
  writeStorage(CLICK_GROUNDER_STORAGE_KEY, mode);
}

export function getClickApprovalMode(): ClickApprovalMode {
  const raw = readStorage(CLICK_APPROVAL_STORAGE_KEY);
  return raw === "safe" || raw === "free" || raw === "dry-run" || raw === "ask" ? raw : "free";
}

export function setClickApprovalMode(mode: ClickApprovalMode): void {
  writeStorage(CLICK_APPROVAL_STORAGE_KEY, mode);
}

/**
 * Keeps `layout.clickApproval` in sync with "3c. Zgody klikania" (`localStorage`) so Rust `computer_control`
 * called from live voice conversations honors the exact same approval policy.
 */
export function clickApprovalToSave(saved: string | undefined): ClickApprovalMode | null {
  const chosen = getClickApprovalMode();
  if (readStorage(CLICK_APPROVAL_STORAGE_KEY) === null && (saved === "ask" || saved === "safe" || saved === "free" || saved === "dry-run")) {
    writeStorage(CLICK_APPROVAL_STORAGE_KEY, saved);
    return null;
  }
  return chosen === saved ? null : chosen;
}

/** The switch "ask before clicking and typing" in the bar and in Ekran na żywo. Finer choices from Options stay. */
export function rememberAsking(ask: boolean): void {
  const mode = getClickApprovalMode();
  if (ask && mode === "free") setClickApprovalMode("ask");
  else if (!ask && mode !== "dry-run") setClickApprovalMode("free");
}

export function shouldSpeak(mode: ClickSpeechMode, reason: ClickSpeechReason): boolean {
  if (mode === "muted") return false;
  if (mode === "always") return true;
  return reason === "consent" || reason === "answer" || reason === "trouble";
}

export function getClickSpeechMode(): ClickSpeechMode {
  const raw = readStorage(CLICK_SPEECH_STORAGE_KEY);
  return raw === "always" || raw === "muted" || raw === "needed" ? raw : "needed";
}

export function setClickSpeechMode(mode: ClickSpeechMode): void {
  writeStorage(CLICK_SPEECH_STORAGE_KEY, mode);
}

export function getTtsOutputMode(mac = isMac()): TtsOutputMode {
  const raw = readStorage(TTS_MODE_STORAGE_KEY);
  // Chosen before Desk stopped offering Reverb on non-macOS.
  if (raw === "reverb" && !mac) return "zonos3";
  return raw === "zonos3" || raw === "piper" || raw === "reverb" || raw === "off" || raw === "auto"
    ? raw
    : startSet().config.ttsMode;
}

export function setTtsOutputMode(mode: TtsOutputMode): void {
  writeStorage(TTS_MODE_STORAGE_KEY, mode);
}

/**
 * The voice the person chose here, when the saved layout does not have it yet. Live replies and the phone read the
 * layout, and a choice made before ZONOS3-Mini, or by picking a whole set, is only in this window.
 */
export function ttsEngineToSave(saved: string | undefined): TtsOutputMode | null {
  if (readStorage(TTS_MODE_STORAGE_KEY) === null) return null;
  const chosen = getTtsOutputMode();
  const plain = (mode: string | undefined) => (!mode || mode === "auto" ? "zonos3" : mode);
  return plain(chosen) === plain(saved) ? null : chosen;
}

export function getZonos3Voice(): Zonos3VoiceId {
  return normalizeZonos3Voice(readStorage(ZONOS3_VOICE_STORAGE_KEY));
}

export function setZonos3Voice(voice: Zonos3VoiceId): void {
  writeStorage(ZONOS3_VOICE_STORAGE_KEY, normalizeZonos3Voice(voice));
}

export function isReverbMigrationNoticeSeen(): boolean {
  return readStorage(REVERB_NON_COMMERCIAL_NOTICE_KEY) === "v1";
}

export function markReverbMigrationNoticeSeen(): void {
  writeStorage(REVERB_NON_COMMERCIAL_NOTICE_KEY, "v1");
}

/** True once for users who currently have Reverb selected or active after upgrading. */
export function shouldShowReverbMigrationNotice(opts: {
  ttsMode: TtsOutputMode;
  activeEngine?: string | null;
}): boolean {
  if (isReverbMigrationNoticeSeen()) return false;
  return opts.ttsMode === "reverb" || opts.activeEngine === "reverb";
}

/** The model of the Claude session behind a live conversation. The voice on a call is a separate model, which this does not change. */
export const LIVE_MODEL_STORAGE_KEY = "desk2.voice.liveModel";
export const LIVE_MODEL_OPTIONS: readonly { id: string; label: string }[] = CHAT_MODELS
  .filter((m) => m.agent === "claude")
  .map((m) => ({ id: m.id, label: m.name }));

/** Opus unless the person chose otherwise. */
export function getLiveModel(): string {
  const raw = readStorage(LIVE_MODEL_STORAGE_KEY);
  return LIVE_MODEL_OPTIONS.find((o) => o.id === raw)?.id ?? "opus";
}

export function setLiveModel(model: string): void {
  writeStorage(LIVE_MODEL_STORAGE_KEY, model);
}

/** "Widzi ekran i proponuje kliknięcia" in Głos: for every live conversation, wherever it starts. On until switched off. */
export const LIVE_SCREEN_STORAGE_KEY = "desk2.voice.liveScreen";

export function getLiveScreen(): boolean {
  return readStorage(LIVE_SCREEN_STORAGE_KEY) !== "0";
}

export function setLiveScreen(on: boolean): void {
  writeStorage(LIVE_SCREEN_STORAGE_KEY, on ? "1" : "0");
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

export interface AfterDictation {
  /** Enter, once, when the whole dictation is typed. */
  enter: boolean;
  /** The words stay in the clipboard too. */
  copy: boolean;
}

/** Both are off until the person asks for them: Enter sends, and the copy takes the place of what was copied before. */
export const getAfterDictation = (): AfterDictation => ({
  enter: readStorage(DICTATION_ENTER_STORAGE_KEY) === "1",
  copy: readStorage(DICTATION_COPY_STORAGE_KEY) === "1",
});

export function setAfterDictation({ enter, copy }: Partial<AfterDictation>): void {
  if (enter !== undefined) writeStorage(DICTATION_ENTER_STORAGE_KEY, enter ? "1" : "0");
  if (copy !== undefined) writeStorage(DICTATION_COPY_STORAGE_KEY, copy ? "1" : "0");
}

const isDictationProvider = (raw: unknown): raw is DictationProvider =>
  DICTATION_PROVIDER_OPTIONS.some((o) => o.id === raw);

export function getDictationProvider(): DictationProvider {
  const raw = readStorage(DICTATION_PROVIDER_STORAGE_KEY);
  return isDictationProvider(raw) ? raw : "local";
}

/** Set once Desk has moved to its own recognizer: a cloud choice made later is the person's own and stays. */
const OWN_EARS_STORAGE_KEY = "desk2.voice.ownEars";

/**
 * The choice is also in the settings of Desk: a window that has forgotten it (another build) takes it from there.
 * Before 2.0.19 a preset chose the cloud for the person, so the first start moves to TinyASR. True when it did.
 */
export function adoptDictationProvider(saved: string | undefined): boolean {
  if (readStorage(OWN_EARS_STORAGE_KEY) !== "1") {
    writeStorage(OWN_EARS_STORAGE_KEY, "1");
    const moved = getDictationProvider() !== "local" || (isDictationProvider(saved) && saved !== "local");
    setDictationProvider("local");
    return moved;
  }
  if (isDictationProvider(saved) && !isDictationProvider(readStorage(DICTATION_PROVIDER_STORAGE_KEY))) setDictationProvider(saved);
  return false;
}

export function setDictationProvider(provider: DictationProvider): void {
  writeStorage(DICTATION_PROVIDER_STORAGE_KEY, provider);
}

/** Resolves the local TTS engine for an agent turn or incoming call (defaults to ZONOS3-Mini). */
export function resolveTtsEngineForAgent(_agent: string, _agentCalled = false): "zonos3" | "reverb" | "piper" | null {
  const mode = getTtsOutputMode();
  if (mode === "off") return null;
  if (mode === "piper") return "piper";
  if (mode === "reverb") return "reverb";
  return "zonos3";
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
  const expectedClick = defaultClickModelIdx();
  for (const p of VOICE_PRESETS) {
    const c = p.config;
    if (
      cfg.micMode === c.micMode &&
      cfg.voiceAgent === c.voiceAgent &&
      cfg.clickModelIdx === expectedClick &&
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
  const clickModelIdx = defaultClickModelIdx();
  try {
    localStorage.setItem(MIC_MODE_STORAGE_KEY, c.micMode);
    localStorage.setItem(VOICE_AGENT_STORAGE_KEY, c.voiceAgent);
    localStorage.setItem(CLICK_MODEL_STORAGE_KEY, String(clickModelIdx));
    localStorage.setItem(CLICK_GROUNDER_STORAGE_KEY, c.clickGrounder);
    localStorage.setItem(TTS_MODE_STORAGE_KEY, c.ttsMode);
    if (preset.dictation) localStorage.setItem(DICTATION_PROVIDER_STORAGE_KEY, preset.dictation);
  } catch { /* ignore */ }
  emitChanged();
}

export function useVoiceDefaults() {
  const [config, setConfig] = useState<VoicePipelineConfig>(getVoicePipelineConfig);
  const [zonos3Voice, setZonos3VoiceState] = useState<Zonos3VoiceId>(getZonos3Voice);
  const [globalDictation, setGlobalDictationState] = useState<boolean>(getGlobalDictationEnabled);
  const [afterDictation, setAfterDictationState] = useState<AfterDictation>(getAfterDictation);
  const [dictationProvider, setDictationProviderState] = useState<DictationProvider>(getDictationProvider);
  const [clickSpeech, setClickSpeechState] = useState<ClickSpeechMode>(getClickSpeechMode);

  useEffect(() => {
    const sync = () => {
      setConfig(getVoicePipelineConfig());
      setZonos3VoiceState(getZonos3Voice());
      setGlobalDictationState(getGlobalDictationEnabled());
      setAfterDictationState(getAfterDictation());
      setDictationProviderState(getDictationProvider());
      setClickSpeechState(getClickSpeechMode());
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
    zonos3Voice,
    globalDictation,
    afterDictation,
    dictationProvider,
    clickSpeech,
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
    setZonos3Voice: (next: Zonos3VoiceId) => {
      setZonos3Voice(next);
      setZonos3VoiceState(getZonos3Voice());
    },
    setGlobalDictation: (next: boolean) => {
      setGlobalDictationEnabled(next);
      setGlobalDictationState(next);
    },
    setAfterDictation: (next: Partial<AfterDictation>) => {
      setAfterDictation(next);
      setAfterDictationState(getAfterDictation());
    },
    setDictationProvider: (next: DictationProvider) => {
      setDictationProvider(next);
      setDictationProviderState(next);
    },
    setClickSpeech: (next: ClickSpeechMode) => {
      setClickSpeechMode(next);
      setClickSpeechState(next);
    },
  };
}
