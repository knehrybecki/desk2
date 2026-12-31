import { useSyncExternalStore, type ReactNode } from "react";

const listeners = new Set<() => void>();
let timer: number | undefined;
let beat = 0;

/** One clock for all the counters on the screen; it stands while none is shown. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= window.setInterval(() => {
    if (document.hidden) return;
    beat += 1;
    listeners.forEach((l) => l());
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.clearInterval(timer);
    timer = undefined;
  };
}

/** Text that counts seconds: every second it alone is drawn again, not the screen around it. */
export function EverySecond({ children }: { children: () => ReactNode }) {
  useSyncExternalStore(subscribe, () => beat, () => beat);
  return children();
}
