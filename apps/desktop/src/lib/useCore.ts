import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

/** What the core keeps for a page: read when the page is ready, and again after every `changed`. */
export function useCore<T>(changed: string, read: () => Promise<T>, first: T): T {
  const [state, setState] = useState(first);
  useEffect(() => {
    // One reading after another: the page must end with the newest.
    let reading = Promise.resolve();
    const next = () => {
      reading = reading.then(async () => setState(await read())).catch(() => {});
    };
    const off = listen(changed, next);
    void off.then(next, () => {});
    return () => void off.then((stop) => stop()).catch(() => {});
  }, []);
  return state;
}
