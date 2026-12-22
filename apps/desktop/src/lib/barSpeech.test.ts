import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BarSpeech } from "./barSpeech";

const said = vi.fn<(text: string) => Promise<void>>();
const stop = vi.fn<() => Promise<void>>();
let speech: BarSpeech;

/** Says the text and tells whether that is over by now. */
const speak = (text: string) => {
  const state = { over: false };
  void speech.speak(text).then(() => (state.over = true));
  return state;
};
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  said.mockReset().mockResolvedValue();
  stop.mockReset().mockResolvedValue();
  speech = new BarSpeech(said, stop);
});
afterEach(() => vi.useRealTimers());

describe("what Desk says for the bar", () => {
  it("is over when these very words are, not when somebody else's are", async () => {
    const answer = speak("Koszyk jest pusty.");
    await pass();
    expect(said).toHaveBeenCalledWith("Koszyk jest pusty.");
    speech.handleSpeaking({ state: "start", text: "Koszyk jest pusty." });
    speech.handleSpeaking({ state: "end", text: "Dzwoni klient." });
    await pass();
    expect(answer.over).toBe(false);
    speech.handleSpeaking({ state: "end", text: "Koszyk jest pusty." });
    await pass();
    expect(answer.over).toBe(true);
  });

  it("reads the words, not the signs around them", async () => {
    speak("Kliknij **Zapisz** w `Ustawieniach`.");
    await pass();
    expect(said).toHaveBeenCalledWith("Kliknij Zapisz w Ustawieniach.");
  });

  it("is over at once when there is nothing to say", async () => {
    const answer = speak("**  **");
    await pass();
    expect(answer.over).toBe(true);
    expect(said).not.toHaveBeenCalled();
  });

  it("is over when the voice cannot start or breaks, but not when a microphone does", async () => {
    said.mockRejectedValueOnce(new Error("Brak silnika głosu"));
    const refused = speak("Raz.");
    await pass();
    expect(refused.over).toBe(true);
    const broken = speak("Dwa.");
    await pass();
    speech.handleError({ message: "Mikrofon rozłączony", owner: "live", captureId: 3 });
    await pass();
    expect(broken.over).toBe(false);
    speech.handleError({ message: "Głos nie działa" });
    await pass();
    expect(broken.over).toBe(true);
  });

  it("stops only its own words", async () => {
    speech.hush();
    expect(stop).not.toHaveBeenCalled();
    const answer = speak("Długa odpowiedź.");
    await pass();
    speech.hush();
    await pass();
    expect(stop).toHaveBeenCalledOnce();
    expect(answer.over).toBe(true);
    speech.hush();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("the next words end the ones before, and have all their time", async () => {
    const first = speak("Raz.");
    await pass(3000);
    const second = speak("a".repeat(300));
    await pass(10_000);
    expect([first.over, second.over]).toEqual([true, false]);
  });

  it("does not wait for ever: the core says nothing when somebody else has cut it short", async () => {
    const answer = speak("Gotowe.");
    await pass(4000);
    expect(answer.over).toBe(false);
    await pass(4000);
    expect(answer.over).toBe(true);
    const long = speak("a".repeat(300));
    await pass(30_000);
    expect(long.over).toBe(false);
    await pass(30_000);
    expect(long.over).toBe(true);
  });
});
