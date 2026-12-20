import { describe, expect, it } from "vitest";
import { shouldHandleDeskShortcut } from "./deskContext";
import { shouldHandlePaletteKey } from "@/components/Palette";
import { isMac } from "@/lib/platform";

describe("lock shortcut guards (D13)", () => {
  it("suspends global Desk shortcuts and Palette actions while locked", () => {
    // The platform's Desk modifier: ⌘ on macOS, Ctrl+Shift on Windows and Linux.
    const mod = isMac() ? { metaKey: true, ctrlKey: false, shiftKey: false } : { metaKey: false, ctrlKey: true, shiftKey: true };
    expect(shouldHandleDeskShortcut(true, mod)).toBe(false);
    expect(shouldHandlePaletteKey(true)).toBe(false);
    expect(shouldHandleDeskShortcut(false, mod)).toBe(true);
    expect(shouldHandlePaletteKey(false)).toBe(true);
  });
});
