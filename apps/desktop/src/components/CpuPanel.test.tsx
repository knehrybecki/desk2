// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownerOf, type CpuDetails } from "@/lib/cpu";
import { setPrefs } from "@/state/prefs";

const project = "/work/shop";
const session = { slug: "s2", path: project, agent: "claude", instance: 1 };
const fake = vi.hoisted(() => ({
  invoke: vi.fn(),
  navigate: vi.fn(),
  setActiveSlug: vi.fn(),
  layout: {} as Record<string, unknown>,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.navigate }));
vi.mock("@/state/chats", () => ({ useChats: () => ({ threads: [{ meta: { id: "bot:7", title: "Raporty", tile: null } }] }) }));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({
    sessions: [session], hiddenSessions: [], projects: [{ path: project, name: "shop" }], layout: { titles: {}, ...fake.layout }, setActiveSlug: fake.setActiveSlug,
  }),
}));

import { CpuChip } from "./CpuPanel";
import type { ThermalStatus } from "@/lib/thermal";

const details: CpuDetails = {
  celsius: 78.4,
  cores: 18,
  load: [6.72, 7.6, 7.22],
  gpu: null,
  history: [{ at: 1, user: 20, system: 9, gpu: null }, { at: 6, user: 12, system: 7, gpu: null }],
  top: [
    { name: "WindowServer", percent: 72.1, gpu: null, owner: null },
    { name: "node", percent: 25, gpu: null, owner: "s2" },
    { name: "codex", percent: 14, gpu: null, owner: "bot:7" },
  ],
  busiest: { owner: "s2", program: "$& node", percent: 27 },
};

const thermal: ThermalStatus = {
  celsius: 78, limit: 0, fanSteps: [], fanStep: null, fanMargin: 7, slowed: false, processes: 0, cannotSlow: null, fans: null,
  emergency: 0, halted: false, frozen: 0, jobs: 0, hottest: null, cores: null, haltedBy: null, sees: "cores", standby: false,
};
const show = (status: ThermalStatus) => act(async () => root.render(<QueryClientProvider client={new QueryClient()}><CpuChip status={status} /></QueryClientProvider>));

