// node build.mjs <folder z plikami Inter>. Wynik w dist/ (poza repo).
// Kolory, ruch i wygląd „dziś” są czytane z kodu Deska, nie przepisane.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { overlay, SAID, today } from "./parts.mjs";

const here = import.meta.dirname, root = path.resolve(here, "../../../..");
const read = (f) => readFileSync(path.join(here, f), "utf8"), desk = (f) => readFileSync(path.join(root, f), "utf8");
const cut = (text, from, to) => { const a = text.indexOf(from), b = text.indexOf(to, a); if (a < 0 || b < 0) throw new Error(`Brak „${from}” w kodzie Deska`); return text.slice(a, b); };
const font = (w, s, range) => `@font-face{font-family:Inter;font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(path.join(process.argv[2], `inter-${s}-${w}-normal.woff2`)).toString("base64")}) format("woff2");unicode-range:${range}}`;
const fonts = [400, 500, 600].flatMap((w) => [font(w, "latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"), font(w, "latin-ext", "U+0100-02BA,U+1E00-1E9F")]).join("\n");
const now = [
  cut(desk("apps/desktop/src/styles/shell.css"), ".fn-hold-pill {", "@media (prefers-reduced-motion"),
  desk("apps/desktop/src/styles/bar.css").replace(/^html, body \{.*$/m, ""),
].join("\n");
const css = [fonts, desk("packages/ui/src/styles/tokens.css"), cut(desk("packages/ui/src/styles/motion.css"), ":root {", "/* The state in"), "button{font:inherit;color:inherit;background:none;border:0}h2{font-weight:inherit}", now, read("page.css"), read("overlay.css")].join("\n");
const js = read("parts.mjs").replace(/^export /gm, "") + read("run.js");

const o = { os: "mac", enter: false, copy: false, text: SAID, secs: 4 };
const seg = (label, inner) => `<div class="pseg" role="group" aria-label="${label}">${inner}</div>`;
const states = [["start", "Włączam mikrofon"], ["listen", "Słucham"], ["long", "Długi tekst"], ["pause", "Pauza w mówieniu"], ["work", "Rozpoznaję"], ["done", "Wpisano"], ["copied", "Tylko schowek"], ["unheard", "Nie dosłyszałem"], ["nomic", "Brak zgody"], ["nodev", "Brak mikrofonu"], ["pass", "Pole hasła"]];
const sw = (key, label) => `<button type="button" class="sw" role="switch" aria-checked="false" aria-label="${label}" data-opt="${key}"></button>`;
const row = (title, text, control, fresh = true) => `<div class="row"><div><b>${title}</b>${fresh ? '<span class="new">nowe</span>' : ""}<p>${text}</p></div>${control}</div>`;
const one = `<div class="dk" data-host="bar" data-st="listen" data-theme="obsidian">${overlay("listen", o)}</div>`;

const html = `<!doctype html><html lang="pl" data-theme="obsidian" data-os="mac"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Własny UI 10: nakładka dyktowania</title><style>${css}</style></head><body><main>
<header><h1>Własny UI 10: nakładka dyktowania</h1><p class="muted">Od naciśnięcia klawisza do potwierdzenia, że tekst jest na miejscu. Przytrzymaj przycisk pod ekranem albo klikaj stany.</p></header>
<div class="tools">${seg("Wariant", '<button class="pbtn" data-host-pick="bar" aria-pressed="true">1. Pasek u góry<span class="rec">polecam</span></button><button class="pbtn" data-host-pick="pill" aria-pressed="false">2. Pigułka na dole</button>')}${seg("Motyw", '<button class="pbtn" data-mode="obsidian" aria-pressed="true">Ciemny</button><button class="pbtn" data-mode="light" aria-pressed="false">Jasny</button>')}${seg("System", '<button class="pbtn" data-os="mac" aria-pressed="true">Mac</button><button class="pbtn" data-os="win" aria-pressed="false">Windows</button><button class="pbtn" data-os="linux" aria-pressed="false">Linux (X11)</button>')}</div>
<section class="scene" data-host="bar" data-os="mac" aria-label="Ekran komputera"><div class="notch"></div><div class="app"><div class="app-h">Komunikator, kanał „zamówienia”</div><div class="app-m"><p>Kiedy wyjedzie zamówienie na szafę?</p><p class="me sent" hidden></p></div><div class="app-f"><span class="caret"></span><span class="ph">Napisz wiadomość</span></div></div><div class="host">${one}</div></section>
<div class="line"><button type="button" class="pbtn go hold">Przytrzymaj jak <span class="hold-key">Fn</span></button><button type="button" class="pbtn play">Odtwórz całość</button><span class="muted">Enter po wpisaniu</span>${sw("enter", "Enter po wpisaniu")}<span class="muted">Kopia w schowku</span>${sw("copy", "Kopia w schowku")}</div>
<div class="line">${seg("Stan", states.map(([s, n]) => `<button class="pbtn" data-s="${s}" aria-pressed="${s === "listen"}">${n}</button>`).join(""))}</div><p class="say"></p>
<h2>Dziś i po zmianie, ten sam stan</h2>
<div class="two"><section class="box"><h3>Dziś</h3><p class="muted">Dwie nakładki naraz, pięć kresek, bez czasu i bez potwierdzenia</p><div class="side now">${today("listen", o)}</div></section><section class="box"><h3>Po zmianie</h3><p class="muted">Jedna nakładka: fala głosu, czas, miejsce docelowe, wynik</p><div class="side new-look">${one}</div></section></div>
<h2>Ustawienia, karta „Dyktowanie”</h2>
<div class="set">${row("Globalne dyktowanie wszędzie", "Dyktuj w dowolnej aplikacji. Tekst pojawi się w miejscu kursora.", '<button type="button" class="sw glob" role="switch" aria-checked="true" aria-label="Globalne dyktowanie wszędzie"></button>', false)}${row("Enter po wpisaniu", "Od razu wysyła wiadomość w komunikatorze, a w terminalu uruchamia polecenie. Przy dłuższym dyktowaniu Enter jest jeden, na końcu.", sw("enter", "Enter po wpisaniu"))}${row("Zostaw kopię w schowku", "Podyktowany tekst możesz wkleić drugi raz. Zastępuje to, co było w schowku. Hasła nigdy tam nie trafiają.", sw("copy", "Zostaw kopię w schowku"))}${row("Mikrofon po dyktowaniu", "„Jeszcze 20 s” łapie początek następnego zdania, ale przez ten czas świeci pomarańczowa kropka macOS.", `<div class="pseg pick" role="group" aria-label="Mikrofon po dyktowaniu"><button class="pbtn" data-rest="off" aria-pressed="true">Od razu wyłącz</button><button class="pbtn" data-rest="20" aria-pressed="false">Jeszcze 20 s</button></div>`)}</div>
<h2>Co wybierasz</h2>
<div class="notes"><section class="box"><h3>1. Pasek u góry (polecam)</h3><p>Wyrasta z wcięcia, tam gdzie Desk odzywa się już dziś. Nie zasłania pola, w które piszesz. Zostaje czarny także w jasnym motywie, bo łączy się z wcięciem.</p></section><section class="box"><h3>2. Pigułka na dole</h3><p>Bliżej miejsca pisania i w kolorach motywu. Może zasłonić pole wiadomości albo Dock, a Desk miałby wtedy dwa miejsca, z których się odzywa.</p></section><section class="box"><h3>W obu wariantach</h3><p>Nakładka jest jedna, także gdy Desk jest na wierzchu. Nie zabiera klawiatury. Podpis pokazuje prawdziwy klawisz: Fn na Macu, Prawy Ctrl na Windowsie i Linuksie.</p></section></div>
</main><script type="module">${js}</script></body></html>`;
mkdirSync(path.join(here, "dist"), { recursive: true });
writeFileSync(path.join(here, "dist/dyktowanie.html"), html);
console.log(Math.round(html.length / 1024), "KB");
