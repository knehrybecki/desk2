// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { FRAME, arrange, fit, inSight, readCanvas, saveCanvas, stepped, zoomAt, type View } from "./canvasModel";

describe("the canvas", () => {
  const room = { width: 1000, height: 700 };

  it("puts mockups side by side in rows of four, and a new one into the first free place", () => {
    const spots = arrange(["a", "b", "c", "d", "e"], {});
    expect([spots.a, spots.b, spots.d.x, spots.e.x]).toEqual([{ x: 0, y: 0 }, { x: 1680, y: 0 }, 5040, 0]);
    expect(spots.e.y).toBeGreaterThan(FRAME.height);
    // Where the owner moved one stays, nobody lies on it, and the old place is free again.
    const moved = arrange(["a", "b", "c", "d", "e", "f"], { ...spots, b: { x: 1700, y: 1350 } });
    expect(moved.b).toEqual({ x: 1700, y: 1350 });
    expect(moved.f).toEqual({ x: 1680, y: 0 });
  });

  it("zooms with the point under the pointer staying where it is", () => {
    const view: View = { x: 40, y: -30, z: 0.5 };
    const at = { x: 300, y: 200 };
    const world = (v: View) => [(at.x - v.x) / v.z, (at.y - v.y) / v.z];
    const next = zoomAt(view, at, 1.7);
    expect(next.z).toBe(1.7);
    world(next).forEach((n, i) => expect(n).toBeCloseTo(world(view)[i]));
    expect([zoomAt(view, at, 99).z, zoomAt(view, at, 0).z]).toEqual([4, 0.05]);
  });

  it("goes through round zooms", () => {
    expect([stepped(0.6, true), stepped(0.6, false), stepped(1, true), stepped(1, false), stepped(4, true), stepped(0.05, false)]).toEqual([0.67, 0.5, 1.25, 0.75, 4, 0.05]);
  });

  it("fits what it is told to, never bigger than in reality", () => {
    const all = Object.values(arrange(["a", "b", "c", "d"], {}));
    const view = fit(all, room);
    for (const spot of all) {
      expect(spot.x * view.z + view.x).toBeGreaterThan(0);
      expect((spot.x + FRAME.width) * view.z + view.x).toBeLessThan(room.width);
      expect((spot.y + FRAME.height) * view.z + view.y).toBeLessThan(room.height);
    }
    expect(inSight(all[3], fit([all[3]], room), room)).toBe(true);
    expect(inSight(all[0], fit([all[3]], room), room)).toBe(false);
    expect(fit([{ x: 0, y: 0 }], { width: 9000, height: 9000 }).z).toBe(1);
  });

  describe("what is remembered", () => {
    beforeEach(() => localStorage.clear());

    it("is kept for each project", () => {
      const saved = { spots: { a: { x: 5, y: 6 } }, view: { x: 1, y: 2, z: 0.5 } };
      saveCanvas("/p/sklep", saved);
      expect(readCanvas("/p/sklep")).toEqual(saved);
      expect(readCanvas("/p/crm")).toEqual({ spots: {}, view: null });
    });

    it("does not break the canvas when it is damaged", () => {
      for (const text of ["{", "null", "[]", '{"spots":{"a":{"x":"5"},"b":null},"view":{"x":1,"y":2,"z":0}}']) {
        localStorage.setItem("desk2.canvas:/p", text);
        expect(readCanvas("/p")).toEqual({ spots: {}, view: null });
      }
    });
  });
});
