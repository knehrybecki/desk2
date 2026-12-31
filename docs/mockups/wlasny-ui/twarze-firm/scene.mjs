// Scena makiety: trzy firmy z bliska, rozmiary, wszyscy agenci, boty obok i podgląd dla osób, które nie rozróżniają kolorów.
import { face } from "../awatary/avatars.mjs";
import { BRAND, pic } from "./logos.mjs";
const SIZES9 = [16, 20, 24, 28, 40, 80];
export const rows = Object.keys(BRAND);
const SAME = ["claude", "codex", "gemini"];
export function scene(s, dir) {
  const all = dir === "b" ? rows : rows.filter((k) => ["claude", "codex", "gemini", "antigravity", "grok", "cursor", "opencode", "mistral"].includes(k));
  return `<div class="fm-top">${SAME.map((k) => `<div>${pic(k, 80, s)}${k === "codex" ? "ChatGPT" : BRAND[k][0]}</div>`).join("")}</div>
<div class="fm-sz"><div class="cap"><span>Rozmiar w px</span>${SIZES9.map((n) => `<span>${n}</span>`).join("")}</div>${[...SAME, "opencode", "mistral"].map((k) => `<div><span>${k === "codex" ? "ChatGPT" : BRAND[k][0]}</span>${SIZES9.map((n) => `<span>${pic(k, n, s)}</span>`).join("")}</div>`).join("")}</div>
<div class="fm-two"><div class="fm-box"><h3>Boty obok firm, 28 px</h3><div class="fm-line">${["claude", "codex", "gemini"].map((k) => pic(k, 28, s)).join("")}<span style="width:20px"></span>${["ceny", "raporty", "testy", "poczta"].map((k) => face(k, 28, s, true)).join("")}</div></div><div class="fm-box"><h3>20 px, gdy ktoś nie rozróżnia kolorów</h3>${[["bez czerwieni", "protan"], ["bez zieleni", "deutan"], ["bez kolorów", "mono"]].map(([n, f]) => `<div class="fm-eye"><span class="n">${n}</span><span class="v" style="filter:url(#fm-${f})">${SAME.map((k) => pic(k, 20, s)).join("")}</span></div>`).join("")}</div></div>
<div class="fm-box" style="margin-top:20px"><h3>${dir === "b" ? "Wszyscy agenci, których zna Desk" : "Agenci, którzy mają dziś własny znak"}</h3><div class="fm-all">${all.map((k) => `<div>${pic(k, 28, s)}<span>${BRAND[k][0]}</span></div>`).join("")}</div></div>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="fm-protan" color-interpolation-filters="linearRGB"><feColorMatrix values=".152 1.053 -.205 0 0 .115 .786 .099 0 0 -.004 -.048 1.052 0 0 0 0 0 1 0"/></filter><filter id="fm-deutan" color-interpolation-filters="linearRGB"><feColorMatrix values=".367 .861 -.228 0 0 .280 .673 .047 0 0 -.012 .043 .969 0 0 0 0 0 1 0"/></filter><filter id="fm-mono" color-interpolation-filters="linearRGB"><feColorMatrix values=".213 .715 .072 0 0 .213 .715 .072 0 0 .213 .715 .072 0 0 0 0 0 1 0"/></filter></svg>`;
}
