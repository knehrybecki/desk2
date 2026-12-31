// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThermalStatus } from "@/lib/thermal";
import { openWorkPanel, type WorkStatus } from "@/lib/work";
import { setPrefs } from "@/state/prefs";

const fake = vi.hoisted(() => ({ invoke: vi.fn(), navigate: vi.fn(), toast: vi.fn(), updateLayout: vi.fn(async (_: object) => {}), layout: {} as Record<string, unknown> }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.navigate }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => fake.toast }));
const mockThreads = [{ meta: { id: "c1", title: "Koszyk", tile: "s1" } }];
vi.mock("@/state/chats", () => ({
  useChats: () => ({ threads: mockThreads }),
  useChatsCore: () => ({ store: { getSnapshot: () => mockThreads } }),
}));
const sessions = [{ slug: "s1", path: "/work/shop", agent: "claude", instance: 0 }, { slug: "s2", path: "/work/shop", agent: "codex", instance: 0 }];
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({ sessions, hiddenSessions: [], projects: [{ path: "/work/shop", name: "shop" }], layout: { titles: {}, ...fake.layout }, setActiveSlug: vi.fn(), updateLayout: fake.updateLayout }),
}));

import { SmoothSettings } from "./SmoothSettings";
import { WorkChip } from "./WorkPanel";
import { useQueued } from "./workStatus";

const heat: ThermalStatus = {
  celsius: 68, limit: 75, fanSteps: [], fanStep: null, fanMargin: 7, slowed: false, processes: 0, cannotSlow: null, fans: null,
  emergency: 0, halted: false, frozen: 0, jobs: 0, hottest: null, cores: null, haltedBy: null, sees: "cores", standby: false,
};
const calm: WorkStatus = {
  on: true, queue: true, compilers: { running: 3, limit: 8 }, running: [], waiting: [], full: [], power: null, slowed: 0, you: false, lowered: false, seesPerson: true, cpu: 28, memory: { used: 15, total: 32 },
  shared: { state: "on", limitGb: 40, reusedToday: 3 },
};
const busy: WorkStatus = {
  ...calm, cpu: 84,
  running: [{ kind: "build", owner: "s2", secs: 360 }],
  waiting: [{ kind: "test", owner: "c1", secs: 130, reason: { why: "full", used: 2, limit: 2 } }, { kind: "build", owner: "s2", secs: 8, reason: { why: "full", used: 2, limit: 2 } }],
};

/** As they are until the person changes them. */
const guards = { memoryGuard: true, youFirst: true, sharedBuild: true, sharedLimitGb: 40, lightRust: true };

