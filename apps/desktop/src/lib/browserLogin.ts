import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Signing in to a site in a Chrome or Brave window (src-tauri/src/agent_browser/login.rs). One at a time in the whole app. */
export interface BrowserLogin {
  tab: string;
  step: "open" | "saving" | "failed";
  error?: string;
}

let login: BrowserLogin | null = null;
const listeners = new Set<() => void>();
const set = (next: BrowserLogin | null) => {
  login = next;
  listeners.forEach((fn) => fn());
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const get = () => login;
export const useBrowserLogin = () => useSyncExternalStore(subscribe, get, get);

/** Opens the page of this tab in the window. The tab loads again when the person is done there. */
export async function startLogin(tab: string): Promise<void> {
  if (login && login.step !== "failed") return;
  set({ tab, step: "open" });
  try {
    await invoke<boolean>("browser_login", { tabId: tab });
    set(null);
  } catch (e) {
    set({ tab, step: "failed", error: String(e) });
  }
}

/** The person is done in the window (`ok`) or gives up. */
export function endLogin(ok: boolean): void {
  if (login?.step !== "open") return set(null);
  if (ok) set({ ...login, step: "saving" });
  void invoke("browser_login_end", { ok });
}

/** A site can be signed in to only at a web address. */
export const canLogin = (url: string | undefined) => !!url && /^https?:/i.test(url);

/** Google turned the built-in browser away: "this browser or app may not be secure". */
export function loginRefused(url: string | undefined): boolean {
  try {
    const { hostname, pathname } = new URL(url ?? "");
    return hostname === "accounts.google.com" && pathname.includes("rejected");
  } catch {
    return false;
  }
}
