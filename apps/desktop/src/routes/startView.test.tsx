// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, Bot, BotRun, EveningView, HistorySession, NoticeView } from "@desk2/protocol";
import { translate, type MessageKey } from "@/i18n";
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

import { buildStartSnapshot, emptyStartInput, type StartInput, type WorkRow } from "./startModel";
import { NativeStartContent, type StartContentProps } from "./startView";

let host: HTMLDivElement;
let root: Root;
const set = (view: NoticeView) => {
  fake.now = { view, parts: partsOf(view), folded: new Set(), boxOpen: false, setBoxOpen: vi.fn(), act: vi.fn(), open: vi.fn(), answer: vi.fn(async () => "sent"), asked: noticeFixtureAsked, mute: vi.fn() };
};
const project = { path: "/p", name: "sklep", lastActiveMs: 1, isGit: true, worktreeOf: null, claudeSessions: 0 };
const data = (over: Partial<StartInput> = {}) => buildStartSnapshot({ ...emptyStartInput(), projects: [project], ...over });
const show = (props: Partial<StartContentProps> = {}) => act(async () => root.render(<NativeStartContent onNewProject={vi.fn()} ownerName="Ola" snapshot={data()} {...props} />));
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
const names = (at: string) => [...host.querySelectorAll(at)].map((s) => s.getAttribute("aria-label"));
const settle = () => act(async () => { vi.advanceTimersByTime(800); });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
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

describe("what waits on Start", () => {
  it("puts one request first, the others under it and what has stopped at the end", async () => {
    set(noticeFixture("#/?notices=all"));
    await show();
    expect(host.querySelector("h1")!.textContent).toBe("Ola, 3 sprawy czekają na Ciebie");
    const all = fake.now.parts.waiting;
    expect([...names(".st-hero"), ...names(".st-item")]).toEqual([...all.filter((n: any) => n.kind !== "failed"), ...all.filter((n: any) => n.kind === "failed")].map((n: any) => n.name));
    expect(host.querySelectorAll(".is-main")).toHaveLength(host.querySelectorAll(".st-hero .is-main").length);
  });
  it("answers exactly its request, and nothing for a moment after the requests have moved", async () => {
    const view = noticeFixture("#/?notices=all");
    set(view);
    await show();
    expect(button("Zezwól").disabled).toBe(true);
    await settle();
    await click("Zezwól");
    expect(fake.now.answer).toHaveBeenCalledWith(expect.objectContaining({ id: "n1", request: "n1" }), { allow: true });
    await click("Tak, pokaż");
    expect(fake.now.answer).toHaveBeenLastCalledWith(expect.objectContaining({ id: "n2" }), { text: "Tak, pokaż" });
    set({ ...view, rows: [{ ...view.rows.find((r) => r.id === "n1")!, id: "n0", request: "n0", at: 1 }, ...view.rows] });
    await show();
    expect(button("Zezwól").disabled).toBe(true);
  });
  it("never shortens a request that can be agreed to here", async () => {
    const view = noticeFixture("#/?notices=all");
    const one = view.rows.find((r) => r.id === "n1")!;
    const ask = (i: number, command: string) => ({ ...one, id: `a${i}`, request: `a${i}`, chat: `c${i}`, command });
    set({ ...view, rows: [ask(1, "ls"), ask(2, "x ".repeat(150)), ask(3, "x".repeat(5000))] });
    await show();
    const fields = [...host.querySelectorAll(".st-hero, .st-item")];
    expect(fields).toHaveLength(3);
    expect(fields.some((f) => f.querySelector(".is-short"))).toBe(true);
    for (const f of fields) if ([...f.querySelectorAll("button")].some((b) => b.textContent === "Zezwól")) expect(f.querySelector(".is-short")).toBeNull();
  });
  it("shows five at once and the rest after a click", async () => {
    const view = noticeFixture("#/?notices=all");
    const one = view.rows.find((r) => r.id === "n2")!;
    set({ ...view, rows: Array.from({ length: 9 }, (_, i) => ({ ...one, id: `q${i}`, request: `q${i}`, chat: `c${i}`, name: `Sprawa ${i}` })) });
    await show();
    expect(host.querySelectorAll(".st-hero, .st-item")).toHaveLength(5);
    await click("Pokaż pozostałe 4");
    expect(host.querySelectorAll(".st-hero, .st-item")).toHaveLength(9);
  });
  it("tells of an account with no limit left, until it renews", async () => {
    set(noticeFixture("#/?notices=none"));
    const soon = Date.now() / 1000 + 3600;
    const usage = (resetsAt: number) => data({ usage: [
      { accountId: "Jeden", agent: "claude", windows: [{ label: "7d", usedPercent: 100, resetsAt }] },
      { accountId: "Dwa", agent: "claude", windows: [{ label: "7d", usedPercent: 29, resetsAt }] },
    ] });
    await show({ snapshot: usage(soon) });
    expect(host.querySelector(".st-item")!.textContent).toContain("Limit tego konta jest pusty. Na koncie Dwa zostało 71%.");
    await click("Zmień konto");
    expect(fake.go).toHaveBeenCalled();
    await show({ snapshot: usage(1) });
    expect(host.querySelector(".st-item")).toBeNull();
  });
});