let root: Root;
let host: HTMLDivElement;
const panel = () => document.querySelector<HTMLElement>("[role='dialog']");
const chip = () => host.querySelector<HTMLButtonElement>(".cpu-chip")!;
const click = (el: HTMLElement) => act(async () => el.click());
/** Until the answer of the backend is on the screen. */
const open = async () => {
  await click(chip());
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(panel()!.textContent).toContain("WindowServer");
  });
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  fake.invoke.mockResolvedValue(details);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  fake.layout = { thermalColors: { warm: 75, hot: 90 } };
  await show(thermal);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("the temperature in the status bar", () => {
  it("opens the panel with what the processor does", async () => {
    expect(chip().textContent).toBe("78°");
    expect(chip().style.color).toBe("var(--amber)");
    expect(fake.invoke).not.toHaveBeenCalled();
    await open();
    const text = panel()!.textContent!;
    for (const part of ["18 rdzeni", "78°C", "19%", "6,72", "średnio 24%", "Użytkownik12%", "System7%", "Bezczynny81%", "15 minut7,22", "Najbardziej obciąża shop · Claude Code #2: 27%, głównie $& node", "Raporty14%"]) {
      expect(text).toContain(part);
    }
    expect(panel()!.querySelectorAll("rect")).toHaveLength(2);
  });

  it("goes to the tile a process belongs to, and closes on Escape or a click outside", async () => {
    await open();
    // A bot has no tile: its name is no button.
    expect([...panel()!.querySelectorAll("section button")].map((b) => b.textContent)).toEqual(["shop · Claude Code #2", "shop · Claude Code #2"]);
    await click(panel()!.querySelector<HTMLElement>("section button")!);
    expect(panel()).toBeNull();
    expect(fake.setActiveSlug).toHaveBeenCalledWith("s2");
    expect(fake.navigate).toHaveBeenCalledWith({ to: "/sessions" });

    await open();
    await act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(chip());

    await open();
    await act(async () => void panel()!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(panel()).not.toBeNull();
    await act(async () => void document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(panel()).toBeNull();
  });

  it("tells what Desk does, and hides the parts turned off in Options", async () => {
    fake.layout = { cpuHidden: ["state", "history", "details", "load"] };
    await show({ ...thermal, limit: 75, slowed: true, processes: 6 });
    expect(chip().textContent).toBe("78° zwalniam: 6");
    await open();
    expect(panel()!.textContent).not.toMatch(/Bezczynny|średnio|15 minut|zwalnia programy/);
    await click(panel()!.querySelector<HTMLElement>("header button")!);
    expect(panel()).toBeNull();
    expect(fake.navigate).toHaveBeenCalledWith({ to: "/settings", search: { tab: "coffee" } });
  });

  it("says that the graphics card heats, and which program keeps it busy", async () => {
    fake.layout = { cpuHidden: [] };
    const top = [{ name: "WindowServer", percent: 52, gpu: 16, owner: null }, { name: "Chrome", percent: 34, gpu: 41, owner: "s2" }, { name: "node", percent: 25, gpu: 0, owner: null }];
    const hot = { ...details, gpu: 63, top, history: [{ at: 1, user: 20, system: 5, gpu: 40 }, { at: 6, user: 18, system: 7, gpu: 63 }] };
    fake.invoke.mockImplementation(async (name: string) => (name === "cpu_details" ? hot : undefined));
    await show({ ...thermal, celsius: 88, cpuBusy: 25, gpuBusy: 63 });
    expect(chip().textContent).toBe("88° karta 63%");
    await open();
    const why = panel()!.querySelector(".cpu-why")!;
    expect(why.textContent).toMatch(/Grzeje karta graficzna.*Zajęta w 63%, procesor tylko w 25%.*Chrome/);
    const rows = () => [...panel()!.querySelectorAll("ol li")].map((li) => li.querySelector(".clip")!.textContent);
    expect(rows()).toEqual(["Chrome", "WindowServer", "node"]);
    await click([...panel()!.querySelectorAll("button")].find((b) => b.textContent === "% rdzenia")!);
    expect(rows()).toEqual(["WindowServer", "Chrome", "node"]);
  });

  it("does not guess where it cannot read the graphics card", async () => {
    fake.layout = {};
    await show({ ...thermal, celsius: 88, cpuBusy: 25 });
    expect(chip().textContent).toBe("88°");
    await open();
    expect(panel()!.textContent).toMatch(/brak odczytu/);
    expect(panel()!.textContent).toMatch(/nie wie, czy to ona grzeje/);
    expect(panel()!.textContent).not.toMatch(/Grzeje|% karty/);
  });

  it("asks for no processes when their part is hidden", async () => {
    fake.layout = { cpuHidden: ["top"] };
    await show({ ...thermal });
    await click(chip());
    expect(fake.invoke).toHaveBeenCalledWith("cpu_details", { processes: false });
  });

  it("resumes the work after an emergency stop from the bar", async () => {
    fake.layout = { cpuHidden: ["state"] };
    await show({ ...thermal, emergency: 95, halted: true, frozen: 12, haltedBy: "temperature" });
    expect(chip().textContent).toBe("78° zatrzymane: 12");
    await click(host.querySelector<HTMLElement>(".heat-resume")!);
    expect(fake.invoke).toHaveBeenCalledWith("thermal_resume");
    await click(chip());
    expect(panel()!.textContent).toContain("zatrzymana awaryjnie");
  });

  it("says when the reading fails", async () => {
    fake.invoke.mockRejectedValue("desk jest zablokowany");
    await click(chip());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(panel()!.querySelector("[role='alert']")!.textContent).toBe("desk jest zablokowany");
    });
  });
});

describe("ownerOf", () => {
  const desk = { sessions: [session, { slug: "s1", path: project, agent: "claude", instance: 0 }], projects: [{ path: project, name: "shop" } as never], titles: {} as Record<string, string> };

  it("names a tile as the screen does", () => {
    expect(ownerOf("s1", desk, [])).toEqual({ label: "shop · Claude Code", slug: "s1" });
    expect(ownerOf("tile:s2", desk, [])!.label).toBe("shop · Claude Code #2");
    const chat = { id: "c1", title: "Koszyk", tile: "s2" };
    expect(ownerOf("c1", desk, [chat])).toEqual({ label: "shop · Koszyk", slug: "s2" });
    expect(ownerOf("s2", desk, [{ ...chat, mirror: true }])!.label).toBe("shop · Claude Code #2");
    expect(ownerOf("c1", desk, [{ ...chat, tile: null }])).toEqual({ label: "Koszyk", slug: null });
    expect(ownerOf("gone", desk, [])).toBeNull();
  });

  it("uses the names the person gave", () => {
    const titles = { [`project:${project}`]: "Sklep", [project]: "Zwroty", s2: "Koszyk" };
    expect(ownerOf("s2", { ...desk, titles }, [])!.label).toBe("Sklep · Koszyk");
    // The first Claude of a project is stored under the folder of the project: this is its own name.
    expect(ownerOf("s1", { ...desk, titles }, [])!.label).toBe("Sklep · Zwroty");
    expect(ownerOf("s2", { ...desk, titles: { [`claude#1:${project}`]: "Stary" } }, [])!.label).toBe("shop · Stary");
  });
});
