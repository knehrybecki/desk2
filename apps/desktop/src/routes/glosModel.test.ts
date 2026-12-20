import { describe, expect, it } from "vitest";
import type { VoiceModelStatus } from "@desk2/protocol";
import {
  buildPipeline,
  filterGesturesByGroup,
  formatModelSize,
  GESTURES,
  GROUPS,
  matchVoiceReaction,
  skeleton,
  speechModelRows,
  voiceCommands,
} from "./glosModel";

describe("glosModel", () => {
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

  it("maps VoiceModelStatus into speech model rows and formats sizes", () => {
    expect(formatModelSize(740 * 1024 * 1024)).toBe("740 MB");
    expect(formatModelSize(Math.round(2.4 * 1024 * 1024 * 1024))).toBe("2,4 GB");
    const status: VoiceModelStatus = {
      activeSttId: "parakeet",
      activeTtsId: "reverb",
      running: false,
      models: [
        { id: "parakeet", name: "Parakeet TDT v3", kind: "rozpoznawanie mowy", sizeBytes: 740 * 1024 * 1024, recommended: true, state: "ready", progress: 100, error: null },
        { id: "tiny", name: "Whisper Tiny", kind: "rozpoznawanie mowy", sizeBytes: 46 * 1024 * 1024, recommended: false, state: "downloading", progress: 42, error: null },
      ],
    };
    const rows = speechModelRows(status);
    expect(rows.find((r) => r.id === "parakeet")).toMatchObject({ done: true, busy: false, idle: false, pct: "100%" });
    expect(rows.find((r) => r.id === "tiny")).toMatchObject({ done: false, busy: true, idle: false, pct: "42%" });
    expect(rows.find((r) => r.id === "mlx")).toMatchObject({ done: false, busy: false, idle: true });
  });
});
