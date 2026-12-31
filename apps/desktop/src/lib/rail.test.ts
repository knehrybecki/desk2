import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SCREENS } from "./nav";
import { RAIL_FIXED, RAIL_OPTIONAL, RAIL_ORDER, RAIL_PINS, railScreens, readPins, togglePin } from "./rail";

const size = (height: number, width = 1280) => ({ width, height });

describe("the screens on the rail", () => {
  it("every screen but Ustawienia has a place, and the owner's four are always on it", () => {
    expect([...RAIL_ORDER, "opcje"].sort()).toEqual([...SCREENS].sort());
    expect(railScreens(size(500), "opcje", []).shown).toEqual(["sesje", "rozmowa", "makiety", "boty"]);
  });

  it("has words under the icons, but not in a window below 900 or 600 px", () => {
    const thin = (height: number, width: number) => railScreens({ width, height }, "sesje", RAIL_PINS).thin;
    expect([thin(600, 900), thin(1080, 1920), thin(600, 899), thin(599, 900), thin(500, 800)]).toEqual([false, false, true, true, true]);
  });

  it("keeps the default choice and the open screen in the smallest window", () => {
    for (const active of ["sesje", "docker"] as const) {
      const { shown } = railScreens(size(500, 800), active, RAIL_PINS);
      expect(shown).toContain("start");
      expect(shown.includes("docker")).toBe(active === "docker");
    }
  });

  it("gives up the words before a button, then leaves pins in „Ekrany”, never the fixed or the open screen", () => {
    const all = [...RAIL_OPTIONAL];
    const low = railScreens(size(500), "docker", all);
    expect(low).toMatchObject({ thin: true, tight: true });
    expect(low.shown).toHaveLength(7);
    expect(low.shown).toEqual(expect.arrayContaining([...RAIL_FIXED, "docker"]));
    expect(railScreens(size(860), "docker", all)).toMatchObject({ thin: true });
    expect(railScreens(size(860), "docker", all).shown).toHaveLength(16);
    expect(railScreens(size(1200), "docker", all)).toMatchObject({ thin: false, tight: false });
  });

  it("makes room for „Aktualizuj” in the smallest window, and never at the cost of the open or a fixed screen", () => {
    const { shown } = railScreens(size(500, 800), "docker", [...RAIL_OPTIONAL], true);
    expect(shown).toHaveLength(6);
    expect(shown).toEqual(expect.arrayContaining([...RAIL_FIXED, "docker"]));
    expect(railScreens(size(500, 800), "docker", RAIL_PINS, true).shown).toContain("start");
  });

  it("a taller window never shows fewer screens", () => {
    let before = 0;
    for (let h = 400; h < 1200; h += 5) {
      const n = railScreens(size(h), "docker", [...RAIL_OPTIONAL]).shown.length;
      expect(n).toBeGreaterThanOrEqual(before);
      before = n;
    }
  });

  it("reads only what can be pinned", () => {
    expect(readPins(undefined)).toEqual(RAIL_PINS);
    expect(readPins([])).toEqual([]);
    expect(readPins(["docker", "sesje", "nie ma", "pliki", 4])).toEqual(["pliki", "docker"]);
    expect(togglePin(["start"], "docker")).toEqual(["start", "docker"]);
    expect(togglePin(["start", "docker"], "start")).toEqual(["docker"]);
  });

  it("the lists of Rozmowy and Boty hide at the same width as the work tree", () => {
    const at = (file: string, container: string) => readFileSync(new URL(`../styles/${file}`, import.meta.url), "utf8")
      .match(new RegExp(`@container ${container} \\(max-width:(\\d+)px\\) \\{?\\{?[^@]*?data-drawer="?false`))?.[1];
    expect(at("rozmowa.css", "conversations")).toBeTruthy();
    expect(at("rozmowa.css", "conversations")).toBe(readFileSync(new URL("../styles/sessions.css", import.meta.url), "utf8").match(/max-width:(\d+)px\)\{\s*\.se \.se-side\{position:absolute/)?.[1]);
  });
});
