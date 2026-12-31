// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRADS, shapes } from "../awatary/avatars.mjs";
import { page, ref } from "../page.mjs";
import { field } from "../pole-pisania/field.mjs";
import { trail } from "../kroki/steps.mjs";
import { mine, theirs } from "../wiadomosci/messages.mjs";
import { FOCUS, hosts, tree } from "../wiersz-sesji/rows.mjs";
import { SETS, stack } from "./notices.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), code = (f) => read(f).replace(/^import .*$/gm, "").replace(/^export /gm, "");
const N = (look, inner, more = "data-main") => `<div class="k n" data-look="${look === "0" ? "0" : "a"}" data-n="${look}" ${more}>${inner}</div>`;
const m = { sel: FOCUS, hover: "", shut: new Set(), over: {} };
const composer = field("w1", "a", true).replace('data-s="type" data-has="1"', 'data-s="rest" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled');
const steps = trail("a").replace('data-s="work" data-open="1"', 'data-s="done" data-open="0"').replace("Claude pracuje", "Przeczytał 3 pliki, zmienił 2 pliki, uruchomił testy").replace("0:00", "0:48").replace(/data-i="(\d)"( data-k="\w+") data-st="todo"/g, (_, i, k) => `data-i="${i}"${k} data-st="done"${i === "4" ? " data-last" : ""}`);
const desk = `<section class="win desk" data-v="a"><nav class="rail" aria-label="Pasek"><button type="button" class="bell" aria-label="Powiadomienia" title="Powiadomienia"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8M10 20.500h4"/></svg><i></i></button></nav><div class="tr"><div class="t t-tree" data-look="a">${tree(hosts("day"), m)}</div></div><div class="mid"><div class="hd">Lista zamówień<span class="muted">sklep-demo</span></div><div class="msgs"><div class="m" data-v="a">${mine("Czemu lista zamówień tak długo się wczytuje? Popraw to.", "21:33")}</div>${steps}<div class="m" data-v="a">${theirs("<p>Lista pobierała wszystkie pozycje każdego zamówienia. Teraz wczytuje się w 0,6 sekundy zamiast 4.</p>")}</div></div><div class="foot">${composer}</div></div><div class="corner">${N("a", stack(SETS.many, "a"))}</div><div class="under">${N("a", "", "")}</div></section>`;
mkdirSync(path.join(here, "dist"), { recursive: true });
let html = page({
  fonts: process.argv[2], title: "Własny UI 8: powiadomienia, od Claude", lead: "Karty w rogu okna, skrzynka pod dzwonkiem, powrót do komputera i krótkie komunikaty. Odpowiadaj, zamykaj i rozwijaj: wszystko działa.",
  css: ["../pole-pisania/page.css", "../pole-pisania/field.css", "../kroki/steps.css", "../wiadomosci/messages.css", "../awatary/avatars.css"].map(read).join("") + `:root{${shapes()}}` + read("../wiersz-sesji/rows.css") + read("../czesci/parts.css") + read("notices.css"),
  js: code("../awatary/avatars.mjs") + code("notices.mjs") + read("run.js"),
  variants: [["a", "Latarenki"], ["b", "Półka"], ["c", "Pastylki"]], start: "many",
  states: [["many", "Dużo naraz"], ["appr", "Zgoda"], ["ques", "Pytanie"], ["live", "Z rozmowy na żywo"], ["cut", "Za długa prośba"], ["fail", "Praca stanęła"], ["mock", "Makieta"], ["done", "Skończone"], ["short", "Krótka odpowiedź"], ["back", "Gdy Cię nie było"], ["toast", "Komunikat Deska"], ["box", "Skrzynka"], ["empty", "Pusta skrzynka"]],
  say: "", stage: N("a", stack(SETS.many, "a")), today: `<div class="today" data-v="a">${N("0", stack(SETS.many, "0"), "data-main data-fixed")}</div>`, todayNote: "Ten sam stan, obecny wygląd ze Stworkami",
  refs: ref(here, "-", "coss ui, Toast", "budowa komunikatu, którą Desk ma już dziś", "https://coss.com/ui/docs/components/toast") + ref(here, "-", "AffectUI, Agent Inbox", "jedna skrzynka na wszystko, co zrobili i o co pytają agenci", "https://www.affectui.com/components/agent-inbox") + ref(here, "-", "Twoje przyjęte makiety", "światło z karty zgody „Latarnia”, przyciski z „Tafli” i miejsca Stworków", "https://www.affectui.com/components/approval-card"),
  envTitle: "Na całym ekranie, z Gałązką, Nicią, Poświatą i Zorzą. Dzwonek po lewej też działa", env: desk,
  notes: [["Latarenki", "Każda sprawa ma własną kartę i własne światło: bursztyn czeka na Ciebie, róż to praca, która stanęła, a zieleń błyska raz, gdy ktoś skończył. Odpowiadasz bez otwierania."], ["Półka", "Wszystko na jednej tafli, otwarta jest jedna sprawa. Spokojniej przy wielu naraz, ale drugą prośbę trzeba najpierw rozwinąć."], ["Pastylki", "Zajmują najmniej miejsca, bo widać tylko jedną linię. Każda odpowiedź to jedno kliknięcie więcej, bo najpierw trzeba zobaczyć całą prośbę."]],
  foot: "Zostają kolejność, odpowiedzi, wyciszanie, dzwonek i ochrona przed kliknięciem przez pomyłkę. Zmienia się pięć rzeczy: praca, która stanęła, świeci na różowo zamiast na bursztynowo, zwinięta linia pokazuje twarze, odliczanie krótkiej odpowiedzi zatrzymuje się pod myszą, czekający Stworek kiwa raz zamiast ciągle, a karta po odpowiedzi odjeżdża w bok. Powiadomienia rysowane przez macOS zostają bez zmian, bo ich wyglądu Desk nie ustala.",
});
html = html.replace('<section class="stage"><div class="hold">', `${GRADS}<section class="stage"><div class="hold nts" data-v="a">`).replace('<div class="env">', '<div class="env nts">').replace("Zrzuty wzorów, które wskazałeś", "Wzory i to, co już przyjąłeś").replace(/<a href="https:\/\/www\.affectui\.com\/components\/approval-card">(Twoje przyjęte makiety)<\/a>/, "<b>$1</b>");
writeFileSync(path.join(here, "dist/powiadomienia.html"), html); console.log(Math.round(html.length / 1024), "KB");
