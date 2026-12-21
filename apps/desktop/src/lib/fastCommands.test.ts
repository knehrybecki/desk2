import { describe, expect, it } from "vitest";
import { extractPlannerActions, parseFastPolishCommand } from "./fastCommands";

describe("OpenSky-style deterministic Polish fast commands", () => {
  it("parses open_app, click, type, and stop without an LLM", () => {
    expect(parseFastPolishCommand("Otwórz Safari.")).toEqual({ kind: "open_app", app: "Safari" });
    expect(parseFastPolishCommand("uruchom aplikację Visual Studio Code")).toEqual({
      kind: "open_app",
      app: "Visual Studio Code",
    });
    expect(parseFastPolishCommand("Kliknij przycisk Wyślij!")).toEqual({ kind: "click", target: "Wyślij" });
    expect(parseFastPolishCommand("Wpisz cześć w pole Szukaj")).toEqual({
      kind: "type",
      text: "cześć",
      target: "Szukaj",
    });
    expect(parseFastPolishCommand("stop")).toEqual({ kind: "stop" });
  });

  it("defers complex questions to the Planner instead of false-matching", () => {
    expect(parseFastPolishCommand("Otwórz Safari i sprawdź pogodę w Warszawie")).toBeNull();
    expect(parseFastPolishCommand("Jakie mam dzisiaj zadania w projekcie desk?")).toBeNull();
  });

  it("extracts structured [AKCJA: ...] directives from planner output", () => {
    const out = extractPlannerActions('Znalazłem przycisk Zapisz.\n[AKCJA: click {"target":"Zapisz"}]');
    expect(out.cleanText).toBe("Znalazłem przycisk Zapisz.");
    expect(out.actions).toEqual([{ action: "click", target: "Zapisz" }]);
  });
});
