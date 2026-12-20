import { en } from "./en";
import { pl, type MessageKey } from "./pl";

export type Lang = "pl" | "en";
export type { MessageKey };

const dictionaries: Record<Lang, Record<MessageKey, string>> = { pl, en };

/** First launch: a Polish system language gives Polish, anything else gives English. */
export function detectLang(systemLanguage: string | undefined | null): Lang {
  return /^pl([-_]|$)/i.test(systemLanguage ?? "") ? "pl" : "en";
}

export function translate(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  const text = dictionaries[lang][key] ?? pl[key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m));
}
