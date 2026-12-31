// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo): zawiera zrzuty cudzych stron tylko do porównania.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { trail } from "../kroki/steps.mjs";
import { page, ref } from "../page.mjs";
import { field } from "../pole-pisania/field.mjs";
import { card } from "../zgoda/consent.mjs";
import { mine, theirs, VIEW } from "./messages.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), refs = path.join(here, "dist/ref");
const m = (v, html, more = "") => `<div class="m" data-v="${v}"${more}>${html}</div>`, swap = (v, more = "") => m(v, VIEW.text(), ` data-swap data-s="text"${more}`);
const composer = (id) => field(id, "a", true).replace('data-s="type" data-has="1"', 'data-s="rest" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled');
const steps = trail("a").replace('data-s="work" data-open="1"', 'data-s="done" data-open="0"').replace("Claude pracuje", "Przeczytał 3 pliki, zmienił 2 pliki, uruchomił testy").replace("0:00", "0:48")
  .replace(/data-i="(\d)"( data-k="\w+") data-st="todo"/g, (_, i, k) => `data-i="${i}"${k} data-st="done"${i === "4" ? " data-last" : ""}`);
const chat = `<section class="win chat"><div class="hd">Wolna lista zamówień<span class="muted">sklep-demo</span></div><div class="msgs">${swap("a")}${steps}</div><div class="foot"><div class="qslot m" data-v="a"></div>${composer("v1")}</div></section>`;
const tile = `<section class="win tile"><div class="hd"><span class="dotg"></span>Lista zamówień<span class="muted">kafelek w Sesjach</span></div><div class="msgs">${m("a", mine("Uruchom testy listy.", "21:40") + theirs("<p>Zapytanie jest poprawione. Zostały testy.</p>", { part: true }))}</div><div class="foot"><section class="z" data-v="a"><div class="box0">${card("command")}</div></section>${composer("v2")}</div></section>`;
mkdirSync(refs, { recursive: true });
const html = page({
  fonts: process.argv[2], title: "Własny UI 5: wiadomości", lead: "Twoje wiadomości i odpowiedzi agenta: tekst, kod, tabele, pliki, cytaty, kolejka i to, co widać, gdy agent pisze.",
  css: ["../pole-pisania/page.css", "../pole-pisania/field.css", "../kroki/steps.css", "../zgoda/consent.css", "messages.css"].map(read).join(""),
  js: read("messages.mjs").replace(/^export /gm, "") + read("run.js"),
  variants: [["a", "Poświata"], ["b", "Kartka"], ["c", "Artykuł"]], start: "text",
  states: [["text", "Odpowiedź"], ["live", "Pisze na żywo"], ["code", "Kod"], ["table", "Tabela i lista"], ["file", "Obrazek i plik"], ["quote", "Cytat"], ["queue", "W kolejce"], ["mid", "Dosłana w trakcie"], ["stop", "Przerwana"], ["err", "Błąd"]],
  say: "Zwykła odpowiedź: akapit, nagłówek, lista, link i plik. Pod spodem kopiowanie, cytat i nowa rozmowa.",
  stage: swap("a"), today: swap("0", " data-fixed"), todayNote: "Ten sam stan, obecny wygląd",
  refs: ref(refs, "act.jpg", "AffectUI, Message Actions", "cichy rząd czynności, kopiowanie zmienia się w ptaszka", "https://www.affectui.com/components/message-actions") + ref(refs, "code.jpg", "AffectUI, Code Block", "kod w ramce z nagłówkiem i numerami wierszy", "https://www.affectui.com/components/code-block") + ref(refs, "ans.jpg", "AffectUI, AI Answer", "pytanie jako nagłówek, odpowiedź pod nim: Artykuł", "https://www.affectui.com/components/ai-answer"),
  envTitle: "W prawdziwym otoczeniu, z polem „Zorza”, krokami „Nić” i kartą „Latarnia”", env: chat + tile,
  notes: [["Poświata", "Twoja wiadomość ma dymek ze światłem Zorzy, a odpowiedź agenta to czysty tekst bez ramki. Czyta się ją najwygodniej, a światło pokazuje, gdzie agent właśnie pisze."], ["Kartka", "Obie strony stoją na kartach, a czynności są w stopce. Najwyraźniej widać, gdzie kończy się jedna wiadomość, ale na ekranie mieści się mniej."], ["Artykuł", "Bez dymków: Twoje pytanie jest nagłówkiem, a odpowiedź czyta się jak tekst w gazecie. Dobre do długich odpowiedzi, gorsze do krótkiej wymiany zdań."]],
  foot: "Wszystkie dzisiejsze czynności zostają. Nowe są trzy rzeczy: podpis „dosłane w trakcie”, numery wierszy w kodzie (nie kopiują się) i cytat w Twojej wiadomości pokazany jako cytat, a nie ze znakiem „>”.",
});
writeFileSync(path.join(here, "dist/wiadomosci.html"), html); console.log(Math.round(html.length / 1024), "KB");
