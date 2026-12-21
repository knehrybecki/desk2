import { describe, expect, it } from "vitest";
import {
  buildTaskSessionPrompt,
  canRunSummary,
  formatTimestamp,
  isCloudAgent,
  normalizeSearch,
  speakerColor,
  speakerDisplayName,
  SUMMARY_AGENTS,
  taskStatusLabel,
} from "./transcriptionModel";

describe("transcriptionModel", () => {
  it("formats timestamps under and over one hour", () => {
    expect(formatTimestamp(0)).toBe("00:00");
    expect(formatTimestamp(9_500)).toBe("00:09");
    expect(formatTimestamp(125_000)).toBe("02:05");
    expect(formatTimestamp(3_665_000)).toBe("1:01:05");
    expect(formatTimestamp(-1000)).toBe("00:00");
  });

  it("folds Polish diacritics for search", () => {
    expect(normalizeSearch("Zażółć gęślą jaźń")).toBe("zazolc gesla jazn");
    expect(normalizeSearch("Migrację  bazy!")).toBe("migracje bazy");
  });

  it("enforces consent gate for cloud agents while allowing local offline mode", () => {
    expect(SUMMARY_AGENTS.map(({ id }) => id)).toEqual(["local", "claude", "codex", "antigravity"]);
    expect(isCloudAgent("local")).toBe(false);
    expect(canRunSummary("local", false)).toBe(true);
    for (const agent of ["claude", "codex", "antigravity"]) {
      expect(isCloudAgent(agent)).toBe(true);
      expect(canRunSummary(agent, false)).toBe(false);
      expect(canRunSummary(agent, true)).toBe(true);
    }
    expect(canRunSummary("gemini", true)).toBe(false);
    expect(canRunSummary("unknown", true)).toBe(false);
  });

  it("resolves speaker colors and display names", () => {
    expect(speakerColor("me")).toBe("var(--accent)");
    expect(speakerColor("speaker_1")).toBeTruthy();
    expect(speakerDisplayName({}, "me")).toBe("Ja");
    expect(speakerDisplayName({ speaker_1: "Anna" }, "speaker_1")).toBe("Anna");
    expect(speakerDisplayName({}, "speaker_2")).toBe("speaker_2");
  });

  it("builds task handoff prompt and status labels", () => {
    const prompt = buildTaskSessionPrompt(
      { title: "Weekly sprint", createdMs: Date.UTC(2026, 11, 20, 12, 0) },
      { title: "Napraw testy", owner: "Anna", due: "piątek" },
    );
    expect(prompt).toContain("Weekly sprint");
    expect(prompt).toContain("Napraw testy");
    expect(prompt).toContain("Anna");
    expect(prompt).toContain("piątek");
    expect(taskStatusLabel("task")).toBe("Dodano do planu");
    expect(taskStatusLabel("notes")).toBe("W notatkach");
    expect(taskStatusLabel("skipped")).toBe("Pominięto");
  });
});
