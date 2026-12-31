// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo): zawiera zrzuty cudzych stron tylko do porównania.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRADS, shapes } from "../awatary/avatars.mjs";
import { trail } from "../kroki/steps.mjs";
import { page, ref } from "../page.mjs";
import { field } from "../pole-pisania/field.mjs";
import { mine, theirs } from "../wiadomosci/messages.mjs";
import { card } from "../zgoda/consent.mjs";
import { all, bot, BOTS, FOCUS, hosts, sessionRow, tabs, talk, TALKS, tree, waiting } from "./rows.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), refs = path.join(here, "dist/ref"), code = (f) => read(f).replace(/^import .*$/gm, "").replace(/^export /gm, "");
// Pierwszy widok jest już w HTML, bo miniatura na karcie powstaje bez skryptów.
const m = { sel: FOCUS, hover: "", shut: new Set(), over: {} }, data = hosts("day"), list = all(data), T = (at, html, look = "a", more = "") => `<div class="t" data-look="${look}" ${at}${more}>${html}</div>`;
const side = (look, more = "") => `<aside class="side" aria-label="Drzewo pracy"><div class="top">Sesje <span class="t-num" data-count>${list.length}</span></div>${T("data-wait", waiting(data, m), look, more)}<div class="scrl">${T('data-tree class0', `${tree(data, m)}`, look, more).replace('class="t"', 'class="t t-tree"')}</div></aside>`;
const strip = `<div class="strip">${T("data-tabs", tabs(list.filter((s) => !s.d).slice(0, 4), m)).replace('class="t"', 'class="t t-tabs"')}</div>`;
const stage = `<div class="near"><div><h3>Karty u góry</h3>${strip}</div><div class="pair"><div><h3>Ten sam wiersz z bliska</h3><div class="lens">${T("data-lens", sessionRow(list[0], m))}</div></div><div><h3>Dziś</h3><div class="lens">${T("data-lens", sessionRow(list[0], m), "0", " data-fixed")}</div></div></div><div class="lists"><div><h3>Rozmowy</h3>${T("data-talk", TALKS("work").map(talk).join(""))}</div><div><h3>Boty</h3>${T("data-bots", BOTS("work").map(bot).join(""))}</div></div></div>`;
const composer = field("s1", "a", true).replace('data-s="type" data-has="1"', 'data-s="work" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled');
const app = `<section class="win app" data-v="a">${side("a")}<div class="main0">${strip}<div class="hd"><span data-sess>Lista zamówień</span><span class="muted">sklep-demo</span></div><div class="msgs"><div class="m" data-v="a">${mine("Czemu lista zamówień tak długo się wczytuje? Popraw to.", "21:33")}</div>${trail("a")}<div class="m" data-v="a">${theirs("<p>Lista pobierała wszystkie pozycje każdego zamówienia, choć pokazuje tylko ich liczbę. Poprawiam zapytanie.</p>", { part: true })}</div></div><div class="foot"><section class="z" data-v="a" data-ask hidden><div class="box0">${card("command")}</div></section>${composer}</div></div></section>`;
mkdirSync(refs, { recursive: true });
let html = page({
  fonts: process.argv[2], title: "Własny UI 6: wiersz sesji i karty, od Claude", lead: "Drzewo sesji, „Czeka na Ciebie”, karty u góry, wiersz rozmowy i wiersz bota. Kliknij stan na dole albo dowolny wiersz.",
  css: ["../pole-pisania/page.css", "../pole-pisania/field.css", "../kroki/steps.css", "../zgoda/consent.css", "../wiadomosci/messages.css", "../awatary/avatars.css"].map(read).join("") + `:root{${shapes()}}` + read("rows.css"),
  js: code("../awatary/avatars.mjs") + code("rows.mjs") + read("run.js"),
  variants: [["a", "Gałązka"], ["b", "Kartoniki"], ["c", "Rejestr"]], start: "day",
  states: [["day", "Zwykły dzień"], ["on", "Wybrana"], ["hover", "Najechana"], ["work", "Pracuje"], ["bg", "W tle"], ["wait", "Czeka"], ["done", "Gotowe"], ["err", "Błąd"], ["sleep", "Uśpiona"], ["far", "Inny komputer"], ["kids", "Z podsesjami"], ["shut", "Zwinięta gałąź"], ["long", "Długa nazwa"], ["many", "40 sesji"], ["slim", "Wąski pasek"]],
  say: "", stage: side("a") + stage, today: `<div class="today" data-v="a">${side("0", " data-fixed")}</div>`, todayNote: "Ten sam stan w obecnym wyglądzie, już z przyjętymi Stworkami",
  refs: ref(refs, "tree.jpg", "AffectUI, Agent Tree", "podsesje odchodzą łukiem od tego, kto zlecił pracę", "https://www.affectui.com/components/agent-tree") + ref(refs, "side.jpg", "AffectUI, Agent Ops Sidebar", "spokojna lista, w której wyróżnia się tylko to, co wybrane", "https://www.affectui.com/blocks/agent-ops-sidebar") + ref(refs, "tabs.jpg", "coss ui, Tabs", "wybrana karta jest jaśniejszą płytką, reszta to sam tekst", "https://coss.com/ui/docs/components/tabs") + ref(refs, "-", "UI Stacks, Agent Roster", "twarz, nazwa, stan i czas w jednym wierszu: Kartoniki", "https://uistacks.dev/components/agent-roster"),
  envTitle: "Cały ekran Sesji z przyjętymi elementami: Zorza, Nić, Latarnia, Stworki i Poświata", env: app,
  notes: [["Gałązka", "Projekt jest gałązką tej samej Nici, którą masz w rozmowie, a Stworki są na niej węzłami. Od razu widać, kto komu zlecił pracę. Wiersze są tak wysokie jak dziś, więc mieści się tyle samo."], ["Kartoniki", "Każda sesja ma własną ramkę i większego Stworka. Najłatwiej trafić myszą, ale na ekranie mieści się mniej sesji i przy 40 jest gęsto od ramek."], ["Rejestr", "Jedna linia na sesję. Mieści się najwięcej, ale nazwy i modele częściej się ucinają, a Stworki są malutkie."]],
  foot: "Klikanie działa tak jak dziś, a skróty, zwijanie, podpowiedzi i menu pod prawym przyciskiem zostają. Nowe są cztery rzeczy: słowo „czeka” albo „błąd” obok modelu, liczba i stany sesji w zwiniętej gałęzi, pytanie w dwóch liniach w „Czeka na Ciebie” (z nazwą projektu na początku) i Stworek przy rozmowie. W Rejestrze nie ma słowa „główna”.",
});
html = html.replace('<section class="stage"><div class="hold">', `${GRADS}<section class="stage"><div class="hold sess" data-v="a">`).replace('<div class="env">', '<div class="env sess">').replace("Zrzuty wzorów, które wskazałeś", "Wzory ze stron, które wskazałeś").replaceAll(" class0", "");
writeFileSync(path.join(here, "dist/wiersz-sesji.html"), html); console.log(Math.round(html.length / 1024), "KB");
