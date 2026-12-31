import { SCREENS, type Screen } from "./nav";

// Which screens have a button on the left rail. The reasons for the choice are in docs/LAYOUT.md.

/** Always on the rail (owner 2026-12-23). */
export const RAIL_FIXED: readonly Screen[] = ["sesje", "rozmowa", "makiety", "boty"];
/** Every screen in the order of the rail and of the menu „Ekrany”; Ustawienia has its own place at the bottom. */
export const RAIL_ORDER: readonly Screen[] = [
  "start", ...RAIL_FIXED, "pliki", "przegladarka", "przeglad", "workflow", "automaty", "glos", "skille", "konta", "zdalnie", "serwery", "docker", "nowosci",
];
/** What the owner pins or unpins with „Edytuj pasek”. „Co nowego” is read once per version: it is on the rail only while open. */
export const RAIL_OPTIONAL: readonly Screen[] = RAIL_ORDER.filter((s) => !RAIL_FIXED.includes(s) && s !== "nowosci");
export const RAIL_PINS: Screen[] = ["start"];

export function readPins(saved: unknown): Screen[] {
  if (!Array.isArray(saved)) return RAIL_PINS;
  return SCREENS.filter((s) => RAIL_OPTIONAL.includes(s) && saved.includes(s));
}

export const togglePin = (pins: Screen[], screen: Screen): Screen[] =>
  readPins(pins.includes(screen) ? pins.filter((s) => s !== screen) : [...pins, screen]);

/** A smaller window has no room for the words under the icons: the tooltip says them. */
export const RAIL_WORDS = { width: 900, height: 600 };

// Heights in px from desk-proto.css (`.dock`, `.dk`): everything but the screens, and one screen with its gap.
const WORDS = { roomy: { rest: 312, each: 48 }, tight: { rest: 264, each: 42 } };
const THIN = { roomy: { rest: 260, each: 38 }, tight: { rest: 234, each: 36 } };

/**
 * What fits in a window of this size: the open screen first, then the pins in their order. With many pins in a low
 * window the words go before any button does. `update`: „Aktualizuj” stands at the bottom and takes the place of one.
 */
export function railScreens(win: { width: number; height: number }, active: Screen, pins: Screen[], update = false): { shown: Screen[]; thin: boolean; tight: boolean } {
  const wanted = [...new Set([...RAIL_FIXED, ...(active === "opcje" ? [] : [active]), ...pins])];
  const extra = update ? 1 : 0;
  const fits = (size: { rest: number; each: number }) => size.rest + (wanted.length + extra) * size.each <= win.height;
  const thin = win.width < RAIL_WORDS.width || win.height < RAIL_WORDS.height || !fits(WORDS.tight);
  const tight = !fits((thin ? THIN : WORDS).roomy);
  const room = thin && tight ? Math.max(RAIL_FIXED.length + 1, Math.floor((win.height - THIN.tight.rest) / THIN.tight.each) - extra) : wanted.length;
  const kept = wanted.slice(0, room);
  return { shown: RAIL_ORDER.filter((s) => kept.includes(s)), thin, tight };
}
