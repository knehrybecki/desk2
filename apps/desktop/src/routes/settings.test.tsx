// @vitest-environment happy-dom
// Options on a real router: the section a link opens, and the shortcut of the bar over the system.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { Layout } from "@desk2/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { SettingsView } from "./settings";

const desk = vi.hoisted(() => ({ layout: null as unknown as Layout, updateLayout: vi.fn(async (_patch: object) => {}) }));
vi.mock("@/state/deskContext", () => ({
  useDesk: () => ({ ...desk, projects: [], sessions: [], hiddenSessions: [], agents: [], version: "2.0.0", isDev: true, supportDir: "/tmp", tmuxSocket: "" }),
}));
vi.mock("@/state/gestures", () => ({ useGestures: () => ({ enabled: false, setEnabled: () => {} }) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));

let root: Root;
let host: HTMLDivElement;
const platform = (name: string) => Object.defineProperty(navigator, "platform", { value: name, configurable: true });
const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

async function open(address: string) {
  const rootRoute = createRootRoute();
  const options = createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsView });
  const router = createRouter({ routeTree: rootRoute.addChildren([options]), history: createMemoryHistory({ initialEntries: [address] }) });
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}><RouterProvider router={router as never} /></QueryClientProvider>,
  ));
  await wait();
  return {
    go: async (search: { tab?: string }) => {
      await act(async () => router.navigate({ to: "/settings", search } as never));
      await wait();
    },
  };
}
const section = () => host.querySelector('.opt-rail [aria-pressed="true"]')?.textContent;
const choose = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!.click());
const row = (name: string) => [...host.querySelectorAll("tr")].find((r) => r.textContent?.startsWith(name));
/** Records new keys for the function in this row, which goes on waiting for them after keys that it refused. */
const press = async (name: string, event: KeyboardEventInit) => {
  const keys = row(name)!.querySelector<HTMLButtonElement>(".opt-combo")!;
  if (keys.textContent !== "naciśnij…") await act(async () => keys.click());
  await act(async () => void keys.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...event })));
  await wait();
};
const resetButton = (name: string) => row(name)!.querySelector<HTMLButtonElement>(".icon-btn")!;
const restore = async (name: string) => {
  await act(async () => resetButton(name).click());
  await wait();
};

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.restoreAllMocks();
  toast.mockReset();
  desk.updateLayout.mockReset().mockResolvedValue(undefined);
  desk.layout = { ...(await api.bootstrap()).layout, keys: {} };
  platform("MacIntel");
  setPrefs({ lang: "pl" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("Options", () => {
  it("open at the section that a link names, also when they are open already", async () => {
    await open("/settings");
    expect(section()).toBe("Ogólne");
    await act(async () => root.unmount());
    root = createRoot(host);
    const { go } = await open("/settings?tab=browser");
    expect(section()).toBe("Przeglądarka i komputer");
    await choose("Agenci");
    expect(section()).toBe("Agenci");
    // The bar's "Włącz w Opcjach" for the second time.
    await go({ tab: "browser" });
    expect(section()).toBe("Przeglądarka i komputer");
    await go({ tab: "shortcuts" });
    expect(section()).toBe("Skróty");
    // ⌘O leaves the person where they are.
    await go({});
    expect(section()).toBe("Skróty");
  });

  it("find the browser and computer section by what is in it, in both languages", async () => {
    await open("/settings");
    const box = host.querySelector<HTMLInputElement>(".opt-search")!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const words of ["komputer", "logowania", "dostępność", "nagrywanie ekranu", "ekran na żywo", "screen recording"]) {
      await act(async () => { set.call(box, words); box.dispatchEvent(new Event("input", { bubbles: true })); });
      expect([...host.querySelectorAll(".opt-rail .nav-btn")].map((b) => b.textContent), words).toContain("Przeglądarka i komputer");
    }
  });

  it("new keys call the bar first and are saved then; keys that cannot do it change nothing", async () => {
    const apply = vi.spyOn(api, "freefallShortcut");
    await open("/settings?tab=shortcuts");
    expect(row("Pasek Desk")!.textContent).toContain("⌥⇧Spacja");
    apply.mockRejectedValueOnce("Skrót jest już używany w Desk");
    await press("Pasek Desk", { metaKey: true, altKey: true, key: "∆", code: "KeyJ" });
    expect(apply).toHaveBeenLastCalledWith({ freefall: "⌘⌥J" });
    expect(row("Pasek Desk")!.textContent).toContain("Skrót jest już używany w Desk");
    expect(toast).toHaveBeenCalledWith("Skrót jest już używany w Desk");
    expect(desk.updateLayout).not.toHaveBeenCalled();
    apply.mockResolvedValue(undefined);
    // With Option, a Mac types a space that does not break the line.
    await press("Pasek Desk", { altKey: true, key: "\u00a0", code: "Space" });
    expect(apply).toHaveBeenLastCalledWith({ freefall: "⌥Spacja" });
    expect(desk.updateLayout).toHaveBeenCalledWith({ keys: { freefall: "⌥Spacja" } });
  });

  it("do not take a letter away from every other application", async () => {
    const calls = [vi.spyOn(api, "freefallShortcut"), vi.spyOn(api, "dropdownApply")].map((spy) => spy.mockResolvedValue(undefined as never));
    await open("/settings?tab=shortcuts");
    for (const name of ["Pasek Desk", "Dropdown"]) {
      for (const letter of [{ key: "a", code: "KeyA" }, { key: "A", code: "KeyA", shiftKey: true }]) {
        await press(name, letter);
        expect(row(name)!.textContent).toContain("Ten skrót działa w każdej aplikacji: dodaj klawisz ⌘, Ctrl lub Alt (⌥).");
      }
    }
    calls.forEach((call) => expect(call).not.toHaveBeenCalled());
    expect(desk.updateLayout).not.toHaveBeenCalled();
    // Nobody writes with these.
    await press("Pasek Desk", { key: "F6", code: "F6" });
    expect(desk.updateLayout).toHaveBeenLastCalledWith({ keys: { freefall: "F6" } });
    await press("Dropdown", { ctrlKey: true, key: "a", code: "KeyA" });
    expect(desk.updateLayout).toHaveBeenLastCalledWith({ keys: { dropdown: "Ctrl+A" } });
  });

  it("keys that could not be saved do not call the bar either", async () => {
    const apply = vi.spyOn(api, "freefallShortcut").mockResolvedValue(undefined);
    desk.layout = { ...desk.layout, keys: { freefall: "⌘⌥J" } };
    desk.updateLayout.mockRejectedValueOnce("Dysk jest pełny");
    await open("/settings?tab=shortcuts");
    await restore("Pasek Desk");
    expect(apply.mock.calls).toEqual([[{}], [{ freefall: "⌘⌥J" }]]);
    expect(toast).toHaveBeenCalledWith("Dysk jest pełny");
  });

  it("bring the first keys back with one button, which is off while they are there", async () => {
    vi.spyOn(api, "freefallShortcut").mockResolvedValue(undefined);
    desk.layout = { ...desk.layout, keys: { freefall: "⌘⌥J", dropdown: "⌘⌥K" } };
    await open("/settings?tab=shortcuts");
    expect(resetButton("Pasek Desk")).toMatchObject({ disabled: false, title: "Przywróć Pasek Desk · ⌥⇧Spacja" });
    await restore("Pasek Desk");
    expect(desk.updateLayout).toHaveBeenCalledWith({ keys: { dropdown: "⌘⌥K" } });
    await act(async () => root.unmount());
    root = createRoot(host);
    desk.layout = { ...desk.layout, keys: {} };
    await open("/settings?tab=shortcuts");
    expect(resetButton("Pasek Desk").disabled).toBe(true);
  });

  it("name the space bar in the language of Desk", async () => {
    setPrefs({ lang: "en" });
    await open("/settings?tab=shortcuts");
    expect(row("Desk bar")!.textContent).toContain("⌥⇧Space");
    expect(row("Desk bar")!.innerHTML).not.toContain("Spacja");
  });

  it("offer no keys for the bar where there is no bar", async () => {
    platform("Win32");
    await open("/settings?tab=shortcuts");
    expect(row("Dropdown")).toBeDefined();
    expect(row("Pasek Desk")).toBeUndefined();
  });
});
