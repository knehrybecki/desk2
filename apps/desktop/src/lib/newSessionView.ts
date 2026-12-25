import type { TileView } from "./tileChat";

const KEY = "desk-new-session-view";

/** What "+" of a project opens without asking; null: it asks. */
export function readNewSessionView(): TileView | null {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "chat" || saved === "term" ? saved : null;
  } catch {
    return null;
  }
}

export function storeNewSessionView(view: TileView | null): void {
  try {
    if (view) localStorage.setItem(KEY, view);
    else localStorage.removeItem(KEY);
  } catch { /* "+" just asks again */ }
}
