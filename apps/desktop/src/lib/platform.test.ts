import { describe, expect, it } from "vitest";
import { fmtHint, fmtKey, hasDeskModifier, isMac } from "./platform";

describe("platform shortcuts", () => {
  it("keeps ⌘ on macOS", () => {
    expect(fmtKey("⌘P", true)).toBe("⌘P");
    expect(hasDeskModifier({ metaKey: true, ctrlKey: false, shiftKey: false }, true)).toBe(true);
  });

  it("uses Ctrl+Shift on Windows and Linux", () => {
    expect(fmtKey("⌘P", false)).toBe("Ctrl+Shift+P");
    expect(fmtKey("⌘⇧Q", false)).toBe("Ctrl+Shift+Q");
    expect(fmtHint("↵ otwiera · ⌘↵ autostart", false)).toBe("↵ otwiera · Ctrl+Shift+↵ autostart");
    expect(hasDeskModifier({ metaKey: false, ctrlKey: true, shiftKey: true }, false)).toBe(true);
    expect(hasDeskModifier({ metaKey: false, ctrlKey: true, shiftKey: false }, false)).toBe(false);
  });

  it("detects the platform", () => {
    expect(isMac("MacIntel")).toBe(true);
    expect(isMac("Win32")).toBe(false);
    expect(isMac("Linux x86_64")).toBe(false);
  });
});
