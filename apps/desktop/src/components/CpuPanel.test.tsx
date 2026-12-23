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
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => fake.navigate }));
vi.mock("@/state/chats", () => ({ useChats: () => ({ threads: [{ meta: { id: "bot:7", title: "Raporty", tile: null } }] }) }));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({
    sessions: [session], hiddenSessions: [], projects: [{ path: project, name: "shop" }], layout: { titles: {} }, setActiveSlug: fake.setActiveSlug,
  }),
}));

import { CpuChip } from "./CpuPanel";

const details: CpuDetails = {
  celsius: 78.4,
  cores: 18,
  load: [6.72, 7.6, 7.22],
  history: [{ at: 1, user: 20, system: 9 }, { at: 6, user: 12, system: 7 }],
  top: [
    { name: "WindowServer", percent: 72.1, owner: null },
    { name: "node", percent: 25, owner: "s2" },
    { name: "codex", percent: 14, owner: "bot:7" },
  ],
  busiest: { owner: "s2", program: "$& node", percent: 27 },
};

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
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><CpuChip celsius={78.4} /></QueryClientProvider>));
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
    expect([...panel()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["shop · Claude Code #2", "shop · Claude Code #2"]);
    await click(panel()!.querySelector("button")!);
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
