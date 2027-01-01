// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotRun } from "@desk2/protocol";

const words = vi.hoisted(() => new Map<string, string>());
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => words.get(text) ?? text }));

import { RunCard } from "./RunCard";

let host: HTMLDivElement;
let root: Root;
const onRun = vi.fn();
const onEdit = vi.fn();
const onDiscuss = vi.fn();
const onDiscussRun = vi.fn();
const now = new Date(2026, 11, 24, 10, 0).getTime();
const HEAD = "claude / opus / low: Wybór ręczny\nTokeny: 1994\n";
const run = (over: Partial<BotRun>): BotRun => ({ id: "run-1", botId: "bot-1", trigger: "schedule", startedMs: now - 3_600_000, endedMs: now, status: "ok", summary: "", ...over });
const show = (over: Partial<BotRun>, busy = false, fullAccess = true, focus?: number) =>
  act(async () => root.render(<RunCard run={run(over)} now={now} busy={busy} onRun={onRun} fullAccess={fullAccess} onEdit={onEdit} onDiscuss={onDiscuss} onDiscussRun={onDiscussRun} focus={focus} />));
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const title = () => host.querySelector("h3")?.textContent;
const state = () => host.querySelector("article")?.dataset.state;
const click = (text: string) => act(async () => button(text)!.click());

const SHAPED = `${HEAD}Płatności wymagają reakcji dziś.

## Pilne
- **Karta odrzuca klientów.** 14 nieudanych prób. Zrób: włącz zapasową bramkę. \`shop gateway use backup\` [Panel płatności](https://example.com/p)
- **Certyfikat wygasa.** Za 2 dni.

## Ważne
- **Kolejka maili rośnie.** 120 czeka.

## Do wiadomości
- Kopia przeszła.

## Liczby
Obrót w normie.`;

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

