import { describe, expect, it } from "vitest";
import { SCREEN_ROUTE, screenFromPath } from "@/lib/nav";
import { mapCanvasCoords, QUICK_BOOKMARKS } from "./browser";

describe("embedded agent browser route and coordinate mapping", () => {
  it("registers /browser in nav routes", () => {
    expect(SCREEN_ROUTE.przegladarka).toBe("/browser");
    expect(screenFromPath("/browser")).toBe("przegladarka");
  });

  it("maps click coordinates accurately with letterboxed aspect ratio", () => {
    // 1000x500 container holding a 1000x1000 square frame -> 500x500 centered (250px left/right bars)
    const rect = { left: 100, top: 50, width: 1000, height: 500 };
    // Center of box -> (500, 500) in frame coords
    expect(mapCanvasCoords(600, 300, rect, 1000, 1000)).toEqual({ x: 500, y: 500 });
    // Top-left of actual image (left + 250 = 350, top = 50)
    expect(mapCanvasCoords(350, 50, rect, 1000, 1000)).toEqual({ x: 0, y: 0 });
    // Outside letterbox bar returns null
    expect(mapCanvasCoords(150, 300, rect, 1000, 1000)).toBeNull();
  });

  it("exposes valid http/https quick bookmarks", () => {
    expect(QUICK_BOOKMARKS.length).toBeGreaterThanOrEqual(4);
    for (const bm of QUICK_BOOKMARKS) {
      expect(bm.url).toMatch(/^https?:\/\//);
    }
  });
});
