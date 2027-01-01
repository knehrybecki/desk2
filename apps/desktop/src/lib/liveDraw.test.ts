import { describe, expect, it } from "vitest";
import { curve, MAX_STROKES, pickFor, picksOf, pressedAt, readDrawing, type Drawing } from "./liveDraw";

const picture = { width: 1000, height: 500 };
const name = (v: unknown) => (typeof v === "string" && v ? v : { error: "why is empty" });
const read = (strokes: unknown, canvas: unknown = [100, 100, 400, 300]) => readDrawing({ canvas, strokes }, picture, name);

describe("what the agent may draw", () => {
  /** With the button held, a line beyond the canvas would move a window or a file. */
  it("never leaves the canvas, also on a curve", () => {
    expect(read([{ points: [[110, 110], [501, 110]] }])).toMatch(/stroke 1: leaves the canvas/);
    expect(read([{ shape: "ellipse", box: [90, 110, 50, 50] }])).toMatch(/leaves the canvas/);
    expect(read([{ points: [[110, 110]] }], [700, 100, 400, 300])).toMatch(/outside the screenshot/);
    const canvas = { x: 0, y: 0, w: 100, h: 100 };
    const line = curve([{ x: 0, y: 100 }, { x: 50, y: 0 }, { x: 55, y: 0 }, { x: 100, y: 100 }], canvas);
    expect(line.length).toBeGreaterThan(20);
    expect(line.every((p) => p.y >= 0 && p.y <= 100 && p.x >= 0 && p.x <= 100)).toBe(true);
    expect(line.at(-1)).toEqual({ x: 100, y: 100 });
  });

  it("refuses what is not a drawing", () => {
    for (const bad of [[], "x", [{}], [{ points: [] }], [{ points: [[1]] }], [{ points: [[110, NaN]] }], [{ shape: "star", box: [110, 110, 5, 5] }]]) {
      expect(typeof read(bad), JSON.stringify(bad)).toBe("string");
    }
    expect(read(Array.from({ length: MAX_STROKES + 1 }, () => ({ points: [[110, 110]] })))).toMatch(/only 60 strokes/);
    expect(read([{ points: [[110, 110]], pick: { x: 5000, y: 1, why: "czerwony" } }])).toMatch(/pick is outside/);
    expect(read([{ points: [[110, 110]], pick: { x: 5, y: 1 } }])).toMatch(/why is empty/);
  });

  it("knows where the button goes down when a stroke goes on", () => {
    const corner = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
    expect(pressedAt(corner, 0)).toEqual([corner[0], corner[2]]);
    expect(pressedAt(corner, 0.75)).toEqual([{ x: 100, y: 50 }, corner[2]]);
    expect(pressedAt([corner[1]], 0)).toEqual([corner[1], corner[1]]);
  });

  it("keeps a colour for the strokes after it", () => {
    const red = { x: 20, y: 10, why: "czerwony" };
    const drawing = read([{ points: [[110, 110]] }, { points: [[120, 110]], pick: red }, { shape: "rect", box: [110, 110, 50, 20] }]) as Drawing;
    expect([0, 1, 2].map((n) => pickFor(drawing, n))).toEqual([undefined, red, red]);
    expect(picksOf(drawing)).toEqual([red]);
    expect(drawing.strokes[2].points).toHaveLength(5);
  });
});
