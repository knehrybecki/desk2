// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo). Zrzuty „dziś” (dane przykładowe) leżą w dist/ref: pusty, start, pytania, rano, cisza .jpg.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRADS, shapes } from "../awatary/avatars.mjs";
import { page } from "../page.mjs";
import { rail9, start } from "./start.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), code = (f) => read(f).replace(/^import .*$/gm, "").replace(/^export /gm, "");
mkdirSync(path.join(here, "dist/ref"), { recursive: true });
const m = { view: "czeka", look: "a", gone: new Set() };
const frame = `<div class="frame" data-v="a">${rail9()}<div class="scr0" data-scr>${start(m)}</div><div data-over></div></div>`;
const old = ["pytania", "pusty", "start", "rano", "cisza"].map((f) => [f, path.join(here, `dist/ref/${f}.jpg`)]).filter(([, p]) => existsSync(p)).map(([f, p], i) => `<img data-old="${f}" alt="Start dziś" src="data:image/jpeg;base64,${readFileSync(p).toString("base64")}"${i ? " hidden" : ""}>`).join("");
const part = (n, t) => `<div><p><b>${n}</b><br>${t}</p></div>`;
let html = page({
  fonts: process.argv[2], title: "Własny UI 9: Start, od Claude", lead: "Pierwszy ekran po otwarciu Deska. Klikaj stany na dole, odpowiadaj na prośby i przyjmuj zalecenia: wszystko działa.",
  css: ["../pole-pisania/page.css", "../awatary/avatars.css", "../czesci/parts.css", "start.css"].map(read).join("") + `:root{${shapes()}}`,
  js: code("../awatary/avatars.mjs") + code("start.mjs") + read("run.js"),
  variants: [["a", "Nić dnia"], ["b", "Polana"]], start: "czeka",
  states: [["czeka", "Coś czeka"], ["work", "Praca trwa"], ["spokoj", "Nic się nie dzieje"], ["pusty", "Pusty"], ["rano", "Rano"], ["koniec", "Wieczór"], ["cisza", "Cisza do rana"], ["duzo", "Dużo i długie nazwy"], ["blad", "Błąd odczytu"]],
  say: "", stage: frame, today: `<div class="today">${old}</div>`, todayNote: "Obecny ekran w podobnym stanie, ciemny motyw",
  refs: part("Karta zgody, Latarnia", "sprawa, od której zaczynasz, i zgody rano") + part("Kroki, Nić", "jedna linia łączy tych, którzy czekają i pracują") + part("Stworki", "każdy wiersz ma twarz w swoim stanie, także limity i boty") + part("Wiersz sesji, Gałązka", "poświata pod pracującym, bursztyn z góry, róż z boku") + part("Przyciski i okna, Tafla", "wszystkie przyciski i okno „Kończę na dziś”"),
  envTitle: "Najmniejsze okno Deska, 800 na 500", env: frame,
  notes: [["Nić dnia", "Główna kolumna czyta się z góry na dół: co czeka, potem kto pracuje. Limity i boty stoją z boku bez szarego pola. Najszybciej widać, co masz zrobić."], ["Polana", "Pracujący stoją obok siebie jako duże Stworki, a limity i boty są pod nimi. Weselej, ale mniej się mieści i trzeba częściej przewijać."]],
  foot: "Zostają wszystkie słowa, przyciski i kolejność z dzisiejszego Startu. Zmienia się pięć rzeczy: znika szare pole z boku, praca ma nić w kolorze agenta, limity i boty dostają twarze, czekający wiersz świeci bursztynem, a niebo u góry mówi, czy jest rano, dzień, czy cisza.",
});
html = html.replace('<section class="stage"><div class="hold">', `${GRADS}<section class="stage"><div class="hold st">`).replace('<div class="env">', '<div class="env st">').replace("Zrzuty wzorów, które wskazałeś", "Same części, które już przyjąłeś").replace('<div class="notes">', '<div class="notes two0">');
writeFileSync(path.join(here, "dist/start.html"), html); console.log(Math.round(html.length / 1024), "KB");
