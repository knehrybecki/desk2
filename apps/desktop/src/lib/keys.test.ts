import { describe, expect, it } from "vitest";
import {
  comboSignature,
  defaultCombo,
  displayCombo,
  focusShortcutIndex,
  matchesKeyEvent,
  OPTION_KEYS,
  parseCombo,
  resolveCombo,
  polishesPrompt,
  terminalMacEditAction,
  terminalShortcutSequence,
} from "./keys";

const ev = (over: Partial<{ key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }>) => ({
  key: "",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

describe("shortcut resolution from layout.keys", () => {
  it("uses OPTION_KEYS defaults when no override is saved", () => {
    expect(OPTION_KEYS.length).toBeGreaterThan(0);
    expect(defaultCombo("palette")).toBe("⌘P");
    expect(resolveCombo("palette", {})).toBe("⌘P");
    expect(resolveCombo("quit", {})).toBe("");
    expect(matchesKeyEvent(ev({ metaKey: true, key: "p" }), "palette", {}, true)).toBe(true);
    expect(matchesKeyEvent(ev({ ctrlKey: true, shiftKey: true, key: "P" }), "palette", {}, false)).toBe(true);
    expect(matchesKeyEvent(ev({ ctrlKey: true, key: "p" }), "palette", {}, false)).toBe(false);
  });

  it("activates rebound shortcuts immediately and stops matching old defaults", () => {
    const keys = { palette: "⌘⌥G", run: "⌘⇧R", coffee: "Ctrl+⌥K" };
    expect(resolveCombo("palette", keys)).toBe("⌘⌥G");
    expect(matchesKeyEvent(ev({ metaKey: true, key: "p" }), "palette", keys, true)).toBe(false);
    expect(matchesKeyEvent(ev({ metaKey: true, altKey: true, key: "©", code: "KeyG" }), "palette", keys, true)).toBe(true);

    expect(matchesKeyEvent(ev({ metaKey: true, key: "u" }), "run", keys, true)).toBe(false);
    expect(matchesKeyEvent(ev({ metaKey: true, shiftKey: true, key: "R" }), "run", keys, true)).toBe(true);

    expect(matchesKeyEvent(ev({ ctrlKey: true, shiftKey: true, key: "K" }), "coffee", keys, false)).toBe(false);
    expect(matchesKeyEvent(ev({ ctrlKey: true, altKey: true, key: "k" }), "coffee", keys, false)).toBe(true);
  });

  it("treats explicit empty string override as unbound instead of falling back to default", () => {
    const keys = { lock: "" };
    expect(resolveCombo("lock", keys)).toBe("");
    expect(matchesKeyEvent(ev({ metaKey: true, key: "b" }), "lock", keys, true)).toBe(false);
    expect(displayCombo("lock", keys, true)).toBe("");
  });

  it("distinguishes shifted and unshifted chords strictly", () => {
    expect(matchesKeyEvent(ev({ metaKey: true, key: "q" }), "close", {}, true)).toBe(true);
    expect(matchesKeyEvent(ev({ metaKey: true, shiftKey: true, key: "Q" }), "close", {}, true)).toBe(false);
    expect(matchesKeyEvent(ev({ metaKey: true, shiftKey: true, key: "Q" }), "kill", {}, true)).toBe(true);
    expect(matchesKeyEvent(ev({ metaKey: true, key: "q" }), "kill", {}, true)).toBe(false);

    expect(matchesKeyEvent(ev({ metaKey: true, key: "t" }), "terminal", {}, true)).toBe(true);
    expect(matchesKeyEvent(ev({ metaKey: true, shiftKey: true, key: "T" }), "restore", {}, true)).toBe(true);
  });

  it("routes classic terminal edit keys but leaves plain Ctrl+G to xterm", () => {
    expect(terminalShortcutSequence(ev({ key: "g", code: "KeyG", metaKey: true }), {}, true)).toBe("\x07");
    expect(terminalShortcutSequence(ev({ key: "g", code: "KeyG", metaKey: true, shiftKey: true }), {}, true)).toBeNull();
    expect(terminalShortcutSequence(ev({ key: "Enter", shiftKey: true }), {}, true)).toBe("\x1b\r");
  });

  it("improves the prompt with the key the person chose, and no longer with the old one", () => {
    const cmdG = ev({ key: "g", code: "KeyG", metaKey: true });
    const ctrlG = ev({ key: "g", code: "KeyG", ctrlKey: true });
    const cmdI = ev({ key: "I", code: "KeyI", metaKey: true, shiftKey: true });
    for (const e of [cmdG, ctrlG]) expect(polishesPrompt(e, {}, true)).toBe(true);
    expect(polishesPrompt(ctrlG, {}, false)).toBe(true);
    const own = { polish: "⌘⇧I" };
    expect(polishesPrompt(cmdI, own, true)).toBe(true);
    expect(terminalShortcutSequence(cmdI, own, true)).toBe("\x07");
    for (const e of [cmdG, ctrlG]) {
      expect(polishesPrompt(e, own, true)).toBe(false);
      expect(terminalShortcutSequence(e, own, true)).toBeNull();
      expect(polishesPrompt(e, { polish: "" }, true)).toBe(false);
    }
  });

  it("leaves a key that another action already had to that action", () => {
    expect(polishesPrompt(ev({ key: "g", code: "KeyG", metaKey: true }), { palette: "⌘G" }, true)).toBe(false);
    expect(polishesPrompt(ev({ key: "g", code: "KeyG", ctrlKey: true }), { palette: "Ctrl+G" }, true)).toBe(false);
  });

  it("uses only the exact fixed modifiers for the numbered session shortcuts", () => {
    expect(focusShortcutIndex(ev({ key: "2", code: "Digit2", metaKey: true }), true)).toBe(1);
    expect(focusShortcutIndex(ev({ key: "@", code: "Digit2", ctrlKey: true, shiftKey: true }), false)).toBe(1);
    expect(focusShortcutIndex(ev({ key: "@", code: "Digit2", metaKey: true, shiftKey: true }), true)).toBeNull();
  });

  it("parses special keys and formats display combos per platform", () => {
    expect(parseCombo("⌘⌥Spacja", true)).toEqual({ meta: true, ctrl: false, alt: true, shift: false, key: " " });
    expect(parseCombo("Ctrl+Shift+↵", false)).toEqual({ meta: false, ctrl: true, alt: false, shift: true, key: "enter" });
    expect(parseCombo("⌘`", true)).toEqual({ meta: true, ctrl: false, alt: false, shift: false, key: "`" });
    expect(parseCombo("⌘↓", true)).toEqual({ meta: true, ctrl: false, alt: false, shift: false, key: "arrowdown" });
    expect(parseCombo("", true)).toBeNull();

    expect(displayCombo("run", {}, true)).toBe("⌘U");
    expect(displayCombo("run", {}, false)).toBe("Ctrl+Shift+U");
    expect(displayCombo("run", { run: "⌘⇧Y" }, false)).toBe("Ctrl+Shift+Y");
  });

  it("has strictly unique default shortcuts on both macOS and Windows/Linux", () => {
    for (const mac of [true, false]) {
      const seen = new Map<string, string>();
      for (const [id] of OPTION_KEYS) {
        const combo = defaultCombo(id, mac);
        if (!combo) continue;
        const sig = comboSignature(combo, mac);
        expect(sig, `${mac ? "mac" : "win/linux"}:${id}:${combo}`).not.toBeNull();
        expect(
          seen.get(sig!),
          `collision on ${mac ? "mac" : "win/linux"} between ${seen.get(sig!)} and ${id} (${combo})`,
        ).toBeUndefined();
        seen.set(sig!, id);
      }
    }
  });

  it("distinguishes terminal/restore, close/kill and dropdown defaults on Windows/Linux", () => {
    expect(matchesKeyEvent(ev({ ctrlKey: true, shiftKey: true, key: "T" }), "terminal", {}, false)).toBe(true);
    expect(matchesKeyEvent(ev({ ctrlKey: true, shiftKey: true, key: "T" }), "restore", {}, false)).toBe(false);
    expect(matchesKeyEvent(ev({ ctrlKey: true, shiftKey: true, altKey: true, key: "t" }), "restore", {}, false)).toBe(true);

    expect(matchesKeyEvent(ev({ ctrlKey: true, shiftKey: true, key: "Q" }), "close", {}, false)).toBe(true);
    expect(matchesKeyEvent(ev({ ctrlKey: true, shiftKey: true, key: "Q" }), "kill", {}, false)).toBe(false);
    expect(matchesKeyEvent(ev({ ctrlKey: true, shiftKey: true, key: "Backspace" }), "kill", {}, false)).toBe(true);

    expect(defaultCombo("dropdown", false)).toBe("Ctrl+`");
    expect(matchesKeyEvent(ev({ ctrlKey: true, key: "`", code: "Backquote" }), "dropdown", {}, false)).toBe(true);
    expect(matchesKeyEvent(ev({ metaKey: true, key: "f" }), "files", {}, true)).toBe(true);
    expect(matchesKeyEvent(ev({ metaKey: true, key: "r" }), "chat", {}, true)).toBe(true);
    expect(matchesKeyEvent(ev({ metaKey: true, key: "s" }), "sidebar", {}, true)).toBe(true);
  });
});


it("the bar over the system has a default shortcut on macOS, Windows, and Linux", () => {
  expect(displayCombo("freefall", {}, true)).toBe("⌥⇧Spacja");
  expect(displayCombo("freefall", {}, false)).toBe("Alt+Shift+Spacja");
});

it("includes the Claude account switch shortcut", () => {
  expect(resolveCombo("account", {}, true)).toBe("⌘⇧A");
});

it("keeps ⌘A and ⌘Z/⇧⌘Z inside a focused macOS terminal without intercepting Ctrl+A or ⌘C/V/X", () => {
  const ev = (over: Partial<KeyboardEvent> = {}) => ({
    key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over,
  });
  expect(terminalMacEditAction(ev({ metaKey: true, key: "a", code: "KeyA" }), true)).toBe("selectAll");
  expect(terminalMacEditAction(ev({ metaKey: true, key: "z", code: "KeyZ" }), true)).toBe("ignore");
  expect(terminalMacEditAction(ev({ metaKey: true, shiftKey: true, key: "Z", code: "KeyZ" }), true)).toBe("ignore");
  // Ctrl+A goes to the terminal shell; Cmd+C/V/X keep native Edit menu behavior; non-Mac unaffected.
  expect(terminalMacEditAction(ev({ ctrlKey: true, key: "a", code: "KeyA" }), true)).toBeNull();
  expect(terminalMacEditAction(ev({ metaKey: true, key: "c", code: "KeyC" }), true)).toBeNull();
  expect(terminalMacEditAction(ev({ metaKey: true, key: "v", code: "KeyV" }), true)).toBeNull();
  expect(terminalMacEditAction(ev({ metaKey: true, key: "x", code: "KeyX" }), true)).toBeNull();
  expect(terminalMacEditAction(ev({ metaKey: true, shiftKey: true, key: "A", code: "KeyA" }), true)).toBeNull();
  expect(terminalMacEditAction(ev({ metaKey: true, key: "a", code: "KeyA" }), false)).toBeNull();
});
