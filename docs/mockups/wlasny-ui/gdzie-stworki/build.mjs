// node build.mjs [folder z Inter]. Wynik w dist/gdzie-stworki.html (jeden plik HTML bez zewnętrznych zasobów).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { GRADS, shapes } from "../awatary/avatars.mjs";
import { ALSO_NO, PLACES } from "./places.mjs";

const here = import.meta.dirname;
const root = path.resolve(here, "../../../..");
const read = (f) => readFileSync(path.join(here, f), "utf8");
const uri = (f, t) => `data:${t};base64,${readFileSync(f).toString("base64")}`;

const names = {
  obsidian: "Obsydian", zorza: "Noc", zachod: "Bursztyn", glebia: "Głębia",
  neon: "Łupek", tokyo: "Indygo", las: "Las", grafit: "Grafit",
  light: "Papier", mgla: "Mgła", sakura: "Piasek", kontrast: "Wysoki kontrast",
};
const role = (css, n) => css.match(new RegExp(`--${n}: ([^;]+)`))[1];

// 12 motywów Deska prosto z jednego źródła
const themes = [...readFileSync(path.join(root, "apps/desktop/src/styles/desk-proto.css"), "utf8").matchAll(/^\[data-theme="(\w+)"\] \{ --stage:.*$/gm)];

// Czcionka Inter (opcjonalny argument albo automatyczne wyszukanie w pnpm)
const fontCandidates = [
  process.argv[2],
  path.join(root, "node_modules/@fontsource/inter/files"),
  path.join(root, "apps/desktop/node_modules/@fontsource/inter/files"),
].filter(Boolean);
const fontDir = fontCandidates.find((d) => existsSync(path.join(d, "inter-latin-400-normal.woff2")));
const faceCss = fontDir
  ? ["400", "500", "600"].flatMap((w) => [
      ["latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"],
      ["latin-ext", "U+0100-02BA,U+1E00-1E9F"],
    ].map(([s, r]) => `@font-face{font-family:Inter;font-weight:${w};src:url(${uri(path.join(fontDir, `inter-${s}-${w}-normal.woff2`), "font/woff2")}) format("woff2");unicode-range:${r}}`)).join("\n")
  : "";

const grain = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="120" height="120" filter="url(#n)"/></svg>')}")`;

// Style Stworków (bez reguł strony z makiety 4)
const avatarsRaw = readFileSync(path.join(here, "../awatary/avatars.css"), "utf8");
const avatarsCore = avatarsRaw.split("/* ===== strona ===== */")[0];
const oldAvatarsCss = readFileSync(path.join(root, "apps/desktop/src/styles/avatars.css"), "utf8");

// Wstępna lista do skopiowania (zapisana też w HTML, żeby działała bez skryptu)
const initYes = PLACES.filter((p) => p.rec === "yes");
const initNo = PLACES.filter((p) => p.rec === "no");
const initText = [
  `Stworki w Desku — chcę (${initYes.length} z ${PLACES.length}):`,
  ...initYes.map((p) => `✓ ${p.num}. ${p.title}`),
  "",
  `Nie chcę (${initNo.length}):`,
  ...initNo.map((p) => `✕ ${p.num}. ${p.title}`),
].join("\n");

const subtabsHtml = (tabs) => tabs
  ? `<div class="subtabs-bar"><span class="muted">Podgląd stanu:</span><div class="subtabs" role="tablist" aria-label="${tabs[0]}">${tabs[1].map(([k, label], i) => `<button type="button" class="subtab" role="tab" data-sub="${k}" aria-selected="${!i}">${label}</button>`).join("")}</div></div>`
  : "";

const cardsHtml = PLACES.map((p) => `<article class="place" id="p-${p.id}" data-id="${p.id}" data-num="${p.num}" data-title="${p.title.replaceAll('"', "&quot;")}" data-rec="${p.rec}" data-want="${p.rec}">
  <div class="pl-head">
    <div class="pl-title-wrap">
      <div class="pl-top">
        <span class="pl-num">${p.num}</span>
        <h2>${p.title}</h2>
        <span class="badge ${p.rec === "yes" ? "is-yes" : "is-no"}">${p.rec === "yes" ? "Polecam" : "Odradzam"}</span>
      </div>
      <p class="pl-say">${p.summary}</p>
    </div>
    <div class="vote" role="group" aria-label="Decyzja dla: ${p.title}">
      <button type="button" data-choice="yes" aria-pressed="${p.rec === "yes"}">Chcę</button>
      <button type="button" data-choice="no" aria-pressed="${p.rec === "no"}">Nie chcę</button>
    </div>
  </div>
  ${p.whyNot ? `<p class="pl-why-no"><b>Dlaczego odradzam:</b> ${p.whyNot}</p>` : ""}
  ${subtabsHtml(p.tabs)}
  <div class="cmp">
    <section class="pane" aria-label="Dziś w Desku">
      <div class="pane-lbl"><span>Dziś w Desku</span></div>
      ${p.today}
    </section>
    <section class="pane is-new" aria-label="Ze Stworkiem">
      <div class="pane-lbl"><span>Ze Stworkiem</span><span class="pane-tag">${p.rec === "yes" ? "propozycja" : "podgląd, czemu nie"}</span></div>
      ${p.withStworek}
    </section>
  </div>
  <p class="pl-foot">${p.ruleNote}</p>
</article>`).join("\n");

const html = `<!doctype html>
<html lang="pl" data-theme="obsidian" data-v="a">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Własny UI: gdzie mieszkają Stworki</title>
<style>
${faceCss}
${themes.map((m) => m[0]).join("\n")}
:root{${shapes()}--grain:${grain}}
${oldAvatarsCss}
${avatarsCore}
${read("style.css")}
</style>
</head>
<body>
${GRADS}
<main>
  <header class="hero-head">
    <h1>Własny UI: gdzie mieszkają Stworki</h1>
    <p class="muted">12 miejsc w Desku z porównaniem „dziś” i „ze Stworkiem”. Wykorzystane są wyłącznie przyjęte Stworki — bez nowych postaci. Zaznacz, co chcesz w aplikacji, a na dole czeka gotowa lista do skopiowania.</p>
  </header>

  <div class="bar">
    <div class="bar-group">
      <div class="seg" role="group" aria-label="Filtr">
        <button type="button" class="pbtn" data-filter="all" aria-pressed="true">Wszystkie</button>
        <button type="button" class="pbtn" data-filter="rec" aria-pressed="false">Polecam (${initYes.length})</button>
        <button type="button" class="pbtn" data-filter="no-rec" aria-pressed="false">Odradzam (${initNo.length})</button>
        <button type="button" class="pbtn" data-filter="want" aria-pressed="false">Wybrane</button>
      </div>
      <a class="jump-pill" href="#podsumowanie">Lista: <b id="top-count">${initYes.length}/${PLACES.length}</b> ↓</a>
    </div>
    <div class="bar-group">
      <button type="button" class="pbtn is-pill" id="calm-toggle" title="Zatrzymuje wszystkie animacje na stronie">Zatrzymaj ruch</button>
      <div class="seg" role="group" aria-label="Jasność">
        <button type="button" class="pbtn" data-mode="dark" aria-pressed="true">Ciemny</button>
        <button type="button" class="pbtn" data-mode="light" aria-pressed="false">Jasny</button>
      </div>
      <div class="sw" role="group" aria-label="Motyw Deska">
        ${themes.map((m) => `<button type="button" data-id="${m[1]}" aria-label="${names[m[1]]}" title="${names[m[1]]}" aria-pressed="${m[1] === "obsidian"}" style="background:linear-gradient(135deg,${role(m[0], "canvas")} 50%,${role(m[0], "accent")} 50%)"></button>`).join("")}
      </div>
    </div>
  </div>

  <div class="rules-strip" aria-label="Zasady obecności Stworków">
    <b>Zasady:</b>
    <span><i></i>Stworek zawsze mówi o stanie albo pomaga</span>
    <span><i></i>Jeden duży naraz na ekranie</span>
    <span><i></i>W spoczynku stoi bez ruchu</span>
    <span><i></i>Nigdy nie zasłania treści ani przycisków</span>
    <span><i></i>Ruch tylko przez opacity i transform + reduced-motion</span>
  </div>

  <section class="places" aria-label="Lista 12 miejsc">${cardsHtml}</section>

  <section class="also-no" aria-label="Miejsca, których nie proponujemy">
    <h2>3 inne miejsca, gdzie Stworków w ogóle nie proponuję</h2>
    <div class="also-grid">
      ${ALSO_NO.map(([t, d]) => `<div class="also-card"><b>${t}</b><p>${d}</p></div>`).join("")}
    </div>
  </section>

  <section class="summary" id="podsumowanie" aria-label="Gotowa lista wybranych miejsc">
    <div class="sum-head">
      <div>
        <h2>Gotowa lista wybranych miejsc</h2>
        <p class="muted">Zmienia się od razu po kliknięciu „Chcę / Nie chcę”. Skopiuj i wklej w odpowiedzi.</p>
      </div>
      <div class="sum-counts">
        <span>Chcę: <b id="cnt-yes">${initYes.length}</b></span>
        <span>Nie chcę: <b id="cnt-no">${initNo.length}</b></span>
      </div>
    </div>
    <textarea id="pick-output" class="sum-text" readonly aria-label="Lista wybranych miejsc do skopiowania">${initText}</textarea>
    <div class="sum-acts">
      <button type="button" class="d-btn pri" id="copy-list">Kopiuj listę</button>
      <button type="button" class="d-btn" id="reset-rec">Przywróć zalecane</button>
      <button type="button" class="d-btn" id="pick-all">Zaznacz wszystko</button>
      <span id="copy-msg" class="sum-status" role="status" aria-live="polite"></span>
    </div>
  </section>
</main>
<script type="module">
${read("run.js")}
</script>
</body>
</html>`;

const distDir = path.join(here, "dist");
mkdirSync(distDir, { recursive: true });
const outFile = path.join(distDir, "gdzie-stworki.html");
writeFileSync(outFile, html);
console.log(outFile, Math.round(html.length / 1024), "KB", fontDir ? "(z Inter)" : "(bez Inter)");
