import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/api";
import { isMac } from "@/lib/platform";

/** macOS hides the system title bar (titleBarStyle Overlay), so the top strip of every screen stands in for it. */
export const TITLEBAR_HEIGHT = 48;

type WindowCommand = "start_dragging" | "internal_toggle_maximize";

const CONTROLS =
  "a, button, input, select, textarea, label, summary, video, canvas, iframe, .xterm, [contenteditable]:not([contenteditable='false']), " +
  "[draggable='true'], [tabindex]:not([tabindex='-1']), [role='button'], [role='link'], [role='tab'], [role='option'], [role='switch'], " +
  "[role='checkbox'], [role='radio'], [role='menuitem'], [role='separator'], [role='slider']";
/** Layers above the screen keep their own clicks: a scrim closes on click, a card has text to select. */
const LAYERS =
  "[role='dialog'], [role='menu'], [role='listbox'], [aria-modal='true'], .scrim, .cmdk-scrim, .modal-backdrop, .br-modal-backdrop, " +
  ".lock, .lock-screen, .menu, .toast-stack, [data-top-right-stack]";

const hasOwnText = (el: Element) => Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());

/** Empty space or a header label in the top strip. Everything that reacts to a click stays itself. */
export function isTitlebarTarget(target: EventTarget | null, y: number): boolean {
  if (!(target instanceof Element) || y > TITLEBAR_HEIGHT) return false;
  // Tauri's own script handles its marked regions.
  if (target.closest(`${CONTROLS}, ${LAYERS}, [data-tauri-drag-region]`)) return false;
  // Clickable rows without a role, resize handles.
  const cursor = getComputedStyle(target).cursor;
  if (cursor && cursor !== "auto" && cursor !== "default") return false;
  return Boolean(target.closest("header")) || !hasOwnText(target);
}

/** Press and move drags the window, a double click zooms it and zooms it back (like the system title bar). */
export function bindTitlebar(run: (command: WindowCommand) => void): () => void {
  let second: { x: number; y: number } | null = null;
  const onDown = (e: MouseEvent) => {
    second = null;
    if (e.button !== 0 || e.defaultPrevented || !isTitlebarTarget(e.target, e.clientY)) return;
    if (e.detail === 1) {
      run("start_dragging");
    } else if (e.detail === 2) {
      e.preventDefault(); // no word selection
      second = { x: e.clientX, y: e.clientY };
    }
  };
  const onUp = (e: MouseEvent) => {
    // On release, as macOS does: moving away cancels the zoom.
    if (second && e.button === 0 && e.detail === 2 && e.clientX === second.x && e.clientY === second.y) run("internal_toggle_maximize");
    second = null;
  };
  document.addEventListener("mousedown", onDown);
  document.addEventListener("mouseup", onUp);
  return () => {
    document.removeEventListener("mousedown", onDown);
    document.removeEventListener("mouseup", onUp);
  };
}

export function useTitlebar() {
  useEffect(() => {
    // Windows and Linux keep the system title bar.
    if (!isTauriRuntime() || !isMac()) return;
    return bindTitlebar((command) => void invoke(`plugin:window|${command}`).catch((e) => console.error("titlebar", command, e)));
  }, []);
}
