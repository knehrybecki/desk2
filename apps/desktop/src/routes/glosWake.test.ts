import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import { WAKE_TEXT } from "@/lib/wakeText";
import { Component } from "./dc/glos.logic";
import template from "./dc/glos.tpl.html?raw";

afterEach(() => vi.unstubAllGlobals());

const screen = (native: boolean) => {
  vi.stubGlobal("window", { ...(native ? { __TAURI_INTERNALS__: {} } : {}), matchMedia: () => ({ matches: true }) });
  const logic = new Component({
    wakeState: { phrase: "dzień dobry", phase: "off", enabled: false },
    wakeCopy: WAKE_TEXT.pl,
    voiceTrialPhase: "idle",
    actions: { startVoice: vi.fn(), stopVoice: vi.fn() },
  });
  logic.setState({ tab: 1 });
  return logic;
};

describe("Głos wake panel", () => {
  it("uses only the configured wake phrase, states that the recording test starts the microphone, and hides simulated commands natively", () => {
    const logic = screen(true);
    const values = logic.renderVals();
    const html = renderToStaticMarkup(renderTemplate(compile(template), values));
    expect(html).toContain("dzień dobry");
    expect(html).toContain("włącza mikrofon");
    expect(html).not.toContain("Mikrofon pozostanie wyłączony");
    expect(html).not.toContain("otwórz Safari");
    expect(html).not.toContain('placeholder="desk"');
    expect(values.micDot).toBe("");
    expect(logic.props.actions.startVoice).not.toHaveBeenCalled();
  });

  it("shows a real readiness indicator and does not invent an action for a local transcript", () => {
    const logic = screen(true);
    logic.props = { ...logic.props, voiceTrialPhase: "starting" };
    expect(logic.renderVals().listening).toBe(false);
    logic.props = { ...logic.props, voiceTrialPhase: "listening" };
    expect(logic.renderVals().listening).toBe(true);
    const before = logic.props;
    logic.props = { ...before, voiceFinal: { seq: 1, text: "Otwórz Safari" }, voiceTrialPhase: "idle" };
    logic.componentDidUpdate(before);
    expect(logic.renderVals().heard).toBe("Otwórz Safari");
    expect(logic.renderVals().reaction).toBe("");
  });

  it("keeps the click-to-preview chips in the browser fixture", () => {
    const logic = screen(false);
    expect((logic.renderVals().commands as unknown[]).length).toBeGreaterThan(0);
  });

  it("does not claim automatic downloads or a Reverb pipeline when the native engine is the fallback", () => {
    const logic = screen(true);
    logic.setState({ tab: 3 });
    logic.props = { ...logic.props, engineLabel: "Głos systemowy (zapasowy)" };
    const values = logic.renderVals();
    const html = renderToStaticMarkup(renderTemplate(compile(template), values));
    expect(html).not.toContain("Pobieraj zalecane po instalacji");
    expect(values.pipeline[3].label).toBe("Głos systemowy (zapasowy)");
    expect(values.speechModels.map((model: { id: string }) => model.id)).toEqual([
      "whisper-pl",
      "parakeet",
      "piper-pl",
      "reverb",
    ]);
  });
});
