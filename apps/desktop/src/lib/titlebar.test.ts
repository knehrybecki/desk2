// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindTitlebar, isTitlebarTarget, TITLEBAR_HEIGHT } from "./titlebar";

const mount = (html: string) => {
  document.body.innerHTML = html;
  return (sel: string) => document.querySelector(sel)!;
};
const press = (el: Element, type: "mousedown" | "mouseup", detail: number, at: { x?: number; y?: number } = {}) =>
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail, clientX: at.x ?? 300, clientY: at.y ?? 20 }));

let off: (() => void) | undefined;
afterEach(() => off?.());

describe("the top strip works as the window's title bar", () => {
  it("covers empty header space but not controls, text content or dialogs", () => {
    const $ = mount(`
      <header class="se-bar"><span class="name">desk</span><button><i class="ico"></i></button><input></header>
      <div class="history"><p class="msg">tekst</p></div>
      <div role="dialog"><h2>Okno</h2></div>
      <div data-tauri-drag-region class="native"></div>`);
    expect(isTitlebarTarget($(".se-bar"), 20)).toBe(true);
    expect(isTitlebarTarget($(".name"), 20)).toBe(true);
    expect(isTitlebarTarget($(".se-bar"), TITLEBAR_HEIGHT + 1)).toBe(false);
    expect(isTitlebarTarget($(".ico"), 20)).toBe(false);
    expect(isTitlebarTarget($("input"), 20)).toBe(false);
    expect(isTitlebarTarget($(".msg"), 20)).toBe(false);
    expect(isTitlebarTarget($("h2"), 20)).toBe(false);
    // Tauri's own script already handles these.
    expect(isTitlebarTarget($(".native"), 20)).toBe(false);
  });

  it("drags on a press and zooms on a double click", () => {
    const $ = mount(`<header class="se-bar"></header>`);
    const run = vi.fn();
    off = bindTitlebar(run);
    press($(".se-bar"), "mousedown", 1);
    expect(run.mock.calls).toEqual([["start_dragging"]]);
    press($(".se-bar"), "mousedown", 2);
    press($(".se-bar"), "mouseup", 2);
    expect(run.mock.calls).toEqual([["start_dragging"], ["internal_toggle_maximize"]]);
  });

  it("does not zoom when the pointer moved between the presses, or on a button", () => {
    const $ = mount(`<header class="se-bar"><button></button></header>`);
    const run = vi.fn();
    off = bindTitlebar(run);
    press($(".se-bar"), "mousedown", 2, { x: 300 });
    press($(".se-bar"), "mouseup", 2, { x: 340 });
    press($("button"), "mousedown", 2);
    press($("button"), "mouseup", 2);
    expect(run).not.toHaveBeenCalled();
  });
});
