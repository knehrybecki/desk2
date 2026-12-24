import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/api";

/** A profile of Chrome, Brave… on this computer (src-tauri/src/agent_browser/bring.rs). */
export interface BrowserProfile { sourceId: string; name: string; email: string | null; browserName: string }
export interface BrowserProfiles {
  /** Off a Mac the built-in browser cannot take the sign-ins of a profile yet. */
  supported: boolean;
  profiles: BrowserProfile[];
  /** The profile whose sign-ins this browser session has, and when they were taken. */
  used: { sourceId: string; name: string; at: number } | null;
}
interface Entry {
  data: BrowserProfiles | null;
  /** What runs now: the id of a profile, or "out". */
  busy: string | null;
  error: string | null;
}

const NOTHING: Entry = { data: null, busy: null, error: null };
/** One for a browser session: the bar, the start page and the panel show the same. */
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const get = (session: string) => entries.get(session) ?? NOTHING;
const set = (session: string, patch: Partial<Entry>) => {
  entries.set(session, { ...get(session), ...patch });
  listeners.forEach((fn) => fn());
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

const loading = new Set<string>();
async function load(session: string): Promise<void> {
  if (!isTauriRuntime()) return set(session, { data: { supported: false, profiles: [], used: null } });
  if (loading.has(session)) return;
  loading.add(session);
  try {
    const data = await invoke<BrowserProfiles>("browser_profiles", { sessionId: session });
    if (!get(session).busy) set(session, { data });
  } catch (e) {
    set(session, { error: String(e) });
  } finally {
    loading.delete(session);
  }
}

/** True when it was done; false after an error, or when the person said no. */
async function run(session: string, busy: string, command: string, args: Record<string, unknown>): Promise<boolean> {
  if (get(session).busy) return false;
  const before = get(session).data?.used?.at;
  set(session, { busy, error: null });
  try {
    const data = await invoke<BrowserProfiles>(command, { sessionId: session, ...args });
    set(session, { data, busy: null });
    return data.used?.at !== before;
  } catch (e) {
    set(session, { busy: null, error: String(e) });
    return false;
  }
}

export const takeProfile = (session: string, sourceId: string) => run(session, sourceId, "browser_profile_use", { sourceId });
export const signOut = (session: string) => run(session, "out", "browser_sign_out", {});

export function useBrowserProfiles(session: string): Entry {
  useEffect(() => void load(session), [session]);
  return useSyncExternalStore(subscribe, () => get(session), () => get(session));
}
