import { describe, expect, it, vi } from "vitest";
import { MicLease } from "./micLease";
import { WakeController, loadWakeSettings, parseWakeCommand, parseWakeSettingsEvent } from "./wakeController";

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
function setup() {
  const mic = new MicLease();
  const backend = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), run: vi.fn(async () => {}), error: vi.fn() };
  const controller = new WakeController(backend, mic);
  return { mic, backend, controller };
}

describe("global wake listener", () => {
  it("accepts only explicit well-formed settings from the onboarding action", () => {
    expect(parseWakeSettingsEvent({ enabled: true, phrase: "  Hej   Desk  " })).toEqual({ enabled: true, phrase: "hej desk" });
    expect(parseWakeSettingsEvent({ enabled: false, phrase: "dzień dobry" })).toEqual({ enabled: false, phrase: "dzień dobry" });
    for (const raw of [null, "on", {}, { enabled: "true", phrase: "hej desk" }, { enabled: true }, { enabled: true, phrase: "" }, { enabled: true, phrase: "; run" }]) {
      expect(parseWakeSettingsEvent(raw)).toBeNull();
    }
  });
  it("is opt-in and does not report listening until the real microphone is ready", async () => {
    expect(loadWakeSettings(null)).toEqual({ enabled: false, phrase: "hej desk" });
    const { controller, backend } = setup();
    controller.configure({ enabled: true, phrase: "hej desk" });
    await flush();
    expect(backend.start).toHaveBeenCalledWith({ owner: "wake", wakeWord: "hej desk", language: "pl-PL" });
    expect(controller.getSnapshot().phase).toBe("starting");
    controller.handleState({ listening: true, held: false, owner: "wake", captureId: 7 });
    expect(controller.getSnapshot().phase).toBe("listening");
    controller.configure({ enabled: false, phrase: "hej desk" });
    expect(backend.stop).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().phase).toBe("off");
  });

  it("runs only an addressed command from the current wake capture", async () => {
    const { controller, backend } = setup();
    controller.configure({ enabled: true, phrase: "hej desk" });
    controller.handleState({ listening: true, held: false, owner: "wake", captureId: 4 });
    controller.handleCommand({ text: "otwórz konta", owner: "hold", captureId: 4 });
    controller.handleCommand({ text: "otwórz konta", owner: "wake", captureId: 3 });
    controller.handleCommand({ text: "otwórz konta" });
    expect(backend.run).not.toHaveBeenCalled();
    controller.handleCommand({ text: "otwórz konta", owner: "wake", captureId: 4 });
    await flush();
    expect(backend.run).toHaveBeenCalledWith({ type: "navigate", screen: "konta" });
    controller.handleCommand({ text: "wyślij pliki klientom", owner: "wake", captureId: 4 });
    // Anything that is not a command of Desk is a question for the assistant.
    expect(backend.run).toHaveBeenLastCalledWith({ type: "ask", text: "wyślij pliki klientom" });
    expect(backend.error).not.toHaveBeenCalled();
  });

  it("yields to calls and holds without stopping their microphone and resumes after they end", async () => {
    const { controller, mic, backend } = setup();
    controller.configure({ enabled: true, phrase: "hej desk" });
    controller.handleState({ listening: true, held: false, owner: "wake", captureId: 4 });
    const call = mic.acquire("call");
    controller.handleState({ listening: false, held: false, owner: "wake", captureId: 4 });
    controller.handleState({ listening: true, held: false, owner: "call", captureId: 5 });
    expect(controller.getSnapshot().phase).toBe("paused");
    controller.handleCommand({ text: "otwórz konta", owner: "wake", captureId: 4 });
    expect(backend.run).not.toHaveBeenCalled();
    expect(backend.stop).not.toHaveBeenCalled();
    mic.release("call", call.token);
    controller.handleState({ listening: false, held: false, owner: "call", captureId: 5 });
    await flush();
    expect(backend.start).toHaveBeenCalledTimes(2);
  });

  it("pauses while locked or speaking and ignores late microphone events", async () => {
    const { controller, backend } = setup();
    controller.configure({ enabled: true, phrase: "hej desk" });
    controller.handleState({ listening: true, held: false, owner: "wake", captureId: 4 });
    controller.setBlocked(true);
    expect(controller.getSnapshot().phase).toBe("paused");
    controller.handleState({ listening: true, held: false, owner: "wake", captureId: 4 });
    controller.handleCommand({ text: "zablokuj", owner: "wake", captureId: 4 });
    expect(backend.run).not.toHaveBeenCalled();
    controller.setBlocked(false);
    await flush();
    expect(backend.start).toHaveBeenCalledTimes(2);
    controller.dispose();
    expect(controller.getSnapshot().phase).toBe("off");
  });

  it("reports start failure without a busy retry loop and lets the user retry", async () => {
    const { controller, backend } = setup();
    backend.start.mockRejectedValueOnce(new Error("Brak dostępu do mikrofonu"));
    controller.configure({ enabled: true, phrase: "hej desk" });
    await flush(); await flush();
    expect(controller.getSnapshot().phase).toBe("error");
    expect(backend.start).toHaveBeenCalledTimes(1);
    controller.configure({ enabled: true, phrase: "hej desk" });
    expect(backend.start).toHaveBeenCalledTimes(2);
  });

  it("ignores errors from speech output and another capture but exposes its own error", () => {
    const { controller } = setup();
    controller.configure({ enabled: true, phrase: "hej desk" });
    controller.handleState({ listening: true, held: false, owner: "wake", captureId: 7 });
    controller.handleError({ message: "TTS" });
    controller.handleError({ message: "Call", owner: "call", captureId: 8 });
    controller.handleError({ message: "Old", owner: "wake", captureId: 6 });
    expect(controller.getSnapshot().phase).toBe("listening");
    controller.handleError({ message: "Local model failed", owner: "wake", captureId: 7 });
    expect(controller.getSnapshot()).toMatchObject({ phase: "error", error: "Local model failed" });
  });

  it("restarts after a phrase change only after its old capture has stopped", async () => {
    const { controller, backend } = setup();
    let finish!: () => void;
    backend.stop.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    controller.configure({ enabled: true, phrase: "hej desk" });
    controller.handleState({ listening: true, held: false, owner: "wake", captureId: 7 });
    controller.configure({ enabled: true, phrase: "dzień dobry" });
    expect(backend.start).toHaveBeenCalledTimes(1);
    finish();
    await flush();
    expect(backend.start).toHaveBeenLastCalledWith({ owner: "wake", wakeWord: "dzień dobry", language: "pl-PL" });
  });

  it("ignores readiness and errors delivered late by a displaced capture", () => {
    const { controller, backend } = setup();
    controller.configure({ enabled: true, phrase: "hej desk" });
    controller.handleState({ listening: true, held: false, owner: "wake", captureId: 7 });
    controller.handleState({ listening: true, held: false, owner: "call", captureId: 6 });
    expect(controller.getSnapshot().phase).toBe("listening");
    controller.handleState({ listening: false, held: false, owner: "wake", captureId: 7 });
    controller.handleError({ message: "Old failure", owner: "wake", captureId: 6 });
    expect(controller.getSnapshot().phase).toBe("paused");
    expect(backend.stop).not.toHaveBeenCalled();
  });

  it("never turns arbitrary speech into a shell, network request, or unlock", () => {
    expect(parseWakeCommand("Otwórz ustawienia.")).toEqual({ type: "navigate", screen: "opcje" });
    expect(parseWakeCommand("otwórz przegląd")).toEqual({ type: "navigate", screen: "przeglad" });
    expect(parseWakeCommand("kawa")).toEqual({ type: "coffee" });
    expect(parseWakeCommand("zablokuj desk")).toEqual({ type: "lock" });
    expect(parseWakeCommand("nowy projekt")).toEqual({ type: "new-project" });
    expect(parseWakeCommand("cisza")).toEqual({ type: "stop" });
    for (const text of ["odblokuj", "rm -rf /", "otwórz https://example.test", "wyślij maila", "inne konta proszę"]) {
      expect(parseWakeCommand(text)).toBeNull();
    }
  });
});
