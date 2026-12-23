import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SCREENS } from "./nav";
import { RAIL_FIXED, RAIL_GROUPS, RAIL_OPTIONAL, RAIL_PINS, railScreens, readPins, togglePin } from "./rail";

describe("the screens on the rail", () => {
  it("every screen but Opcje has a place, and the owner's five are always on top", () => {
    expect([...RAIL_GROUPS.flat(), "opcje"].sort()).toEqual([...SCREENS].sort());
    expect(railScreens(500, "opcje", []).shown).toEqual(["sesje", "rozmowa", "makiety", "boty"]);
  });

  it("keeps the buttons at their full height in the smallest window with the default choice", () => {
    for (const active of ["sesje", "docker"] as const) {
      const { shown } = railScreens(500, active, RAIL_PINS);
      expect(shown).toContain("start");
      expect(shown.includes("docker")).toBe(active === "docker");
    }
  });

  it("leaves in „Więcej” the pins that do not fit, never the fixed or the open screen", () => {
    const all = [...RAIL_OPTIONAL];
    const low = railScreens(500, "docker", all);
    expect(low.tight).toBe(true);
    expect(low.shown).toHaveLength(6);
    expect(low.shown).toEqual(expect.arrayContaining([...RAIL_FIXED, "docker"]));
    expect(railScreens(1080, "docker", all)).toEqual({ shown: expect.any(Array), tight: false });
    expect(railScreens(1080, "docker", all).shown).toHaveLength(16);
  });

  it("a taller window never shows fewer screens", () => {
    let before = 0;
    for (let h = 400; h < 1200; h += 5) {
      const n = railScreens(h, "docker", [...RAIL_OPTIONAL]).shown.length;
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
