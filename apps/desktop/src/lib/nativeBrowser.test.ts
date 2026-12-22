import { describe, expect, it } from "vitest";
import { pageArea } from "./nativeBrowser";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
const stage = box(700, 90, 1200, 790);

describe("where the native page may be drawn", () => {
  it("fills the pane when nothing covers it", () => {
    expect(pageArea(stage, [box(100, 100, 400, 300)], [])).toEqual({ x: 700, y: 90, width: 500, height: 700 });
  });

  it("hides under a menu or a dialog that reaches the pane", () => {
    expect(pageArea(stage, [box(600, 300, 860, 480)], [])).toBeNull();
  });

  it("moves below an approval card and above a toast, so both stay readable", () => {
    expect(pageArea(stage, [], [box(740, 16, 1184, 190)])).toEqual({ x: 700, y: 198, width: 500, height: 592 });
    expect(pageArea(stage, [], [box(900, 720, 1184, 760)])).toEqual({ x: 700, y: 90, width: 500, height: 622 });
  });

  it("gives up when no usable space is left", () => {
    expect(pageArea(stage, [], [box(700, 100, 1200, 760)])).toBeNull();
    expect(pageArea(box(0, 0, 40, 700), [], [])).toBeNull();
  });
});