describe("a report with the agreed headings", () => {
  it("leads with how many cases are urgent and shows them whole", async () => {
    await show({ summary: SHAPED });
    expect(title()).toBe("2 sprawy pilne");
    expect(state()).toBe("urgent");
    expect(host.textContent).toContain("poza tym 2 inne");
    expect(host.textContent).toContain("Płatności wymagają reakcji dziś.");
    expect(host.textContent).toContain("Karta odrzuca klientów");
    expect(host.textContent).toContain("Zrób: włącz zapasową bramkę.");
    expect(host.querySelector(".br-cmd code")?.textContent).toBe("shop gateway use backup");
    expect(host.querySelector('a[href="https://example.com/p"]')?.textContent).toBe("Panel płatności");
    const reportText = [...host.querySelectorAll(".br-body, .br-group")].map((el) => el.textContent).join("\n");
    expect(reportText).not.toMatch(/##|\*\*|Tokeny/);
    expect(host.querySelector("details.br-tech")?.textContent).toContain("1994");
  });

  it("shows every group and every section in full, without a separate reader", async () => {
    await show({ summary: SHAPED });
    expect(host.textContent).toContain("120 czeka.");
    expect(host.textContent).toContain("Obrót w normie.");
    expect(host.querySelector("details")?.open).toBe(false);
    expect(host.querySelector(".br-clamp")).toBeNull();
    expect(button("Czytaj cały raport")).toBeUndefined();
    expect(host.textContent).not.toContain("Dalej:");
  });

  it("says what woke the bot in the place of the kind of the start", async () => {
    await show({ trigger: "file-change", summary: SHAPED, woke: { by: [{ key: "a", what: "added", name: "a.pdf", folder: "/home/me/Faktury", atMs: now }] } });
    expect(host.querySelector(".br-meta")?.textContent).toBe("Obudził go plik a.pdf w folderze Faktury · poza tym 2 inne");
  });

  it("shows the important cases whole when nothing is urgent", async () => {
    await show({ summary: `${HEAD}## Ważne\n- **Kolejka rośnie.** 120 czeka.` });
    expect(title()).toBe("1 ważna sprawa");
    expect(host.textContent).toContain("120 czeka.");
    await show({ summary: `${HEAD}## Do wiadomości\n- Kopia przeszła.` });
    expect(title()).toBe("Nic pilnego");
  });

  it("asks about one case or about the whole report", async () => {
    await show({ summary: SHAPED });
    await click("Omów");
    expect(onDiscuss).toHaveBeenCalledWith("Karta odrzuca klientów. 14 nieudanych prób. Zrób: włącz zapasową bramkę.");
    await click("Omów w czacie");
    expect(onDiscussRun).toHaveBeenCalledOnce();
    expect(host.querySelector('button[aria-label="Kopiuj raport"]')).not.toBeNull();
    // A reply influenced by a stranger must not become a prompt to the owner's tool-enabled chat.
    await show({ trigger: "git-issue", summary: SHAPED + "\n![x](https://example.org/pixel)" });
    expect(button("Omów")).toBeUndefined();
    expect(button("Omów w czacie")).toBeUndefined();
    expect(host.querySelector(".br-body img")).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Uruchom ponownie"]')!.click());
    expect(onRun).toHaveBeenCalledOnce();
  });

  it("scrolls into view and takes focus when requested, including again", async () => {
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    await show({ summary: SHAPED }, false, true, 1);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(host.querySelector("article"));
    await show({ summary: SHAPED }, false, true, 2);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("asks in the language of Desk", async () => {
    words.set("Zrób:", "Action:");
    await show({ summary: SHAPED });
    await click("Omów");
    expect(onDiscuss).toHaveBeenCalledWith("Karta odrzuca klientów. 14 nieudanych prób. Action: włącz zapasową bramkę.");
    words.clear();
  });
});

describe("a report in any other shape", () => {
  it("shows a short one whole, as a document", async () => {
    await show({ summary: `${HEAD}Kontrola przeszła.` });
    expect(title()).toBe("Raport");
    expect(host.querySelector(".br-body")?.textContent).toContain("Kontrola przeszła.");
    expect(host.querySelector(".br-body")?.textContent).not.toContain("Tokeny");
    expect(host.querySelector<HTMLDetailsElement>("details.br-tech")?.open).toBe(false);
    expect(button("Uruchom teraz")).toBeUndefined();
  });

  it("takes its own title and shows every section in full", async () => {
    const long = `${HEAD}# Przegląd opinii\n\nTydzień spokojny.\n\n## Skargi\n${"Długie zdanie o dostawie. ".repeat(30)}\n\n## Pochwały\nMontaż.`;
    await show({ summary: long });
    expect(title()).toBe("Przegląd opinii");
    expect(host.textContent).toContain("Tydzień spokojny.");
    expect(host.textContent).toContain("Długie zdanie o dostawie.");
    expect(host.textContent).toContain("Montaż.");
    expect(host.querySelector(".br-clamp")).toBeNull();
    expect(button("Czytaj cały raport")).toBeUndefined();
  });

  it("shows a report longer than 420 characters with all three case groups and sections", async () => {
    const long = [
      `${HEAD}Krótkie podsumowanie.`,
      "## Pilne",
      `- **Pierwsza pilna sprawa.** ${"x".repeat(180)}`,
      `- **Druga pilna sprawa.** ${"y".repeat(100)}`,
      "## Ważne",
      `- **Ważna sprawa.** ${"z".repeat(140)}`,
      "## Do wiadomości",
      `- Pierwsza informacja. ${"a".repeat(70)}`,
      `- Druga informacja. ${"b".repeat(70)}`,
      "## Pierwsza sekcja",
      `Treść pierwszej sekcji. ${"c".repeat(100)}`,
      "## Druga sekcja",
      `Treść drugiej sekcji. ${"d".repeat(100)}`,
    ].join("\n\n");
    expect(long.length).toBeGreaterThan(420);
    await show({ summary: long });
    for (const text of ["Krótkie podsumowanie.", "Pierwsza pilna sprawa", "Druga pilna sprawa", "Ważna sprawa", "Pierwsza informacja.", "Druga informacja.", "Pierwsza sekcja", "Druga sekcja", "Treść pierwszej sekcji.", "Treść drugiej sekcji."]) {
      expect(host.textContent).toContain(text);
    }
    expect([...host.querySelectorAll(".br-group")].map((group) => group.getAttribute("data-group"))).toEqual(["urgent", "important", "info"]);
    expect(host.querySelectorAll(".br-section")).toHaveLength(2);
    expect(host.querySelector(".br-clamp")).toBeNull();
    expect(button("Czytaj cały raport")).toBeUndefined();
    expect(host.textContent).not.toContain("Dalej:");
  });
});

describe("a run without a report", () => {
  it("says there is nothing new", async () => {
    await show({ summary: `${HEAD}[NO_ACTION] Sprawdzone, bez zmian.` });
    expect(title()).toBe("Nic nowego");
    expect(state()).toBe("quiet");
    expect(host.textContent).toContain("Sprawdzone, bez zmian.");
    expect(host.textContent).not.toContain("NO_ACTION");
  });

  it("says the bot is working", async () => {
    await show({ status: "running", endedMs: undefined, startedMs: now - 120_000 });
    expect(title()).toBe("Pracuje od 2 min");
    expect(host.textContent).toContain("Raport pojawi się w tym miejscu");
  });

  it("shows what the bot has written so far", async () => {
    await show({ status: "running", endedMs: undefined, summary: `${HEAD}Sprawdzam **koszyk**.` });
    expect(host.querySelector("strong")?.textContent).toBe("koszyk");
    expect(host.textContent).not.toContain("Tokeny");
  });

  it("explains an error it knows, with the raw words kept aside", async () => {
    await show({ status: "failed", summary: `${HEAD}-32603: The model produced no output within 720 seconds` });
    expect(title()).toBe("Raport nie powstał: model nie odpowiedział");
    expect(host.textContent).toContain("Desk czekał 12 minut");
    expect(host.querySelector("details")?.textContent).toContain("-32603");
    await click("Uruchom ponownie");
    expect(onRun).toHaveBeenCalledOnce();
    await click("Zmień model");
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it("shows the first line of an error it does not know, not formatted", async () => {
    await show({ status: "failed", summary: "exit 1: **boom**\nat line 4" });
    expect(title()).toBe("Przebieg się nie udał");
    expect(host.querySelector(".br-body")?.textContent).toContain("exit 1: **boom**");
    expect(host.querySelector(".br-body")?.textContent).not.toContain("at line 4");
  });

  it("says where a run out of time stopped and what it had done", async () => {
    // More than a line of an error usually has: what the bot wrote last goes with it.
    const last = `Sprawdzone dwa źródła. ${"Trzecie w toku. ".repeat(40)}`;
    await show({ status: "failed", summary: `claude / opus / low: Wybór ręczny\nPrzekroczono czas uruchomienia (30 min). W chwili przerwania model streszczał długą rozmowę.\nWykonane kroki: 4 (polecenia w terminalu).\n\nOstatnio bot napisał:\n\n${last}` });
    expect(title()).toBe("Raport nie powstał: przebieg trwał za długo");
    expect(state()).toBe("failed");
    const said = host.querySelector(".br-body")?.textContent;
    expect(said).toContain("Desk przerywa przebieg po 30 minutach. W chwili przerwania model streszczał długą rozmowę.");
    expect(said).not.toContain("Sprawdzone");
    const done = host.querySelector(".br-partial");
    expect(done?.querySelector("h4")?.textContent).toBe("Co bot zdążył zrobić");
    expect(done?.textContent).toContain("Wykonane kroki: 4 (polecenia w terminalu).");
    expect(done?.textContent).toContain("Sprawdzone dwa źródła.");
    expect(done?.querySelector(".br-clamp")).toBeNull();
    expect(button("Czytaj cały raport")).toBeUndefined();
  });

  it("adds nothing when a run out of time left nothing", async () => {
    await show({ status: "failed", summary: "timed out after 30 minutes" });
    expect(host.querySelector(".br-body")?.textContent).toContain("Desk przerywa przebieg po 30 minutach.");
    expect(host.querySelector(".br-partial")).toBeNull();
  });

  it("says Desk was closed", async () => {
    await show({ status: "failed", summary: "interrupted: the app closed during the run" });
    expect(host.textContent).toContain("Desk został zamknięty w trakcie.");
  });

  it("says why one was skipped and runs it anyway", async () => {
    await show({ status: "skipped", summary: "daily run limit reached" }, true);
    expect(title()).toBe("Pominięty: wyczerpany dzienny limit");
    expect(button("Uruchom teraz")?.disabled).toBe(true);
    await click("Zmień limit");
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it("says when a late one was due and why it did not start then", async () => {
    const dueMs = new Date(2026, 11, 24, 7, 30).getTime();
    await show({ trigger: "catch-up", summary: "ok", late: { dueMs, asleep: true } });
    expect(host.textContent).toContain("Miało ruszyć: Dziś 07:30. Mac wtedy spał.");
    await show({ trigger: "catch-up", summary: "ok", late: { dueMs, asleep: false } });
    expect(host.textContent).toContain("Desk był wtedy wyłączony.");
  });
});

describe("a run with refused tools", () => {
  const summary = "claude / opus / low: Wybór ręczny\nTokeny: 5\nBrak uprawnień: przeglądarka, WebSearch\nNie mogłem **sprawdzić** strony.";

  it("says which and where to give them, and keeps what the bot wrote", async () => {
    await show({ status: "failed", summary }, false, false);
    expect(title()).toBe("Zabrakło uprawnień, raport jest niepełny");
    expect(state()).toBe("denied");
    expect(host.textContent).toContain("Zabrakło uprawnień: przeglądarka, WebSearch.");
    expect(host.textContent).toContain("Edytuj bota → Uprawnienia → Pełny dostęp");
    expect(host.querySelector("strong")?.textContent).toBe("sprawdzić");
    await click("Zmień uprawnienia");
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it("offers nothing to choose with full access", async () => {
    await show({ status: "failed", summary });
    expect(button("Zmień uprawnienia")).toBeUndefined();
    expect(host.textContent).toContain("Ten bot ma już pełny dostęp");
  });

  it("does not take the words of a bot for a refusal", async () => {
    await show({ summary: `${HEAD}Brak uprawnień: to tylko zdanie z raportu.` });
    expect(state()).toBe("report");
    expect(host.textContent).toContain("Brak uprawnień: to tylko zdanie z raportu.");
  });
});
