import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MicOwner } from "@desk2/protocol";
import { LiveMic } from "./liveMic";
import { MicLease } from "./micLease";

/** `endsOnStop`: the dictation of a subscription, which gives the sentence only after it is stopped. */
function setup({ endsOnStop = false, refuses = "", numbers = [] as number[] } = {}) {
  const calls: string[] = [];
  /** Which recording was stopped each time. */
  const stops: (number | null)[] = [];
  const heard: string[] = [];
  const errors: string[] = [];
  const lease = new MicLease();
  const mic = new LiveMic({
    start: async () => {
      calls.push("start");
      if (refuses) throw new Error(refuses);
      return numbers.shift() ?? null;
    },
    stop: async (captureId) => {
      calls.push("stop");
      stops.push(captureId);
    },
    lease,
    endsOnStop: () => endsOnStop,
  });
  const from = (captureId: number, owner: MicOwner = "live") => ({ owner, captureId });
  return {
    mic, lease, calls, stops, heard, errors,
    open: () => mic.open((t) => void heard.push(t), (e) => void errors.push(e)),
    state: (listening: boolean, id: number, owner?: MicOwner) => mic.handleState({ listening, held: false, ...from(id, owner) }),
    /** The dictation has ended the sentence by itself; its words are still on their way. */
    over: (id: number) => mic.handleState({ listening: false, held: false, bySilence: true, ...from(id) }),
    partial: (text: string, id: number, owner?: MicOwner) => mic.handlePartial({ text, language: null, ...from(id, owner) }),
    final: (text: string, id: number, owner?: MicOwner) => mic.handleFinal({ text, language: null, durationMs: 1, ...from(id, owner) }),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the microphone of the Live screen", () => {
  it("is on when it really listens, not when it was asked to", () => {
    const t = setup();
    t.open();
    expect(t.mic.getState().on).toBe(false);
    t.state(true, 7);
    expect(t.mic.getState().on).toBe(true);
    t.mic.close();
    expect(t.mic.getState()).toEqual({ on: false, heard: "" });
    expect(t.calls).toEqual(["start", "stop"]);
  });

  it("shows the words as they come and hands over whole sentences, one after another", () => {
    const t = setup();
    t.open();
    t.state(true, 7);
    t.partial("dopisz ", 7);
    expect(t.mic.getState().heard).toBe("dopisz");
    t.final("Dopisz godzinę.", 7);
    expect(t.mic.getState()).toEqual({ on: true, heard: "" });
    t.final("I wyślij.", 7);
    expect(t.heard).toEqual(["Dopisz godzinę.", "I wyślij."]);
    expect(t.calls).toEqual(["start"]);
  });

  it("takes no words that were not said to it", () => {
    const t = setup();
    t.final("przed otwarciem", 6);
    t.open();
    t.state(true, 7);
    t.partial("do rozmowy", 7, "chat");
    t.final("do rozmowy", 7, "chat");
    t.final("z innego nagrania", 6);
    expect(t.mic.getState().heard).toBe("");
    t.mic.close();
    t.final("po zamknięciu", 7);
    // Opened again: a sentence from before does not become the first new one.
    t.open();
    t.final("spóźnione", 7);
    expect(t.heard).toEqual([]);
  });

  it("follows only its own microphone, and only from the last time it was opened", () => {
    const t = setup();
    t.open();
    t.state(true, 6, "chat");
    expect(t.mic.getState().on).toBe(false);
    t.state(true, 7);
    t.mic.close();
    t.open();
    t.state(true, 7);
    expect(t.mic.getState().on).toBe(false);
    t.state(true, 8);
    expect(t.mic.getState().on).toBe(true);
  });

  it("does not take the same sentence twice in a row", () => {
    const t = setup();
    t.open();
    t.state(true, 7);
    t.final("otwórz Safari", 7);
    t.final("otwórz Safari", 7);
    expect(t.heard).toEqual(["otwórz Safari"]);
    vi.advanceTimersByTime(2000);
    t.final("otwórz Safari", 7);
    expect(t.heard).toHaveLength(2);
  });

  it("ends the sentence after a pause when the dictation does not do it, then listens again", () => {
    const t = setup({ endsOnStop: true });
    t.open();
    t.state(true, 7);
    t.partial("otwórz", 7);
    vi.advanceTimersByTime(1400);
    t.partial("otwórz kalendarz", 7);
    vi.advanceTimersByTime(1400);
    expect(t.calls).toEqual(["start"]);
    vi.advanceTimersByTime(200);
    expect(t.calls).toEqual(["start", "stop"]);
    t.state(false, 7);
    expect(t.mic.getState().heard).toBe("otwórz kalendarz"); // stays on the screen until the sentence comes
    t.final("Otwórz kalendarz.", 7);
    expect(t.heard).toEqual(["Otwórz kalendarz."]);
    expect(t.calls).toEqual(["start", "stop", "start"]);
    t.state(true, 8);
    expect(t.mic.getState()).toEqual({ on: true, heard: "" });
    // The next sentence goes the same way.
    t.partial("zamknij", 8);
    expect(t.mic.getState().heard).toBe("zamknij");
    vi.advanceTimersByTime(1500);
    expect(t.calls).toEqual(["start", "stop", "start", "stop"]);
    t.final("Zamknij.", 8);
    expect(t.heard).toEqual(["Otwórz kalendarz.", "Zamknij."]);
  });

  it("a sentence that came by itself leaves nothing to end", () => {
    const t = setup({ endsOnStop: true });
    t.open();
    t.state(true, 7);
    t.partial("wyślij", 7);
    t.final("Wyślij.", 7);
    vi.advanceTimersByTime(10_000);
    expect(t.calls).toEqual(["start"]);
  });

  it("closed in the middle of a sentence it stays closed, opened again it stays open", () => {
    const t = setup({ endsOnStop: true });
    t.open();
    t.state(true, 7);
    t.partial("wyślij", 7);
    t.mic.close();
    vi.advanceTimersByTime(10_000);
    expect(t.calls).toEqual(["start", "stop"]);
    t.open();
    t.state(true, 8);
    t.mic.commit();
    t.open();
    t.state(true, 9);
    vi.advanceTimersByTime(10_000);
    expect(t.mic.getState().on).toBe(true);
  });

  it("does not start again when whoever got the sentence has closed it", () => {
    const t = setup({ endsOnStop: true });
    t.mic.open(() => t.mic.close(), () => {});
    t.state(true, 7);
    t.partial("wyślij", 7);
    vi.advanceTimersByTime(1500);
    t.final("Wyślij.", 7);
    vi.advanceTimersByTime(10_000);
    expect(t.calls.filter((c) => c === "start")).toHaveLength(1);
    expect(t.mic.getState().on).toBe(false);
  });

  it("listens again when the sentence never comes", () => {
    const t = setup({ endsOnStop: true });
    t.open();
    t.state(true, 7);
    t.partial("hm", 7);
    vi.advanceTimersByTime(1500);
    t.state(false, 7);
    vi.advanceTimersByTime(5000);
    expect(t.calls).toEqual(["start", "stop", "start"]);
    expect(t.mic.getState().heard).toBe("");
  });

  it("\"I have said it\": what was said still arrives, then the microphone is off", () => {
    for (const endsOnStop of [false, true]) {
      const t = setup({ endsOnStop });
      t.open();
      t.state(true, 7);
      t.partial("dopisz godzinę", 7);
      t.mic.commit();
      expect(t.calls).toEqual(["start", "stop"]);
      t.state(false, 7);
      expect(t.mic.getState()).toEqual({ on: true, heard: "dopisz godzinę" });
      t.partial("dopisz godzinę do", 7);
      vi.advanceTimersByTime(2000);
      t.final("Dopisz godzinę.", 7);
      expect(t.heard).toEqual(["Dopisz godzinę."]);
      expect(t.mic.getState()).toEqual({ on: false, heard: "" });
      expect(t.calls.filter((c) => c === "start")).toHaveLength(1);
      expect(t.lease.owner).toBeNull();
    }
  });

  it("is off at once when nothing was heard, but does not lose a sentence that comes later", () => {
    const t = setup({ endsOnStop: true });
    t.open();
    t.state(true, 7);
    t.mic.commit();
    expect(t.mic.getState().on).toBe(false);
    vi.advanceTimersByTime(3000);
    t.final("Otwórz kalendarz.", 7); // the dictation of Codex shows no words on the way
    expect(t.heard).toEqual(["Otwórz kalendarz."]);
    const silent = setup({ endsOnStop: true });
    silent.open();
    silent.state(true, 7);
    silent.mic.commit();
    vi.advanceTimersByTime(30_000);
    expect(silent.lease.owner).toBeNull();
  });

  it("goes off when somebody else takes the microphone, and leaves it to them", () => {
    const t = setup();
    t.open();
    t.state(true, 7);
    t.lease.acquire("call");
    t.state(false, 7);
    expect(t.mic.getState().on).toBe(false);
    expect(t.calls).toEqual(["start"]);
    expect(t.lease.owner).toBe("call");
    t.open();
    t.state(true, 9);
    expect(t.mic.getState().on).toBe(true);
  });

  it("listens again after a sentence that the dictation has ended by itself", () => {
    const t = setup({ endsOnStop: true });
    t.open();
    t.state(true, 7);
    t.over(7);
    expect(t.mic.getState().on).toBe(true); // Codex shows no words on the way, but they are coming
    t.final("Otwórz kalendarz.", 7);
    expect(t.heard).toEqual(["Otwórz kalendarz."]);
    expect(t.calls).toEqual(["start", "start"]);
    // No words have come out of it.
    t.state(true, 8);
    t.over(8);
    vi.advanceTimersByTime(30_000);
    expect(t.calls).toEqual(["start", "start", "start"]);
    // Closed in the meantime it stays closed.
    t.state(true, 9);
    t.over(9);
    t.mic.close();
    t.final("Zamknij kalendarz.", 9);
    vi.advanceTimersByTime(10_000);
    expect(t.heard).toHaveLength(1);
    expect(t.calls.filter((c) => c === "start")).toHaveLength(3);
  });

  it("stops only its own recording, by its number as soon as it is known", () => {
    const t = setup({ endsOnStop: true });
    t.open();
    t.mic.close();
    t.open();
    t.state(true, 7);
    t.partial("wyślij", 7);
    vi.advanceTimersByTime(1500);
    t.final("Wyślij.", 7);
    t.state(true, 8);
    t.mic.close();
    expect(t.stops).toEqual([null, 7, 8]);
  });

  it("leaves no recording behind that has started only after it was closed", async () => {
    const t = setup();
    t.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls).toEqual(["start"]);
    t.mic.close();
    t.open();
    t.mic.close();
    expect(t.calls).toEqual(["start", "stop", "start", "stop"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls).toEqual(["start", "stop", "start", "stop", "stop"]);
  });

  it("opened again before the first recording has begun, it follows the second one", async () => {
    for (const early of [true, false]) {
      const t = setup({ numbers: [7, 8] });
      t.open();
      if (early) await vi.advanceTimersByTimeAsync(0);
      t.mic.close();
      t.open();
      await vi.advanceTimersByTimeAsync(0);
      // The first one still tells that it has begun and ended.
      t.state(true, 7);
      t.state(false, 7);
      t.state(true, 8);
      expect(t.mic.getState().on).toBe(true);
      t.mic.close();
      expect(t.stops).toEqual([early ? 7 : null, 8]);
    }
  });

  it("waits for a sentence without words on the way as long as Codex may need, but not when nothing was said", () => {
    const t = setup({ endsOnStop: true });
    t.open();
    t.state(true, 7);
    t.over(7);
    vi.advanceTimersByTime(25_000);
    t.final("Otwórz kalendarz.", 7);
    expect(t.heard).toEqual(["Otwórz kalendarz."]);
    t.state(true, 8);
    t.over(8);
    t.final("", 8);
    expect(t.calls).toEqual(["start", "start", "start"]);
    expect(t.heard).toHaveLength(1);
    // Said by the person to be over: then it is off, and free for others.
    t.state(true, 9);
    t.mic.commit();
    t.final("", 9);
    expect(t.lease.owner).toBeNull();
  });

  it("stops nobody when its recording has ended without it", () => {
    const t = setup();
    t.open();
    t.state(true, 7);
    // Fn is held down: the core gives the microphone to the dictation, and no lease tells about it.
    t.state(false, 7);
    expect(t.mic.getState().on).toBe(false);
    expect(t.lease.owner).toBeNull();
    expect(t.calls).toEqual(["start"]);
  });

  it("tells why a recording broke, although the core first says only that it has ended", () => {
    const t = setup();
    t.open();
    t.state(true, 7);
    t.state(false, 7);
    t.mic.handleError({ message: "Mikrofon został rozłączony.", owner: "live", captureId: 7 });
    expect(t.errors).toEqual(["Mikrofon został rozłączony."]);
    // Closed by the person, or opened again since: what broke before is no news.
    t.open();
    t.state(true, 8);
    t.mic.handleError({ message: "spóźniony błąd", owner: "live", captureId: 7 });
    t.mic.close();
    t.mic.handleError({ message: "błąd po zamknięciu", owner: "live", captureId: 8 });
    expect(t.errors).toHaveLength(1);
  });

  it("takes the same short answer again when it was opened anew in between", () => {
    const t = setup();
    t.open();
    t.state(true, 7);
    t.final("tak", 7);
    t.mic.close();
    t.open();
    t.state(true, 8);
    t.final("tak", 8);
    expect(t.heard).toEqual(["tak", "tak"]);
  });

  it("tells why it cannot listen, only for its own microphone", async () => {
    const t = setup({ refuses: "Najpierw pobierz model mowy" });
    t.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.errors).toEqual(["Najpierw pobierz model mowy"]);
    expect(t.lease.owner).toBeNull();
    const own = setup();
    own.open();
    own.state(true, 7);
    own.mic.handleError({ message: "cudzy błąd", owner: "chat", captureId: 7 });
    expect(own.mic.getState().on).toBe(true);
    own.mic.handleError({ message: "Mikrofon został rozłączony.", owner: "live", captureId: 7 });
    expect(own.errors).toEqual(["Mikrofon został rozłączony."]);
    expect(own.mic.getState().on).toBe(false);
  });

  it("opened again while it listens, it only changes who gets the words", () => {
    const t = setup();
    t.open();
    t.state(true, 7);
    const other: string[] = [];
    t.mic.open((text) => void other.push(text), () => {});
    t.final("wyślij", 7);
    expect(other).toEqual(["wyślij"]);
    expect(t.heard).toEqual([]);
    expect(t.calls).toEqual(["start"]);
  });
});
