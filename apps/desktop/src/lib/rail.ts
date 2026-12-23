import { SCREENS, type Screen } from "./nav";

// Which screens have a button on the left rail. The reasons for the choice are in docs/LAYOUT.md.

/** The two groups of the rail, in their order; Opcje has its own place at the bottom. */
export const RAIL_GROUPS: readonly (readonly Screen[])[] = [
  ["start", "sesje", "rozmowa", "makiety", "pliki", "przegladarka"],
  ["przeglad", "workflow", "automaty", "boty", "glos", "skille", "konta", "zdalnie", "serwery", "docker"],
];
/** Always on the rail (owner 2026-12-23). */
export const RAIL_FIXED: readonly Screen[] = ["sesje", "rozmowa", "makiety", "boty"];
/** What the owner pins or unpins in „Więcej”. */
export const RAIL_OPTIONAL: readonly Screen[] = RAIL_GROUPS.flat().filter((s) => !RAIL_FIXED.includes(s));
export const RAIL_PINS: Screen[] = ["start"];

export function readPins(saved: unknown): Screen[] {
  if (!Array.isArray(saved)) return RAIL_PINS;
  return SCREENS.filter((s) => RAIL_OPTIONAL.includes(s) && saved.includes(s));
}

export const togglePin = (pins: Screen[], screen: Screen): Screen[] =>
  readPins(pins.includes(screen) ? pins.filter((s) => s !== screen) : [...pins, screen]);

// Heights in px from desk-proto.css (`.dock`, `.dk`): everything but the screens, and one screen with its gap.
const ROOMY = { rest: 341, each: 40 };
const TIGHT = { rest: 273, each: 36 };

/** What fits in a window of this height: the open screen first, then the pins in their order. */
export function railScreens(height: number, active: Screen, pins: Screen[]): { shown: Screen[]; tight: boolean } {
  const wanted = [...new Set([...RAIL_FIXED, ...(RAIL_OPTIONAL.includes(active) ? [active] : []), ...pins])];
  const tight = ROOMY.rest + wanted.length * ROOMY.each > height;
  const room = tight ? Math.max(RAIL_FIXED.length + 1, Math.floor((height - TIGHT.rest) / TIGHT.each)) : wanted.length;
  return { shown: wanted.slice(0, room), tight };
}
