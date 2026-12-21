import { describe, expect, it } from "vitest";
import { voiceEngineView } from "./voiceEngine";

describe("honest speech engine status", () => {
  it("does not claim Reverb just because its weights exist", () => {
    expect(voiceEngineView({ engine: "system", reason: "helper_missing" }, "pl")).toMatchObject({
      label: "Głos systemowy (zapasowy)", action: "retry",
    });
    expect(voiceEngineView({ engine: "system", reason: "helper_missing" }, "pl").detail).toContain("pomocnika");
  });
  it("distinguishes weights, failed start, and a working helper", () => {
    expect(voiceEngineView({ engine: "system", reason: "weights_missing" }, "pl").action).toBe("download");
    expect(voiceEngineView({ engine: "system", reason: "start_failed" }, "pl").detail).toContain("uruchomić");
    expect(voiceEngineView({ engine: "reverb", reason: null }, "pl")).toMatchObject({ label: "Reverb-TTS", action: null });
  });
  it("shows checking and unavailable honestly in both languages", () => {
    expect(voiceEngineView(undefined, "pl").label).toContain("Sprawdzanie");
    expect(voiceEngineView({ engine: "unavailable", reason: "unsupported_platform" }, "en").label).toBe("No speech engine");
  });
});
