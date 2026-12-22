// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPrefs } from "@/state/prefs";
import { Rail } from "./Rail";

let root: Root;
let host: HTMLDivElement;
const listen = vi.fn();
const render = (bar?: ComponentProps<typeof Rail>["bar"]) => act(async () => root.render(
  <Rail active="start" go={vi.fn()} onSearch={vi.fn()} onNews={vi.fn()} onLock={vi.fn()} onDrop={vi.fn()} onKawa={vi.fn()}
    kawaLevel={0} listening={false} onToggleListen={listen} bar={bar} />,
));
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label^="${name}"]`);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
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

  it("shows no keys of the bar when the person has taken them away", async () => {
    await render({ keys: "", open: vi.fn() });
    expect(button("Pasek Desk")!.title).toBe("Pasek Desk");
  });
});