describe("done for today", () => {
  const at = (hour: number) => Math.floor(new Date(2027, 0, 11, hour).getTime() / 1000);
  const evening = (over: Partial<EveningView> = {}, start = vi.fn(async () => {})) =>
    ({ view: { night: null, battery: { percent: 64, charging: true }, lid: false, phone: true, ...over }, start, end: vi.fn(async () => {}) });
  const works: WorkRow = { slug: "s1", agent: "claude", title: "Poprawka koszyka", place: "sklep-online", since: 1, helper: false, helpers: 0 };
  const plan = () => [...host.querySelectorAll(".kd-plan li")].map((li) => [li.querySelector(".st-name")!.textContent, li.querySelector(".kd-state")!.textContent]);
  const go = () => act(async () => host.querySelector<HTMLButtonElement>(".kd-window footer .is-main")!.click());

  it("shows who works and who waits, and is silent until seven unless told otherwise", async () => {
    set(noticeFixture("#/?notices=all"));
    const e = evening();
    const bots = [{ id: "b", name: "Nocne testy" } as Bot, { id: "c", name: "Poczta" } as Bot];
    const runs = [{ id: "r", botId: "b", status: "running", startedMs: Date.now(), summary: "" } as BotRun];
    await show({ evening: e, work: [works], snapshot: data({ bots, runs }) });
    await click("Kończę na dziś");
    expect(host.querySelector(".scr")!.hasAttribute("inert")).toBe(true);
    expect(plan()).toEqual([["Poprawka koszyka", "pracuje"], ["Kolejka webhooków", "czeka na zgodę"], ["Koszyk na telefonie", "czeka na odpowiedź"], ["Nocne testy", "pracuje"]]);
    const text = host.querySelector(".kd-window")!.textContent!;
    expect(text).toContain("Bez odpowiedzi 2 sesje poczekają do rana.");
    expect(text).toContain("Mac nie zaśnie, dopóki trwa praca i klapa jest otwarta.");
    expect(text).not.toMatch(/stron|zalecane|Pracuj też/);
    const select = host.querySelector<HTMLSelectElement>(".kd-hour select")!;
    expect([select.value, [...select.options].map((o) => o.text)]).toEqual(["7", ["5:00", "6:00", "7:00", "8:00", "9:00"]]);
    await go();
    expect(e.start).toHaveBeenCalledWith(7, false);
    expect(host.querySelector(".kd-window")).toBeNull();
  });
  const cards = () => [...host.querySelectorAll<HTMLElement>(".kd-ask")];
  const card = (name: string) => cards().find((c) => c.querySelector("legend")!.textContent!.includes(name))!;
  const choices = (name: string) => [...card(name).querySelectorAll<HTMLButtonElement>(".kd-pick")];
  const pick = (name: string, text: string) => act(async () => choices(name).find((b) => b.textContent!.startsWith(text))!.click());
  const picked = () => cards().flatMap((c) => [...c.querySelectorAll("[aria-pressed=true]")].map((b) => b.textContent));
  const text = () => host.querySelector(".kd-window")!.textContent!;
  const open = async (which: string, props: Partial<StartContentProps> = {}) => {
    set(noticeFixture(`#/?notices=${which}`));
    const e = evening();
    await show({ evening: e, ...props });
    await click("Kończę na dziś");
    return e;
  };

  it("asks what holds a session, with nothing chosen, and shows at once what a choice changes", async () => {
    const e = await open("ask");
    expect(text()).toContain("Dwa pytania przed końcem");
    expect(cards().map((c) => c.querySelector("legend")!.textContent)).toEqual(["Płatności w kursieRaty od razu czy dopiero od 300 zł?", "Mapa z trasą dniaIle miejsc pokazać na mapie na początku?"]);
    expect(picked()).toEqual([]);
    expect(text()).toContain("Bez odpowiedzi 2 sesje poczekają do rana.");
    await pick("Płatności", "Od razu");
    expect(plan()).toEqual([["Płatności w kursie", "pracuje"], ["Mapa z trasą dnia", "czeka na odpowiedź"]]);
    expect(text()).toContain("Bez odpowiedzi 1 sesja poczeka do rana.");
    await pick("Płatności", "Od 300 zł");
    expect(picked()).toEqual(["Od 300 zł zalecane"]);
    await pick("Płatności", "Od 300 zł");
    expect(picked()).toEqual([]);
    expect(plan()[0]).toEqual(["Płatności w kursie", "czeka na odpowiedź"]);
    await pick("Mapa", "Wszystkie");
    expect(fake.now.answer).not.toHaveBeenCalled();
    await go();
    expect(fake.now.answer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "e2" }), { text: "Wszystkie" }, true);
    expect(e.start).toHaveBeenCalledWith(7, false);
    expect(host.querySelector(".kd-window")).toBeNull();
  });
  it("sends nothing on Anuluj, the cross or Esc", async () => {
    const leave = [
      () => click("Anuluj"),
      () => act(async () => host.querySelector<HTMLButtonElement>(".kd-x")!.click()),
      () => act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); }),
    ];
    for (const out of leave) {
      const e = await open("ask");
      await click("Przyjmij zalecane");
      expect(picked()).toHaveLength(2);
      await out();
      expect(host.querySelector(".kd-window")).toBeNull();
      expect(fake.now.answer).not.toHaveBeenCalled();
      expect(e.start).not.toHaveBeenCalled();
    }
  });
  it("puts consents first, three at the most, and never picks one of them for the owner", async () => {
    await open("consent");
    expect(text()).toContain("Trzy pytania przed końcem");
    expect(cards().map((c) => c.dataset.card)).toEqual(["e3", "e4", "e1"]);
    expect(text()).toContain("Jeszcze 1 pytanie poczeka do rana.");
    expect(card("Poprawka").querySelector("pre")!.textContent).toBe("npm run deploy -- --env test");
    expect(choices("Poprawka").map((b) => b.textContent)).toEqual(["Zezwól", "Odrzuć", "Poczekaj do rana"]);
    expect(card("Opisy").textContent).toContain("Zgoda");
    expect(plan().at(-1)).toEqual(["Opisy w sklepie", "czeka na zgodę"]);
    await click("Przyjmij zalecane");
    expect(picked()).toEqual(["Od 300 zł zalecane"]);
    expect(text()).toContain("„Przyjmij zalecane” nie obejmuje zgody.");
    await pick("Opisy", "Poczekaj do rana");
    await pick("Poprawka", "Odrzuć");
    await go();
    expect(fake.now.answer.mock.calls.map(([n, how]: any) => [n.id, how])).toEqual([["e3", { allow: false }], ["e1", { text: "Od 300 zł (zalecane)" }]]);
  });
  it("stays open with the reason at the card when an answer was not taken, and does not send the others twice", async () => {
    const e = await open("ask");
    await click("Przyjmij zalecane");
    fake.now.answer.mockImplementation(async (n: any) => (n.id === "e2" ? { failed: "Agent nie odpowiada." } : "sent"));
    await go();
    expect(e.start).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(1);
    expect(card("Mapa").querySelector("[role=alert]")!.textContent).toBe("Agent nie odpowiada.");
    expect(text()).toContain("Nie wszystkie odpowiedzi zostały wysłane.");
    fake.now.answer.mockImplementation(async () => "sent");
    await go();
    expect(fake.now.answer.mock.calls.map(([n]: any) => n.id)).toEqual(["e1", "e2", "e2"]);
    expect(e.start).toHaveBeenCalledTimes(1);
  });
  it("drops a card that was answered elsewhere and keeps the focus in the window", async () => {
    const e = await open("ask");
    await click("Przyjmij zalecane");
    const [first, second] = noticeFixture("#/?notices=ask").rows;
    await act(async () => choices("Płatności")[0].focus());
    set({ ...noticeFixture("#/?notices=ask"), rows: [second] });
    await show({ evening: e });
    expect(cards()).toHaveLength(1);
    expect(card("Mapa").contains(document.activeElement)).toBe(true);
    await go();
    expect(fake.now.answer.mock.calls.map(([n]: any) => n.id)).toEqual(["e2"]);
    expect(first.id).toBe("e1");
  });
  it("names each question for a screen reader and says what is chosen", async () => {
    await open("ask");
    await pick("Płatności", "Od razu");
    expect(card("Płatności").tagName).toBe("FIELDSET");
    expect(choices("Płatności").map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  });

  const account = (id: string, name: string) => ({ id, name, agent: "claude", dir: "", builtin: false, isDefault: id === "one" }) as Account;
  const limited = (over: Partial<StartInput> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    return data({
      accounts: [account("one", "Pierwsze"), account("two", "Drugie")],
      usage: [
        { accountId: "one", agent: "claude", windows: [{ label: "5h", usedPercent: 60, resetsAt: now + 4 * 3600 }] },
        { accountId: "two", agent: "claude", windows: [{ label: "5h", usedPercent: 10, resetsAt: now + 4 * 3600 }] },
      ],
      samples: [[90, 30], [45, 45], [0, 60]].map(([ago, usedPercent]) => ({ accountId: "one", agent: "claude", label: "5h", recordedAt: now - ago * 60, usedPercent, resetsAt: now + 4 * 3600 })),
      ...over,
    });
  };
  const mine = { ...works, account: "one" };
  beforeEach(() => { vi.setSystemTime(new Date(2027, 0, 11, 22)); });

  it("asks where to go on when the limit of an account ends in the night, and agrees to it for that night only", async () => {
    const e = await open("none", { work: [mine], snapshot: limited() });
    expect(text()).toContain("Jedno pytanie przed końcem");
    expect(cards()[0].textContent).toMatch(/Limit skończy się około 0:00.*Zgoda dotyczy tylko tej nocy\./);
    expect(plan()).toEqual([["Poprawka koszyka", "pracuje do około 0:00"]]);
    expect(choices("Pierwsze").map((b) => b.textContent)).toEqual([expect.stringMatching(/Drugie zalecane$/), "Poczekaj do 2:00"]);
    await pick("Pierwsze", "Claude");
    expect(plan()).toEqual([["Poprawka koszyka", "pracuje"]]);
    await go();
    expect(e.start).toHaveBeenCalledWith(7, false, [{ from: "one", to: "two" }]);
  });
  it("only says so when Desk may change the account by itself, and says nothing without enough readings", async () => {
    await open("none", { work: [mine], snapshot: limited({ autoSwitch: true }) });
    expect(cards()).toEqual([]);
    expect(text()).toContain("Desk sam przejdzie wtedy na inne konto.");
    await click("Anuluj");
    await open("none", { work: [mine], snapshot: limited({ samples: [] }) });
    expect(cards()).toEqual([]);
    expect(text()).not.toContain("około");
    expect(text()).toContain("Limity na teraz");
  });
  it("lists what starts by itself before the morning, and does not count it", async () => {
    const bots = [{ id: "b", name: "Nocne testy", triggers: [{ kind: "schedule", cron: "0 3 * * *" }] } as unknown as Bot, { id: "c", name: "Poranna poczta", triggers: [{ kind: "schedule", cron: "0 8 * * *" }] } as unknown as Bot];
    await open("none", { snapshot: data({ bots }) });
    expect(plan()).toEqual([["Nocne testy", "start o 3:00"]]);
    expect(host.querySelector(".kd-window footer")!.textContent).toContain("Włączy się sama cisza.");
  });
  it("says plainly that nothing is going on", async () => {
    set(noticeFixture("#/?notices=none"));
    await show({ evening: evening({ phone: false }) });
    await click("Kończę na dziś");
    const text = host.querySelector(".kd-window")!.textContent!;
    for (const line of ["Nic nie jest w toku.", "Mac może zasnąć, bo nikt nie pracuje.", "Włączy się sama cisza.", "Mac milczy do rana."]) expect(text).toContain(line);
    expect(text).not.toMatch(/Telefon|Limity/);
  });
  it("on battery offers work with the lid closed, off at first, and stays open when it could not begin", async () => {
    set(noticeFixture("#/?notices=none"));
    const start = vi.fn(async () => { throw "Nie włączam: bateria 14%"; });
    await show({ evening: evening({ battery: { percent: 64, charging: false } }, start as never), work: [works] });
    await click("Kończę na dziś");
    const lid = host.querySelector<HTMLInputElement>("[role=switch]")!;
    expect([lid.checked, host.querySelector(".kd-warn h2")!.textContent]).toEqual([false, "Mac działa na baterii: 64%"]);
    await act(async () => lid.click());
    await go();
    expect(start).toHaveBeenCalledWith(7, true);
    expect(host.querySelector("[role=alert]")!.textContent).toBe("Nie włączam: bateria 14%");
  });
  it("in the silence gathers what has come in one field, until the owner is back", async () => {
    set(noticeFixture("#/?notices=all"));
    const e = evening({ night: { since: at(1), until: at(6) } });
    await show({ evening: e, work: [works] });
    expect(host.querySelector("h1")!.textContent).toBe("Cisza do 6:00");
    expect(host.querySelector(".st-top")!.textContent).toContain("1 sesja pracuje. Telefon i Mac milczą.");
    expect(names(".st-hero")).toEqual([`Zebrane na rano: ${fake.now.parts.finished.length} gotowych prac`]);
    expect(host.querySelector(".st-hero")!.textContent).toContain("Do decyzji: 3. Stanęło: 1.");
    expect(host.querySelector(".st-item")).toBeNull();
    expect(button("Kończę na dziś")).toBeUndefined();
    await click("Zmień godzinę");
    expect(host.querySelector<HTMLSelectElement>(".kd-hour select")!.value).toBe("6");
    await click("Anuluj");
    await click("Wracam");
    expect(e.end).toHaveBeenCalledTimes(1);
  });

  it("supports shorter away modes, gathers preflight questions with hard brake block, and records skipped defaults", async () => {
    set(noticeFixture("#/?notices=none"));
    const e = evening();
    const deliver = vi.fn(() => [
      { id: "pre:s1:1", chat: "s1", name: "Poprawka koszyka", agent: "claude", project: "sklep-online", question: "Format eksportu?", chosen: "CSV", alternatives: ["XLSX"], reversibility: "1 parametr" },
    ]);
    const preflight = {
      gather: vi.fn(async (_w: any, _label: string, onProgress: any) => {
        const res = {
          done: true,
          sessions: [{ slug: "s1", threadId: "t1", title: "Poprawka koszyka", place: "sklep-online", agent: "claude", delivery: "during" as const, status: "done" as const, count: 2 }],
          questions: [
            {
              id: "pre:s1:brake", chat: "s1", threadId: "t1", sessionName: "Poprawka koszyka", agent: "claude", project: "sklep-online", delivery: "during" as const,
              question: "Opublikować pakiet?", options: [{ id: "o0", label: "Opublikuj", detail: "", reversible: false }, { id: "o1", label: "Czekaj", detail: "", reversible: true }],
              defaultIndex: -1, reversibilityNote: "", brakeBlocked: true,
            },
            {
              id: "pre:s1:1", chat: "s1", threadId: "t1", sessionName: "Poprawka koszyka", agent: "claude", project: "sklep-online", delivery: "during" as const,
              question: "Format eksportu?", options: [{ id: "o0", label: "CSV", detail: "", reversible: true }, { id: "o1", label: "XLSX", detail: "", reversible: true }],
              defaultIndex: 0, reversibilityNote: "1 parametr", brakeBlocked: false,
            },
          ],
        };
        onProgress(res);
        return res;
      }),
      deliver,
    };
    await show({ evening: e, work: [works], preflight });
    await click("Kończę na dziś");
    await click("Na godzinę");
    expect(host.querySelector(".kd-window footer .is-main")!.textContent).toBe("Wychodzę na godzinę");
    await click("Zapytaj sesje z góry");
    expect(text()).toContain("Zgoda hamulca");
    expect(host.querySelector('[data-preflight="brake"] button')).toBeNull();
    expect(text()).toContain("Format eksportu?");
    await go();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(e.start).toHaveBeenCalledWith(7, false, [], {
      mode: "hour",
      durationMin: 60,
      decisions: [expect.objectContaining({ id: "pre:s1:1", chosen: "CSV" })],
    });
  });

  it("shows the all-clear state when preflight returns zero questions", async () => {
    set(noticeFixture("#/?notices=none"));
    const e = evening();
    const preflight = {
      gather: vi.fn(async (_w: any, _label: string, onProgress: any) => {
        const res = { done: true, sessions: [], questions: [] };
        onProgress(res);
        return res;
      }),
      deliver: vi.fn(() => []),
    };
    await show({ evening: e, work: [works], preflight });
    await click("Kończę na dziś");
    await click("Zapytaj sesje z góry");
    expect(text()).toContain("Wszystko jasne — żadna sesja nie potrzebuje decyzji");
  });
});