let root: Root;
let host: HTMLDivElement;
let now: WorkStatus;
const draw = (node: React.ReactNode) => act(async () => root.render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>));
const show = (work: WorkStatus, status: ThermalStatus | null = heat) => {
  now = work;
  return draw(<WorkChip work={work} heat={status} />);
};
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const click = async (el: Element | null | undefined) => {
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const chip = () => host.querySelector<HTMLElement>(".pp-chip");
const panel = () => document.querySelector<HTMLElement>("[role='dialog']");
const button = (text: string, within: ParentNode = document) => [...within.querySelectorAll("button")].find((b) => b.textContent === text || b.getAttribute("aria-label") === text);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  fake.layout = {};
  fake.invoke.mockImplementation(async (name: string) => (name === "work_status" ? now : name === "thermal_status" ? heat : name === "work_shared_usage" ? { usedBytes: 12_000_000_000, templates: 2, counting: false } : name === "work_shared_clear" ? 12_000_000_000 : undefined));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("smooth work in the status bar", () => {
  it("says in a few words how the computer copes", async () => {
    await show(calm);
    expect(chip()!.textContent).toBe("Płynnie68°");
    await show(busy);
    expect(chip()!.textContent).toBe("Dużo pracy · czekają 268°");
    await show({ ...busy, waiting: busy.waiting.slice(1) });
    expect(chip()!.textContent).toContain("czeka 1");
    await show(busy, { ...heat, celsius: 79, slowed: true, processes: 14 });
    expect(chip()!.textContent).toBe("Desk zwalnia zadania · za gorąco79°");
    await show({ ...busy, power: 3480 });
    expect(chip()!.textContent).toBe("Moc dla Ciebie · jeszcze 58 min68°");
    // Turned off: what the bar said before. Without a sensor there is nothing left to say.
    await show({ ...calm, on: false }, { ...heat, slowed: true, processes: 6 });
    expect(chip()!.textContent).toBe("68°zwalniam: 6");
    await show({ ...calm, on: false }, { ...heat, celsius: null });
    expect(chip()).toBeNull();
    setPrefs({ lang: "en" });
    await show(busy);
    expect(chip()!.textContent).toBe("Busy · 2 waiting68°");
  });

  it("says when memory is short, when the person comes first and when fewer may run", async () => {
    const GB = 2 ** 30;
    const waiting = [{ ...busy.waiting[0], reason: { why: "memory" as const } }];
    await show({ ...busy, waiting, memory: { used: 30 * GB, total: 32 * GB } });
    expect(chip()!.textContent).toBe("Desk zwalnia zadania · mało pamięci68°");
    expect(chip()!.title).toContain("Zostało 2 GB wolnej pamięci z 32 GB.");
    await show({ ...busy, you: true, slowed: 4 });
    expect(chip()!.textContent).toBe("Desk zwalnia zadania · najpierw Ty68°");
    expect(chip()!.title).not.toContain("przeciążony");
    await show({ ...busy, lowered: true });
    expect(chip()!.title).toContain("Komputer jest przeciążony");
    // The heat and "I need the power" are said first.
    await show({ ...busy, waiting, you: true, power: 60 });
    expect(chip()!.textContent).toContain("Moc dla Ciebie");
  });

  it("shows what runs and what waits, and why", async () => {
    await show(busy);
    await click(chip());
    const text = panel()!.textContent!;
    for (const part of ["Zrównoważony", "84%", "mocno zajęty", "47%", "dużo wolnej", "ciepło", "Działa: 1", "Kompilacjashop · Codex6 min", "Czeka: 2 · zajęte 2 z 2", "Testyshop · Koszyk2 min", "8 s", "Kompilatory Rusta: 3 z 8"]) {
      expect(text).toContain(part);
    }
    await click(button("Ustawienia płynnej pracy"));
    expect(panel()).toBeNull();
    expect(fake.navigate).toHaveBeenCalledWith({ to: "/settings", search: { tab: "smooth" } });
    // From the session tree.
    await act(async () => void expect(openWorkPanel()).toBe(true));
    expect(panel()!.getAttribute("aria-label")).toBe("Płynna praca");
    await click(button("Szczegóły procesora"));
    expect(panel()!.getAttribute("aria-label")).toBe("Procesor i karta graficzna");
  });

  it("shows queued bot tasks with their reason", async () => {
    await show({ ...busy, waiting: [{ kind: "test", owner: "bot:Nocny test", secs: 25, reason: { why: "project" } }] });
    await click(chip());
    expect(panel()!.textContent).toContain("Bot · Nocny test");
    expect(panel()!.textContent).toContain("testy tego projektu już trwają");
  });

  it("gives the power to the person and takes it back", async () => {
    await show(calm);
    await click(chip());
    await click(button("Potrzebuję mocy"));
    expect(fake.invoke).toHaveBeenCalledWith("work_power", { on: true });
    await show({ ...busy, power: 3480, slowed: 9 });
    await settle();
    await click(button("Przywróć zwykłą pracę", host));
    expect(fake.invoke).toHaveBeenCalledWith("work_power", { on: false });
    fake.invoke.mockImplementation(async (name: string) => { if (name === "work_power") throw "desk jest zablokowany"; return now; });
    await click(button("Przywróć zwykłą pracę", host));
    expect(fake.toast).toHaveBeenLastCalledWith("desk jest zablokowany");
  });

  it("stays whole without Rust, without a queue and turned off", async () => {
    await show({ ...calm, compilers: null, shared: null });
    await click(chip());
    expect(panel()!.textContent).toContain("Teraz nie ma ciężkich zadań");
    expect(panel()!.textContent).toContain("Odczyt co 2 s");
    // Idle compilers with shared reuse today shows the reuse count in the footer.
    await act(async () => root.unmount());
    root = createRoot(host);
    await show({ ...calm, compilers: { running: 0, limit: 8 } });
    await click(chip());
    expect(panel()!.textContent).toContain("Z gotowych wyników dziś: 3×");
    // Windows: no queue, no reading of the processor.
    await act(async () => root.unmount());
    root = createRoot(host);
    await show({ ...calm, compilers: null, shared: null, queue: false, cpu: null }, { ...heat, celsius: null });
    await click(chip());
    expect(panel()!.textContent).not.toMatch(/Działa:|Procesor|Zrównoważony/);
    expect(panel()!.querySelectorAll(".cpu-ring")).toHaveLength(1);
    await act(async () => root.unmount());
    root = createRoot(host);
    fake.layout = { smooth: { on: false, mode: "gentle", builds: 3, tests: null } };
    await show({ ...calm, on: false });
    await click(chip());
    await click(button("Włącz płynną pracę"));
    expect(fake.updateLayout).toHaveBeenCalledWith({ smooth: { on: true, mode: "gentle", builds: 3, tests: null, ...guards } });
  });

  it("resumes the work after an emergency stop", async () => {
    await show(calm, { ...heat, halted: true, frozen: 12, emergency: 105, haltedBy: "temperature" });
    expect(chip()!.textContent).toContain("Praca zatrzymana");
    await click(host.querySelector(".heat-resume"));
    expect(fake.invoke).toHaveBeenCalledWith("thermal_resume");
  });
});

describe("the row of a waiting session", () => {
  it("belongs to the tile of the chat, the longest wait first", async () => {
    now = busy;
    let rows: ReturnType<typeof useQueued> = {};
    const Probe = () => { rows = useQueued(true); return null; };
    await draw(<Probe />);
    await settle();
    expect(rows.s1).toMatchObject({ text: "Testy czekają:", reason: "zajęte 2 z 2", time: "2 min" });
    expect(rows.s2).toMatchObject({ text: "Kompilacja czeka:", time: "8 s" });
    // Without the status bar it leads to Options.
    rows.s1.open();
    expect(fake.navigate).toHaveBeenCalledWith({ to: "/settings", search: { tab: "smooth" } });
  });

  it("explains per-project full test wait in PL and EN", async () => {
    now = { ...busy, waiting: [{ kind: "test", owner: "c1", secs: 45, reason: { why: "project" } }] };
    let rows: ReturnType<typeof useQueued> = {};
    const Probe = () => { rows = useQueued(true); return null; };
    await draw(<Probe />);
    await settle();
    expect(rows.s1).toMatchObject({ text: "Testy czekają:", reason: "testy tego projektu już trwają", time: "45 s" });
    setPrefs({ lang: "en" });
    await act(async () => root.unmount());
    root = createRoot(host);
    await draw(<Probe />);
    await settle();
    expect(rows.s1).toMatchObject({ text: "The tests wait:", reason: "tests of this project are already running", time: "45 s" });
  });
});

describe("Options → Płynna praca", () => {
  const open = async (work: WorkStatus) => {
    now = work;
    await draw(<SmoothSettings />);
    await settle();
  };
  const saved = () => fake.updateLayout.mock.lastCall![0];

  it("changes the mode and the limits", async () => {
    await open(calm);
    expect(host.textContent).toContain("ok. 1/4 rdzeni");
    expect(host.textContent).toContain("najwyżej jeden naraz na projekt");
    expect(host.textContent).toContain("Vitest");
    expect(host.textContent).toContain("wszystkich agentów w sesjach Deska");
    expect(host.textContent).toContain("Zwykłe terminale bez agenta nie czekają");
    const values = () => [...host.querySelectorAll<HTMLInputElement>(".opt-stepper input")].slice(0, 2).map((i) => i.value);
    expect(values()).toEqual(["2", "2"]);
    await click(button("Testy naraz: więcej"));
    expect(saved()).toEqual({ smooth: { on: true, mode: "balanced", builds: null, tests: 3, ...guards } });
    fake.layout = { smooth: { on: true, mode: "balanced", builds: 1, tests: 3 } };
    await open(calm);
    expect(values()).toEqual(["1", "3"]);
    expect((button("Kompilacje naraz: mniej") as HTMLButtonElement).disabled).toBe(true);
    // Back at the limit of the mode it follows the mode again.
    await click(button("Kompilacje naraz: więcej"));
    expect(saved()).toEqual({ smooth: { on: true, mode: "balanced", builds: null, tests: 3, ...guards } });
    await click(button("Limity jak w trybie Zrównoważony"));
    expect(saved()).toEqual({ smooth: { on: true, mode: "balanced", builds: null, tests: null, ...guards } });
    await click([...host.querySelectorAll(".opt-choice")][2]);
    expect(saved()).toEqual({ smooth: { on: true, mode: "full", builds: null, tests: null, ...guards, youFirst: false } });
    await click(host.querySelector("[role='switch']"));
    expect(saved()).toEqual({ smooth: { on: false, mode: "balanced", builds: 1, tests: 3, ...guards } });
    await click(button("Ustawienia temperatury →"));
    expect(fake.navigate).toHaveBeenCalledWith({ to: "/settings", search: { tab: "coffee" } });
  });

  it("offers only what works here", async () => {
    await open({ ...calm, compilers: null, shared: null });
    expect(host.textContent).not.toContain("Kompilacje naraz");
    expect(host.textContent).not.toContain("Wspólna kompilacja");
    expect(host.textContent).toContain("gdy na komputerze będzie Rust");
    await click(host.querySelector("[aria-label='Straż pamięci']"));
    expect(saved()).toEqual({ smooth: { on: true, mode: "balanced", builds: null, tests: null, ...guards, memoryGuard: false } });
    await click(host.querySelector("[aria-label='Najpierw Ty']"));
    expect(saved()).toEqual({ smooth: { on: true, mode: "balanced", builds: null, tests: null, ...guards, youFirst: false } });
    await act(async () => root.unmount());
    root = createRoot(host);
    await open({ ...calm, compilers: null, shared: null, queue: false, cpu: null, seesPerson: false });
    expect(host.textContent).not.toMatch(/Straż pamięci|Najpierw Ty|Testy naraz|Wspólna kompilacja|przeciążony/);
    expect(host.textContent).toContain("Za gorąco");
    await act(async () => root.unmount());
    root = createRoot(host);
    fake.layout = { smooth: { on: false, mode: "balanced", builds: null, tests: null } };
    await open(calm);
    expect(host.querySelectorAll(".opt-choice:disabled")).toHaveLength(3);
    expect(host.textContent).toContain("Zadania ruszają bez kolejki");
    expect(button("Potrzebuję mocy")).toBeUndefined();
  });

  it("controls shared compilation, its space limit, clearing and unplugged disk", async () => {
    await open(calm);
    expect(host.textContent).toContain("Wspólna kompilacja");
    expect(host.textContent).toContain("pomijanego przez Spotlight");
    // Asked only once Desk knows that this computer shares the builds.
    await vi.waitFor(async () => {
      await settle();
      expect(host.textContent).toContain("Zajęte: 12 z 40 GB");
    });
    expect(host.textContent).toContain("Dziś użyto gotowych zależności 3 razy");
    await click(button("Więcej miejsca"));
    expect(saved()).toEqual({ smooth: { on: true, mode: "balanced", builds: null, tests: null, ...guards, sharedLimitGb: 60 } });
    await click(host.querySelector("[aria-label='Wspólna kompilacja']"));
    expect(saved()).toEqual({ smooth: { on: true, mode: "balanced", builds: null, tests: null, ...guards, sharedBuild: false } });
    await click(button("Wyczyść"));
    expect(fake.invoke).toHaveBeenCalledWith("work_shared_clear");
    expect(fake.toast).toHaveBeenLastCalledWith("Zwolniono 12 GB. Następne nowe kopie projektu skompilują się od nowa.");
    const asked = fake.invoke.mock.calls.filter(([name]) => name === "work_shared_usage").length;
    expect(asked).toBeGreaterThan(0);
    // Unplugged external disk hides space controls and explains why.
    await act(async () => root.unmount());
    root = createRoot(host);
    await open({ ...calm, shared: { state: "disk", limitGb: 40, reusedToday: 0 } });
    expect(host.textContent).toContain("Dysk ze wspólnymi wynikami nie jest podłączony");
    expect(host.textContent).not.toContain("Zajęte:");
    expect(fake.invoke.mock.calls.filter(([name]) => name === "work_shared_usage").length, "nothing is counted without the disk").toBe(asked);
  });
});
