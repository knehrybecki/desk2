export function isMac(platform: string = typeof navigator === "undefined" ? "" : navigator.platform): boolean {
  return /mac|iphone|ipad/i.test(platform);
}

/**
 * The mockup writes shortcuts with ⌘. On Windows and Linux the same chord is Ctrl+Shift (plain Ctrl
 * belongs to the terminal), so "⌘P" becomes "Ctrl+Shift+P".
 */
export function fmtKey(chord: string, mac: boolean = isMac()): string {
  return fmtHint(chord, mac);
}

/** Replaces every ⌘ in a free-form hint, e.g. the palette footer. */
export function fmtHint(text: string, mac: boolean = isMac()): string {
  if (mac) return text;
  return text
    .replace(/⌘`/g, "Ctrl+`")
    .replace(/⌘⇧T/g, "Ctrl+Shift+Alt+T")
    .replace(/⌘⇧Q/g, "Ctrl+Shift+Backspace")
    // Undo and redo belong to the text field, not to Desk, so they are the ones of the system.
    .replace(/⇧⌘Z|⌘⇧Z/g, "Ctrl+Shift+Z")
    .replace(/⌘Z/g, "Ctrl+Z")
    .replace(/⌘⇧?/g, "Ctrl+Shift+")
    .replace(/⌥/g, "Alt+");
}
