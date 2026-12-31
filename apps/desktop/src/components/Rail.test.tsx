// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RAIL_PINS } from "@/lib/rail";
import { readPrefs, setPrefs } from "@/state/prefs";
import { Rail } from "./Rail";

let root: Root;
let host: HTMLDivElement;
const listen = vi.fn();
const go = vi.fn();
const quit = vi.fn();
const render = (more: Partial<ComponentProps<typeof Rail>> = {}) => act(async () => root.render(
  <Rail active="sesje" go={go} onSearch={vi.fn()} onLock={vi.fn()} onQuit={quit} listening={false} onToggleListen={listen} {...more} />,
));
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label^="${name}"]`);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl", railPins: RAIL_PINS });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(async () => root.unmount()));

describe("the rail", () => {
  it("has one button to talk to Desk: the bar over the system, or the voice screen where there is no bar", async () => {
    const open = vi.fn();
    await render({ bar: { keys: "⌘⌥J", open } });
    expect(button("Pasek Desk")!.title).toBe("Pasek Desk · ⌘⌥J");
    button("Pasek Desk")!.click();
    expect(open).toHaveBeenCalledOnce();
    expect(button("Mów do Desk")).toBeNull();
    await render();
    expect(button("Pasek Desk")).toBeNull();
    button("Mów do Desk")!.click();
    expect(listen).toHaveBeenCalledOnce();
  });

  it("has Makiety after Rozmowy, with a dot only while a mockup waits for the review", async () => {
    await render();
    const order = [...host.querySelectorAll<HTMLElement>("[data-screen]")].map((b) => b.dataset.screen);
    expect(order.indexOf("makiety")).toBe(order.indexOf("rozmowa") + 1);
    expect(button("Makiety")!.querySelector(".pip")).toBeNull();
    await render({ mockupsWaiting: 2 });
    expect(button("Makiety")!.querySelector(".pip")).toBeTruthy();
    expect(button("Makiety")!.getAttribute("aria-label")).toContain("czekają na ocenę: 2");
    button("Makiety")!.click();
    expect(go).toHaveBeenLastCalledWith("makiety");
  });

  it("has in Ekrany only what is not on the rail, and pins it with Edytuj pasek, also after a restart", async () => {
    const onRail = () => [...host.querySelectorAll<HTMLElement>("[data-screen]")].map((b) => b.dataset.screen);
    const menu = () => host.querySelector(".rail-more")!;
    const row = (name: string) => [...menu().querySelectorAll("button")].find((b) => b.textContent!.startsWith(name))!;
    await render();
    expect(onRail()).toEqual(["start", "sesje", "rozmowa", "makiety", "boty"]);
    await act(async () => button("Ekrany")!.click());
    for (const name of ["Pliki i podgląd", "Workflow", "Docker i kontenery", "Zablokuj Deska", "Zakończ Desk"]) expect(row(name), name).toBeTruthy();
    for (const name of ["Start", "Sesje", "Makiety", "Motyw", "Kawa", "Dropdown"]) expect(row(name), name).toBeUndefined();
    await act(async () => row("Edytuj pasek").click());
    await act(async () => row("Docker i kontenery").click());
    expect(row("Docker i kontenery").getAttribute("aria-checked")).toBe("true");
    expect(onRail()).toContain("docker");
    expect(readPrefs().railPins).toEqual(["start", "docker"]);
    await act(async () => row("Gotowe").click());
    expect(row("Docker i kontenery")).toBeUndefined();
    await act(async () => row("Edytuj pasek").click());
    await act(async () => row("Start").click());
    await act(async () => row("Docker i kontenery").click());
    expect(onRail()).toEqual(["sesje", "rozmowa", "makiety", "boty"]);
    expect(readPrefs().railPins).toEqual([]);
  });

  it("closes Ekrany with Escape and gives the focus back", async () => {
    document.body.append(host);
    await render();
    await act(async () => button("Ekrany")!.click());
    await act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
    expect(host.querySelector(".rail-more")).toBeNull();
    expect(document.activeElement).toBe(button("Ekrany"));
    host.remove();
  });

  it("has one way into Ustawienia, and over it a newer Desk while there is one", async () => {
    const onUpdate = vi.fn();
    await render({ onUpdate });
    expect(button("Nowa wersja")).toBeNull();
    await render({ update: { version: "2.0.24" }, onUpdate });
    expect(button("Nowa wersja")!.title).toBe("Nowa wersja: Desk 2.0.24");
    expect(button("Nowa wersja")!.nextElementSibling).toBe(button("Ustawienia"));
    button("Nowa wersja")!.click();
    expect(onUpdate).toHaveBeenCalledOnce();
    button("Ustawienia")!.click();
    expect(go).toHaveBeenLastCalledWith("opcje");
    expect(button("Pierwsze kroki")).toBeNull();
  });

  it("shows the open screen on the rail even when it is not pinned", async () => {
    await render({ active: "serwery" });
    expect(button("Serwery i połączenia")!.dataset.active).toBe("true");
    await render();
    expect(host.querySelector('[data-screen="serwery"]')).toBeNull();
  });

  it("puts the dot of a hidden screen on Ekrany", async () => {
    // Outside Tauri the sample data gives Workflow a dot.
    await render();
    expect(button("Ekrany")!.getAttribute("aria-label")).toBe("Ekrany · Workflow");
    expect(button("Ekrany")!.querySelector(".pip")).toBeTruthy();
    await render({ active: "workflow" });
    expect(button("Ekrany")!.getAttribute("aria-label")).toBe("Ekrany");
    expect(button("Ekrany")!.querySelector(".pip")).toBeNull();
  });

  it("says quietly how many versions are new, without a pin and without amber", async () => {
    await render({ active: "workflow", unread: 2 });
    expect(button("Ekrany")!.getAttribute("aria-label")).toBe("Ekrany · Co nowego");
    expect(button("Ekrany")!.querySelector<HTMLElement>(".pip")!.style.background).toBe("var(--fg-muted)");
    await act(async () => button("Ekrany")!.click());
    const row = [...host.querySelectorAll<HTMLButtonElement>(".rail-more button")].find((b) => b.textContent!.startsWith("Co nowego"))!;
    expect(row.textContent).toBe("Co nowego2 nowe wersje");
    await act(async () => row.click());
    expect(go).toHaveBeenLastCalledWith("nowosci");
    await render({ active: "nowosci" });
    expect(button("Co nowego")!.dataset.active).toBe("true");
    expect(button("Co nowego")!.querySelector(".pip")).toBeNull();
  });

  it("shows no keys of the bar when the person has taken them away", async () => {
    await render({ bar: { keys: "", open: vi.fn() } });
    expect(button("Pasek Desk")!.title).toBe("Pasek Desk");
  });
});
