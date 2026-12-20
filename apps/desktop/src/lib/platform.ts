export function isMac(platform: string = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  return /mac|iphone|ipad/i.test(platform);
}

/**
 * The mockup writes shortcuts with ⌘. On Windows and Linux the same chord is Ctrl+Shift (plain Ctrl
 * belongs to the terminal), so "⌘P" becomes "Ctrl+Shift+P".
 */
export function fmtKey(chord: string, mac: boolean = isMac()): string {
  if (mac) return chord;
  return chord
    .split(" · ")
    .map((part) => part.replace(/⌘⇧/g, "Ctrl+Shift+").replace(/⌘/g, "Ctrl+Shift+").replace(/⌥/g, "Alt+"))
    .join(" · ");
}

/** Replaces every ⌘ in a free-form hint, e.g. the palette footer. */
export function fmtHint(text: string, mac: boolean = isMac()): string {
  return mac ? text : text.replace(/⌘⇧/g, "Ctrl+Shift+").replace(/⌘/g, "Ctrl+Shift+").replace(/⌥/g, "Alt+");
}

/** True when the keyboard event is the Desk modifier: ⌘ on macOS, Ctrl+Shift elsewhere. */
export function hasDeskModifier(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey">, mac: boolean = isMac()): boolean {
  return mac ? e.metaKey : e.ctrlKey && e.shiftKey;
}

/** Linux has no system face check: Desk unlocks there with the account password only. */
export function isLinux(platform: string = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  return /linux/i.test(platform);
}
