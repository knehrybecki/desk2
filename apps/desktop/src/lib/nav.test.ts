import { describe, expect, it } from "vitest";
import { SCREEN_ROUTE, SCREENS, screenFromPath } from "./nav";

describe("nav", () => {
  it("maps every screen to a unique route and back", () => {
    const routes = SCREENS.map((s) => SCREEN_ROUTE[s]);
    expect(new Set(routes).size).toBe(SCREENS.length);
    for (const s of SCREENS) expect(screenFromPath(SCREEN_ROUTE[s])).toBe(s);
  });

  it("falls back to start for unknown paths", () => {
    expect(screenFromPath("/nope")).toBe("start");
  });
});