describe("the rest of Start", () => {
  const row = (i: number, helper = false): WorkRow => ({ slug: `s${i}`, agent: "claude", title: `Praca ${i}`, place: "sklep", since: Date.now() - i * 60_000, helper, helpers: 0 });

  it("shows six that work, opens one and unfolds the others", async () => {
    set(noticeFixture("#/?notices=none"));
    await show({ work: [...Array.from({ length: 7 }, (_, i) => row(i + 1)), row(8, true)] });
    expect(host.querySelector("h1")!.textContent).toBe("Ola, nic na Ciebie nie czeka, agenci pracują");
    expect(host.querySelectorAll(".st-row")).toHaveLength(6);
    await act(async () => host.querySelector<HTMLButtonElement>(".st-row")!.click());
    expect(fake.now.open).toHaveBeenCalledWith("s1");
    await click("Pokaż pozostałe 2");
    expect(host.querySelectorAll(".st-row")).toHaveLength(8);
  });
  it("offers the last conversation when nothing waits and nothing works", async () => {
    set(noticeFixture("#/?notices=none"));
    const past = (id: string) => ({ id, agent: "claude", account: "", path: "/p/sklep", title: `Rozmowa ${id}`, modifiedMs: Date.now() - 60_000 }) as HistorySession;
    const resume = vi.fn();
    await show({ recent: [past("a"), past("b")], resume });
    expect(names(".st-hero")).toEqual(["Rozmowa a"]);
    await click("Wróć do rozmowy");
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
    await show({ recent: [past("a")], resume, work: [row(1)] });
    expect(host.querySelector(".st-hero")).toBeNull();
  });
  it("leads a new person to the first project, and never while the data is still read", async () => {
    set(noticeFixture("#/?notices=none"));
    const none = buildStartSnapshot(emptyStartInput());
    await show({ snapshot: none, loading: true });
    expect(host.textContent).not.toContain("Zacznij od pierwszego projektu");
    const onNewProject = vi.fn();
    await show({ snapshot: none, onNewProject, steps: [{ id: "owner", done: true }, { id: "agents", done: false }] });
    expect(host.textContent).toContain("Pierwsze kroki: 1 z 2");
    await click("Nowy projekt");
    expect(onNewProject).toHaveBeenCalled();
  });
  it("keeps First steps visible while onboarding is unfinished even when projects or sessions exist (M-5)", async () => {
    set(noticeFixture("#/?notices=none"));
    const withProjectAndSession = data({
      sessions: [{ slug: "s1", path: "/p", agent: "shell", instance: 0 }],
    });
    await show({
      snapshot: withProjectAndSession,
      steps: [
        { id: "owner", done: true },
        { id: "agents", done: false },
        { id: "theme", done: false },
      ],
    });
    expect(host.querySelector('[aria-label="Pierwsze kroki"]')).not.toBeNull();
    expect(host.textContent).toContain("Pierwsze kroki: 1 z 3");

    // Once onboarding is complete, Start shows discovered projects instead of an empty main column.
    await show({
      snapshot: withProjectAndSession,
      steps: [
        { id: "owner", done: true },
        { id: "agents", done: true },
        { id: "theme", done: true },
      ],
    });
    expect(host.querySelector('[aria-label="Pierwsze kroki"]')).toBeNull();
    expect(host.querySelector('[aria-label="Projekty"]')?.textContent).toContain("sklep");
  });
  it("says in place what could not be read, and tries again", async () => {
    set(noticeFixture("#/?notices=none"));
    const refresh = vi.fn();
    await show({ failed: { limits: true, bots: true }, refresh });
    expect([...host.querySelectorAll("[role=alert]")].map((a) => a.textContent)).toEqual(["Nie udało się odczytać limitów.Spróbuj ponownie", "Nie udało się odczytać botów.Spróbuj ponownie"]);
    await click("Spróbuj ponownie");
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("shows the bots of today, three finished works and the switches on demand", async () => {
    set(noticeFixture("#/?notices=all"));
    const toggle = vi.fn();
    const bots = [{ id: "b", name: "Nocne testy" } as Bot];
    const runs = [{ id: "r", botId: "b", status: "failed", startedMs: Date.now(), summary: "" } as BotRun];
    await show({ snapshot: data({ bots, runs }), features: [{ id: "mcp", label: "Serwer", hint: "", on: true, toggle }, { id: "x", label: "Gesty", hint: "", on: false, toggle }] });
    expect(host.querySelector(".st-side")!.textContent).toMatch(/Nocne testynie udało się, \d/);
    await click("Pokaż pozostałe 2");
    expect(fake.now.setBoxOpen).toHaveBeenCalledWith(true);
    expect(host.querySelector(".st-functions")).toBeNull();
    await click("Funkcje i głos: 1 z 2 włączone");
    await act(async () => host.querySelector<HTMLButtonElement>(".st-functions [aria-pressed=false]")!.click());
    expect(toggle).toHaveBeenCalledTimes(1);
  });
  it("shows finished items cleanly without proof cards or 'Bez dowodu' copy", async () => {
    set(noticeFixture("#/?notices=all"));
    await show();
    const finishedSection = host.querySelector('[aria-label="Skończone"]')!;
    expect(finishedSection.querySelector(".is-done")).not.toBeNull();
    expect(finishedSection.textContent).not.toContain("Bez dowodu");
    expect(finishedSection.textContent).not.toContain("bez dowodu");
    expect(finishedSection.textContent).not.toContain("Wynik nieaktualny");
    expect(finishedSection.textContent).not.toContain("Nie dało się sprawdzić");
  });
});
