// @vitest-environment happy-dom
// What Desk draws over the other applications: the agent's labels and the place of a click it asks about.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Drawn } from "./marks";

/** The core of Desk, with the one command that this page may call. */
const core = vi.hoisted(() => ({ marks: null as unknown, changed: () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    if (command === "freefall_marks") return structuredClone(core.marks);
    throw new Error(`this page may not call ${command}`);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, changed: () => void) => {
    if (event === "freefall://marks") core.changed = changed;
    return () => {};
  },
}));

import { MarksPage } from "./marks";

let root: Root;
const area = { x: -2013, y: -458, width: 1800, height: 1200 };
const start = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<MarksPage />));
};
const draw = async (marks: Partial<Drawn> | null) => {
  core.marks = marks && { area, labels: [], target: null, ...marks };
  await act(async () => core.changed());
};
const label = (text: string) => [...document.querySelectorAll<HTMLElement>(".mk-label")].find((el) => el.textContent === text)!;
const find = (what: string) => document.querySelector<HTMLElement>(what);
const place = (el: HTMLElement | SVGElement | null) => {
  const { left, top, right, bottom, width, height } = el!.style;
  return Object.fromEntries(Object.entries({ left, top, right, bottom, width, height }).filter(([, value]) => value));
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  core.marks = null;
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

describe("what Desk draws on the screen", () => {
  it("shows what waits for it as soon as the page is ready", async () => {
    core.marks = { area, labels: [{ x: 900, y: 120, text: "Tędy dodasz załącznik" }], target: null };
    await start();
    expect(place(label("Tędy dodasz załącznik"))).toEqual({ left: "900px", top: "120px" });
    expect(find(".mk")!.dataset.gone).toBe("false");
  });

  it("points at every place the agent has labelled", async () => {
    await start();
    await draw({ labels: [{ x: 900, y: 120, text: "Załącznik" }, { x: 1200, y: 300, text: "Wyślij" }] });
    expect(document.body.textContent).toBe("ZałącznikWyślij");
    const pointers = [...document.querySelectorAll<SVGElement>(".mk-pointer")].map(place);
    expect(pointers).toEqual([{ left: "900px", top: "120px" }, { left: "1200px", top: "300px" }]);
  });

  it("a label at the edge of the picture turns to the inside, so that all of it can be read", async () => {
    await start();
    const long = "Tu zmienisz adres dostawy, a niżej sposób płatności";
    await draw({ labels: [{ x: 1700, y: 120, text: "Koszyk" }, { x: 900, y: 1170, text: "Pomoc" }] });
    // 100 points from the right edge: the label stands to the left of the place.
    expect(place(label("Koszyk"))).toEqual({ right: "100px", top: "120px" });
    expect(place(label("Pomoc"))).toEqual({ left: "900px", bottom: "30px" });
    // 65 points are enough for one line below the place, not for two.
    await draw({ labels: [{ x: 100, y: 1135, text: "Stopka" }, { x: 900, y: 1135, text: long }] });
    expect(place(label("Stopka"))).toEqual({ left: "100px", top: "1135px" });
    expect(place(label(long))).toEqual({ left: "900px", bottom: "65px" });
  });

  it("shows the whole button that would get the click, and the exact place in it", async () => {
    await start();
    await draw({ target: { x: 450, y: 600, around: { x: 430, y: 590, width: 84, height: 32 } } });
    expect(place(find(".mk-ring"))).toEqual({ left: "430px", top: "590px", width: "84px", height: "32px" });
    expect(find(".mk-ring")!.dataset.round).toBe("false");
    expect(place(document.querySelector<SVGElement>(".mk-pointer"))).toEqual({ left: "450px", top: "600px" });
  });

  it("shows a circle around the place when macOS does not know what is there", async () => {
    await start();
    await draw({ target: { x: 450, y: 600, around: null } });
    expect(place(find(".mk-ring"))).toEqual({ left: "428px", top: "578px", width: "44px", height: "44px" });
    expect(find(".mk-ring")!.dataset.round).toBe("true");
  });

  it("fades away as it was, and the next click is shown from the start even in the same place", async () => {
    await start();
    expect(find(".mk")!.dataset.gone).toBe("true");
    const target = { x: 450, y: 600, around: null };
    await draw({ target });
    const first = find(".mk-ring");
    await draw(null);
    expect(find(".mk")!.dataset.gone).toBe("true");
    expect(find(".mk-ring")).toBe(first);
    await draw({ target });
    expect(find(".mk")!.dataset.gone).toBe("false");
    expect(find(".mk-ring")).not.toBe(first);
  });
});
