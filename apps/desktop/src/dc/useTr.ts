import { useMemo } from "react";
import { makeTr } from "@/i18n/tpl";
import { usePrefs } from "@/state/prefs";

/** Translator for the Polish literals of the mockup templates and logic. */
export function useTr(): (text: string) => string {
  const { lang } = usePrefs();
  return useMemo(() => makeTr(lang), [lang]);
}
