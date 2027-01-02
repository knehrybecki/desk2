// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, EveningView, NoticeView } from "@desk2/protocol";
import { translate, type MessageKey } from "@/i18n";
import { morningFixture } from "@/lib/morningFixture";
import { noticeFixture, noticeFixtureAsked } from "@/lib/noticeFixture";
import { partsOf } from "@/lib/notices";

const fake = vi.hoisted(() => ({ now: null as any, go: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.go }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [] }) }));
vi.mock("@/state/notices", () => ({ useNotices: () => fake.now }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
vi.mock("@/state/prefs", () => ({
  useT: () => (key: MessageKey, vars?: Record<string, string | number>) => translate("pl", key, vars),
  usePrefs: () => ({ lang: "pl" }), getPrefs: () => ({}), setPrefs: vi.fn(),
}));

import type { MorningActs } from "./startMorning";
import { buildStartSnapshot, emptyStartInput } from "./startModel";
import { NativeStartContent, type StartContentProps } from "./startView";

let host: HTMLDivElement;
let root: Root;
let acts: { [K in keyof MorningActs]: ReturnType<typeof vi.fn<NonNullable<MorningActs[K]>>> };
const set = (view: NoticeView) => {
  fake.now = { view, parts: partsOf(view), folded: new Set(), boxOpen: false, setBoxOpen: vi.fn(), act: vi.fn(), open: vi.fn(), answer: vi.fn(async () => "sent"), asked: noticeFixtureAsked, mute: vi.fn() };
};
const snapshot = buildStartSnapshot({
  ...emptyStartInput(), projects: [{ path: "/p", name: "sklep", lastActiveMs: 1, isGit: true, worktreeOf: null, claudeSessions: 0 }],
  accounts: [{ id: "claude-default", agent: "claude", name: "Domowe" }, { id: "claude-2", agent: "claude", name: "Drugie" }] as Account[],
  usage: [{ accountId: "claude-default", agent: "claude", windows: [{ label: "5h", usedPercent: 100, resetsAt: 1 }] }, { accountId: "claude-2", agent: "claude", windows: [{ label: "5h", usedPercent: 29, resetsAt: 1 }] }],
});
const evening = (which: string, over: Partial<EveningView> = {}) => ({
  view: { night: null, battery: null, lid: false, phone: true, morning: morningFixture(which), ...over } as EveningView, start: vi.fn(async () => {}), end: vi.fn(async () => {}),
});
const show = (which: string, props: Partial<StartContentProps> = {}) =>
  act(async () => root.render(<NativeStartContent onNewProject={vi.fn()} ownerName="Ola" snapshot={snapshot} evening={evening(which)} morningActs={acts} {...props} />));
const settle = () => act(async () => { vi.advanceTimersByTime(800); });
/** Shown and settled, so that its buttons answer. */
const page = async (which: string, notices = which, props: Partial<StartContentProps> = {}) => {
  set(noticeFixture(`#/?notices=${notices}`));
  await show(which, props);
  await settle();
};
const button = (text: string, at: ParentNode = host) => [...at.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = (text: string) => act(async () => { button(text).focus(); button(text).click(); });
const title = () => host.querySelector("h1")!.textContent;
const counts = () => host.querySelector(".kd-counts")!.textContent;
const card = (id: string) => host.querySelector<HTMLElement>(`[data-card="${id}"]`)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  localStorage.clear();
  acts = {
    spent: vi.fn<MorningActs["spent"]>(async () => null),
    finish: vi.fn<MorningActs["finish"]>(async () => true),
    undo: vi.fn<MorningActs["undo"]>(() => true),
    changeDecision: vi.fn<NonNullable<MorningActs["changeDecision"]>>(() => true),
    undoDecision: vi.fn<NonNullable<MorningActs["undoDecision"]>>(() => true),
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the page of the morning", () => {
  it("is one page with what has finished, what waits and what went on, in place of the usual Start", async () => {
    await page("morning");
    expect(title()).toBe("Ola, 5 spraw na około 3 minuty");
    expect(counts()).toBe("Gotowe: 5Do decyzji: 5");
    expect([...host.querySelectorAll(".st-side > section")].map((s) => s.getAttribute("aria-label")).slice(0, 2)).toEqual(["Gotowe", "Limity"]);
    expect(host.textContent).not.toContain("Skończone");
    expect(host.querySelector(".st-queue")).toBeNull();
    const on = host.querySelector("[aria-label='Ruszyło dalej']")!.textContent;
    expect(on).toContain("1:20 Skończył się limit konta Claude Code · Domowe. Praca przeszła na konto Claude Code · Drugie.");
    expect(on).toContain("Testy na GitHubie nie przeszły: Testy przeglądarki. Desk odesłał je agentowi, próba 1. Testy ostatniej zmiany przeszły.");
    await act(async () => host.querySelector<HTMLButtonElement>("[aria-label='Ruszyło dalej'] .kd-open")!.click());
    expect(fake.now.open).toHaveBeenLastCalledWith("course-lessons");
    await act(async () => host.querySelector<HTMLButtonElement>(".kd-result button")!.click());
    expect(fake.now.open).toHaveBeenLastCalledWith("shop-cart");
  });

  it("is not there without a night and while it is silent", async () => {
    set(noticeFixture("#/?notices=morning"));
    await show("");
    expect(host.querySelector(".kd-counts")).toBeNull();
    await show("morning", { evening: evening("morning", { night: { since: 1, until: Date.now() / 1000 + 3600 } }) });
    expect(host.querySelector(".kd-counts")).toBeNull();
  });

  it("takes all recommended answers with one press, and leaves consents and terminals out", async () => {
    await page("morning");
    await click("Przyjmij zalecane: 3");
    expect(fake.now.answer.mock.calls.map(([n, how, quiet]: any) => [n.id, how.text, quiet])).toEqual([
      ["q1", "Pokaż (zalecane)", true], ["q2", "Krótka nazwa (zalecane)", true], ["q3", "Tylko w koszyku (zalecane)", true],
    ]);
    expect(title()).toBe("Ola, 2 sprawy na około 2 minuty");
    expect(card("sent").textContent).toContain("Przyjęte zalecenia: 3");
    expect(host.querySelector("[role=status]")!.textContent).toBe("Przyjęte zalecenia: 3");
    expect(card("c1").textContent).toContain("Opublikować nową stronę kursu?");
    await settle();
    expect(host.contains(document.activeElement)).toBe(true);
  });

  it("asks the agents again after \"Undo\", also after a restart, and says whom it cannot reach", async () => {
    await page("morning");
    await click("Przyjmij zalecane: 3");
    await act(async () => root.unmount());
    root = createRoot(host);
    await show("morning");
    acts.undo.mockImplementation(({ id }) => id !== "q2");
    await click("Cofnij");
    expect(acts.undo.mock.calls.map(([s]) => [s.chat, s.question, s.answer])).toEqual([
      ["chat-q1", "Pokazać raty także w koszyku?", "Pokaż"], ["chat-q2", "Jak opisać miejsca na mapie?", "Krótka nazwa"], ["chat-q3", "Pokazać rabat też na liście?", "Tylko w koszyku"],
    ]);
    expect(card("sent").textContent).toContain("Cofnięte: 2");
    expect(card("sent").querySelector("[role=alert]")!.textContent).toBe("Nie da się cofnąć: Mapa z trasą dnia. Tej rozmowy już nie ma.");
    expect(button("Cofnij")).toBeUndefined();
  });

  it("sends one answer at once, keeps a question that was not taken and says why", async () => {
    await page("morning");
    fake.now.answer.mockResolvedValueOnce({ failed: "Agent nie odpowiada." });
    await click("Tylko przy kursie");
    expect(card("q1").querySelector("[role=alert]")!.textContent).toBe("Agent nie odpowiada.");
    await settle();
    await click("Tylko przy kursie");
    expect(fake.now.answer).toHaveBeenLastCalledWith(expect.objectContaining({ id: "q1" }), { text: "Tylko przy kursie" }, true);
    expect(card("q1")).toBeNull();
    expect(card("sent").textContent).toContain("Wysłane odpowiedzi: 1");
    // A consent goes out too, but there is no way back from it.
    await settle();
    await click("Opublikuj");
    expect(fake.now.answer).toHaveBeenLastCalledWith(expect.objectContaining({ id: "c1" }), { text: "Opublikuj" }, true);
    expect(card("sent").textContent).toContain("Wysłane odpowiedzi: 1");
  });

  it("answers nothing for a moment after the rows have moved", async () => {
    set(noticeFixture("#/?notices=morning"));
    await show("morning");
    expect(button("Przyjmij zalecane: 3").disabled).toBe(true);
    expect(button("Opublikuj").disabled).toBe(true);
    await settle();
    expect(button("Przyjmij zalecane: 3").disabled).toBe(false);
  });

  it("says \"stopped at night\" only of what has stopped at night", async () => {
    await page("morning-stopped");
    expect(host.querySelector("#kd-stopped h2")!.textContent).toBe("Stanęło w nocy: 2");
    const view = noticeFixture("#/?notices=morning-stopped");
    set({ ...view, rows: [...view.rows, { ...view.rows[0], id: "s3", chat: "day", at: morningFixture("morning")!.ended + 60 }] });
    await show("morning-stopped");
    expect(host.querySelector("#kd-stopped h2")!.textContent).toBe("Stanęło: 3");
  });

  it("shows a request of a terminal with the way to its session only", async () => {
    await page("morning");
    expect([...card("t1").querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Otwórz"]);
    expect(card("t1").textContent).toContain("w terminalu");
    await act(async () => card("t1").querySelector("button")!.click());
    expect(fake.now.open).toHaveBeenCalledWith("chat-t");
    expect(fake.now.answer).not.toHaveBeenCalled();
  });

  it("folds many ordinary questions, with the answer that the button would send", async () => {
    await page("morning-many");
    expect(title()).toBe("Ola, 10 spraw na około 5 minut");
    const folds = [...host.querySelectorAll(".kd-fold")];
    expect(folds.map((f) => f.querySelector(".kd-said")!.textContent)).toEqual(["Pokaż", "Krótka nazwa", "Tylko w koszyku", "Pięć", "Liniowe", "Bez groszy"]);
    expect(folds.every((f) => !(f as HTMLDetailsElement).open)).toBe(true);
    expect(host.querySelectorAll(".kd-result")).toHaveLength(5);
    await click("Pokaż pozostałe 3");
    expect(host.querySelectorAll(".kd-result")).toHaveLength(8);
    const allow = button("Zezwól", card("c2"));
    await act(async () => allow.click());
    expect(fake.now.answer).toHaveBeenCalledWith(expect.objectContaining({ id: "c2" }), { allow: true });
  });

  it("says what has stopped and why, and goes on at an account with room", async () => {
    acts.spent.mockImplementation(async (slug) => (slug === "chat-bugs" ? "claude-default" : null));
    await page("morning-stopped");
    expect(title()).toBe("Ola, 3 sprawy na około 2 minuty");
    expect(counts()).toBe("Stanęło: 2Gotowe: 2Do decyzji: 2");
    expect(host.querySelector(".st-top")!.textContent).toContain("Desk odezwał się o 3:52: kończyła się bateria i Mac miał zaraz zasnąć.");
    expect(card("s1").textContent).toContain("stanęło o 2:14");
    expect(card("s1").textContent).toContain("Skończył się limit konta Claude Code · Domowe.");
    expect([...card("s2").querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Otwórz"]);
    acts.finish.mockResolvedValueOnce(false);
    await click("Dokończ na Claude Code · Drugie");
    expect(card("s1").querySelector("[role=alert]")!.textContent).toContain("nie stoi już przez limit konta");
    await settle();
    await click("Dokończ na Claude Code · Drugie");
    expect(acts.finish).toHaveBeenLastCalledWith("chat-bugs", "claude-2");
    expect(card("s1")).toBeNull();
    expect(host.querySelector("[role=status]")!.textContent).toBe("Praca idzie dalej na koncie Claude Code · Drugie.");
  });

  it("shows the page also in a Desk without a project, and not the first steps of a new person", async () => {
    await page("morning-empty", "none", { snapshot: buildStartSnapshot(emptyStartInput()) });
    expect(host.querySelector(".st-top")!.textContent).toContain("Przez noc nic się nie zebrało.");
    expect(host.textContent).not.toContain("Zacznij od pierwszego projektu");
  });

  it("offers no other account when none has known room", async () => {
    acts.spent.mockResolvedValue("claude-2");
    await page("morning-stopped");
    expect(card("s1").textContent).toContain("żadne inne konto nie ma teraz znanego wolnego miejsca");
    expect([...card("s1").querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Otwórz"]);
  });

  it("shows the newest result when nothing waits, and says so when the night brought nothing", async () => {
    await page("morning-quiet", "none");
    expect(title()).toBe("Ola, nic na Ciebie nie czeka");
    expect(host.querySelector(".st-top")!.textContent).toContain("Nic nie stoi i nikt o nic nie pyta.");
    expect(host.querySelector(".st-hero")!.getAttribute("aria-label")).toBe("Poprawka koszyka");
    await click("Otwórz rozmowę");
    expect(fake.now.open).toHaveBeenCalledWith("shop-cart");
    await page("morning-empty", "none", { recent: [{ id: "a", agent: "claude", account: "", path: "/p/sklep", title: "Rozmowa a", modifiedMs: Date.now() } as any], resume: vi.fn() });
    expect(host.querySelector(".st-top")!.textContent).toContain("Przez noc nic się nie zebrało.");
    expect(counts()).toBe("Gotowe: 0Do decyzji: 0");
    expect([...host.querySelectorAll<HTMLButtonElement>(".kd-counts button")].every((b) => b.disabled)).toBe(true);
    expect(host.querySelector(".st-hero")!.getAttribute("aria-label")).toBe("Rozmowa a");
  });

  it("the counts lead to their part of the page", async () => {
    await page("morning");
    await click("Gotowe: 5");
    expect(document.activeElement!.id).toBe("kd-done");
    await click("Do decyzji: 5");
    expect(document.activeElement!.id).toBe("kd-decide");
  });
  it("renders morning finished rows cleanly without proof cards or 'Bez dowodu' text", async () => {
    await page("morning");
    const done = host.querySelector("#kd-done")!;
    expect(done.querySelectorAll('.kd-result .desk-av[data-state="done"], .kd-result .nz-face')).toHaveLength(5);
    expect(done.querySelector(".dw")).toBeNull();
    expect(done.textContent).not.toContain("Bez dowodu");
    expect(done.textContent).not.toContain("bez dowodu");
    expect(done.textContent).not.toContain("Wynik nieaktualny");
    expect(done.textContent).not.toContain("Nie dało się sprawdzić");
  });

  it("shows reversible default decisions taken while away and lets the owner change or undo them", async () => {
    set(noticeFixture("#/?notices=none"));
    const now = Math.floor(Date.now() / 1000);
    await show("morning-quiet", {
      evening: evening("morning-quiet", {
        morning: {
          since: now - 3600,
          ended: now,
          mode: "hour",
          results: [],
          steps: [
            {
              is: "autoDecision",
              at: now - 1800,
              id: "pre:s1:1",
              chat: "shop-cart",
              name: "Koszyk i płatności",
              agent: "claude",
              project: "shop-app",
              question: "Domyślny format eksportu?",
              chosen: "CSV UTF-8",
              alternatives: ["XLSX"],
              reversibility: "1 parametr w config.ts",
            },
          ],
        },
      }),
    });
    expect(title()).toBe("Ola, po powrocie: 1 decyzja podjęta za Ciebie");
    expect(counts()).toContain("Podjęte za Ciebie: 1");
    expect(host.querySelector("#kd-auto")!.textContent).toContain("Wybrano domyślnie: CSV UTF-8");
    await click("Zmień decyzję");
    await click("Zmień na: XLSX");
    expect(acts.changeDecision).toHaveBeenCalledWith(expect.objectContaining({ id: "pre:s1:1", chosen: "CSV UTF-8" }), "XLSX");
    expect(host.querySelector("#kd-auto")!.textContent).toContain("Wysłano zmianę na: XLSX");
    await click("Cofnij");
    expect(acts.undoDecision).toHaveBeenCalledWith(expect.objectContaining({ id: "pre:s1:1" }));
  });
});
