import { beforeEach, expect, it } from "vitest";
import { Component as Glos } from "@/routes/dc/glos.logic";
import { CHAT_MODELS } from "./chatCatalog";
import { liveThreadOptions } from "./screenLive";
import {
  adoptDictationProvider, CLICK_GROUNDER_OPTIONS, TTS_MODE_OPTIONS, applyVoicePreset, clickApprovalToSave, getClickApprovalMode, getClickSpeechMode, getDictationProvider, rememberAsking,
  setClickApprovalMode, setClickSpeechMode, setDictationProvider, shouldSpeak, CLICK_GROUNDER_STORAGE_KEY, CLICK_MODEL_OPTIONS, CLICK_MODEL_STORAGE_KEY, detectVoicePreset,
  getClickGrounderMode, getDefaultClickModelIdx, getVoicePipelineConfig, setClickGrounderMode, setDefaultClickModelIdx, VOICE_PRESETS,
  getDefaultVoiceAgent, getMicTriggerMode, getZonos3Voice, rememberInstalledAgents, rememberLocalClickModel, setDefaultVoiceAgent, setMicTriggerMode, setTtsOutputMode, setZonos3Voice,
  getTtsOutputMode, resolveTtsEngineForAgent, ttsEngineToSave, ttsModeOptions, TTS_MODE_STORAGE_KEY, voiceAgentOptions, voicePresets,
  getLiveModel, LIVE_MODEL_OPTIONS, LIVE_MODEL_STORAGE_KEY, setLiveModel,
} from "./voiceDefaults";

const glos = () => new Glos({ tr: (s: string) => s }).renderVals() as unknown as {
  clickModels: { name: string }[];
};

beforeEach(() => localStorage.clear());

it("starts with the recommended set when nobody has chosen anything", () => {
  expect(detectVoicePreset(getVoicePipelineConfig())).toBe("claude");
  expect(getMicTriggerMode()).toBe("live");
  expect(getDefaultVoiceAgent()).toBe("claude");
  expect(getLiveModel()).toBe("opus");
  expect(getClickGrounderMode()).toBe("subscription");
  expect(getDefaultClickModelIdx()).toBe(0);
  expect(getClickApprovalMode()).toBe("free");
  expect(getTtsOutputMode()).toBe("auto");
  expect(getZonos3Voice()).toBe("piotr");
  expect(getDictationProvider()).toBe("local");
});

it("defaults clicking model to Local only when the computer has it installed and ready, otherwise Claude", () => {
  expect(getDefaultClickModelIdx()).toBe(0);
  rememberLocalClickModel({ available: false, activeModel: null, pulling: false, error: null });
  expect(getDefaultClickModelIdx()).toBe(0);
  // Downloading (>1 GB) or errored never counts as ready.
  rememberLocalClickModel({ available: true, activeModel: "qwen3-vl:2b", pulling: true, error: null });
  expect(getDefaultClickModelIdx()).toBe(0);
  rememberLocalClickModel({ available: true, activeModel: "qwen3-vl:2b", pulling: false, error: "unsupported" });
  expect(getDefaultClickModelIdx()).toBe(0);
  // Installed and ready: switches the default to Local (4) while keeping the preset matched.
  rememberLocalClickModel({ available: true, activeModel: "qwen3-vl:2b", pulling: false, error: null });
  expect(getDefaultClickModelIdx()).toBe(4);
  expect(detectVoicePreset(getVoicePipelineConfig())).toBe("claude");
  // Even without Claude/Antigravity, an uninstalled local click model falls back to Claude (0).
  rememberInstalledAgents([{ id: "claude", installed: false }, { id: "codex", installed: true }]);
  rememberLocalClickModel({ available: false, activeModel: null, pulling: false, error: null });
  expect(getDefaultClickModelIdx()).toBe(0);
  expect(detectVoicePreset(getVoicePipelineConfig())).toBe("local");
});

it("starts with a set that works when there is no Claude on the computer, and keeps local TinyASR dictation by default", () => {
  const set = () => [detectVoicePreset(getVoicePipelineConfig()), getDictationProvider()];
  rememberInstalledAgents([{ id: "claude", installed: false }, { id: "codex", installed: true }]);
  expect(set()).toEqual(["local", "local"]);
  rememberInstalledAgents([{ id: "claude", installed: false }, { id: "agy", installed: true }]);
  expect(set()).toEqual(["subscription", "local"]);
  // The list has not come yet.
  rememberInstalledAgents([]);
  expect(set()).toEqual(["subscription", "local"]);
  rememberInstalledAgents([{ id: "claude", installed: true }]);
  expect(set()).toEqual(["claude", "local"]);
});

