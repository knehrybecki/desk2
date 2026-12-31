// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo): zawiera zrzuty cudzych stron tylko do porównania.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { trail } from "../kroki/steps.mjs";
import { page, ref } from "../page.mjs";
import { field } from "../pole-pisania/field.mjs";
import { card } from "./consent.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), refs = path.join(here, "dist/ref");
const z = (v, fixed) => `<section class="z" data-v="${v}" data-brake${fixed ? " data-fixed" : ""}><div class="box0">${card("publish")}</div></section>`;
const composer = (id) => field(id, "a", true).replace('data-s="type" data-has="1"', 'data-s="rest" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled');
// Trzy skończone kroki, czwarty stoi i czeka.
const steps = trail("a").replace('data-s="work"', 'data-s="ask"').replace("Claude pracuje", "Czeka na Ciebie").replace("0:00", "0:37")
  .replace(/data-i="(\d)"( data-k="\w+") data-st="todo"/g, (_, i, k) => `data-i="${i}"${k} data-st="${i < 2 ? "done" : i === "2" ? "done" : i === "4" ? "run" : "todo"}"${i === "4" ? " data-last" : ""}`);
const win = (cls, head, id) => `<section class="win ${cls}"><div class="hd">${head}</div><div class="msgs"><div class="me">Popraw listę zamówień i sprawdź testy.</div>${steps}</div><div class="foot">${z("a")}${composer(id)}</div></section>`;
mkdirSync(refs, { recursive: true });
const html = page({
  fonts: process.argv[2], title: "Własny UI 3: karta zgody", lead: "To, co widać nad polem pisania, gdy agent pyta, czy może coś zrobić.",
  css: read("../pole-pisania/page.css") + read("../pole-pisania/field.css") + read("../kroki/steps.css") + read("consent.css"),
  js: read("consent.mjs").replace(/^export /gm, "") + read("run.js"),
  variants: [["a", "Latarnia"], ["b", "Dokument"], ["c", "Pasek"]], start: "publish",
  states: [["command", "Polecenie"], ["file", "Zmiana pliku"], ["publish", "Publikacja"], ["delete", "Usunięcie"], ["long", "Długie żądanie"], ["live", "Z rozmowy na żywo"], ["off", "Nie można odpowiedzieć"], ["yes", "Zezwolono"], ["always", "Zezwolono zawsze"], ["no", "Odrzucono"]],
  say: "Hamulec zatrzymał publikację: najpierw skutki, potem samo polecenie. „Zawsze” tu nie ma.",
  stage: z("a"), today: z("0", true), todayNote: "Ten sam stan, obecny wygląd",
  refs: ref(refs, "perm.jpg", "AffectUI, Permission Request", "co dokładnie się stanie, jako wiersze z ikonami", "https://www.affectui.com/components/permission-request") + ref(refs, "appr.jpg", "AffectUI, Approval Card", "pary „co” i „gdzie”: Dokument", "https://www.affectui.com/components/approval-card") + ref(refs, "glow.jpg", "AffectUI, Writing Assistant", "miękkie światło w karcie: Latarnia", "https://www.affectui.com/components/writing-assistant"),
  envTitle: "W prawdziwym otoczeniu, z krokami „Nić” i polem „Zorza”",
  env: win("", 'Wolna lista zamówień<span class="muted">sklep-demo</span>', "r1") + win("tile", '<span class="dotg"></span>Lista zamówień<span class="muted">kafelek w Sesjach</span>', "r2"),
  notes: [["Latarnia", "Bursztynowe światło pada z góry na pytanie, a ikona mówi, o co chodzi. Trudno ją przeoczyć i pasuje do Zorzy."], ["Dokument", "Spokojna kartka z kolorowym grzbietem i dużym pytaniem. Najczytelniejsza, z najmniejszą ilością światła."], ["Pasek", "Niska i zwarta, przyciski obok pytania. Najlepsza w małym kafelku, ale łatwiej kliknąć ją w pośpiechu."]],
  foot: "We wszystkich trzech bez zmian zostaje to, co chroni: kolejność Zezwól, Zawsze, Odrzuć, cała treść żądania na widoku, brak zgody Enterem i brak odliczania.",
});
writeFileSync(path.join(here, "dist/zgoda.html"), html); console.log(Math.round(html.length / 1024), "KB");
