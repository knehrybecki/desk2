// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotRun } from "@desk2/protocol";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { RunReader } from "./RunReader";

let host: HTMLDivElement;
let root: Root;
let opener: HTMLButtonElement;
const onClose = vi.fn();
const onDiscuss = vi.fn();
const onDiscussRun = vi.fn();
const now = new Date(2026, 11, 24, 10, 0).getTime();
const run: BotRun = {
  id: "run-1",
  botId: "bot-1",
  trigger: "manual",
  startedMs: now - 3_600_000,
  endedMs: now - 3_400_000,
  status: "ok",
  summary: "claude / opus / low: Wybór ręczny\nTokeny: 1994\nWstęp.\n\n## Ważne\n- **Kolejka rośnie.** 120 czeka.\n\n## Liczby\nObrót w normie.\n\n## Źródła\nPanel.",
};
const scrolled = vi.fn();
const onRun = vi.fn();
const show = (section?: string, over: Partial<BotRun> = {}) =>
  act(async () => root.render(
    <RunReader run={{ ...run, ...over }} now={now} section={section} busy={false} fullAccess onRun={onRun} onEdit={vi.fn()} onClose={onClose} onDiscuss={onDiscuss} onDiscussRun={onDiscussRun} />,
  ));
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled(this.dataset.section); };
  opener = document.createElement("button");
  host = document.createElement("div");
  document.body.append(opener, host);
  opener.focus();
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  opener.remove();
  vi.clearAllMocks();
});

describe("the reader of a report", () => {
  it("shows the whole report under its verdict, with what the run cost", async () => {
    await show();
    expect(host.querySelector("h2")?.textContent).toBe("1 ważna sprawa");
    for (const words of ["Wstęp.", "120 czeka.", "Obrót w normie.", "Panel.", "claude / opus / low", "1994", "3 min 20 s"]) {
      expect(host.textContent).toContain(words);
    }
    expect([...host.querySelectorAll(".br-toc li")].map((li) => li.textContent)).toEqual(["Ważne1", "Liczby", "Źródła"]);
    expect(document.activeElement).toBe(host.querySelector("h2"));
  });

  it("opens at the section asked for and follows the table of contents", async () => {
    await show("liczby");
    expect(scrolled).toHaveBeenLastCalledWith("liczby");
    await act(async () => (host.querySelector<HTMLButtonElement>(".br-toc li:last-child button")!).click());
    expect(scrolled).toHaveBeenLastCalledWith("zrodla");
    expect(host.querySelector(".br-toc [aria-current]")?.textContent).toBe("Źródła");
  });

  it("closes with Escape and gives the focus back", async () => {
    await show();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => root.render(<></>));
    expect(document.activeElement).toBe(opener);
  });

  it("says why there is no report and what to do about it", async () => {
    await show(undefined, { status: "failed", summary: "timed out after 30 minutes" });
    expect(host.querySelector("h3")?.textContent).toBe("Raport nie powstał: przebieg trwał za długo");
    await click("Uruchom ponownie");
    expect(onRun).toHaveBeenCalledOnce();
  });

  it("has a name for the way back also where only its arrow is seen", async () => {
    await show();
    expect(button("Rozmowa").getAttribute("aria-label")).toBe("Rozmowa");
  });

  it("takes the focus also when there is no report", async () => {
    await show(undefined, { status: "skipped", summary: "paused" });
    expect(host.querySelector(".br-reader")?.contains(document.activeElement)).toBe(true);
  });

  it("says why the run started late and what Desk warned about", async () => {
    await show(undefined, {
      late: { dueMs: now - 7_200_000, asleep: true },
      summary: "claude / opus / low: x\nTokeny: 1\nUwaga: wykorzystano co najmniej 80% budżetu tokenów.\n## Liczby\nx",
    });
    expect([...host.querySelectorAll(".br-page .br-note")].map((p) => p.textContent)).toEqual([
      expect.stringContaining("Miało ruszyć"), "wykorzystano co najmniej 80% budżetu tokenów.",
    ]);
  });

  it("shows all a bot wrote before it was refused a tool", async () => {
    await show(undefined, { status: "failed", summary: `claude / opus / low: x\nTokeny: 1\nBrak uprawnień: przeglądarka\n${"Zdanie o sklepie. ".repeat(60)}` });
    expect(host.querySelector(".br-clamp")).toBeNull();
    expect(button("Czytaj cały raport")).toBeUndefined();
  });

  it("goes back to the conversation and asks about the report there", async () => {
    await show();
    await click("Rozmowa");
    expect(onClose).toHaveBeenCalledOnce();
    await click("Omów w czacie");
    expect(onDiscussRun).toHaveBeenCalledOnce();
    await click("Omów");
    expect(onDiscuss).toHaveBeenCalledWith("Kolejka rośnie. 120 czeka.");
  });
});
