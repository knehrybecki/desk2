// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, BotRun, HistorySession, NoticeView } from "@desk2/protocol";
import { translate, type MessageKey } from "@/i18n";
import { noticeFixture } from "@/lib/noticeFixture";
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
  fake.now = { view, parts: partsOf(view), folded: new Set(), boxOpen: false, setBoxOpen: vi.fn(), act: vi.fn(), open: vi.fn(), answer: vi.fn(async () => {}), mute: vi.fn() };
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
});
