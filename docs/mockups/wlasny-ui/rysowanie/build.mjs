// node build.mjs <folder z plikami Inter>. Wynik w dist/ (poza repo).
// Kolory, ruch, przyciski, karta zgody i wygląd „dziś” są czytane z kodu Deska, nie przepisane.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chat, desktop, ICON, look } from "./parts.mjs";

const here = import.meta.dirname, root = path.resolve(here, "../../../..");
const read = (f) => readFileSync(path.join(here, f), "utf8"), desk = (f) => readFileSync(path.join(root, f), "utf8");
const font = (w, s, range) => `@font-face{font-family:Inter;font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(path.join(process.argv[2], `inter-${s}-${w}-normal.woff2`)).toString("base64")}) format("woff2");unicode-range:${range}}`;
const fonts = [400, 500, 600].flatMap((w) => [font(w, "latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"), font(w, "latin-ext", "U+0100-02BA,U+1E00-1E9F")]).join("\n");
const ui = ["tokens", "desk-proto", "motion", "kit-coss", "kit-work"].map((f) => desk(`packages/ui/src/styles/${f}.css`)).join("\n");
const now = desk("apps/desktop/src/styles/marks.css").replace(/^html, body \{.*$/m, "").replace("position: fixed", "position: absolute");
const css = [fonts, "button{font:inherit;color:inherit;background:none;border:0}", ui, now, read("page.css"), read("draw.css")].join("\n");
const js = read("parts.mjs").replace(/^export /gm, "") + read("run.js");

const seg = (label, inner) => `<div class="pseg" role="group" aria-label="${label}">${inner}</div>`;
const pick = (attr, list) => list.map(([id, text], i) => `<button class="pbtn" ${attr}="${id}" aria-pressed="${!i}">${text}</button>`).join("");
const states = [["one", "Jeden cel"], ["guide0", "Krok 1"], ["guide1", "Krok 2"], ["guide2", "Krok 3"], ["done", "Gotowe"], ["ask", "Zrób to za mnie"], ["seek", "Szukam"], ["long", "Długi podpis"], ["edge", "Cel pod paskiem"], ["hidden", "Ukryte"], ["lost", "Cel zniknął"], ["late", "Minął czas"], ["pass", "Pole hasła"]];
const row = (title, text, cls, on, fresh) => `<div class="row"><div><b>${title}</b>${fresh ? '<span class="new">nowe</span>' : ""}<p>${text}</p></div><button type="button" class="sw ${cls}" role="switch" aria-checked="${on}" aria-label="${title}"></button></div>`;
const first = desktop({ v: look("one"), host: "bar", os: "mac", open: "" }).replace('class="over"', 'class="over" data-theme="obsidian"').replace('class="ds"', 'class="ds" data-theme="obsidian"');
const pointer = '<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><path d="M6.2 4.4 24.6 12.700c1 .5.9 1.900-.1 2.200l-7.300 2.200-3.400 7c-.5 1-1.900.9-2.200-.2L4.400 6c-.3-1.100.8-2.100 1.800-1.600z" fill="#FFFFFF" stroke="#0A0A0B" stroke-width="1.7" stroke-linejoin="round"/></svg>';
const was = (x) => `<button type="button" class="pc-b is-blue" tabindex="-1" style="left:${x}px;top:32px;width:104px;height:28px">Udostępnij</button><div><span class="mk-pointer" style="left:${x + 52}px;top:46px">${pointer}</span><p class="mk-label" style="left:${x + 52}px;top:46px">Tu jest „Udostępnij”</p></div>`;
const will = (x) => `<button type="button" class="pc-b is-blue" tabindex="-1" style="left:${x}px;top:32px;width:104px;height:28px">Udostępnij</button><span class="dr-box" style="left:${x - 5}px;top:27px;width:114px;height:38px"></span><svg class="dr-arrow" width="1" height="1"><g class="dr-under"><path d="M${x + 72} 117Q${x + 52} 117 ${x + 52} 73"/><path d="M${x + 44} 84L${x + 52} 73L${x + 60} 84"/></g><g class="dr-over"><path d="M${x + 72} 117Q${x + 52} 117 ${x + 52} 73"/><path d="M${x + 44} 84L${x + 52} 73L${x + 60} 84"/></g></svg><div class="dr-cap" style="left:${x + 78}px;top:95px"><b>Tu jest „Udostępnij”</b></div>`;
const both = (inner) => `<div class="cmp">${inner}</div><div class="cmp is-light">${inner}</div>`;

const html = `<!doctype html><html lang="pl" data-theme="obsidian" data-os="mac"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Własny UI 11: rysowanie po ekranie</title><style>${css}</style></head><body><main>
<header class="top"><h1>Własny UI 11: rysowanie po ekranie</h1><p class="muted">Desk pokazuje, gdzie kliknąć, a klikasz Ty. Program na pulpicie działa: klikaj w nim, pisz w polu „Szukaj”, naciskaj Esc.</p></header>
<div class="tools">${seg("Wariant", '<button class="pbtn" data-host-pick="bar" aria-pressed="true">1. Sterowanie w pasku<span class="rec">polecam</span></button><button class="pbtn" data-host-pick="near" aria-pressed="false">2. Sterowanie przy podpisie</button>')}${seg("Pulpit", pick("data-mode", [["obsidian", "Ciemny"], ["light", "Jasny"]]))}${seg("System", pick("data-os-pick", [["mac", "Mac"], ["win", "Windows"], ["x11", "Linux X11"], ["wayland", "Linux Wayland"]]))}</div>
<div class="hold"><section class="pc" aria-label="Pulpit komputera">${first}</section></div>
<div class="line">${seg("Stan", pick("data-s", states))}</div><p class="say"></p>
<h2>W rozmowie: „Pokaż mi” zamiast zgody na kliknięcie</h2>
<div class="two"><section class="box"><h3>Karta w czacie</h3><p class="muted">Ten sam stan co na pulpicie wyżej. Zacznij od „Pokaż mi zamiast klikać”.</p><div class="talk"><p class="talk-q">Zrób mi z tych zamówień PDF.</p><div class="talk-card">${chat("ask", 0)}</div></div><button type="button" class="pbtn talk-again">Od początku</button></section>
<section class="box"><h3>Co się zmienia w karcie zgody</h3><p class="muted">„Zezwól” i „Odrzuć” zostają na swoich miejscach. Trzecia droga stoi osobno po prawej i nie jest zgodą: Desk niczego wtedy nie kliknie.</p><p class="muted" style="margin-top:12px">Gdy wybierzesz pokazywanie, karta zamienia się w kroki na Nici. Po skończeniu zostaje jedna linia, jak po każdej zgodzie.</p><p class="muted" style="margin-top:12px">Pytanie „gdzie to jest?” nie potrzebuje karty. Desk od razu rysuje.</p></section></div>
<h2>Dziś i po zmianie, na ciemnym i jasnym oknie</h2>
<div class="two"><section class="box"><h3>Dziś</h3><p class="muted">Biały kursor wygląda jak druga mysz i zasłania przycisk</p>${both(`<div class="mk">${was(24)}</div>`)}</section><section class="box"><h3>Po zmianie</h3><p class="muted">Ramka otacza przycisk, strzałka dochodzi z boku, nic go nie zasłania</p>${both(`<div class="over" data-theme="obsidian">${will(24)}</div>`)}</section></div>
<h2>Ustawienia, „Przeglądarka i komputer”</h2>
<div class="set">${row("Rysuj po ekranie", "Ramka, strzałka i podpis, gdy pytasz, gdzie coś jest. Desk niczego przy tym nie klika.", "draw-on", true)}${row("Najpierw pokazuj, nie klikaj", "Gdy agent chce kliknąć, Desk od razu pokazuje Ci miejsce zamiast pytać o zgodę.", "", false, true)}</div>
<h2>Co wybierasz</h2>
<div class="notes"><section class="box"><h3>1. Sterowanie w pasku (polecam)</h3><p>Przy przycisku stoi tylko krótki podpis. „Ukryj” jest zawsze w tym samym miejscu, tam gdzie Desk odzywa się już dziś przy dyktowaniu.</p></section><section class="box"><h3>2. Sterowanie przy podpisie</h3><p>Mniej wodzenia wzrokiem, ale podpis jest większy, zasłania więcej programu i za każdym krokiem „Ukryj” jest gdzie indziej.</p></section><section class="box"><h3>W obu wariantach</h3><p>Niebieskie znaczy „kliknij Ty”, bursztynowe „Desk kliknie, jeśli pozwolisz”. Rysunek przepuszcza mysz, nie zabiera klawiatury i zawsze sam znika.</p></section></div>
</main><script type="module">${js}</script></body></html>`;
mkdirSync(path.join(here, "dist"), { recursive: true });
writeFileSync(path.join(here, "dist/rysowanie.html"), html);
console.log(Math.round(html.length / 1024), "KB", Object.keys(ICON).length, "ikon");
