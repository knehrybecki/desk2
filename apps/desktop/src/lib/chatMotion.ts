import { useSyncExternalStore } from "react";
import { useVisibleChats, visibleChats } from "@/lib/visibleChats";

import { onReducedMotion, prefersReducedMotion } from "@desk2/ui";
export { prefersReducedMotion, MOTION_MS, MOTION_EASE, hasCssTransition } from "@desk2/ui";

export function useReducedMotion(): boolean {
  return useSyncExternalStore(onReducedMotion, prefersReducedMotion, () => false);
}

// Single shared visibilitychange subscription across all chat turns.
const visListeners = new Set<() => void>();
const onVisChange = () => {
  for (const fn of visListeners) fn();
};
function subscribePageVisible(fn: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  if (visListeners.size === 0) document.addEventListener("visibilitychange", onVisChange);
  visListeners.add(fn);
  return () => {
    visListeners.delete(fn);
    if (visListeners.size === 0) document.removeEventListener("visibilitychange", onVisChange);
  };
}
const getPageVisible = () => (typeof document === "undefined" ? true : !document.hidden);

export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribePageVisible, getPageVisible, () => true);
}

/**
 * Motion is active only when the OS and the settings of Desk allow it, the window is visible, and this chat tile is on screen.
 * When no panes have registered visibility (e.g. standalone views/tests), visibility defaults to true.
 */
export function useChatMotionActive(chatId: string): boolean {
  const reduced = useReducedMotion();
  const pageVisible = usePageVisible();
  const visibleChats = useVisibleChats();
  if (reduced || !pageVisible) return false;
  return visibleChats.size === 0 || visibleChats.has(chatId);
}

/** Imperative check matching `useChatMotionActive(chatId)` for non-hook callers (e.g. `chat.logic.ts`). */
export function isChatMotionActive(chatId: string): boolean {
  if (prefersReducedMotion()) return false;
  if (typeof document !== "undefined" && document.hidden) return false;
  const visible = visibleChats();
  return visible.size === 0 || visible.has(chatId);
}