it("what the person has chosen stays, whatever is installed and across updates", () => {
  setMicTriggerMode("ptt");
  setDefaultVoiceAgent("codex");
  setLiveModel("sonnet");
  setDictationProvider("claude");
  setClickGrounderMode("ax");
  setDefaultClickModelIdx(0);
  setClickApprovalMode("ask");
  setTtsOutputMode("piper");
  setZonos3Voice("anna");
  for (const installed of [true, false]) {
    rememberInstalledAgents([{ id: "claude", installed }, { id: "agy", installed: true }]);
    rememberLocalClickModel({ available: installed, activeModel: installed ? "qwen3-vl:2b" : null, pulling: false, error: null });
    expect([
      getMicTriggerMode(),
      getDefaultVoiceAgent(),
      getLiveModel(),
      getDictationProvider(),
      getClickGrounderMode(),
      getDefaultClickModelIdx(),
      getClickApprovalMode(),
      getTtsOutputMode(),
      getZonos3Voice(),
    ]).toEqual(["ptt", "codex", "sonnet", "claude", "ax", 0, "ask", "piper", "anna"]);
  }
});

it("offers for clicks only what can get a picture of the screen, and says who looks at it", () => {
  expect(CLICK_MODEL_OPTIONS.map((o) => o.label)).toEqual(["Claude", "Lokalny"]);
  for (const { fullName } of CLICK_MODEL_OPTIONS) expect(fullName).toContain("Claude");
  // The model the live screen really runs, under the name the chat gives it.
  expect(CLICK_MODEL_OPTIONS[0].fullName).toBe(`Claude ${CHAT_MODELS[liveThreadOptions("/p").modelIdx!].name}`);
  expect(glos().clickModels.map((m) => m.name)).toEqual(CLICK_MODEL_OPTIONS.map((o) => o.fullName));
  for (const { config } of VOICE_PRESETS) expect(CLICK_MODEL_OPTIONS.map((o) => o.idx)).toContain(config.clickModelIdx);
});

it("a model that Desk no longer offers for clicks gives way to Claude, and its preset stays chosen", () => {
  applyVoicePreset("subscription");
  // Gemini, as this preset stored it before.
  localStorage.setItem(CLICK_MODEL_STORAGE_KEY, "3");
  expect(getDefaultClickModelIdx()).toBe(0);
  expect(detectVoicePreset(getVoicePipelineConfig())).toBe("subscription");
});

it("remembers who looks at the screen", () => {
  setDefaultClickModelIdx(0);
  expect(getDefaultClickModelIdx()).toBe(0);
  setDefaultClickModelIdx(4);
  expect(getDefaultClickModelIdx()).toBe(4);
});

it("whoever had the small model that moved clicks gets Claude instead, and a set stays a set", () => {
  localStorage.setItem(CLICK_GROUNDER_STORAGE_KEY, "hybrid");
  expect(getClickGrounderMode()).toBe("subscription");
  applyVoicePreset("local");
  localStorage.setItem(CLICK_GROUNDER_STORAGE_KEY, "hybrid");
  expect(detectVoicePreset(getVoicePipelineConfig())).toBe("local");
  expect(CLICK_GROUNDER_OPTIONS.map((o) => o.id)).toEqual(["ax", "subscription"]);
});

it("dictation defaults to local TinyASR and preserves a manually chosen cloud provider", () => {
  // The first start of the version with TinyASR leaves the cloud that an old preset had chosen, in both places.
  setDictationProvider("claude");
  expect(adoptDictationProvider("codex")).toBe(true);
  expect(getDictationProvider()).toBe("local");
  // A choice made after that is the person's own.
  setDictationProvider("claude");
  expect(adoptDictationProvider("claude")).toBe(false);
  expect(getDictationProvider()).toBe("claude");
  // The newer choice stays.
  setDictationProvider("codex");
  adoptDictationProvider("local");
  expect(getDictationProvider()).toBe("codex");
  localStorage.clear();
  expect(adoptDictationProvider("something else")).toBe(false);
  expect(getDictationProvider()).toBe("local");
});

