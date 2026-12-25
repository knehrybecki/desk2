// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotRun } from "@desk2/protocol";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

import { RunCard } from "./RunCard";

let host: HTMLDivElement;
let root: Root;
const onRun = vi.fn();
const now = new Date(2026, 11, 24, 10, 0).getTime();
const run = (over: Partial<BotRun>): BotRun => ({ id: "run-1", botId: "bot-1", trigger: "schedule", startedMs: now - 3_600_000, endedMs: now, status: "ok", summary: "", ...over });
const onEdit = vi.fn();
const show = (over: Partial<BotRun>, busy = false, fullAccess = true) =>
  act(async () => root.render(<RunCard run={run(over)} now={now} busy={busy} onRun={onRun} fullAccess={fullAccess} onEdit={onEdit} />));
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;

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

describe("a run in the conversation of a bot", () => {
  it("shows the report without what Desk writes before it", async () => {
    await show({ summary: "claude / opus / low: Wybór ręczny\nTokeny: 1994\nKontrola przeszła." });
    expect(host.textContent).toContain("Kontrola przeszła.");
    expect(host.textContent).not.toContain("Tokeny");
    expect(button("Uruchom teraz")).toBeUndefined();
  });

  it("says why a failed or skipped one has no report, and runs it again", async () => {
    await show({ status: "failed", summary: "interrupted: the app closed during the run" });
    expect(host.textContent).toContain("Desk został zamknięty w trakcie.");
    await act(async () => button("Uruchom teraz").click());
    expect(onRun).toHaveBeenCalledOnce();
    await show({ status: "skipped", summary: "daily run limit reached" }, true);
    expect(host.textContent).toContain("Osiągnięto dzienny limit uruchomień");
    expect(button("Uruchom teraz").disabled).toBe(true);
  });

  it("says when a late one was due and why it did not start then", async () => {
    const dueMs = new Date(2026, 11, 24, 7, 30).getTime();
    await show({ trigger: "catch-up", summary: "ok", late: { dueMs, asleep: true } });
    expect(host.textContent).toContain("Miało ruszyć: Dziś 07:30. Mac wtedy spał.");
    await show({ trigger: "catch-up", summary: "ok", late: { dueMs, asleep: false } });
    expect(host.textContent).toContain("Desk był wtedy wyłączony.");
  });

  it("says which permissions were missing and where to give them, and is not green", async () => {
    const summary = "claude / opus / low: Wybór ręczny\nTokeny: 5\nBrak uprawnień: przeglądarka, WebSearch\nNie mogłem **sprawdzić** strony.";
    await show({ status: "failed", summary }, false, false);
    const pill = host.querySelector<HTMLElement>(".bots-run-pill")!;
    expect([pill.textContent, pill.dataset.status]).toEqual(["Brak uprawnień", "failed"]);
    expect(host.textContent).toContain("Zabrakło uprawnień: przeglądarka, WebSearch.");
    expect(host.textContent).toContain("Edytuj bota → Uprawnienia → Pełny dostęp");
    expect(host.querySelector("strong")?.textContent).toBe("sprawdzić");
    expect(host.textContent).not.toContain("Tokeny");
    await act(async () => button("Edytuj bota").click());
    expect(onEdit).toHaveBeenCalledOnce();
    // With full access there is nothing to choose.
    await show({ status: "failed", summary });
    expect(button("Edytuj bota")).toBeUndefined();
    expect(host.textContent).toContain("Ten bot ma już pełny dostęp");
  });

  it("does not take the words of a bot for a refusal of its tools", async () => {
    await show({ summary: "claude / opus / low: Wybór ręczny\nTokeny: 5\nBrak uprawnień: to tylko zdanie z raportu." });
    expect(host.querySelector(".bots-run-pill")!.textContent).toBe("OK");
    expect(host.textContent).toContain("Brak uprawnień: to tylko zdanie z raportu.");
  });

  it("shows the report formatted as in the conversation, folded or not, and an error as it is", async () => {
    const long = Array.from({ length: 12 }, (_, i) => `- **punkt ${i}** w \`pliku\``).join("\n");
    await show({ summary: long });
    expect(host.querySelector(".bots-run-summary strong")?.textContent).toBe("punkt 0");
    await act(async () => button("Pokaż całość").click());
    expect(host.querySelectorAll("li")).toHaveLength(12);
    expect(host.textContent).not.toMatch(/\*\*|`/);
    await show({ status: "failed", summary: "exit 1: **boom**" });
    expect(host.textContent).toContain("exit 1: **boom**");
  });

  it("folds a long report until it is asked for", async () => {
    await show({ summary: Array.from({ length: 12 }, (_, i) => `linia ${i}`).join("\n") });
    expect(host.querySelector(".bots-run-summary")).not.toBeNull();
    await act(async () => button("Pokaż całość").click());
    expect(host.querySelector(".bots-run-summary")).toBeNull();
    expect(button("Zwiń")).toBeDefined();
  });
});
