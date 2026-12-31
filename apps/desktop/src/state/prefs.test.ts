import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}

async function freshPrefs() {
  vi.resetModules();
  return import("./prefs");
}

describe("prefs", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("first launch follows the system language", async () => {
    vi.stubGlobal("navigator", { language: "pl-PL" });
    expect((await freshPrefs()).getPrefs().lang).toBe("pl");
    localStorage.clear();
    vi.stubGlobal("navigator", { language: "de-DE" });
    expect((await freshPrefs()).getPrefs().lang).toBe("en");
  });

  it("window theme, terminal theme and language persist across restarts", async () => {
    vi.stubGlobal("navigator", { language: "en-US" });
    const first = await freshPrefs();
    first.setPrefs({ windowTheme: "las", term: "nord", lang: "pl" });
    const second = await freshPrefs();
    expect(second.getPrefs()).toEqual({ lang: "pl", windowTheme: "las", term: "nord", faceUnlock: false, gesturesEnabled: false, gesturesOff: [], autocorrect: true, reduceMotion: false, railPins: ["start"] });
    expect(second.hasStored("term")).toBe(true);
  });

  it("falls back to defaults for unknown stored ids", async () => {
    vi.stubGlobal("navigator", { language: "pl" });
    localStorage.setItem("desk2.prefs", JSON.stringify({ lang: "xx", windowTheme: "nope", term: "nope" }));
    expect((await freshPrefs()).getPrefs()).toEqual({ lang: "pl", windowTheme: "obsidian", term: "desk", faceUnlock: false, gesturesEnabled: false, gesturesOff: [], autocorrect: true, reduceMotion: false, railPins: ["start"] });
  });

  it("face unlock is off by default and the choice persists", async () => {
    vi.stubGlobal("navigator", { language: "pl" });
    const first = await freshPrefs();
    expect(first.getPrefs().faceUnlock).toBe(false);
    first.setPrefs({ faceUnlock: true });
    expect((await freshPrefs()).getPrefs().faceUnlock).toBe(true);
    first.setPrefs({ gesturesOff: ["F2"] });
    expect((await freshPrefs()).getPrefs().gesturesOff).toEqual(["F2"]);
    localStorage.setItem("desk2.prefs", JSON.stringify({ faceUnlock: "yes", gesturesOff: "F2" }));
    expect((await freshPrefs()).getPrefs().gesturesOff).toEqual([]);
    expect((await freshPrefs()).getPrefs().faceUnlock).toBe(false);
  });

  it("never opts into the gesture camera implicitly and remembers an explicit choice", async () => {
    const first = await freshPrefs();
    expect(first.getPrefs().gesturesEnabled).toBe(false);
    first.setPrefs({ gesturesEnabled: true });
    expect((await freshPrefs()).getPrefs().gesturesEnabled).toBe(true);
    localStorage.setItem("desk2.prefs", JSON.stringify({ gesturesEnabled: "true" }));
    expect((await freshPrefs()).getPrefs().gesturesEnabled).toBe(false);
  });
});