it("remembers whether Desk asks, and a preset does not change it", () => {
  rememberAsking(false);
  expect(getClickApprovalMode()).toBe("free");
  applyVoicePreset("subscription");
  expect(getClickApprovalMode()).toBe("free");
  rememberAsking(true);
  expect(getClickApprovalMode()).toBe("ask");
  // "Only a preview" stays one, and "ask before typing" is asking too.
  for (const mode of ["dry-run", "safe"] as const) {
    setClickApprovalMode(mode);
    rememberAsking(mode === "safe");
    expect(getClickApprovalMode()).toBe(mode);
  }
  localStorage.clear();
  expect(clickApprovalToSave("")).toBe("free");
  expect(clickApprovalToSave("free")).toBeNull();
  localStorage.clear();
  expect(clickApprovalToSave("ask")).toBeNull();
  expect(getClickApprovalMode()).toBe("ask");
});

it("recommends one set, and one press sets voice while keeping TinyASR dictation unless chosen otherwise", () => {
  expect(VOICE_PRESETS.filter((p) => p.badge === "Zalecane").map((p) => p.id)).toEqual(["claude"]);
  expect(VOICE_PRESETS[0].id).toBe("claude");
  applyVoicePreset("claude");
  expect(detectVoicePreset(getVoicePipelineConfig())).toBe("claude");
  expect(getDictationProvider()).toBe("local");
  const { clickGrounder, ttsMode } = getVoicePipelineConfig();
  expect(CLICK_GROUNDER_OPTIONS.filter((o) => o.recommended).map((o) => o.id)).toEqual([clickGrounder]);
  expect(TTS_MODE_OPTIONS.filter((o) => o.recommended).map((o) => o.id)).toEqual([ttsMode]);
  // Presets also leave a manually chosen cloud dictation provider intact.
  setDictationProvider("claude");
  applyVoicePreset("local");
  expect(getDictationProvider()).toBe("claude");
});

it("a live conversation runs on Opus 5.6 until the person picks another Claude model", () => {
  expect(getLiveModel()).toBe("opus");
  setLiveModel("sonnet");
  expect(getLiveModel()).toBe("sonnet");
  localStorage.setItem(LIVE_MODEL_STORAGE_KEY, "gpt-6.3-astra");
  expect(getLiveModel()).toBe("opus");
  expect(LIVE_MODEL_OPTIONS.map((o) => o.id)).toEqual(["opus", "sonnet"]);
});

it("remembers the click speaker mode separately from voice calls and defaults to only when needed", () => {
  expect(getClickSpeechMode()).toBe("needed");
  expect(shouldSpeak("needed", "consent")).toBe(true);
  expect(shouldSpeak("needed", "answer")).toBe(true);
  expect(shouldSpeak("needed", "trouble")).toBe(true);
  expect(shouldSpeak("needed", "status")).toBe(false);
  expect(shouldSpeak("always", "status")).toBe(true);
  expect(shouldSpeak("muted", "consent")).toBe(false);
  expect(shouldSpeak("muted", "answer")).toBe(false);
  expect(shouldSpeak("muted", "trouble")).toBe(false);

  setClickSpeechMode("muted");
  expect(getClickSpeechMode()).toBe("muted");
  // Does not mute voice calls / phone TTS.
  expect(resolveTtsEngineForAgent("claude")).not.toBeNull();
  expect(resolveTtsEngineForAgent("local", true)).not.toBeNull();
});

it("hands a voice chosen before ZONOS3-Mini over to the saved layout, and leaves everyone else on the default", () => {
  expect(ttsEngineToSave(undefined)).toBeNull();
  localStorage.setItem(TTS_MODE_STORAGE_KEY, "auto");
  expect(ttsEngineToSave("")).toBeNull();
  localStorage.setItem(TTS_MODE_STORAGE_KEY, "piper");
  expect(ttsEngineToSave("")).toBe("piper");
  expect(ttsEngineToSave("piper")).toBeNull();
});

it("offers Reverb only on macOS and uses ZONOS3-Mini across all three systems (L-12)", () => {
  const offered = (mac: boolean) => JSON.stringify([ttsModeOptions(mac), voiceAgentOptions(mac), voicePresets(mac)]);
  expect(offered(true)).toMatch(/reverb/i);
  expect(offered(false)).not.toMatch(/reverb/i);
  expect(voicePresets(false).find((p) => p.id === "local")!.config.ttsMode).toBe("zonos3");
  localStorage.setItem(TTS_MODE_STORAGE_KEY, "reverb");
  expect([getTtsOutputMode(true), getTtsOutputMode(false)]).toEqual(["reverb", "zonos3"]);
});
