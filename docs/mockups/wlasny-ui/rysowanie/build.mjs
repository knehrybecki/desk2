// node build.mjs <folder z plikami Inter>. Wynik w dist/ (poza repo).
// Kolory, ruch, przyciski i karta zgody są czytane z kodu Deska, nie przepisane.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chat, desktop, page } from "./parts.mjs";

const here = import.meta.dirname, root = path.resolve(here, "../../../..");
const read = (f) => readFileSync(path.join(here, f), "utf8"), desk = (f) => readFileSync(path.join(root, f), "utf8");
const font = (w, s, range) => `@font-face{font-family:Inter;font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(path.join(process.argv[2], `inter-${s}-${w}-normal.woff2`)).toString("base64")}) format("woff2");unicode-range:${range}}`;
const fonts = [400, 500, 600].flatMap((w) => [font(w, "latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"), font(w, "latin-ext", "U+0100-02BA,U+1E00-1E9F")]).join("\n");
const ui = ["tokens", "desk-proto", "motion", "kit-coss", "kit-work"].map((f) => desk(`packages/ui/src/styles/${f}.css`)).join("\n");
const css = [fonts, "button{font:inherit;color:inherit;background:none;border:0}", ui, read("page.css"), read("draw.css")].join("\n");
const js = read("parts.mjs").replace(/^export /gm, "") + read("run.js");

const seg = (label, inner) => `<div class="pseg" role="group" aria-label="${label}">${inner}</div>`;
const pick = (attr, list) => list.map(([id, text], i) => `<button type="button" class="pbtn" ${attr}="${id}" aria-pressed="${!i}">${text}</button>`).join("");
const states = [["ask", "Od początku"], ["draw", "Rysuje"], ["hold", "Mysz jest Twoja"], ["done", "Gotowe"], ["stop", "Zatrzymane"], ["lost", "Okno się przesunęło"]];
const rolls = [["down", "Przewiń w dół"], ["up", "Przewiń w górę"], ["month", "Pokaż maj"]].map(([id, text]) => `<button type="button" class="pbtn" data-roll="${id}">${text}</button>`).join("");
const note = (title, text) => `<section class="box"><h3>${title}</h3><p>${text}</p></section>`;
const pane = (title, text, id) => `<section class="box"><h3>${title}</h3><p class="muted">${text}</p><div class="sc-win"><b>Zamówienia</b>${page(id)}</div></section>`;

const html = `<!doctype html><html lang="pl" data-theme="obsidian"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Własny UI 11: rysowanie i płynne przewijanie</title><style>${css}</style></head><body><main>
<header class="top"><div><h1>Własny UI 11: rysowanie i płynne przewijanie</h1><p class="muted">Desk sam rysuje myszą w programie, na przykład w Paincie, i przewija płynnie zamiast skakać.</p></div>${seg("Motyw", pick("data-mode", [["obsidian", "Ciemny"], ["light", "Jasny"]]))}</header>
<div class="hold"><section class="pc" aria-label="Pulpit komputera">${desktop({ st: "draw", k: 11 })}</section></div>
<div class="line">${seg("Stan", pick("data-s", states))}</div><p class="say"></p>
<h2>Płynne przewijanie</h2>
<div class="line is-left">${seg("Przewijanie", `${rolls}<button type="button" class="pbtn slow">Przewijaj powoli</button>`)}</div>
<div class="two">${pane("Dziś", "Agent naciska Page Down i lista przeskakuje", "old")}${pane("Po zmianie", "Rusza od razu i łagodnie staje. Kółko myszy przerywa.", "new")}</div>
<h2>Zgoda w rozmowie</h2>
<div class="two"><section class="box"><h3>Karta w czacie</h3><p class="muted">Ta sama zgoda co w pasku na pulpicie. Działa z obu miejsc.</p><div class="talk"><p class="talk-q">Narysuj w Paincie domek z drzewem.</p><div class="talk-card">${chat("ask")}</div></div></section>
<section class="box"><h3>Na co się zgadzasz</h3><p class="muted">Na jeden rysunek w jednym oknie: kreski na płótnie oraz wybór pędzla i koloru. Zapisanie pliku, menu i inne okna wymagają osobnej zgody.</p><p>Przewijanie niczego nie zmienia, więc Desk o nie nie pyta.</p></section></div>
<h2>Zasady</h2>
<div class="notes">${note("Zawsze możesz przerwać", "Wystarczy ruszyć myszą albo nacisnąć dwa razy Esc. Desk puszcza przycisk od razu, także w środku kreski.")}${note("Tylko na płótnie", "Kreska, która wyszłaby poza płótno, nie zostanie zaczęta. Dzięki temu Desk nie przeciągnie przypadkiem pliku ani okna.")}${note("Plan dla systemów", "Mac i Windows: jak w tej makiecie. Linux X11: rysowanie tak samo, przewijanie drobnymi skokami kółka. Linux Wayland: na razie nie działa.")}</div>
</main><script type="module">${js}</script></body></html>`;
mkdirSync(path.join(here, "dist"), { recursive: true });
writeFileSync(path.join(here, "dist/rysowanie.html"), html);
console.log(Math.round(html.length / 1024), "KB");
