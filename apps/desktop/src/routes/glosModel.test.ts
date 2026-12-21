import { describe, expect, it } from "vitest";
import type { VoiceModelStatus } from "@desk2/protocol";
import {
  buildPipeline,
  CLICK_MODELS,
  filterGesturesByGroup,
  formatModelSize,
  GESTURES,
  GROUPS,
  matchVoiceReaction,
  skeleton,
  speechModelRows,
  SPEECH,
  MODELS,
  voiceCommands,
} from "./glosModel";

describe("glosModel", () => {
  it("offers the approved local STT and TTS models including Whisper PL and Piper PL", () => {
    expect(SPEECH.map((model) => model.id)).toEqual(["whisper-pl", "parakeet", "piper-pl", "reverb"]);
    expect(JSON.stringify({ MODELS, pipeline: buildPipeline(0) })).not.toMatch(/MLX/);
  });
  it("contains all 6 gesture groups including Kawa i blokada (F1, F2, F3)", () => {
    expect(GROUPS).toContain("Kawa i blokada");
    expect(GESTURES).toHaveLength(30);
    const groupF = filterGesturesByGroup(5);
    expect(groupF.map((g) => g.id)).toEqual(["F1", "F2", "F3"]);
    expect(groupF.map((g) => g.name)).toEqual(["Kawa", "Blokada", "Odblokowanie twarzą"]);
  });

  it("includes wake, coffee, lock and unlock refusal in voice commands", () => {
    const cmds = voiceCommands("atlas");
    const labels = cmds.map((c) => c[0]);
    expect(labels).toContain("atlas");
    expect(labels).toContain("hej atlas");
    expect(labels).toContain("kawa");
    expect(labels).toContain("zablokuj");
    expect(labels).toContain("odblokuj");
    expect(labels).toContain("atlas, …");
    expect(matchVoiceReaction("odblokuj", "desk")).toContain("nie odblokuję");
    expect(matchVoiceReaction("kawa", "desk")).toContain("kawę");
  });

  it("builds a 21-point hand skeleton SVG path", () => {
    const sk = skeleton("cup", "translate(14 0)");
    expect(sk.dots).toHaveLength(21);
    expect(sk.bones.startsWith("M")).toBe(true);
    expect(sk.transform).toBe("translate(14 0)");
  });

  it("computes total pipeline latency for each model option", () => {
    expect(buildPipeline(0).latency).toBe(1120);
    expect(buildPipeline(1).latency).toBe(1020);
    expect(buildPipeline(2).latency).toBe(470);
  });

  it("defaults the live conversation engine to Auto and lists Local, OpenAI, Gemini and Claude", async () => {
    const { ENGINE_CHOICES, DEFAULT_ENGINE_CHOICE, SPEECH } = await import("./glosModel");
    expect(DEFAULT_ENGINE_CHOICE).toBe("auto");
    expect(ENGINE_CHOICES.map((e) => e.id)).toEqual(["auto", "local", "openai", "gemini", "claude"]);
    expect(SPEECH.map((s) => s.id)).toEqual(["whisper-pl", "parakeet", "piper-pl", "reverb"]);
  });

  it("maps VoiceModelStatus into speech model rows and formats sizes", () => {
    expect(formatModelSize(740 * 1024 * 1024)).toBe("740 MB");
    expect(formatModelSize(Math.round(2.4 * 1024 * 1024 * 1024))).toBe("2,4 GB");
    const status: VoiceModelStatus = {
      activeSttId: "whisper-pl",
      activeTtsId: "piper-pl",
      running: false,
      models: [
        { id: "whisper-pl", name: "Whisper Small PL", kind: "rozpoznawanie mowy · PL", sizeBytes: 358 * 1024 * 1024, recommended: true, state: "ready", progress: 100, error: null },
        { id: "parakeet", name: "Parakeet TDT v3", kind: "rozpoznawanie mowy", sizeBytes: 740 * 1024 * 1024, recommended: false, state: "ready", progress: 100, error: null },
        { id: "piper-pl", name: "Piper PL (Gosia)", kind: "głos agentów · MIT", sizeBytes: 64 * 1024 * 1024, recommended: true, state: "ready", progress: 100, error: null },
        { id: "reverb", name: "Reverb-TTS", kind: "głos agentów", sizeBytes: 1_001_636_896, recommended: false, state: "downloading", progress: 42, error: null },
      ],
    };
    const rows = speechModelRows(status);
    expect(rows.map((r) => r.id)).toEqual(["whisper-pl", "parakeet", "piper-pl", "reverb"]);
    expect(rows.find((r) => r.id === "whisper-pl")).toMatchObject({ done: true, busy: false, idle: false, pct: "100%" });
    expect(rows.find((r) => r.id === "parakeet")).toMatchObject({ done: true, busy: false, idle: false, pct: "100%" });
    expect(rows.find((r) => r.id === "piper-pl")).toMatchObject({ done: true, busy: false, idle: false, pct: "100%" });
    expect(rows.find((r) => r.id === "reverb")).toMatchObject({ done: false, busy: true, idle: false, pct: "42%" });
  });

  it("excludes demo names from voice reactions and unbacked entries from click models", () => {
    const reactions = [
      ...voiceCommands("desk").map((c) => c[1]),
      matchVoiceReaction("Claude, sprawdź testy", "desk"),
      matchVoiceReaction("desk, podsumuj", "desk"),
      matchVoiceReaction("nieznana fraza xyz", "desk"),
    ];
    for (const r of reactions) {
      expect(r).not.toContain("acme-crm");
      expect(r).not.toContain("do Ani");
    }
    expect(CLICK_MODELS).toEqual([
      "Claude Opus 5.5",
      "GPT-6.3-Astra",
      "GPT-6.1 Terra",
      "Gemini",
      "Lokalny (Serwer Desk)",
    ]);
  });
});
