import { describe, expect, it } from "vitest";
import { parseFastPolishCommand, quickAction } from "./fastCommands";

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
    expect(parseFastPolishCommand("Włącz tryb ciemny")).toBeNull();
    expect(parseFastPolishCommand("Jakie mam dzisiaj zadania w projekcie desk?")).toBeNull();
  });
});

describe("a plain command as one action, without an agent", () => {
  /** A picture at half size of a display to the left of the main one. */
  const shot = { width: 1000, height: 500, screenX: -3440, screenY: 0, screenWidth: 2000, screenHeight: 1000 };
  const nowhere = async () => null;

  it("opens an application and types the dictated text", async () => {
    expect(await quickAction("Otwórz Safari.", shot, nowhere)).toEqual({ type: "open", app: "Safari", why: "" });
    expect(await quickAction("Wpisz Dzień dobry", shot, nowhere)).toEqual({ type: "type", text: "Dzień dobry", why: "" });
  });

  it("clicks the control it has found, under the name that stands on it", async () => {
    const asked: string[] = [];
    const found = async (target: string) => {
      asked.push(target);
      return { x: -3040, y: 200, label: "Wyślij później" };
    };
    expect(await quickAction("kliknij przycisk wyślij", shot, found)).toEqual({
      type: "click", x: 200, y: 100, button: "left", double: false, why: "Wyślij później",
    });
    expect(asked).toEqual(["wyślij"]);
  });

  it("leaves everything else to the agent", async () => {
    const here = async () => ({ x: -3040, y: 200, label: "Enter" });
    for (const text of [
      "co tu widać?", "napisz do Anny, że będę później", "wpisz cześć w pole Szukaj", "naciśnij Enter", "stop", "otwórz ~/Desktop",
    ]) expect(await quickAction(text, shot, here), text).toBeNull();
    expect(await quickAction("kliknij Wyślij", shot, nowhere)).toBeNull();
    const elsewhere = async () => ({ x: 10, y: 10, label: "Wyślij" });
    expect(await quickAction("kliknij Wyślij", shot, elsewhere)).toBeNull();
  });
});
