// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotRun } from "@desk2/protocol";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { RunList } from "./RunList";

let host: HTMLDivElement;
let root: Root;
const onOpen = vi.fn();
const now = new Date(2026, 11, 24, 10, 0).getTime();
const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).getTime();
const HEAD = "claude / opus / low: Wybór ręczny\nTokeny: 1994\n";
const run = (id: string, startedMs: number, summary: string, over: Partial<BotRun> = {}): BotRun => ({ id, botId: "bot-1", trigger: "schedule", startedMs, endedMs: startedMs + 1000, status: "ok", summary: HEAD + summary, ...over });
const show = (runs: BotRun[], current?: string) => act(async () => root.render(<RunList runs={runs} now={now} current={current} onOpen={onOpen} />));
const rows = () => [...host.querySelectorAll<HTMLButtonElement>(".br-item")];
const texts = (selector: string) => [...host.querySelectorAll(selector)].map((e) => e.textContent);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("the list of runs of a bot", () => {
  it("says of each what came of it, in one line, newest first and by day", async () => {
    await show([
      run("old", at(20, 9), "Wszystko **gra** w [panelu](https://example.com)."),
      run("new", at(24, 9), "Płatności stoją.\n\n## Pilne\n- **Karta.** Odrzuca."),
      run("yesterday", at(23, 9), "Brak uprawnień: przeglądarka\nNie sprawdziłem.", { status: "failed" }),
    ]);
    expect(texts("h4")).toEqual(["Dziś", "Wczoraj", "Wcześniej"]);
    expect(texts(".br-item-title")).toEqual(["1 sprawa pilna", "Zabrakło uprawnień, raport jest niepełny", "Raport"]);
    expect(texts(".br-item-lead")).toEqual(["Płatności stoją.", "przeglądarka", "Wszystko gra w panelu."]);
    expect(texts(".br-item-time")).toEqual(["09:00", "09:00", "20.12 09:00"]);
    expect(host.textContent).not.toMatch(/Tokeny|\*\*|https/);
  });

  it("opens the one clicked and marks the one being read", async () => {
    const runs = [run("a", at(24, 9), "Jedno."), run("b", at(24, 8), "Drugie.")];
    await show(runs, "b");
    expect(rows().map((r) => r.getAttribute("aria-current"))).toEqual([null, "true"]);
    await act(async () => rows()[1].click());
    expect(onOpen).toHaveBeenCalledWith(runs[1]);
  });

  it("folds runs with nothing new that follow one another", async () => {
    const quiet = "[NO_ACTION] Bez zmian.";
    await show([run("a", at(24, 9), quiet), run("b", at(24, 8), quiet), run("c", at(24, 7), quiet), run("d", at(24, 6), "Coś nowego."), run("e", at(24, 5), quiet)]);
    expect(texts(".br-item-title")).toEqual(["3 razy nic nowego", "Raport", "Nic nowego"]);
    await act(async () => rows()[0].click());
    expect(onOpen.mock.calls[0][0].id).toBe("a");
  });

  it("shows an error it does not know by its first line, as it is", async () => {
    await show([run("a", at(24, 9), "", { status: "failed", summary: "exit 1: **boom**\nat line 4" })]);
    expect(texts(".br-item-title")).toEqual(["Przebieg się nie udał"]);
    expect(texts(".br-item-lead")).toEqual(["exit 1: **boom**"]);
  });
});
