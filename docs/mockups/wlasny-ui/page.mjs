// Wspólna strona makiet „Własny UI”: motywy, pismo, przełączniki, „dziś” i wzory.
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "../../..");
const uri = (f, t) => `data:${t};base64,${readFileSync(f).toString("base64")}`;
const names = { obsidian: "Obsydian", zorza: "Noc", zachod: "Bursztyn", glebia: "Głębia", neon: "Łupek", tokyo: "Indygo", las: "Las", grafit: "Grafit", light: "Papier", mgla: "Mgła", sakura: "Piasek", kontrast: "Wysoki kontrast" };
const role = (css, n) => css.match(new RegExp(`--${n}: ([^;]+)`))[1];

/** Zrzut wzoru: plik z dist/ref (poza repo), nazwa, co z niego wzięliśmy, adres. */
export const ref = (dir, file, title, what, url) => `<div>${existsSync(path.join(dir, file)) ? `<img alt="${title}" src="${uri(path.join(dir, file), "image/jpeg")}">` : ""}<p><a href="${url}">${title}</a><br>${what}</p></div>`;

export function page({ fonts, title, lead, css, js, variants, states, start, say, stage, today, todayNote, refs, env, envTitle, notes, foot }) {
  const themes = [...readFileSync(path.join(root, "apps/desktop/src/styles/desk-proto.css"), "utf8").matchAll(/^\[data-theme="(\w+)"\] \{ --stage:.*$/gm)];
  const face = ["400", "500", "600"].flatMap((w) => [["latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"], ["latin-ext", "U+0100-02BA,U+1E00-1E9F"]].map(([s, r]) => `@font-face{font-family:Inter;font-weight:${w};src:url(${uri(path.join(fonts, `inter-${s}-${w}-normal.woff2`), "font/woff2")}) format("woff2");unicode-range:${r}}`)).join("\n");
  return `<!doctype html><html lang="pl" data-theme="obsidian"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${face}
${themes.map((m) => m[0]).join("\n")}
${css}</style></head><body><main>
<header><h1>${title}</h1><p class="muted">${lead}</p></header>
<div class="bar"><div class="seg" role="group" aria-label="Wariant">${variants.map(([v, n], i) => `<button class="pbtn" data-variant="${v}" aria-pressed="${!i}">${i + 1}. ${n}${i ? "" : '<span class="rec">polecam</span>'}</button>`).join("")}</div><div class="themes"><div class="seg" role="group" aria-label="Jasność"><button class="pbtn" data-mode="dark" aria-pressed="true">Ciemny</button><button class="pbtn" data-mode="light">Jasny</button></div><div class="sw" role="group" aria-label="Motyw">${themes.map((m) => `<button data-id="${m[1]}" aria-label="${names[m[1]]}" title="${names[m[1]]}" style="background:linear-gradient(135deg,${role(m[0], "canvas")} 50%,${role(m[0], "accent")} 50%)"></button>`).join("")}</div></div></div>
<section class="stage"><div class="hold">${stage}</div><div class="states" role="group" aria-label="Stan">${states.map(([s, n]) => `<button class="pbtn" data-s="${s}" aria-pressed="${s === start}">${n}</button>`).join("")}</div><p class="say say0">${say}</p></section>
<div class="two" style="margin-top:20px"><section class="box"><p class="cap0"><b>Dziś w Desku</b><br><span class="muted">${todayNote}</span></p>${today}</section><section class="box"><p class="cap0"><b>Z czego wzięty jest charakter</b><br><span class="muted">Zrzuty wzorów, które wskazałeś</span></p><div class="refs three">${refs}</div></section></div>
<h2>${envTitle}</h2><div class="env">${env}</div>
<h2>Co wybierasz</h2><div class="notes">${notes.map(([n, t], i) => `<section class="box"><b>${i + 1}. ${n}${i ? "" : " (polecam)"}</b><p class="muted">${t}</p></section>`).join("")}</div>
<p class="muted" style="padding-top:16px">${foot}</p>
</main><script type="module">
const $$ = (q, r = document) => [...r.querySelectorAll(q)], $ = (q, r = document) => r.querySelector(q);
function theme(id) { const light = ["light", "mgla", "sakura"].includes(id), r = document.documentElement; r.dataset.theme = id; r.classList.toggle("light", light); $$(".sw button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id))); $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.mode === "light") === light))); }
$$(".sw button").forEach((b) => { b.onclick = () => theme(b.dataset.id); }); $$("[data-mode]").forEach((b) => { b.onclick = () => theme(b.dataset.mode === "light" ? "light" : "obsidian"); });
document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("page-hidden", document.hidden));
${js}
theme("obsidian");
</script></body></html>`;
}
