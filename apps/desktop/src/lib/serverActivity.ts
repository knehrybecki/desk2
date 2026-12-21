import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./runtime";
export interface ServerActivity {
  id: string;
  kind: "saved" | "removed" | "scanned" | "prepared" | "mapped";
  host: string;
  tsMs: number;
  count: number;
}
export const serverActivity = {
  list: (): Promise<ServerActivity[]> => isTauriRuntime() ? invoke("servers_activity") : Promise.resolve([]),
  listen: (fn: (event: ServerActivity) => void): Promise<() => void> => isTauriRuntime() ? listen<ServerActivity>("servers://activity", ({payload}) => fn(payload)) : Promise.resolve(() => {}),
};
/** Event ids are stable: a query response and its live event never duplicate a row. */
export function mergeServerActivity(current: ServerActivity[], incoming: ServerActivity[]) {
  return [...new Map([...current, ...incoming].map(e => [e.id, e])).values()]
    .sort((a, b) => b.tsMs - a.tsMs || b.id.localeCompare(a.id)).slice(0, 500);
}
