import { fmtKey, isAltGrChord, isMac } from "./platform";

// Binding ids are stored in layout.keys (only changed ones; empty string disables a binding).
export const OPTION_KEYS = [
  ["palette", "Paleta", "⌘P"],
  ["newProject", "Nowy projekt", "⌘N"],
  ["second", "Druga sesja", "⌘D"],
  ["terminal", "Terminal", "⌘T"],
  ["files", "Pliki", "⌘F"],
  ["run", "Uruchom", "⌘U"],
  ["chat", "Rozmowa", "⌘R"],
  ["sidebar", "Zwiń panel boczny", "⌘S"],
  ["bots", "Boty", "⌘⌥B"],
  ["mockups", "Makiety", "⌘⌥M"],
  ["account", "Zmień konto Claude", "⌘⇧A"],
  ["preview", "Podgląd", "⌘W"],
  ["coffee", "Kawa", "⌘K"],
  ["lock", "Blokada", "⌘B"],
  ["dropdown", "Dropdown", "⌘`"],
  // Until the person changes it, Control+Space opens the bar too (freefall.rs).
  ["freefall", "Pasek Desk", "⌥⇧Spacja"],
  ["options", "Ustawienia", "⌘O"],
  ["full", "Pełny ekran", "⌘E"],
  ["fold", "Zwiń", "⌘J"],
  ["close", "Uśpij sesję", "⌘Q"],
  ["kill", "Zabij sesję", "⌘⇧Q"],
  ["arrange", "Ułóż", "⌘L"],
  ["prevProject", "Poprzedni projekt", "⌘←"],
  ["nextProject", "Następny projekt", "⌘→"],
  ["restore", "Przywróć zamknięty", "⌘⇧T"],
  ["peekWaiting", "Agent czekający najdłużej", "⌘⇧U"],
  ["sendSelection", "Wyślij zaznaczenie do agenta", "⌥⌘L"],
  // In a message field and in a terminal only (polishesPrompt).
  ["polish", "Popraw prompt", "⌘G"],
  ["quit", "Zamknij Desk z dropdownu", ""],
] as const;

export type KeyBindingId = (typeof OPTION_KEYS)[number][0];
export type KeyMap = Record<string, string> | null | undefined;

