import { heatEn } from "./heat";
import { cloudEn } from "./cloud";
import { backgroundEn } from "./background";
import { workEn } from "./work";
import { screensEn } from "./screens.en";
import { tplEn } from "./tpl.en";
import { tplPl } from "./tpl.pl";
import type { Lang } from "./index";

const KEY_OF = new Map<string, string>(Object.entries(tplPl as Record<string, string>).map(([k, v]) => [v, k]));

/**
 * Mockup screens keep their Polish literals; the literal itself is the lookup key into `tpl.*` messages.
 * Unknown text passes through unchanged.
 */
export function makeTr(lang: Lang): (text: string) => string {
  if (lang === "pl") return (s) => s;
  const en = tplEn as Record<string, string>;
  return (s) => {
    const k = KEY_OF.get(s);
    return (k && en[k]) ?? screensEn[s] ?? heatEn[s] ?? workEn[s] ?? cloudEn[s] ?? backgroundEn[s] ?? s;
  };
}
