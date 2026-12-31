// Składa makietę w jeden plik: node build.mjs <folder z Inter> <folder ze zrzutami wzorów>
// Wynik trafia do dist/ (poza repo), bo zawiera zrzuty cudzych stron tylko do porównania.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { field, svg, I } from "./field.mjs";
const here = import.meta.dirname, root = path.resolve(here, "../../../..");
const [fonts, shots] = process.argv.slice(2);
const read = (f) => readFileSync(path.join(here, f), "utf8");
const uri = (f, type) => `data:${type};base64,${readFileSync(f).toString("base64")}`;

const proto = readFileSync(path.join(root, "apps/desktop/src/styles/desk-proto.css"), "utf8");
const themes = [...proto.matchAll(/^\[data-theme="(\w+)"\] \{ --stage:.*$/gm)];
const names = { obsidian: "Obsydian", zorza: "Noc", zachod: "Bursztyn", glebia: "Głębia", neon: "Łupek", tokyo: "Indygo", las: "Las", grafit: "Grafit", light: "Papier", mgla: "Mgła", sakura: "Piasek", kontrast: "Wysoki kontrast" };
const role = (css, n) => css.match(new RegExp(`--${n}: ([^;]+)`))[1];
const face = ["400", "500", "600"].flatMap((w) => [["latin", "U+0000-00FF,U+2000-206F,U+20AC"], ["latin-ext", "U+0100-02BA,U+1E00-1E9F"]].map(([s, r]) =>
  `@font-face{font-family:Inter;font-weight:${w};src:url(${uri(path.join(fonts, `inter-${s}-${w}-normal.woff2`), "font/woff2")}) format("woff2");unicode-range:${r}}`)).join("\n");

const ref = (file, title, what, url) => `<div>${shots && existsSync(path.join(shots, file)) ? `<img alt="${title}" src="${uri(path.join(shots, file), "image/jpeg")}">` : ""}<p><a href="${url}">${title}</a><br>${what}</p></div>`;
const st = [["rest", "Spoczynek"], ["type", "Piszesz"], ["listen", "Słucha"], ["think", "Myśli"], ["speak", "Mówi"], ["work", "Agent pracuje"], ["dict", "Dyktujesz"], ["mute", "Wyciszony"], ["files", "Pliki"], ["drop", "Upuszczanie"], ["improve", "Poprawia polecenie"], ["long", "Długi tekst"]];
const now = '<div class="step now" hidden><i style="background:var(--emerald)"></i>Claude pracuje…</div>';

const html = `<!doctype html><html lang="pl" data-theme="obsidian"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Własny UI 1: pole pisania</title><style>
${face}
${themes.map((m) => m[0]).join("\n")}
${read("page.css")}
${read("field.css")}
</style></head><body><main>
<header><h1>Własny UI 1: pole pisania</h1><p class="muted">Trzy różne pomysły na to samo pole. Wszystko działa: pisz, wyślij, włącz mikrofon albo rozmowę.</p></header>
<div class="bar"><div class="seg" role="group" aria-label="Wariant"><button class="pbtn" data-variant="a" aria-pressed="true">1. Zorza<span class="rec">polecam</span></button><button class="pbtn" data-variant="b">2. Rama</button><button class="pbtn" data-variant="c">3. Stworek</button></div>
<div class="themes"><div class="seg" role="group" aria-label="Jasność"><button class="pbtn" data-mode="dark" aria-pressed="true">Ciemny</button><button class="pbtn" data-mode="light">Jasny</button></div><div class="sw" role="group" aria-label="Motyw">${themes.map((m) => `<button data-id="${m[1]}" aria-label="${names[m[1]]}" title="${names[m[1]]}" style="background:linear-gradient(135deg,${role(m[0], "canvas")} 50%,${role(m[0], "accent")} 50%)"></button>`).join("")}</div></div></div>
<section class="stage"><div class="hold">${field("p1", "a")}</div><div class="states" role="group" aria-label="Stan pola">${st.map(([s, n]) => `<button class="pbtn" data-s="${s}" aria-pressed="${s === "type"}">${n}</button>`).join("")}</div><p class="say">Jest co wysłać: światło się podnosi, a przycisk wysyłania zapala.</p></section>
<div class="two" style="margin-top:20px"><section class="box"><p class="cap0"><b>Dziś w Desku</b><br><span class="muted">Ten sam stan, obecny wygląd</span></p><div class="today">${field("p2", "0", true)}</div></section>
<section class="box"><p class="cap0"><b>Z czego wzięty jest charakter</b><br><span class="muted">Zrzuty wzorów, które wskazałeś</span></p><div class="refs">
${ref("glow.jpg", "AffectUI, Writing Assistant", "światło od dołu karty: Zorza", "https://www.affectui.com/components/writing-assistant")}
${ref("classic.jpg", "AffectUI, Chat Composer", "karta w ramie: Rama", "https://www.affectui.com/components/chat-composer")}
${ref("orb.jpg", "UI Stacks, Voice orb", "żywa kula przy rozmowie: Stworek", "https://uistacks.dev/components/voice-orb")}
${ref("fish.jpg", "fish.ai", "mieniące się kształty z oczami: Stworek", "https://fish.ai/")}</div></section></div>
<h2>W prawdziwym otoczeniu</h2>
<div class="env"><section class="win" aria-label="Czat"><div class="hd">Wolna lista zamówień<span class="muted">sklep-demo</span></div><div class="msgs"><div class="me">Czemu lista zamówień tak długo się wczytuje?</div><div class="step"><i></i>Przeczytał 6 plików, uruchomił 2 polecenia</div><p>Lista pobiera wszystkie pozycje każdego zamówienia, choć pokazuje tylko ich liczbę. Przy 400 zamówieniach to 400 dodatkowych zapytań.</p><p>Mogę pobierać samą liczbę jednym zapytaniem. Zmiana dotyczy dwóch plików.</p>${now}</div><div class="foot">${field("p3", "a")}</div></section>
<section class="win tile" aria-label="Kafelek w Sesjach"><div class="hd"><span class="dotg on"></span>Testy koszyka<span class="muted">kafelek w Sesjach</span></div><div class="msgs"><div class="me">Dopisz test pustego koszyka.</div><p>Dodałem test. Pusty koszyk pokazuje teraz podpowiedź zamiast zera.</p>${now}</div><div class="foot">${field("p4", "a")}</div></section></div>
<h2>Co wybierasz</h2>
<div class="notes"><section class="box" ><b>1. Zorza (polecam)</b><p class="muted">Pole świeci od środka i od spodu. Kolor mówi, co się dzieje, a światło rusza się z głosem. Najwięcej charakteru, a tekst stoi na spokojnym tle.</p></section><section class="box"><b>2. Rama</b><p class="muted">Karta w ramie, folder i gałąź w środku. Gdy agent pracuje, światło obiega krawędź, a u góry wysuwa się pasek stanu. Najspokojniejszy.</p></section><section class="box"><b>3. Stworek</b><p class="muted">W polu mieszka żywa postać: zmienia kształt, gdy słucha, myśli, mówi i pracuje. Najbardziej osobisty, ale zabiera miejsce na tekst.</p></section></div>
<p class="muted" style="padding-top:16px">We wszystkich trzech zostają te same przyciski co dziś. Nowe jest to, że pole pokazuje, co agent robi i jak długo. Kolory pochodzą z Twoich 12 motywów. Gdy nic się nie dzieje, nic się nie rusza.</p>
</main><script type="module">
${read("run.js")}
</script></body></html>`;
mkdirSync(path.join(here, "dist"), { recursive: true });
writeFileSync(path.join(here, "dist/pole-pisania.html"), html);
console.log(themes.length, "motywów,", Math.round(html.length / 1024), "KB");
