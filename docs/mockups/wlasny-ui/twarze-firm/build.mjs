// bash pobierz.sh, potem node build.mjs <folder z Inter>. Znaki firm leżą w dist/ref (poza repo), wynik w dist/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { face, GRADS, shapes } from "../awatary/avatars.mjs";
import { page } from "../page.mjs";
import { card } from "../zgoda/consent.mjs";
import { mine, theirs } from "../wiadomosci/messages.mjs";
import { hosts, tree } from "../wiersz-sesji/rows.mjs";
import { look } from "./logos.mjs";
import { rows, scene } from "./scene.mjs";
const here = import.meta.dirname, read = (f) => readFileSync(path.join(here, f), "utf8"), code = (f) => read(f).replace(/^import .*$/gm, "").replace(/^export /gm, "");
/** Znaki jako zmienne CSS. Też dla innych makiet, które pokazują nowe twarze. */
export const marks = () => { const dir = path.join(here, "dist/ref"), u = (f) => `url("data:image/svg+xml;base64,${readFileSync(path.join(dir, f)).toString("base64")}")`, two = ["openai", "grok", "cursor", "opencode"], one = ["claude", "gemini", "antigravity", "mistral", "amp"]; if (!existsSync(path.join(dir, "claude.svg"))) throw new Error("Najpierw: bash pobierz.sh"); return `:root{${one.map((n) => `--lg-${n}:${u(`${n}.svg`)};`).join("")}${two.map((n) => `--lg-${n}:${u(`${n}-d.svg`)};`).join("")}}.light{${two.map((n) => `--lg-${n}:${u(`${n}-l.svg`)};`).join("")}}`; };
export const css = () => marks() + read("logos.css");
const RULES = [
  ["Claude", 2, "Zgoda na piśmie", "Znak tylko w materiałach, które Anthropic wcześniej zaakceptuje. Bez zmian koloru i proporcji.", "anthropic.com/legal/trademark-guidelines", "Paczka prasowa Anthropic, #D97757"],
  ["ChatGPT, Codex, Dot", 2, "Zgoda albo ich warunki", "Tylko gdy dotyczy usług OpenAI. Bez innych kolorów, tekstur i efektów. Przy wtyczkach radzą słowa zamiast logo.", "openai.com/brand", "Ikona strony openai.com, czarny albo biały"],
  ["Gemini", 2, "Tylko gdy to konieczne", "Google radzi zwykły tekst. Bez zmian znaku i bez własnych rysunków.", "partnermarketinghub.withgoogle.com", "Z zestawu lobe-icons, nie z plików Google"],
  ["Antigravity", 3, "Plik jest, zasad brak", "Strona prasowa daje znak, ale nie mówi, kto może go użyć. Obowiązują ogólne zasady Google.", "antigravity.google/press", "Plik ze strony prasowej"],
  ["Grok", 1, "Wolno, żeby wskazać usługę", "Tylko dokładnie taki, jak w ich pliku, i nie w nazwie aplikacji.", "x.ai/legal/brand-guidelines", "Z zestawu lobe-icons; przed budową podmienić na plik z x.ai"],
  ["OpenCode", 1, "Wolno narzędziom, które z nim działają", "Bez nowych kolorów, cieni, poświaty, obwódki i gradientu. Najmniej 16 na 20 px.", "opencode.ai/brand", "Pliki ze strony, jasny i ciemny"],
  ["Mistral", 1, "Partnerzy mogą używać", "Bez przekolorowania, ramki i kolorowego tła.", "mistral.ai/brand", "Z zestawu lobe-icons, bo paczka nie dała się pobrać"],
  ["Cursor", 3, "Pliki są, zasad brak", "Strona mówi tylko, jak pisać nazwę.", "cursor.com/brand", "Paczka marki, jasny #26251E i ciemny #EDECEC"],
  ["Amp", 3, "Pliki są, zasad brak", "Paczka prasowa bez warunków.", "ampcode.com/press-kit", "Ikona aplikacji ze strony"],
  ["Kiro", 0, "Logo zabronione", "Zasady AWS: zwykły tekst, bez logo.", "aws.amazon.com/trademark-guidelines", "Litery"],
  ["GitHub Copilot", 0, "Wycofane logo", "GitHub nie ma już osobnego logo Copilota.", "brand.github.com/foundations/logo", "Litery"],
  ["Devin, Aider", 0, "Plik się nie nadaje", "Devin ma tylko czarny znak, niewidoczny w ciemnym motywie. Aider ma sam napis.", "devin.ai/brand, aider.chat", "Litery"],
  ["Cline, Droid, Goose, Kimi, Qwen, Crush, Continue, Auggie", 3, "Nie znalazłem zasad", "Bez oficjalnych warunków nie zgaduję.", "strony producentów", "Litery"],
];
if (process.argv[1] === import.meta.filename) {
  mkdirSync(path.join(here, "dist"), { recursive: true }); look("0");
  const old = ["claude", "codex", "gemini", "antigravity", "grok", "cursor", "opencode", "mistral"].map((k) => `<div>${face(k, 40, "rest", true)}${{ claude: "Claude", codex: "Codex", gemini: "Gemini", antigravity: "Antigravity", grok: "Grok", cursor: "Cursor", opencode: "OpenCode", mistral: "Vibe" }[k]}</div>`).join("");
  look("b");
  const m = { sel: "lista", hover: "", shut: new Set(), over: {} };
  const env = `<div class="fm-side" data-v="a"><div class="t t-tree" data-look="a" data-fm-tree>${tree(hosts("day"), m)}</div></div><div class="fm-talk"><div data-v="a" class="m">${mine("Czemu lista zamówień tak długo się wczytuje?", "21:33")}</div><div data-fm-who></div><section class="z" data-v="a"><div class="box0">${card("command")}</div></section></div>`;
  const part = (n, t) => `<div><p><b>${n}</b><br>${t}</p></div>`;
  let html = page({
    fonts: process.argv[2], title: "Własny UI: twarze firm, od Claude", lead: "Jak Desk pokazuje Claude, ChatGPT, Gemini i innych. Wybierz kierunek u góry i stan na dole.",
    css: ["../pole-pisania/page.css", "../wiadomosci/messages.css", "../awatary/avatars.css", "../wiersz-sesji/rows.css", "../zgoda/consent.css"].map(read).join("") + `:root{${shapes()}}` + css(),
    js: code("../awatary/avatars.mjs") + code("logos.mjs") + code("scene.mjs") + code("../wiersz-sesji/rows.mjs") + read("run.js"),
    variants: [["b", "Samo logo"], ["a", "Stworek w kolorze marki"], ["0", "Dziś"]], start: "rest",
    states: [["rest", "Spokój"], ["think", "Myśli"], ["work", "Pracuje"], ["bg", "W tle"], ["listen", "Słucha"], ["speak", "Mówi"], ["wait", "Czeka"], ["done", "Gotowe"], ["err", "Błąd"], ["sleep", "Śpi"]],
    say: "", stage: `<div data-fm-stage data-dir="b" data-v="a">${scene("rest", "b")}</div>`, today: `<div class="today" data-v="a"><div class="fm-old">${old}</div></div>`, todayNote: "Nasze własne rysunki w obcych kolorach: Codex jest turkusowy, a Claude czerwono-różowy",
    refs: part("Logo zostaje takie, jak dała je firma", "bez poświaty, przekolorowania, oczu i ruchu") + part("Stan stoi w rogu, obok logo", "kółko pracuje, wykrzyknik czeka, ptaszek gotowe; każdy ma inny kształt, więc nie trzeba koloru") + part("Boty zostają Stworkami", "ciało i oczy ma tylko bot, więc nie pomylisz go z firmą"),
    envTitle: "W liście sesji, w rozmowie i przy zgodzie", env,
    notes: [["Samo logo", "Od razu widać, kto to jest, i jest najbliżej zasad marek. Agenci przestają być Stworkami; zostają nimi boty."], ["Stworek w kolorze marki", "Bliżej tego, co już masz. Ale logo jest wtedy białe i na kolorowej bryle, a tego OpenAI, Mistral i OpenCode wprost zabraniają."]],
    foot: "„Dziś” to tylko porównanie, nie propozycja. Światło w wierszu sesji, w wiadomości i w polu pisania idzie za kolorem firmy: Claude koralowe, Gemini niebieskie, ChatGPT, Grok i Cursor srebrne.",
  });
  const table = `<h2>Czy wolno użyć tych znaków</h2><div class="box"><table class="fm-rules"><thead><tr><th>Firma</th><th>Zgoda</th><th>Co mówią</th><th>Źródło zasad</th><th>Skąd znak w makiecie</th></tr></thead><tbody>${RULES.map(([n, k, w, t, u, f]) => `<tr><td>${n.length > 24 ? n.replace(/, /g, ",<br>") : n}</td><td><em data-k="${k}">${w}</em></td><td>${t}</td><td>${u}</td><td>${f}</td></tr>`).join("")}</tbody></table><p class="muted" style="padding-top:12px">To streszczenie ich stron z 29.12.2026, nie porada prawna. Desk jest publiczny, więc przed wydaniem trzeba zdecydować, co z firmami, które wymagają zgody. Do tego czasu mogą mieć litery, jak Kiro.</p></div>`;
  html = html.replace('<section class="stage"><div class="hold">', `${GRADS}<section class="stage"><div class="hold fm">`).replace('<div class="env">', '<div class="env fm" data-dir="b">').replace("Z czego wzięty jest charakter", "Trzy zasady").replace("Zrzuty wzorów, które wskazałeś", "Kierunek, który polecam").replace('<h2>Co wybierasz</h2><div class="notes">', `${table}<h2>Co wybierasz</h2><div class="notes two0">`);
  writeFileSync(path.join(here, "dist/twarze-firm.html"), html); console.log(Math.round(html.length / 1024), "KB", rows.length);
}
