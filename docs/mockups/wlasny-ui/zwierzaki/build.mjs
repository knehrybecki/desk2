// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveAvatarSpec } from "../../../../packages/protocol/src/avatar.ts";
import { face, GRADS, shapes, WHO } from "../awatary/avatars.mjs";
import { page, ref } from "../page.mjs";
import { field } from "../pole-pisania/field.mjs";
import { mine } from "../wiadomosci/messages.mjs";
import { bot } from "../wiersz-sesji/rows.mjs";
import { PETS } from "./pets.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), code = (f) => read(f).replace(/^import .*$/gm, "").replace(/^export /gm, "");
const ids = Object.keys(PETS), plain = Object.keys(WHO).filter((k) => WHO[k].length > 4 && !PETS[k]);
// Dziś: kształt i kolor, które daje zwierzęciu prawdziwy kod aplikacji.
const SHAPE = { squircle: "square", shield: "round" };
const today = `<div class="old5">${ids.map((id) => { const s = resolveAvatarSpec(PETS[id][5]), like = Object.keys(WHO).find((k) => WHO[k][5] && !PETS[k] && resolveAvatarSpec(WHO[k][5]).baseColor === s.baseColor) ?? "kopie"; const form = SHAPE[s.shape] ?? s.shape; return `<div>${face(like, 56, "rest", true).replace(/--own:var\(--p-\w+\)/, `--own:var(--p-${form})`)}${PETS[id][0]}</div>`; }).join("")}</div>`;
const grain = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="120" height="120" filter="url(#n)"/></svg>')}")`;
const stage = `${GRADS}<div class="row5">${ids.map((id) => `<button type="button" data-who="${id}">${face(id, 120)}${PETS[id][0]}</button>`).join("")}</div><div class="sizes">${[20, 24, 28, 40, 56, 88].map((n) => `<div><span data-px="${n}">${face("bobr", n)}</span>${n} px</div>`).join("")}</div>`;
const composer = field("z1", "a", true).replace('data-s="type" data-has="1"', 'data-s="rest" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled');
const chat = `<section class="win zchat"><div class="hd"><span data-n>Bóbr</span><span class="muted" data-word></span></div><div class="msgs"><div class="m" data-v="a">${mine("Przejrzyj ostatnie zmiany w liście zamówień.", "9:12")}</div><div class="from"><span data-one></span><div class="t0"><b data-n>Bóbr</b> <span class="muted" data-word></span><p>Dwie rzeczy do poprawy: brakuje testu na pustą listę, a filtr po dacie nie pamięta wyboru.</p></div></div></div><div class="foot">${composer}</div></section>`;
const list = `<section class="win zlist"><div class="hd">Boty<span class="muted">wiersze jak dziś</span></div><div class="t" data-look="0">${[["bobr", "Recenzent Kodu", "work", "Opus 5.6 · sklep-demo"], ["sowa", "Szef Sztabu", "wait", "Opus 5.6"], ["wiewiorka", "Badacz Sieci", "done", "Sonnet 5.6"], ["zubr", "Kopie zapasowe", "err", "nie udało się o 6:00"], ["bocian", "Paczki i dostawy", "sleep", "śpi do 8:00"], ["poczta", "Poczta", "idle", "Sonnet 5.6"]].map(([a, n, st, p], i) => bot({ a, n, st, p, on: i === 0, rut: i > 0 && i < 5 })).join("")}</div><div class="hd" style="border-top:1px solid var(--hairline)">Wybór postaci<span class="muted">nowy bot</span></div><div class="grid12">${[...plain.slice(0, 1), ...ids, ...plain.slice(1)].map((k) => `<span class="c" data-who="${k}">${face(k, 40, "rest", true)}</span>`).join("")}</div></section>`;
mkdirSync(path.join(here, "dist"), { recursive: true });
let html = page({
  fonts: process.argv[2], title: "Własny UI: postacie botów-zwierząt, od Claude", lead: "Bóbr, żubr, wiewiórka, sowa i bocian jako Stworki, których nie da się pomylić. Kliknij postać i stan.",
  css: ["../pole-pisania/page.css", "../pole-pisania/field.css", "../wiadomosci/messages.css", "../awatary/avatars.css"].map(read).join("") + `:root{${shapes()}--grain:${grain}}` + read("../wiersz-sesji/rows.css") + read("pets.css"),
  js: code("../awatary/avatars.mjs") + code("pets.mjs") + read("run.js"),
  variants: [["a", "Zwierzaki"], ["b", "Sylwetki"], ["c", "Maski"]], start: "rest",
  states: [["rest", "Spoczynek"], ["think", "Myśli"], ["work", "Pracuje"], ["bg", "W tle"], ["wait", "Czeka"], ["listen", "Słucha"], ["speak", "Mówi"], ["done", "Gotowe"], ["err", "Błąd"], ["sleep", "Uśpiony"]],
  say: "", stage, today, todayNote: "Te same postacie z dzisiejszego kodu: nie mają nic ze zwierząt",
  refs: ref(here, "-", "fish.ai", "miękkie bryły z prostą twarzą, każda inna. Stąd Stworki, a zwierzaki dokładają do nich tylko uszy, rogi, ogon i pysk", "https://fish.ai/") + ref(here, "-", "AffectUI", "wzrok za kursorem i spokój w spoczynku", "https://www.affectui.com/components"),
  envTitle: "W prawdziwym otoczeniu", env: chat + list,
  notes: [["Zwierzaki", "Stworek z uszami, rogami albo ogonem i z pyskiem. Widać, kto to, także w 20 px i w każdym stanie, bo te części nie obracają się z bryłą."], ["Sylwetki", "Sam obrys zwierzęcia i oczy. Najprostsze i najlżejsze, ale przy pracy obrys się zmienia i zostaje tylko kolor."], ["Maski", "Zwykły Stworek z pyskiem albo dziobem, bez uszu i rogów. Spokojniejsze, ale w małym rozmiarze bóbr i wiewiórka są do siebie podobne."]],
  foot: "Stany, znaki w rogu i ruch są te same co w przyjętych Stworkach. Boty, które już mają zwierzę, same dostaną nową postać.",
});
html = html.replace("<main>", '<main data-v="a" data-pet="a">').replace('<div class="hold">', '<div class="hold zoo">').replace("Zrzuty wzorów, które wskazałeś", "Wzory, które wskazałeś");
writeFileSync(path.join(here, "dist/zwierzaki.html"), html); console.log(Math.round(html.length / 1024), "KB");
