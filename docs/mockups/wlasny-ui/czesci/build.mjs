// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo): zawiera zrzuty cudzych stron tylko do porównania.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRADS, shapes } from "../awatary/avatars.mjs";
import { trail } from "../kroki/steps.mjs";
import { page, ref } from "../page.mjs";
import { field } from "../pole-pisania/field.mjs";
import { mine, theirs } from "../wiadomosci/messages.mjs";
import { card } from "../zgoda/consent.mjs";
import { all, FOCUS, hosts, tabs, tree } from "../wiersz-sesji/rows.mjs";
import { newProject, rightMenu, VIEW, viewMenu } from "./parts.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), refs = path.join(here, "dist/ref");
const k = (look, html, more = "") => `<div class="k" data-look="${look}"${more}>${html}</div>`;
const m = { sel: FOCUS, hover: "", shut: new Set(), over: {} }, data = hosts("day");
const composer = field("p1", "a", true).replace('data-s="type" data-has="1"', 'data-s="rest" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled');
const left = `<section class="win rail0" data-v="a"><div class="hd">Sesje<span class="muted">prawy przycisk na sesji</span></div><div class="t" data-look="a">${tree(data, m)}</div>${k("a", rightMenu()).replace('class="k"', 'class="k over"')}</section>`;
const right = `<section class="win"><div class="hd">Lista zamówień<span class="muted">okno nad rozmową</span></div><div class="msgs"><div class="m" data-v="a">${mine("Czemu lista zamówień tak długo się wczytuje? Popraw to.", "21:33")}${theirs("<p>Lista pobierała wszystkie pozycje każdego zamówienia. Teraz wczytuje się w 0,6 sekundy zamiast 4.</p>")}</div></div><div class="foot">${composer}</div><div class="scrim">${k("a", newProject())}</div></section>`;
// Zwykłe menu obok karty zgody: bursztyn zostaje tylko przy zgodzie.
const list = all(data).filter((x) => !x.d).slice(0, 4).map((x) => (x.id === FOCUS ? { ...x, st: "wait" } : x));
const steps = trail("a").replace('data-s="work"', 'data-s="ask"').replace("Claude pracuje", "Czeka na Ciebie").replace(">0:00<", ">0:48<").replace(/data-i="(\d)"( data-k="\w+") data-st="todo"/g, (_, i, kind) => `data-i="${i}"${kind} data-st="${+i < 4 ? "done" : "todo"}"${i === "3" ? " data-last" : ""}`);
const wide = `<section class="win wide" data-v="a"><div class="strip"><div class="t t-tabs" data-look="a">${tabs(list, m)}</div></div><div class="hd">Lista zamówień<span class="muted">menu widoku i karta zgody</span></div><div class="msgs"><div class="m" data-v="a">${mine("Czemu lista zamówień tak długo się wczytuje? Popraw to.", "21:33")}</div>${steps}</div><div class="foot"><section class="z" data-v="a"><div class="box0">${card("command")}</div></section>${field("p2", "a", true).replace('data-s="type" data-has="1"', 'data-s="rest" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled')}</div>${k("a", viewMenu()).replace('class="k"', 'class="k over"')}</section>`;
mkdirSync(refs, { recursive: true });
let html = page({
  fonts: process.argv[2], title: "Własny UI 7: przyciski, menu i okna, od Claude", lead: "Zwykłe części, z których zbudowany jest cały Desk. Zmiana tutaj zmienia każdy ekran naraz.",
  css: ["../pole-pisania/page.css", "../pole-pisania/field.css", "../kroki/steps.css", "../zgoda/consent.css", "../wiadomosci/messages.css", "../awatary/avatars.css"].map(read).join("") + `:root{${shapes()}}` + read("../wiersz-sesji/rows.css") + read("parts.css"),
  js: read("parts.mjs").replace(/^export /gm, "") + read("run.js"),
  variants: [["a", "Tafla"], ["b", "Pigułki"], ["c", "Klawisze"]], start: "btn",
  states: [["btn", "Przyciski"], ["ctl", "Przełączniki i pola"], ["menu", "Menu"], ["ctx", "Prawy przycisk"], ["pick", "Wybór z listy"], ["win", "Okno"], ["bad", "Okno z błędem"], ["busy", "Trwa"], ["del", "Usuwanie"], ["pal", "Paleta"], ["tip", "Podpowiedzi"], ["thin", "Wąsko i długo"]],
  say: "", stage: k("a", VIEW.btn(), " data-scene"), today: `<div class="today">${k("0", VIEW.btn(), " data-scene data-fixed")}</div>`, todayNote: "Ten sam stan, obecny wygląd",
  refs: ref(refs, "btn.jpg", "AffectUI, Button", "jeden jasny przycisk w grupie, reszta spokojna, usuwanie na czerwono", "https://www.affectui.com/components/button") + ref(refs, "cmd.jpg", "AffectUI, Command Menu", "wskazany wiersz jest jasną płytką, skróty stoją po prawej", "https://www.affectui.com/components/command-menu") + ref(refs, "-", "coss ui, Menu", "budowa menu, którą Desk ma już dziś", "https://coss.com/ui/docs/components/menu"),
  envTitle: "W prawdziwym otoczeniu, ze wszystkimi przyjętymi elementami: Zorza, Nić, Latarnia, Stworki, Poświata i Gałązka", env: left + right + wide,
  notes: [["Tafla", "Przyciski, menu i okna są z tego samego materiału co pole pisania. Światło pojawia się tylko tam, gdzie coś wskazujesz albo gdzie trzeba uważać. Najlepiej pasuje do reszty."], ["Pigułki", "Płasko i okrągło, bez cieni. Bardzo spokojne, ale okrągłe pola i przyciski zajmują trochę więcej miejsca i odstają od kart."], ["Klawisze", "Przycisk ma grubość i naprawdę się wciska. Najwięcej zabawy, ale przy wielu przyciskach obok siebie robi się ciężko."]],
  foot: "Klawisze, Escape, kolejność i słowa zostają takie jak dziś. Zmieniają się trzy rzeczy: „Anuluj” nie ma ramki, przycisk w trakcie pracy mówi, co robi, a w oknie usuwania jest pełny czerwony przycisk i lista skutków. Bursztyn zostaje tylko dla próśb o zgodę.",
});
html = html.replace('<section class="stage"><div class="hold">', `${GRADS}<section class="stage"><div class="hold kit">`).replace('<div class="env">', '<div class="env kit">').replace("Zrzuty wzorów, które wskazałeś", "Wzory ze stron, które wskazałeś");
writeFileSync(path.join(here, "dist/czesci.html"), html); console.log(Math.round(html.length / 1024), "KB");
