import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EveningView } from "@desk2/protocol";
import { sayEvening, SettledWords } from "./eveningWords";

const NOW = new Date(2026, 0, 5, 18, 0).getTime();
const at = (hour: number) => new Date(2026, 0, 6, hour, 0).getTime() / 1000;

function desk(night: { hour: number } | null = null, works = 3) {
  const start = vi.fn(async (_hour: number, _lid: boolean) => {});
  const end = vi.fn(async () => {});
  const view = { night: night && { since: NOW / 1000 - 60, until: at(night.hour) }, lid: true } as unknown as EveningView;
  return { start, end, say: (text: string) => sayEvening(text, { view, start, end, works: () => works, tr: (words) => words }, NOW) };
}

describe("\"done for today\" in one sentence", () => {
  it("makes it silent until seven and says how many sessions work", async () => {
    const t = desk();
    expect(await t.say("Kończę na dziś.")).toBe("Cisza do 7:00, 3 sesje pracują.");
    // The switch of the lid stays as it was left.
    expect(t.start).toHaveBeenCalledExactlyOnceWith(7, true);
    expect(await desk(null, 0).say("Done for today")).toContain("żadna sesja nie pracuje");
  });

  it("takes the hour from the sentence, and refuses one that is not there", async () => {
    const t = desk();
    expect(await t.say("Kończę na dziś, do ósmej")).toContain("Cisza do 8:00");
    expect(t.start).toHaveBeenCalledExactlyOnceWith(8, true);
    expect(await t.say("Kończę na dziś, do jedenastej")).toBe("Cisza może trwać do pełnej godziny od 5:00 do 9:00.");
    expect(t.start).toHaveBeenCalledTimes(1);
  });

  it("said again, it keeps the hour that was chosen, unless it names another", async () => {
    const t = desk({ hour: 8 });
    expect(await t.say("kończę na dziś")).toContain("Cisza do 8:00");
    expect(t.start).not.toHaveBeenCalled();
    expect(await t.say("kończę na dziś, do szóstej")).toContain("Cisza do 6:00");
    expect(t.start).toHaveBeenCalledExactlyOnceWith(6, true);
  });

  it("\"I'm back\" ends the silence, and without one it is an ordinary sentence", async () => {
    const t = desk({ hour: 7 });
    expect(await t.say("Wracam")).toBe("Cisza skończona.");
    expect(t.end).toHaveBeenCalledTimes(1);
    const day = desk();
    expect(day.say("Wracam")).toBeNull();
    expect(day.say("I'm back")).toBeNull();
    expect(day.end).not.toHaveBeenCalled();
    expect(day.say("co robią moje sesje?")).toBeNull();
  });

  it("says why it did not work", async () => {
    const t = desk();
    t.start.mockRejectedValueOnce("Desk jest zablokowany.");
    expect(await t.say("kończę na dziś")).toBe("Desk jest zablokowany.");
  });

  it("supports shorter away durations (1 h and 2–4 h) and refuses out-of-range durations", async () => {
    const t = desk();
    expect(await t.say("Wychodzę na godzinę")).toBe("Cisza do 19:00, 3 sesje pracują.");
    expect(t.start).toHaveBeenCalledWith(7, true, undefined, { mode: "hour", durationMin: 60 });
    expect(await t.say("Wracam za 3 godziny")).toBe("Cisza do 21:00, 3 sesje pracują.");
    expect(t.start).toHaveBeenCalledWith(7, true, undefined, { mode: "hours", durationMin: 180 });
    expect(await t.say("Wychodzę na 6 godzin")).toBe("Wyjście czasowe może trwać 1, 2, 3 albo 4 godziny.");
    expect(t.start).toHaveBeenCalledTimes(2);
  });
});

describe("words that are still being said", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("are given once, when they stay the same", () => {
    const got: string[] = [];
    const words = new SettledWords((text) => void got.push(text));
    words.hear("kończę na dziś");
    vi.advanceTimersByTime(500);
    words.hear("kończę na dziś do ósmej");
    vi.advanceTimersByTime(500);
    words.hear("kończę na dziś do ósmej");
    expect(got).toEqual([]);
    vi.advanceTimersByTime(5000);
    words.hear("kończę na dziś do ósmej");
    vi.advanceTimersByTime(5000);
    expect(got).toEqual(["kończę na dziś do ósmej"]);
  });

  it("are dropped with the conversation", () => {
    const got: string[] = [];
    const words = new SettledWords((text) => void got.push(text));
    words.hear("kończę na dziś");
    words.drop();
    vi.advanceTimersByTime(5000);
    expect(got).toEqual([]);
  });
});
