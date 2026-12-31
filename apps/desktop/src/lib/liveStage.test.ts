import { describe, expect, it } from "vitest";
import { LiveLevel, nextCaption } from "./liveStage";

describe("the words of a live conversation", () => {
  it("tells what the person says from what the assistant answers", () => {
    expect(nextCaption(null, { mode: "listening", text: "Ty: pokaż limity" })).toEqual({ role: "u", text: "pokaż limity" });
    expect(nextCaption(null, { mode: "speaking", text: "Claude: Masz ponad połowę." })).toEqual({ role: "a", text: "Masz ponad połowę." });
  });

  it("does not show a note of the tool as if somebody had said it, and keeps the last words", () => {
    const said = { role: "u", text: "pokaż limity" } as const;
    expect(nextCaption(said, { mode: "thinking", text: "Claude odpowiada…" })).toBe(said);
    expect(nextCaption(said, { mode: "listening", text: "Słucham, mów teraz" })).toBe(said);
    expect(nextCaption(said, { mode: "muted", text: "Mikrofon wyciszony" })).toBe(said);
    expect(nextCaption(said, { mode: "muted", text: "Microphone muted" })).toBe(said);
  });

  it("shows why the voice does not work", () => {
    expect(nextCaption(null, { mode: "muted", text: "Voice chat isn't available" })).toEqual({ role: "a", text: "Voice chat isn't available" });
  });
});

describe("the loudness that moves the light", () => {
  it("follows the microphone while listening and the voice of Desk while speaking", () => {
    const level = new LiveLevel();
    level.heard(0.8, 1000);
    level.played(0.1, 1000);
    expect(level.at("listening", 1010)).toBeCloseTo(0.8);
    expect(level.at("speaking", 1010)).toBeCloseTo(0.4);
    expect(level.at("muted", 1010)).toBe(0);
  });

  it("goes quiet when the microphone has stopped reporting", () => {
    const level = new LiveLevel();
    level.heard(0.8, 1000);
    expect(level.at("listening", 2000)).toBe(0);
  });

  it("still moves when the assistant speaks by itself, without a measure in Desk", () => {
    const level = new LiveLevel();
    const seen = [0, 130, 260, 390, 520].map((at) => level.at("speaking", at));
    expect(Math.max(...seen)).toBeGreaterThan(0.2);
    expect(Math.max(...seen)).toBeLessThanOrEqual(1);
  });
});