export interface ParsedCombo {
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export type KeyEventLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & {
  code?: string;
} & Partial<Pick<KeyboardEvent, "target" | "getModifierState">>;

const DEFAULT_BY_ID = new Map<string, string>(OPTION_KEYS.map(([id, , combo]) => [id, combo]));

// Distinct defaults on Windows/Linux where ⌘ collapses to Ctrl+Shift:
// - dropdown matches dropdown.rs (Ctrl+`)
// - kill uses Ctrl+Shift+Backspace (distinct from close = Ctrl+Shift+Q)
// - restore uses Ctrl+Shift+Alt+T (distinct from terminal = Ctrl+Shift+T and OS Ctrl+Alt+T)
// - freefall: Alt+Shift+Spacja (matches freefall/shortcut.rs without taking Ctrl+Space from IDEs)
// - polish: the key Claude Code itself has for this
const WIN_LINUX_DEFAULTS: Partial<Record<KeyBindingId, string>> = {
  dropdown: "Ctrl+`",
  freefall: "Alt+Shift+Spacja",
  kill: "Ctrl+Shift+⌫",
  restore: "Ctrl+Shift+Alt+T",
  peekWaiting: "Ctrl+Shift+Alt+U",
  sendSelection: "Ctrl+Shift+Alt+L",
  polish: "Ctrl+G",
};

const SPECIAL_KEY_NAMES: Record<string, string> = {
  spacja: " ",
  space: " ",
  "↑": "arrowup",
  "↓": "arrowdown",
  "←": "arrowleft",
  "→": "arrowright",
  "↵": "enter",
  "⌫": "backspace",
  backspace: "backspace",
  "⎋": "escape",
  escape: "escape",
  esc: "escape",
};

export function defaultCombo(id: KeyBindingId, mac: boolean = isMac()): string {
  if (!mac) {
    const winDefault = WIN_LINUX_DEFAULTS[id];
    if (winDefault !== undefined) return winDefault;
  }
  return DEFAULT_BY_ID.get(id) ?? "";
}

/** Returns the active binding string: user override (including "" to unbind) or platform default. */
export function resolveCombo(id: KeyBindingId, keys?: KeyMap, mac: boolean = isMac()): string {
  if (keys && Object.prototype.hasOwnProperty.call(keys, id)) {
    return keys[id];
  }
  return defaultCombo(id, mac);
}

/** Display string for tooltips / palette labels, formatted for the current platform. */
export function displayCombo(id: KeyBindingId, keys?: KeyMap, mac: boolean = isMac()): string {
  const combo = resolveCombo(id, keys, mac);
  return combo ? fmtKey(combo, mac) : "";
}

/** Parses a shortcut string produced by OPTION_KEYS or optionCombo() into exact modifier + key state. */
export function parseCombo(combo: string, mac: boolean = isMac()): ParsedCombo | null {
  let rest = combo.trim();
  if (!rest) return null;

  let meta = false;
  let ctrl = false;
  let alt = false;
  let shift = false;

  while (rest.length > 0) {
    if (rest.startsWith("⌘")) {
      if (mac) meta = true;
      else {
        ctrl = true;
        shift = true;
      }
      rest = rest.slice(1);
    } else if (rest.startsWith("Ctrl+")) {
      ctrl = true;
      rest = rest.slice(5);
    } else if (rest.startsWith("Control+")) {
      ctrl = true;
      rest = rest.slice(8);
    } else if (rest.startsWith("⌥")) {
      alt = true;
      rest = rest.slice(1);
    } else if (rest.startsWith("Alt+")) {
      alt = true;
      rest = rest.slice(4);
    } else if (rest.startsWith("⇧")) {
      shift = true;
      rest = rest.slice(1);
    } else if (rest.startsWith("Shift+")) {
      shift = true;
      rest = rest.slice(6);
    } else {
      break;
    }
  }

  if (!rest) return null;
  const lower = rest.toLowerCase();
  const key = SPECIAL_KEY_NAMES[lower] ?? lower;
  return { meta, ctrl, alt, shift, key };
}

/** Canonical comparison key for a parsed shortcut on a given platform. */
export function comboSignature(combo: string, mac: boolean = isMac()): string | null {
  const parsed = parseCombo(combo, mac);
  if (!parsed) return null;
  return `${parsed.meta ? "M" : ""}${parsed.ctrl ? "C" : ""}${parsed.alt ? "A" : ""}${parsed.shift ? "S" : ""}:${parsed.key}`;
}

/** Normalizes a DOM KeyboardEvent's key to match parseCombo(), including Alt-composed keys via code. */
export function eventKey(e: Pick<KeyEventLike, "key" | "code" | "altKey">): string {
  let key = e.key ?? "";
  if ((e.altKey || key === "Dead") && e.code && /^Key[A-Z]$/.test(e.code)) {
    key = e.code.slice(3);
  } else if (e.code === "Backquote") {
    key = "`";
  } else if (e.code && /^Digit\d$/.test(e.code)) {
    key = e.code.slice(5);
  }
  return key.toLowerCase();
}

/** True when `e` matches the active shortcut for `id` (respecting layout.keys overrides and platform defaults). */
export function focusShortcutIndex(e: KeyEventLike, mac: boolean = isMac()): number | null {
  const match = /^[1-9]$/.exec(eventKey(e));
  if (!match || e.altKey) return null;
  const exact = mac ? e.metaKey && !e.ctrlKey && !e.shiftKey : !e.metaKey && e.ctrlKey && e.shiftKey;
  return exact ? Number(match[0]) - 1 : null;
}

/**
 * True when `e` asks to improve the prompt that is being written. Until the person picks a key of their own,
 * Ctrl+G does it on a Mac too, as in Claude Code. A key that another action has stays with that action.
 */
export function polishesPrompt(e: KeyEventLike, keys?: KeyMap, mac: boolean = isMac()): boolean {
  if (OPTION_KEYS.some(([id]) => id !== "polish" && matchesKeyEvent(e, id, keys, mac))) return false;
  if (matchesKeyEvent(e, "polish", keys, mac)) return true;
  return resolveCombo("polish", keys, mac) === defaultCombo("polish", mac)
    && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && eventKey(e) === "g";
}

/** Keys Desk translates in the classic terminal. Claude Code improves the prompt on Ctrl+G, so that is what it gets. */
export function terminalShortcutSequence(e: KeyEventLike, keys?: KeyMap, mac: boolean = isMac()): string | null {
  if (polishesPrompt(e, keys, mac)) return "\x07";
  if (e.key === "Enter" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) return "\x1b\r";
  return null;
}

/**
 * macOS Edit menu shortcuts handled inside a focused terminal so ⌘A selects terminal text
 * (instead of Desk's outer DOM) and ⌘Z / ⇧⌘Z do not undo a previously focused DOM input.
 * Plain Ctrl+A passes through untouched to the terminal (\x01, beginning of line).
 */
export function terminalMacEditAction(e: KeyEventLike, mac: boolean = isMac()): "selectAll" | "ignore" | null {
  if (!mac || !e.metaKey || e.ctrlKey || e.altKey) return null;
  const k = eventKey(e);
  if (!e.shiftKey && k === "a") return "selectAll";
  if (k === "z") return "ignore";
  return null;
}

export function matchesKeyEvent(
  e: KeyEventLike,
  id: KeyBindingId,
  keys?: KeyMap,
  mac: boolean = isMac(),
): boolean {
  const parsed = parseCombo(resolveCombo(id, keys, mac), mac);
  if (!parsed) return false;
  const altGr = !mac && isAltGrChord(e);
  return (
    Boolean(e.metaKey) === parsed.meta &&
    (altGr || Boolean(e.ctrlKey)) === parsed.ctrl &&
    (altGr || Boolean(e.altKey)) === parsed.alt &&
    Boolean(e.shiftKey) === parsed.shift &&
    eventKey(altGr ? { key: e.key, code: e.code, altKey: true } : e) === parsed.key
  );
}
