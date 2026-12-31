// Twarze firm: logo bez zmian, a stan w znaku obok niego. Znaki są w CSS (--lg-…), pliki pobiera pobierz.sh.
import { face, LOOK, WHO } from "../awatary/avatars.mjs";
/** id → [nazwa, plik znaku albo "" gdy litery, litery, wielkość znaku, odcień i siła światła] */
export const BRAND = {
  claude: ["Claude", "claude", "", 86, 39, .8], codex: ["ChatGPT i Codex", "openai", "", 86, 260, .05], dot: ["ChatGPT Dot", "openai", "", 86, 260, .05], gemini: ["Gemini", "gemini", "", 90, 258, 1], antigravity: ["Antigravity", "antigravity", "", 90, 258, .75],
  grok: ["Grok", "grok", "", 86, 260, .05], cursor: ["Cursor", "cursor", "", 86, 90, .05], opencode: ["OpenCode", "opencode", "", 74, 260, .05], mistral: ["Mistral Vibe", "mistral", "", 78, 38, 1], amp: ["Amp", "amp", "", 80, 130, .4], devin: ["Devin", "", "De", 80, 260, .05],
  aider: ["Aider", "", "Ai", 0, 260, .05], cline: ["Cline", "", "Cl", 0, 260, .05], copilot: ["GitHub Copilot", "", "Co", 0, 260, .05], droid: ["Droid", "", "Dr", 0, 260, .05], goose: ["Goose", "", "Go", 0, 260, .05], kimi: ["Kimi", "", "Ki", 0, 260, .05], kiro: ["Kiro", "", "Kr", 0, 260, .05], qwen: ["Qwen Code", "", "Qw", 0, 260, .05], crush: ["Charm Crush", "", "Cr", 0, 260, .05], continue: ["Continue", "", "Cn", 0, 260, .05], aug: ["Auggie", "", "Au", 0, 260, .05], shell: ["Terminal", "", ">_", 0, 260, .05],
};
export const STATE9 = { rest: "spokój", think: "myśli", work: "pracuje", bg: "pracuje w tle", listen: "słucha", speak: "mówi", wait: "czeka na Ciebie", done: "gotowe", err: "błąd", sleep: "śpi" };
const MARK9 = { work: '<path d="M21 12a9 9 0 1 1-6.219-8.560"/>', bg: '<path d="M3.540 8.920a9 9 0 0 1 16.920 0M20.460 15.080a9 9 0 0 1-16.920 0"/>', think: '<path d="M4 12v.01"/><path d="M12 12v.01"/><path d="M20 12v.01"/>', wait: '<path d="M12 5v8M12 19v.01"/>', done: '<path d="m5 12.500 4.500 4.500L19 7.500"/>', err: '<path d="M7 7l10 10M17 7 7 17"/>', sleep: '<path d="M8 7h8l-8 10h8"/>', speak: '<path d="M5 9v6"/><path d="M12 5v14"/><path d="M19 9v6"/>', listen: '<path d="M5 9v6"/><path d="M12 5v14"/><path d="M19 9v6"/>' };
export function logo(id, size, s = "rest") {
  const [name, file, abc, sc] = BRAND[id], says = s === "rest" ? name : `${name}: ${STATE9[s]}`;
  return `<span class="lg" data-id="${id}" data-s="${s}" style="--av:${size}px" role="img" aria-label="${says}">${file ? `<i class="lg-m" style="--sc:${sc}%;--im:var(--lg-${file})"></i>` : `<i class="lg-t">${abc}</i>`}${MARK9[s] ? `<i class="lg-b"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${["work", "bg"].includes(s) ? 4 : 3.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${MARK9[s]}</svg></i>` : ""}</span>`;
}
const OLD9 = Object.fromEntries(Object.entries(WHO).map(([k, v]) => [k, [...v]]));
/** dir: "0" dziś, "a" Stworek w kolorze marki, "b" samo logo. Zmienia też światło wierszy i wiadomości. */
export function look(dir) {
  for (const k of Object.keys(WHO)) { WHO[k][2] = OLD9[k][2]; WHO[k][3] = OLD9[k][3]; if (dir !== "0" && BRAND[k]) { WHO[k][2] = BRAND[k][4]; WHO[k][3] = BRAND[k][5]; } }
  LOOK.draw = dir === "b" ? (id, size, s) => (BRAND[id] ? logo(id, size, s) : "") : null;
}
export const pic = (id, size, s) => (BRAND[id] && (LOOK.draw || !WHO[id]) ? logo(id, size, s) : face(id, size, s, true));
