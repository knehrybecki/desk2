import { useSyncExternalStore } from "react";

// The overlay of the dictation stands in one place: in the bar over the system, or in Desk's window when the bar is
// busy with something else or cannot come.
let inBar = false;
const listeners = new Set<() => void>();

export function setHoldInBar(on: boolean): void {
  if (on === inBar) return;
  inBar = on;
  listeners.forEach((tell) => tell());
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

export const useHoldInBar = (): boolean => useSyncExternalStore(subscribe, () => inBar, () => inBar);
