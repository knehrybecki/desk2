import { useSyncExternalStore } from "react";
import { detectLang, translate, type Lang, type MessageKey } from "@/i18n";
import type { Screen } from "@/lib/nav";
import { RAIL_PINS, readPins } from "@/lib/rail";
import { applyTerminalTheme, DEFAULT_THEME, themeById } from "@/lib/themes";
import { applyWindowTheme, DEFAULT_WINDOW_THEME, windowThemeById } from "@/lib/windowThemes";

export interface Prefs {
  lang: Lang;
  windowTheme: string;
  term: string;
  /** Face looking at the locked screen opens the system unlock prompt (Touch ID / Windows Hello). Off by default. */
  faceUnlock: boolean;
  /** Explicit opt-in; route changes never own the camera. */
  gesturesEnabled: boolean;
  /** Typos are corrected while writing (`lib/autocorrect.ts`). On by default. */
  autocorrect: boolean;
  /** Screens the owner keeps on the left rail besides the fixed ones (`lib/rail.ts`). */
  railPins: Screen[];
}

const KEY = "desk2.prefs";
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** What is saved now: another window may have changed it since this one opened. */
export function readPrefs(): Prefs {
  const fresh: Prefs = {
    lang: detectLang(typeof navigator === "undefined" ? "" : navigator.language),
    windowTheme: DEFAULT_WINDOW_THEME,
    term: DEFAULT_THEME,
    faceUnlock: false,
    gesturesEnabled: false,
    autocorrect: true,
    railPins: RAIL_PINS,
  };
  try {
    const raw = JSON.parse(storage()?.getItem(KEY) ?? "null") as Partial<Prefs> | null;
    if (!raw) return fresh;
    return {
      lang: raw.lang === "pl" || raw.lang === "en" ? raw.lang : fresh.lang,
      windowTheme: windowThemeById(raw.windowTheme).id,
      term: themeById(raw.term).id,
      faceUnlock: raw.faceUnlock === true,
      gesturesEnabled: raw.gesturesEnabled === true,
      autocorrect: raw.autocorrect !== false,
      railPins: readPins(raw.railPins),
    };
  } catch {
    return fresh;
  }
}

let current: Prefs = readPrefs();

export function getPrefs(): Prefs {
  return current;
}

export function setPrefs(patch: Partial<Prefs>): void {
  current = { ...current, ...patch };
  storage()?.setItem(KEY, JSON.stringify(current));
  applyPrefs(current);
  listeners.forEach((l) => l());
}

export function applyPrefs(p: Prefs = current): void {
  if (typeof document === "undefined") return;
  applyWindowTheme(p.windowTheme);
  applyTerminalTheme(themeById(p.term));
  document.documentElement.lang = p.lang;
}

export function hasStored(key: keyof Prefs): boolean {
  try {
    const raw = JSON.parse(storage()?.getItem(KEY) ?? "null") as Partial<Prefs> | null;
    return Boolean(raw?.[key]);
  } catch {
    return false;
  }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, getPrefs, getPrefs);
}

export type TFn = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function useT(): TFn {
  const { lang } = usePrefs();
  return (key, vars) => translate(lang, key, vars);
}
