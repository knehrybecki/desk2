// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Screen } from "@/lib/nav";
import { RAIL_PINS } from "@/lib/rail";
import { readPrefs, setPrefs } from "@/state/prefs";
import { Rail } from "./Rail";

let root: Root;
let host: HTMLDivElement;
const listen = vi.fn();
const go = vi.fn();
const render = (bar?: ComponentProps<typeof Rail>["bar"], mockupsWaiting = 0, active: Screen = "sesje") => act(async () => root.render(
  <Rail active={active} go={go} onSearch={vi.fn()} onNews={vi.fn()} onLock={vi.fn()} onDrop={vi.fn()} onKawa={vi.fn()}
    kawaLevel={0} listening={false} onToggleListen={listen} bar={bar} mockupsWaiting={mockupsWaiting} />,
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
    await render({ keys: "⌘⌥J", open });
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
    await render(undefined, 2);
    expect(button("Makiety")!.querySelector(".pip")).toBeTruthy();
    expect(button("Makiety")!.getAttribute("aria-label")).toContain("czekają na ocenę: 2");
    button("Makiety")!.click();
    expect(go).toHaveBeenLastCalledWith("makiety");
  });

  it("keeps the rare screens in Więcej, where one is pinned to the rail and unpinned, also after a restart", async () => {
    const onRail = () => [...host.querySelectorAll<HTMLElement>("[data-screen]")].map((b) => b.dataset.screen);
    await render();
    expect(onRail()).toEqual(["start", "sesje", "rozmowa", "makiety", "boty"]);
    await act(async () => button("Więcej")!.click());
    for (const name of ["Pliki i podgląd", "Workflow", "Docker i kontenery"]) expect(host.querySelector(".rail-more")!.textContent).toContain(name);
    await act(async () => button("Przypnij do paska: Docker i kontenery")!.click());
    expect(onRail()).toContain("docker");
    expect(readPrefs().railPins).toEqual(["start", "docker"]);
    await act(async () => button("Odepnij od paska: Start")!.click());
    await act(async () => button("Odepnij od paska: Docker i kontenery")!.click());
    expect(onRail()).toEqual(["sesje", "rozmowa", "makiety", "boty"]);
    expect(readPrefs().railPins).toEqual([]);
  });

  it("shows the open screen on the rail even when it is not pinned", async () => {
    await render(undefined, 0, "serwery");
    expect(button("Serwery i połączenia")!.dataset.active).toBe("true");
    await render();
    expect(host.querySelector('[data-screen="serwery"]')).toBeNull();
  });

  it("puts the dot of a hidden screen on Więcej", async () => {
    // Outside Tauri the sample data gives Workflow a dot.
    await render();
    expect(button("Więcej")!.getAttribute("aria-label")).toBe("Więcej · Workflow");
    expect(button("Więcej")!.querySelector(".pip")).toBeTruthy();
    await render(undefined, 0, "workflow");
    expect(button("Więcej")!.getAttribute("aria-label")).toBe("Więcej");
    expect(button("Więcej")!.querySelector(".pip")).toBeNull();
  });

  it("shows no keys of the bar when the person has taken them away", async () => {
    await render({ keys: "", open: vi.fn() });
    expect(button("Pasek Desk")!.title).toBe("Pasek Desk");
  });
});
