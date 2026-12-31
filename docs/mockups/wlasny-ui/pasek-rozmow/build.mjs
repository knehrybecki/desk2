// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo). Zrzut „dziś” (dane przykładowe): dist/ref/dzis.jpg.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRADS, shapes } from "../awatary/avatars.mjs";
import { page } from "../page.mjs";
import { field } from "../pole-pisania/field.mjs";
import { mine, theirs } from "../wiadomosci/messages.mjs";
import { css as faces } from "../twarze-firm/build.mjs";
import { look } from "../twarze-firm/logos.mjs";
import { cRail, cTabs, data, everyone, FIRST, openBtn, panel } from "./list.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), code = (f) => read(f).replace(/^import .*$/gm, "").replace(/^export /gm, "");
mkdirSync(path.join(here, "dist/ref"), { recursive: true });
look("b");
const m = { view: "dzien", sel: FIRST, q: "", open: new Set(), over: {}, gone: new Set() }, cards = everyone(data("dzien")).slice(0, 2);
const list = `<div class="c k" data-look="a" data-r="a" data-c-root>${panel(m)}</div>`;
const tabs = `<div class="c-tabs" data-c-tabs><div class="k" data-look="a">${openBtn(0)}</div>${cTabs(cards, m)}</div>`;
const composer = (id) => field(id, "a", true).replace('data-s="type" data-has="1"', 'data-s="rest" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled');
const talk = `<div class="cmsg"><div class="m" data-v="a">${mine("Czym różni się faktura od paragonu?", "21:39")}</div><div class="m" data-v="a">${theirs("<p>Faktura ma dane obu stron i pozwala odliczyć VAT. Paragon potwierdza zakup, ale kupującego zwykle na nim nie ma.</p><p>Paragon bez NIP nie wystarczy, żeby odliczyć VAT.</p>", { took: "4 s" })}</div></div>`;
const win = (id) => `<div class="cwin" data-v="a">${cRail()}<aside class="cside" aria-label="Rozmowy">${list}</aside><div class="cmain">${tabs}${talk}<div class="cfoot">${composer(id)}</div></div></div>`;
const shot = path.join(here, "dist/ref/dzis.jpg"), part = (n, t) => `<div><p><b>${n}</b><br>${t}</p></div>`;
let html = page({
  fonts: process.argv[2], title: "Własny UI 9: pasek Rozmów, od Claude", lead: "Lista rozmów po lewej stronie. Klikaj stany na dole, pisz w polu szukania, zapisuj, usuwaj i rozwijaj: wszystko działa.",
  css: ["../pole-pisania/page.css", "../pole-pisania/field.css", "../wiadomosci/messages.css", "../awatary/avatars.css", "../czesci/parts.css", ].map(read).join("") + `:root{${shapes()}}` + faces() + read("list.css"),
  js: code("../awatary/avatars.mjs") + code("../twarze-firm/logos.mjs") + `look("b");` + code("list.mjs") + read("run.js"),
  variants: [["a", "Gałązka rozmów"], ["b", "Jedna linia"]], start: "dzien",
  states: [["dzien", "Zwykły dzień"], ["live", "Na żywo"], ["nowe", "Nieprzeczytane"], ["pracuje", "Pracuje"], ["czeka", "Czeka"], ["otwarta", "Otwarta"], ["zapisane", "Zapisane"], ["tymcz", "Tymczasowa"], ["szuka", "Szukanie"], ["brak", "Bez wyników"], ["duzo", "Dużo rozmów"], ["pusto", "Pusto"], ["dymek", "Dymek karty"], ["zwin", "Zwinięty pasek"]],
  say: "", stage: win("z1"), today: existsSync(shot) ? `<div class="today"><img alt="Pasek Rozmów dziś" src="data:image/jpeg;base64,${readFileSync(shot).toString("base64")}"></div>` : "", todayNote: "Obecny pasek na danych przykładowych, ciemny motyw",
  refs: part("Wiersz sesji, Gałązka", "wiersz, światło otwartej rozmowy i nić, na której wiszą rozmowy na żywo") + part("Twarze firm", "logo z makiety, która czeka na Twoją ocenę; gdy wybierzesz inaczej, zmienią się i tutaj") + part("Przyciski i menu, Tafla", "„Nowa” ze strzałką, pola i dymek") + part("Pole pisania, Zorza", "ciche pole szukania, które świeci dopiero przy pisaniu"),
  envTitle: "Najwęższy pasek i wąskie okno", env: `<div><p>Pasek 232 px</p><div class="cthin" data-v="a">${list}</div></div><div><p>Wąskie okno: lista wysuwa się na rozmowę, tak jak dziś</p>${win("z2")}</div>`,
  notes: [["Gałązka rozmów", "Dwie linie: o czym była rozmowa i jak się skończyła, a gdy ktoś pracuje, co robi teraz. Najłatwiej odróżnić podobne rozmowy. Wiersz jest tak wysoki jak w Sesjach."], ["Jedna linia", "Sama nazwa, godzina i znak. Mieści się prawie dwa razy więcej rozmów, ale podobne nazwy znowu się zlewają."]],
  foot: "Nic nie znika: nowa rozmowa, tymczasowa, szukanie, zapisywanie, zmiana nazwy, usuwanie i ukrywanie listy działają dalej. „Tymczasowa” przechodzi pod strzałkę obok „Nowa”, więc wymaga jednego kliknięcia więcej.",
});
html = html.replace('<section class="stage"><div class="hold">', `${GRADS}<section class="stage"><div class="hold rz">`).replace('<div class="env">', '<div class="env rz">').replace("Zrzuty wzorów, które wskazałeś", "Same części, które już przyjąłeś").replace('<div class="notes">', '<div class="notes two0">');
writeFileSync(path.join(here, "dist/pasek-rozmow.html"), html); console.log(Math.round(html.length / 1024), "KB");
