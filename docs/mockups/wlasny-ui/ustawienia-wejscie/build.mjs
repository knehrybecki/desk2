// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { page } from "../page.mjs";
import { appWin, todayBox } from "./settings.mjs";

const here = import.meta.dirname;
const read = (f) => readFileSync(path.join(here, f), "utf8");
const code = (f) => read(f).replace(/^import .*$/gm, "").replace(/^export /gm, "");
mkdirSync(path.join(here, "dist"), { recursive: true });

const init = { look: "a", screen: "sesje", pins: new Set(["start"]), moreOpen: false, editPins: false, viewOpen: false, group: "wyglad", q: "", focus: "", state: "pasek" };
const part = (n, t) => `<div><p><b>${n}</b><br>${t}</p></div>`;

let html = page({
  fonts: process.argv[2],
  title: "Własny UI: jedno wejście do ustawień, od Claude",
  lead: "Jedne „Ustawienia” z podpisem na dole paska, czyste „Ekrany” bez powtórek i stały przycisk widoku na każdym ekranie. Klikaj stany, przypinaj ekrany i szukaj w ustawieniach.",
  css: ["../pole-pisania/page.css", "../czesci/parts.css"].map(read).join("") + read("settings.css"),
  js: code("settings.mjs") + read("run.js"),
  variants: [["a", "Jedne Ustawienia + czyste Ekrany"], ["b", "Bez menu Więcej (widok Ekrany)"]],
  start: "pasek",
  states: [
    ["pasek", "Pasek i jedno wejście"],
    ["ekrany", "Menu Ekrany"],
    ["przypinanie", "Przypinanie ekranów"],
    ["widok-sesji", "Widok sesji"],
    ["widok-rozmow", "Widok rozmów"],
    ["widok-makiet", "Widok makiet"],
    ["ustawienia", "Ekran Ustawień"],
    ["szukanie", "Szukanie (kawa)"],
  ],
  say: "",
  stage: `<div data-u-stage>${appWin(init, false)}</div>`,
  today: todayBox(),
  todayNote: "Obecny lewy pasek: „Więcej” i „Opcje” obok siebie, podwójne ekrany i 3 różne wejścia do ustawień",
  refs:
    part("Jedne Ustawienia (⌘O)", "motyw, kawa, wysuwane okno, powiadomienia i aktualizacje mają jedno miejsce na samym dole paska, zawsze z podpisem") +
    part("Ekrany bez powtórek", "menu pokazuje tylko nieprzypięte ekrany; „Edytuj pasek” przypina i odpina bez pokazywania tej samej nazwy dwa razy") +
    part("Ten sam przycisk widoku", "„Widok sesji”, „Widok rozmów”, „Widok makiet” stoją zawsze w prawym górnym rogu i mają przejście do pełnych Ustawień") +
    part("Pasuje do makiety ikon", "Sesje, Makiety i Ekrany mają trzy różne kształty zamiast trzech podobnych siatek kwadratów"),
  envTitle: "Niskie i wąskie okno (800 × 500)",
  env: `<div class="u-narrow-box"><div data-u-narrow>${appWin(init, true)}</div></div>`,
  notes: [
    ["Jedne Ustawienia + czyste Ekrany", "Jedno kliknięcie do dowolnego nieprzypiętego ekranu i zero mieszania ustawień z ekranami. Blokada i zakończenie są wyraźnie oddzielone na dole pod „Aplikacja”."],
    ["Bez menu Więcej (widok Ekrany)", "Zero wyskakujących menu na dole paska — „Ekrany” otwierają czytelną siatkę z przypinaniem w głównym oknie. Prostszy pasek, ale otwarcie nieprzypiętego ekranu to przejście przez ekran pośredni."],
  ],
  foot: "Wszystkie zapisane ustawienia użytkowników i skróty klawiszowe (⌘O, ⌘K, ⌘`, ⌘B, ⌘P) działają dalej bez zmian. Pełna tabela 18 wejść jest w TABELA.md obok makiety.",
});

html = html
  .replace('<section class="stage"><div class="hold">', '<section class="stage"><div class="hold uw">')
  .replace('<div class="env">', '<div class="env uw">')
  .replace("Zrzuty wzorów, które wskazałeś", "Co się zmienia po porządkach")
  .replace('<div class="notes">', '<div class="notes two0">');

writeFileSync(path.join(here, "dist/ustawienia-wejscie.html"), html);
console.log(Math.round(html.length / 1024), "KB");
