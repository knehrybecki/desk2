// node build.mjs <folder z Inter>. Wynik w dist/ (poza repo): zawiera zrzuty cudzych stron tylko do porównania.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AVATAR_PATHS, resolveAvatarSpec } from "../../../../packages/protocol/src/avatar.ts";
import { trail } from "../kroki/steps.mjs";
import { page, ref } from "../page.mjs";
import { field } from "../pole-pisania/field.mjs";
import { face, GRADS, mark, shapes, WHO } from "./avatars.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), refs = path.join(here, "dist/ref");
const agents = Object.keys(WHO).filter((k) => WHO[k].length === 4), bots = Object.keys(WHO).filter((k) => WHO[k].length > 4);
// Obecny wygląd: te same style i dane co w aplikacji.
function old(id) {
  const [name, , , , , bot] = WHO[id];
  if (!bot) return `<div><span class="av desk-av desk-av--brand" data-state="thinking" data-has-level="true" data-av-brand="${id}" style="--av:56px;--av-level:0">
<span class="desk-av__ring"></span>${mark(id).replace("<svg", '<svg class="desk-av__brand"')}</span>${name}</div>`;
  const s = resolveAvatarSpec(bot), { e1x, e2x, ey, ew, eh } = s.eyeLayout, eye = (x) => `<span class="desk-av__eye" style="left:${x}%;top:${ey}%;width:${ew}%;height:${eh}%"></span>`;
  return `<div><span class="av desk-av desk-av--bot" data-state="thinking" data-has-level="true" style="--av:56px;--av-base:${s.baseColor};--av-hi:${s.highlightColor};--av-lo:${s.shadowColor};--av-eye:${s.eyeColor};--av-level:0"><span class="desk-av__ring"></span><span class="desk-av__stage"><span class="desk-av__body"><svg class="desk-av__svg" viewBox="0 0 100 100"><defs><linearGradient id="o-${id}" x1=".18" y1=".12" x2=".82" y2=".88"><stop stop-color="${s.highlightColor}" stop-opacity=".92"/><stop offset=".46" stop-color="${s.baseColor}"/><stop offset="1" stop-color="${s.shadowColor}"/></linearGradient></defs><path d="${AVATAR_PATHS[s.shape]}" fill="url(#o-${id})"/></svg><span class="desk-av__eyes" style="transform-origin:50% ${ey}%">${eye(e1x)}${eye(e2x)}</span><span class="desk-av__mouth"></span></span></span></span>${name}</div>`;
}
const pick = (ids) => `<div class="pick">${ids.map((k) => `<button type="button" data-who="${k}">${face(k, 40)}${WHO[k][0]}</button>`).join("")}</div>`;
const stage = `${GRADS}<div class="show" data-look data-v="a"><div class="hero"><span class="av0"></span><div><b></b><span class="muted" data-word></span></div></div><div><h3>Agenci: znak zostaje znakiem</h3>${pick(agents)}<h3>Boty: mają oczy</h3>${pick(bots)}<h3>Rozmiary w aplikacji</h3><div class="sizes">${[16, 20, 24, 28, 40, 56, 88].map((n) => `<div><span data-px="${n}"></span>${n} px</div>`).join("")}</div></div></div>`;
const composer = field("r1", "a", true).replace('data-s="type" data-has="1"', 'data-s="work" data-has="0"').replace(/(placeholder="[^"]*">)[^<]*/, "$1").replace('class="send hide-d"', 'class="send hide-d" disabled');
const steps = trail("a").replace(/data-i="(\d)"( data-k="\w+") data-st="todo"/g, (_, i, k) => `data-i="${i}"${k} data-st="${i < 3 ? "done" : i === "3" ? "run" : "todo"}"${i === "3" ? " data-last" : ""}`).replace(">0:00<", ">2:14<");
const row = (id, title, sub, s, time, sel) => `<div class="rowb${sel ? " sel" : ""}">${face(id, 32, s, s !== "")}<div><b>${title}</b><span class="muted">${sub}</span></div><time>${time}</time></div>`;
const tiny = (id, title, s, time) => `<div class="rowb">${face(id, 20, s, true)}<div><b>${title}</b></div><time>${time}</time></div>`;
const chat = `<section class="win" data-look data-v="a"><div class="hd">${face("claude", 24, "work", true)}Wolna lista zamówień<span class="muted">sklep-demo</span></div><div class="msgs"><div class="me">Popraw listę zamówień i zapytaj bota o ceny.</div><div class="from">${face("ceny", 40)}<div><p><b>Ceny</b> <span class="muted" data-word></span></p><p>Trzy produkty mają inną cenę w sklepie i w magazynie.</p></div></div><div class="from">${face("claude", 40, "work", true)}<div style="flex:1;min-width:0">${steps}</div></div></div><div class="foot">${composer}</div></section>`;
const list = `<section class="win" data-look data-v="a"><div class="hd">Sesje i boty<span class="muted">wszystkie stany naraz</span></div><div class="rows">${row("claude", "Lista zamówień", "Claude pracuje", "work", "2:14", true)}${row("codex", "Testy płatności", "Codex czeka na zgodę", "wait", "0:37")}${row("antigravity", "Nowa strona główna", "Antigravity myśli", "think", "0:08")}${row("grok", "Porządki w kodzie", "Grok skończył", "done", "14:20")}${row("raporty", "Raporty", "Mówi", "speak", "0:12")}${row("zwroty", "Zwroty", "Nie udało się połączyć z pocztą", "err", "13:05")}${row("testy", "Testy", "Uśpiony", "sleep", "9:00")}<h3>Najmniejszy rozmiar, 20 px</h3><div class="small">${tiny("mistral", "Tłumaczenia", "work", "1:02")}${tiny("gemini", "Opisy zdjęć", "wait", "0:21")}${tiny("opencode", "Kopia bazy", "bg", "8:12")}${tiny("poczta", "Poczta", "rest", "8:30")}${tiny("grafik", "Grafik", "done", "12:10")}</div></div></section>`;
const grain = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="120" height="120" filter="url(#n)"/></svg>')}")`;
mkdirSync(refs, { recursive: true });
const html = page({
  fonts: process.argv[2], title: "Własny UI 4: awatary i stany agenta", lead: "Twarze agentów i botów w każdym miejscu Deska. Kliknij dowolną, żeby zobaczyć ją dużą.",
  css: read("../pole-pisania/page.css") + read("../pole-pisania/field.css") + read("../kroki/steps.css") + readFileSync(path.join(here, "../../../../apps/desktop/src/styles/avatars.css"), "utf8") + `:root{${shapes()}--grain:${grain}}` + read("avatars.css"),
  js: read("avatars.mjs").replace(/^export /gm, "") + read("run.js"),
  variants: [["a", "Stworki"], ["b", "Szkło"], ["c", "Pierścień"]], start: "work",
  states: [["rest", "Spoczynek"], ["think", "Myśli"], ["work", "Pracuje"], ["bg", "Pracuje w tle"], ["wait", "Czeka na Ciebie"], ["listen", "Słucha"], ["speak", "Mówi"], ["done", "Gotowe"], ["err", "Błąd"], ["sleep", "Uśpiony"]],
  say: "", stage, today: `<div class="old">${["claude", "codex", "grok", "antigravity", "ceny", "raporty", "testy", "zwroty"].map(old).join("")}</div>`, todayNote: "Ten sam stan, obecny wygląd. „Myśli” i „Pracuje” wyglądają tak samo, a „Gotowe” jak spoczynek",
  refs: ref(refs, "fish1.jpg", "fish.ai, gwiazda", "miękkie bryły, każda inna, mienienie i ziarno", "https://fish.ai/") + ref(refs, "fish2.jpg", "fish.ai, dymek", "dymek jako kształt: u nas znaczy „czeka na Ciebie”", "https://fish.ai/") + ref(refs, "cloud.jpg", "AffectUI, Glow Cloud", "światło na krawędzi i wzrok za kursorem", "https://www.affectui.com/components"),
  envTitle: "W prawdziwym otoczeniu, z „Nicią” i „Zorzą”", env: chat + list,
  notes: [["Stworki", "Miękkie bryły z mieniącym się kolorem. Myślenie, praca, pytanie i błąd mają własne kształty, więc widać je nawet w małym rozmiarze i bez ruchu. Znaki firm zostają, tylko w bieli."], ["Szkło", "Kule ze światłem w środku. Eleganckie, znaki w swoich kolorach, ale wszystkie mają ten sam kształt i trudniej je odróżnić z daleka."], ["Pierścień", "Najbliżej tego, co jest dziś: spokojny kafelek, a stan mówi światło dookoła. Najmniej charakteru."]],
  foot: "We wszystkich trzech: w spoczynku, po skończeniu i w ukrytym oknie nic się nie rusza, a przy wyłączonych animacjach stan pokazuje kształt albo znak.",
});
writeFileSync(path.join(here, "dist/awatary.html"), html); console.log(Math.round(html.length / 1024), "KB");
