// Składa makietę „Docker: zdalne serwery” z prawdziwych stylów Deska: node docs/mockups/docker-serwery/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const here = import.meta.dirname, root = path.resolve(here, "../../..");
const read = (f) => readFileSync(path.join(root, f), "utf8");
const font = (family, pkg, w, s, range) => `@font-face{font-family:"${family}";font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(path.join(root, `apps/desktop/node_modules/@fontsource/${pkg}/files/${pkg}-${s}-${w}-normal.woff2`)).toString("base64")}) format("woff2");unicode-range:${range}}`;
const LATIN = "U+0000-00FF,U+2000-206F,U+20AC,U+2212", EXT = "U+0100-02BA,U+1E00-1E9F";
const fonts = [["Inter", "inter", 400], ["Inter", "inter", 500], ["Inter", "inter", 600], ["JetBrains Mono", "jetbrains-mono", 400]].flatMap(([f, p, w]) => [font(f, p, w, "latin", LATIN), font(f, p, w, "latin-ext", EXT)]).join("\n");
const kit = ["tokens", "desk-proto", "motion", "kit-coss"].map((n) => read(`packages/ui/src/styles/${n}.css`));
const app = ["desk-proto", "docker"].map((n) => read(`apps/desktop/src/styles/${n}.css`));
const css = [...kit, ...app].join("\n").replace(/@import[^;]+;/g, "");

// Tyle z Tailwind Preflight, ile te style zakładają. W warstwie, żeby style Deska zawsze wygrywały.
const reset = `@layer reset{*,*::before,*::after{box-sizing:border-box;margin:0;padding:0;border:0 solid}button,input{font:inherit;letter-spacing:inherit;color:inherit;background:transparent;border-radius:0}button{cursor:pointer}svg{display:block}h1,h2,h3{font-size:inherit;font-weight:inherit}}`;

const states = [["remote", "Zdalny serwer"], ["menu", "Lista serwerów"], ["local", "Ten komputer"], ["tcp", "Serwer TCP"], ["none", "Bez serwerów"], ["load", "Łączenie"], ["down", "Nie odpowiada"], ["addssh", "Dodaj: SSH"], ["addtcp", "Dodaj: TCP"], ["adderr", "Zły adres"], ["testok", "Test: działa"], ["testbad", "Test: błąd"], ["more", "Menu serwera"], ["restart", "Restart"], ["stop", "Zatrzymanie"], ["remove", "Usuwanie"], ["long", "Długie nazwy"]];
const seg = (label, attr, list) => `<div class="seg" role="group" aria-label="${label}">${list.map(([v, n]) => `<button type="button" data-${attr}="${v}">${n}</button>`).join("")}</div>`;

writeFileSync(path.join(here, "docker-serwery.html"), `<!doctype html>
<html lang="pl" data-theme="obsidian"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Docker: zdalne serwery</title>
<style>${reset}
${fonts}
${css}
${readFileSync(path.join(here, "mockup.css"), "utf8")}</style></head><body><main class="mk">
<header><h1>Docker: zdalne serwery</h1><p>Wybierz stan poniżej albo klikaj w samym ekranie. Dane są zmyślone.</p></header>
<div class="mk-bar">${seg("Wariant", "variant", [["a", "A. Menu przy tytule (przyjęty)"], ["b", "B. Lista z boku (odrzucony)"]])}${seg("Motyw", "t", [["obsidian", "Ciemny"], ["light", "Jasny"]])}${seg("Szerokość", "w", [["full", "Pełna"], ["1000", "1000 px"], ["724", "724 px"]])}</div>
<div class="mk-states" role="group" aria-label="Stan">${states.map(([s, n]) => `<button type="button" class="chip" data-s="${s}">${n}</button>`).join("")}</div>
<div id="frame"><div class="scr dkr" id="screen"></div></div>
</main><script type="module">${readFileSync(path.join(here, "run.js"), "utf8")}</script></body></html>
`);
