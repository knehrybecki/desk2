import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("transcription privacy boundary", () => {
  it("requires a fresh acknowledgement for every recording", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setInterval, clearInterval });
    const f = await import("./transcriptionFixture");
    expect(() => f.trFixtureStart()).toThrow(/prywatności/);
    f.trFixtureAcceptPrivacy();
    f.trFixtureStart();
    vi.advanceTimersByTime(3_000);
    const rec = f.trFixtureStop();
    expect(rec.segments).toHaveLength(1);
    expect(() => f.trFixtureStart()).toThrow(/prywatności/);
    f.trFixtureSetSettings({ ...f.trFixtureSettings(), privacyAccepted: true });
    expect(() => f.trFixtureStart()).toThrow(/prywatności/);
  });

  it("does not generate transcript segments while paused", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setInterval, clearInterval });
    const f = await import("./transcriptionFixture");
    f.trFixtureAcceptPrivacy();
    f.trFixtureStart();
    f.trFixturePause();
    vi.advanceTimersByTime(30_000);
    expect(f.trFixtureStatus().segments).toEqual([]);
    f.trFixtureResume();
    vi.advanceTimersByTime(3_000);
    expect(f.trFixtureStop().segments).toHaveLength(1);
  });

  it.each(["codex", "antigravity"] as const)("uses the selected preview provider %s after consent", async (agent) => {
    const f = await import("./transcriptionFixture");
    const [{ id }] = f.trFixtureList();
    expect(() => f.trFixtureSummarize(id, agent, false)).toThrow(/zgody/);
    expect(() => f.trFixtureAsk(id, "Co ustaliliśmy?", agent, false)).toThrow(/zgody/);
    expect(f.trFixtureSummarize(id, agent, true).summary?.modelUsed).toBe(`${agent} (podgląd)`);
    expect(f.trFixtureAsk(id, "Co ustaliliśmy?", agent, true).modelUsed).toBe(`${agent} (podgląd)`);
  });

  it("never exposes demonstration transcripts in the native app", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const f = await import("./transcriptionFixture");
    expect(() => f.trFixtureList()).toThrow(/Browser preview/);
    expect(() => f.trFixtureStatus()).toThrow(/Browser preview/);
    expect(() => f.trFixtureStart()).toThrow(/Browser preview/);
  });
});
