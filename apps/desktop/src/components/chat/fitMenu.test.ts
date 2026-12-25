// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fitMenu, shiftInto } from "./fitMenu";

const tiles = readFileSync("src/styles/sessions.css", "utf8");
const chat = readFileSync("src/styles/rozmowa.css", "utf8");
const at = (el: Element, left: number, top: number, width: number, height: number) =>
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue(new DOMRect(left, top, width, height));

afterEach(() => { document.body.innerHTML = ""; });

describe("menus of the message field", () => {
  it("take no size from the rule for the menus of a tile", () => {
    // A share of the height of the button that they hang on left a strip of 22 px.
    const rule = /^(\.se \.menu[^{,]*)\{[^}]*max-height:min\(310px,95%\)/m.exec(tiles);
    expect(rule?.[1]).toBe(".se .menu:where(:not(.dc-talk *))");
    expect(chat).toMatch(/\.composer-wrap \[data-popup\] > \.menu:not\(\.model-menu-pop\) \{[^}]*max-height:min\([^}]*--menu-room/);
  });

  it("move sideways only when they would leave the conversation", () => {
    const pane = { left: 100, right: 500 };
    expect(shiftInto(120, 280, pane)).toBe(0);
    expect(shiftInto(300, 280, pane)).toBe(-88);
    expect(shiftInto(60, 280, pane)).toBe(48);
    // Wider than the conversation: its beginning stays in sight.
    expect(shiftInto(200, 600, pane)).toBe(-92);
  });

  it("get the room there is over their button", () => {
    document.body.innerHTML = `<div class="chat-appearance"><footer class="composer-wrap"><textarea></textarea>
      <div data-popup="true" id="holder"><button></button><div class="menu"></div></div></footer></div>`;
    const menu = document.querySelector<HTMLElement>(".menu")!;
    at(document.querySelector(".chat-appearance")!, 100, 50, 400, 400);
    at(document.querySelector("#holder")!, 380, 400, 60, 24);
    Object.defineProperty(menu, "offsetWidth", { value: 280 });
    Object.defineProperty(menu, "offsetLeft", { value: 0 });
    fitMenu(document.querySelector("textarea"));
    expect(menu.style.getPropertyValue("--menu-room")).toBe("332px");
    expect(menu.style.getPropertyValue("--menu-width")).toBe("384px");
    expect(menu.style.getPropertyValue("--menu-shift")).toBe("-168px");
  });

  it("move the panel of the context the same way", () => {
    document.body.innerHTML = `<div class="chat-appearance"><footer class="composer-wrap"><textarea></textarea>
      <div data-popup="true" id="holder"><button></button><div class="cx-ctx"></div></div></footer></div>`;
    const panel = document.querySelector<HTMLElement>(".cx-ctx")!;
    at(document.querySelector(".chat-appearance")!, 100, 50, 400, 400);
    at(document.querySelector("#holder")!, 350, 400, 34, 34);
    // It hangs on the right edge of its button.
    Object.defineProperty(panel, "offsetWidth", { value: 340 });
    Object.defineProperty(panel, "offsetLeft", { value: -306 });
    fitMenu(document.querySelector("textarea"));
    expect(panel.style.getPropertyValue("--menu-shift")).toBe("64px");
  });

  it("need nothing when no menu is open", () => {
    document.body.innerHTML = `<div class="chat-appearance"><footer class="composer-wrap"><textarea></textarea></footer></div>`;
    expect(() => fitMenu(document.querySelector("textarea"))).not.toThrow();
    expect(() => fitMenu(null)).not.toThrow();
  });
});
