// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import { Component as Glos } from "@/routes/dc/glos.logic";
import { CHAT_MODELS } from "./chatCatalog";
import { liveThreadOptions } from "./screenLive";
import {
  adoptDictationProvider, aimsLocally, CLICK_GROUNDER_OPTIONS, TTS_MODE_OPTIONS, applyVoicePreset, getClickApprovalMode, getDictationProvider, rememberAsking,
  setClickApprovalMode, setDictationProvider, CLICK_GROUNDER_STORAGE_KEY, CLICK_MODEL_OPTIONS, CLICK_MODEL_STORAGE_KEY, detectVoicePreset,
  getClickGrounderMode, getDefaultClickModelIdx, getVoicePipelineConfig, setClickGrounderMode, setDefaultClickModelIdx, VOICE_PRESETS,
  getDefaultVoiceAgent, rememberInstalledAgents, setDefaultVoiceAgent,
  getLiveModel, LIVE_MODEL_OPTIONS, LIVE_MODEL_STORAGE_KEY, setLiveModel,
} from "./voiceDefaults";

const glos = () => new Glos({ tr: (s: string) => s }).renderVals() as unknown as {
  clickModels: { name: string }[];
  hybridGrounder: boolean;
  toggleHybridGrounder(): void;
};

beforeEach(() => localStorage.clear());

it("starts with the recommended set when nobody has chosen anything", () => {
  expect(detectVoicePreset(getVoicePipelineConfig())).toBe("claude");
  expect(getDictationProvider()).toBe("claude");
  expect(aimsLocally()).toBe(false);
});

it("starts with a set that works when there is no Claude on the computer, and goes back once there is", () => {
  const set = () => [detectVoicePreset(getVoicePipelineConfig()), getDictationProvider()];
  rememberInstalledAgents([{ id: "claude", installed: false }, { id: "codex", installed: true }]);
  expect(set()).toEqual(["local", "local"]);
  rememberInstalledAgents([{ id: "claude", installed: false }, { id: "agy", installed: true }]);
  expect(set()).toEqual(["hybrid", "local"]);
  // The list has not come yet.
  rememberInstalledAgents([]);
  expect(set()).toEqual(["hybrid", "local"]);
  rememberInstalledAgents([{ id: "claude", installed: true }]);
  expect(set()).toEqual(["claude", "claude"]);
});

it("what the person has chosen stays, whatever is installed", () => {
  setDefaultVoiceAgent("codex");
  setDictationProvider("local");
  setClickGrounderMode("ax");
  setDefaultClickModelIdx(4);
  for (const installed of [true, false]) {
    rememberInstalledAgents([{ id: "claude", installed }, { id: "agy", installed: true }]);
    expect([getDefaultVoiceAgent(), getDictationProvider(), getClickGrounderMode(), getDefaultClickModelIdx()]).toEqual(["codex", "local", "ax", 4]);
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

it("remembers who looks at the screen, and what a preset says about the place of a click", () => {
  setDefaultClickModelIdx(0);
  expect(getDefaultClickModelIdx()).toBe(0);
  setDefaultClickModelIdx(4);
  expect(getDefaultClickModelIdx()).toBe(4);
  for (const [preset, local] of [["subscription", false], ["hybrid", true], ["subscription", false], ["local", true]] as const) {
    applyVoicePreset(preset);
    expect(aimsLocally(), preset).toBe(local);
  }
});

it("the switch in Głos and the choice in Options are one setting", () => {
  setClickGrounderMode("hybrid");
  expect(glos().hybridGrounder).toBe(true);
  setClickGrounderMode("ax");
  expect(glos().hybridGrounder).toBe(false);
  glos().toggleHybridGrounder();
  expect(getClickGrounderMode()).toBe("hybrid");
  glos().toggleHybridGrounder();
  // Without the local model the agent's own place stays, and that is what this choice in Options says.
  expect(getClickGrounderMode()).toBe("subscription");
});

it("a choice made in Options before there was a switch in Głos counts there too", () => {
  for (const [stored, local] of [["ax", false], ["subscription", false], ["hybrid", true]] as const) {
    localStorage.clear();
    localStorage.setItem(CLICK_GROUNDER_STORAGE_KEY, stored);
    expect(aimsLocally(), stored).toBe(local);
  }
});

it("dictation goes through what the person has chosen, also in a window that has forgotten it", () => {
  adoptDictationProvider(undefined);
  expect(getDictationProvider()).toBe("claude");
  adoptDictationProvider("local");
  expect(getDictationProvider()).toBe("local");
  // The newer choice stays.
  setDictationProvider("codex");
  adoptDictationProvider("local");
  expect(getDictationProvider()).toBe("codex");
  localStorage.clear();
  adoptDictationProvider("something else");
  expect(getDictationProvider()).toBe("claude");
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
});

it("recommends one set, and one press sets all of it: Claude hears, looks and clicks, Piper speaks", () => {
  expect(VOICE_PRESETS.filter((p) => p.badge === "Zalecane").map((p) => p.id)).toEqual(["claude"]);
  expect(VOICE_PRESETS[0].id).toBe("claude");
  applyVoicePreset("claude");
  expect(detectVoicePreset(getVoicePipelineConfig())).toBe("claude");
  expect(getDictationProvider()).toBe("claude");
  // The small local model would only spoil the place that Claude has found.
  expect(aimsLocally()).toBe(false);
  const { clickGrounder, ttsMode } = getVoicePipelineConfig();
  expect(CLICK_GROUNDER_OPTIONS.filter((o) => o.recommended).map((o) => o.id)).toEqual([clickGrounder]);
  expect(TTS_MODE_OPTIONS.filter((o) => o.recommended).map((o) => o.id)).toEqual([ttsMode]);
  // The other sets leave the dictation as it is.
  applyVoicePreset("local");
  expect(getDictationProvider()).toBe("claude");
});

it("a live conversation runs on Opus until the person picks another Claude model", () => {
  expect(getLiveModel()).toBe("opus");
  setLiveModel("sonnet");
  expect(getLiveModel()).toBe("sonnet");
  localStorage.setItem(LIVE_MODEL_STORAGE_KEY, "gpt-6.3-astra");
  expect(getLiveModel()).toBe("opus");
  expect(LIVE_MODEL_OPTIONS.map((o) => o.id)).toEqual(["opus", "sonnet"]);
});
