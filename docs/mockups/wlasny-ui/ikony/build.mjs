// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { page } from "../page.mjs";
import { narrowDemo, renderPlace } from "./icons.mjs";

const here = import.meta.dirname;
const read = (f) => readFileSync(path.join(here, f), "utf8");
const code = (f) => read(f).replace(/^import .*$/gm, "").replace(/^export /gm, "");
mkdirSync(path.join(here, "dist"), { recursive: true });

const init = { look: "a", place: "rail" };
const part = (n, t) => `<div><p><b>${n}</b><br>${t}</p></div>`;

let html = page({
  fonts: process.argv[2],
  title: "Własny UI: ikony, które się rozumie, od Claude",
  lead: "Dziś obok po zmianie na pięciu prawdziwych miejscach w Desku. Klikaj warianty u góry i miejsca na dole; najedź albo użyj Tab na ikonach.",
  css: ["../pole-pisania/page.css", "../czesci/parts.css"].map(read).join("") + read("icons.css"),
  js: code("icons.mjs") + read("run.js"),
  variants: [
    ["a", "Podpis tam, gdzie trzeba"],
    ["b", "Wąski pasek (56 px) + podpisy w paskach"],
    ["c", "Pełne podpisy wszędzie"],
  ],
  start: "rail",
  states: [
    ["rail", "Menu boczne"],
    ["topbar", "Pasek nad sesją"],
    ["composer", "Pole pisania (Zorza)"],
    ["right", "Panel po prawej"],
    ["rows", "Kafelek i wiersz (Gałązka)"],
    ["tooltips", "Dymki i klawiatura"],
  ],
  say: "",
  stage: `<div data-ic-stage>${renderPlace(init)}</div>`,
  today: `<div class="ic-sum">
    <div><b>Duplikaty kształtu (3 miejsca)</b><span>Sesje / Makiety / Więcej (trzy siatki kwadratów); Ukryj drzewo / Obok / Panel plików (trzy prostokąty z linią); Globus i Git na dwóch paskach naraz.</span></div>
    <div><b>Różne ikony tej samej czynności</b><span>Ustawienia mają dziś 3 różne ikony: suwaki (Opcje, Powiadomienia), koło zębate (Sesje, Rozmowy) i inne suwaki (CPU). W Zorzy „+” dubluje spinacz.</span></div>
    <div><b>Niejasne bez podpisu (ocena ze spisu)</b><span>Gołe kółko Pierwszych kroków, 5 kresek „Na żywo”, mózg „Pamięć”, zegar „Historia” (jak Cofnij), 7 gołych ikon na kafelku sesji w siatce.</span></div>
    <div><b>Brak dymka lub nazwy dla czytnika</b><span>9 przycisków bez <code>title</code> (m.in. odświeżanie i zamykanie panelu plików, zapis nazwy rozmowy, menu konta), a czyszczenie filtra botów nie ma ani <code>title</code>, ani <code>aria-label</code>.</span></div>
  </div>`,
  todayNote: "Ocena ze spisu ikon bez podpisu w kodzie (merge/desk2-2.0.23) — pełna lista w SPIS.md",
  refs:
    part("Zasada 1: krótki podpis na niejasnych", "Sesje, Makiety, Ekrany, Ustawienia, Historia, Obok, Widok sesji, Na żywo i panel po prawej mówią wprost, co robią") +
    part("Zasada 2: sama ikona tylko gdy powszechna", "Zamknij (×), Dodaj (+), Szukaj (🔍), Kopiuj, Dyktuj (🎤), Wyślij (↑) — każda z szybkim dymkiem po polsku i skrótem, dostępnym też z Tab") +
    part("Zasada 3: jedna czynność = jedna ikona", "Suwaki dla wszystkich ustawień (zamiast 3 różnych ikon), folder dla Plików, trzy różne kształty dla Sesji, Makiet i Ekranów") +
    part("Zmiana układu względem przyjętych 1–8", "W wariancie 1 lewy pasek rośnie z 56 do 76 px (poniżej 900 px wraca na 56 px) i panel po prawej rośnie do 64–76 px. Zorza, Nić, Latarnia, Gałązka, Tafla i Latarenki zachowują swój układ."),
  envTitle: "Wąskie okno (poniżej 900 px)",
  env: narrowDemo(),
  notes: [
    ["Podpis tam, gdzie trzeba", "Złoty środek: nowe osoby od razu rozumieją lewy pasek, górny pasek, „Na żywo” i panel po prawej, a okno traci tylko 20 px po lewej (wraca do 56 px w wąskim oknie)."],
    ["Wąski pasek (56 px) + podpisy w paskach", "Zostawia lewy pasek w obecnej szerokości 56 px i daje nowe, wyraźnie różne kształty ikon. Mniej miejsca zabranego, ale na lewym pasku nadal trzeba pamiętać lub najechać."],
    ["Pełne podpisy wszędzie", "Zero zgadywania od pierwszej sekundy (pasek 164 px z pełnymi nazwami), ale na mniejszych ekranach zabiera najwięcej przestrzeni roboczej."],
  ],
  foot: "Ocena ikon powstała ze spisu z kodu (merge/desk2-2.0.23) w SPIS.md obok makiety — bez przypisywania konkretnych skarg. Spójna 1:1 z makietą „Własny UI: jedno wejście do ustawień”.",
});

html = html
  .replace('<section class="stage"><div class="hold">', '<section class="stage"><div class="hold icw">')
  .replace("Dziś w Desku", "Co pokazał spis ikon z kodu")
  .replace("Zrzuty wzorów, które wskazałeś", "Zasady i zgodność z przyjętymi częściami 1–8")
  .replace('<div class="notes">', '<div class="notes three0">');

writeFileSync(path.join(here, "dist/ikony.html"), html);
console.log(Math.round(html.length / 1024), "KB");
