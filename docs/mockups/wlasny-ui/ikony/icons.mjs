// Makieta „Własny UI: ikony, które się rozumie, od Claude”.
// Spójna 1:1 z makietą „jedno wejście do ustawień” oraz z przyjętymi częściami 1–8 (Zorza, Nić, Latarnia, Stworki, Gałązka, Tafla, Latarenki).
const iSvg = (d, s = 16, w = 1.75) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
export const ID = {
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16 16l5 5",
  home: "m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  // Nowe, wyraźnie różne ikony lewego paska (zgodne z ustawienia-wejscie)
  sessions: "M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 9l3 3-3 3M13 15h4",
  chat: "M21 14a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  mockups: "M4 4h16v12H4zM8 20h8M12 16v4M8 9h4M8 12h8",
  bot: "M5 8a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3zM12 2v3M9 12h.01M15 12h.01M9 16h6",
  bell: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0",
  layers: "m12 3 9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5",
  sliders: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4a2 2 0 1 0 0 4 2 2 0 1 0 0-4M9 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4M17 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4",
  // Stare mylące ikony
  oldSess: "M3 3h7v10H3zM14 3h7v6h-7zM14 13h7v8h-7zM3 17h7v4H3z",
  oldMock: "M3 3h18v7H3zM3 14h9v7H3zM16 14h5v7h-5z",
  oldGrid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  oldGear: "M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  // Pasek górny, Zorza, Gałązka, Panel prawy
  sideL: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 3v18",
  sideR: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM15 3v18",
  split: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 3v18",
  plus: "M12 5v14M5 12h14",
  x: "m6 6 12 12M6 18 18 6",
  clock: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l4 2",
  diff: "M12 3v14M5 10h14M5 21h14",
  clip: "m20 11-9.2 9.2a5.66 5.66 0 0 1-8-8l9.1-9.1a4 4 0 1 1 5.7 5.7l-9.1 9.1a2 2 0 0 1-2.8-2.8l8.4-8.4",
  shield: "M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z",
  loop: "m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3",
  swarm: "M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6M4.5 3a2 2 0 1 0 0 4 2 2 0 1 0 0-4M19.5 3a2 2 0 1 0 0 4 2 2 0 1 0 0-4M4.5 17a2 2 0 1 0 0 4 2 2 0 1 0 0-4M19.5 17a2 2 0 1 0 0 4 2 2 0 1 0 0-4M6 6.4 9.8 9.9M18 6.4 14.2 9.9M6 17.6 9.8 14.1M18 17.6 14.2 14.1",
  mic: "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3",
  waves: "M5 10v4M9 6v12M13 9v6M17 5v14M21 10v4",
  up: "M12 19V5m-6 6 6-6 6 6",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  globe: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M2 12h20M12 2a14 14 0 0 1 0 20M12 2a14 14 0 0 0 0 20",
  book: "M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2zM8 7h6M8 11h6",
  note: "M5 4h14v12l-4 4H5zM15 16v4M9 9h6M9 13h4",
  brain: "M9.5 4A3.5 3.5 0 0 0 6 7.5a3 3 0 0 0-2 2.8 3 3 0 0 0 1 5.2A3.5 3.5 0 0 0 8.5 20H11V4zM14.5 4A3.5 3.5 0 0 1 18 7.5a3 3 0 0 1 2 2.8 3 3 0 0 1-1 5.2A3.5 3.5 0 0 1 15.5 20H13V4z",
  git: "M6 3v12M18 9a9 9 0 0 1-9 9M6 18a2.5 2.5 0 1 0 0 .01M18 6a2.5 2.5 0 1 0 0 .01",
  dots: "M5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0m6.5 0a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0m6.5 0a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0",
  max: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  chev: "m6 9 6 6 6-6",
  copy: "M9 9h11v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
  play: "m6 4 14 8-14 8z",
  pen: "m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z",
  trash: "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14",
};

const tipBtn = (ic, label, key, showWord, cls = "", extra = "") =>
  `<button type="button" class="k-b ic-btn${showWord ? " has-w" : ""} ${cls}" data-kind="${showWord ? "quiet" : "icon"}" data-tip="${label}${key ? ` · ${key}` : ""}" aria-label="${label}" ${extra}>${iSvg(ID[ic], 15)}${showWord ? `<span>${label}</span>` : ""}<span class="ic-pop" role="tooltip"><b>${label}</b>${key ? `<kbd>${key}</kbd>` : ""}</span></button>`;

function placeRail(look) {
  const mode = look === "a" ? "sub" : look === "b" ? "thin" : "wide";
  const oldItems = [
    ["search", "Szukaj"], ["home", "Start"], ["oldSess", "Sesje", "bad"], ["chat", "Rozmowy"], ["oldMock", "Makiety", "bad"], ["bot", "Boty"],
    ["sep"], ["bell", "Powiadomienia"], ["oldGrid", "Więcej", "bad"], ["ring", "Pierwsze kroki", "bad"], ["sliders", "Opcje"],
  ];
  const newItems = [
    ["search", "Szukaj", "⌘P"], ["sep"], ["home", "Start", ""], ["sessions", "Sesje", "⌘1–9", true], ["chat", "Rozmowy", "⌘R"], ["mockups", "Makiety", "⌘⌥M"], ["bot", "Boty", "⌘⌥B"],
    ["sep"], ["bell", "Dzwonek", ""], ["layers", "Ekrany", ""], ["sliders", "Ustawienia", "⌘O"],
  ];
  const oldCol = `<div class="ic-rail is-old">${oldItems.map(([ic, n, fl]) => ic === "sep" ? '<i class="ic-sep"></i>' : ic === "ring" ? `<span class="ic-orb is-bad" title="${n}"><i class="ic-ring"></i></span>` : `<span class="ic-orb${fl ? " is-bad" : ""}" title="${n}">${iSvg(ID[ic], 16)}</span>`).join("")}</div>`;
  const newCol = `<div class="ic-rail is-${mode}">${newItems.map(([ic, n, k, on]) => ic === "sep" ? '<i class="ic-sep"></i>' : `<button type="button" class="ic-rk${on ? " is-on" : ""}" aria-label="${n}">${iSvg(ID[ic], 16)}<span>${n}</span><span class="ic-pop" role="tooltip"><b>${n}</b>${k ? `<kbd>${k}</kbd>` : ""}</span></button>`).join("")}</div>`;
  return `<div class="ic-cmp">
    <div class="ic-col"><h4>Dziś — 10 gołych ikon, 3 podobne siatki</h4><div class="ic-rail-demo">${oldCol}<div class="ic-why"><p><b class="ic-bad">3 podobne siatki</b>: Sesje, Makiety i „Więcej” wyglądają prawie tak samo.</p><p><b class="ic-bad">Gołe kółko</b>: Pierwsze kroki bez podpisu wyglądają jak kółko ładowania.</p><p>Dymek pokazuje się tylko myszką (nie działa z klawiatury).</p></div></div></div>
    <div class="ic-col"><h4>Po zmianie — ${look === "a" ? "podpisy pod ikoną (76 px)" : look === "b" ? "różne kształty + dymek (56 px)" : "pełne podpisy obok (164 px)"}</h4><div class="ic-rail-demo">${newCol}<div class="ic-why"><p><b>3 różne kształty</b>: Sesje (okno z <code>&gt;_</code>), Makiety (ekran), Ekrany (warstwy).</p><p><b>Jedno wejście</b> „Ustawienia” z podpisem na dole — spójne z makietą ustawień.</p><p>Najedź lub przejdź Tabem: dymek pokazuje nazwę i skrót.</p></div></div></div>
  </div>`;
}

function placeTopbar(look) {
  const full = look === "c";
  const oldBar = `<div class="ic-bar">
    <span class="ic-orb is-bad" title="Ukryj drzewo">${iSvg(ID.sideL, 15)}</span>
    <span class="ic-tab is-on">Kolejka webhooków <i>×</i></span>
    <span class="ic-orb" title="Nowa karta">${iSvg(ID.plus, 15)}</span>
    <i class="ic-grow"></i>
    <span class="ic-orb is-bad" title="Historia sesji">${iSvg(ID.clock, 15)}</span>
    <span class="ic-pill">${iSvg(ID.diff, 14)} Zmiany</span>
    <span class="ic-orb is-bad" title="Druga sesja obok">${iSvg(ID.split, 15)}</span>
    <span class="ic-orb is-bad" title="Ustawienia widoku">${iSvg(ID.oldGear, 15)}</span>
  </div>`;
  const newBar = `<div class="ic-bar">
    ${tipBtn("sideL", "Ukryj pasek", "⌘S", full)}
    <span class="ic-tab is-on">Kolejka webhooków ${tipBtn("x", "Zamknij kartę", "", false, "ic-mini")}</span>
    ${tipBtn("plus", "Nowa karta", "⌘D", full)}
    <i class="ic-grow"></i>
    ${tipBtn("clock", "Historia", "", true)}
    ${tipBtn("diff", "Zmiany", "⌘⇧D", true)}
    ${tipBtn("split", "Obok", "", true)}
    ${tipBtn("sliders", "Widok sesji", "", true)}
  </div>`;
  return `<div class="ic-stack">
    <div class="ic-col"><h4>Dziś — 3 podobne prostokąty, zegar jak „Cofnij” i koło zębate</h4>${oldBar}<p class="ic-note">W jednym pasku stoją koło siebie prostokąt z kreską (Ukryj drzewo) i prostokąt z kreską (Druga sesja obok), zegar bez podpisu oraz koło zębate inne niż suwaki w Ustawieniach.</p></div>
    <div class="ic-col"><h4>Po zmianie — krótkie podpisy na niejasnych akcjach, jedna ikona suwaków</h4>${newBar}<p class="ic-note">Powszechnie znane (+, ×) zostają samymi ikonami z szybkim dymkiem. Historia, Zmiany, Obok i Widok sesji mówią wprost, co robią.</p></div>
  </div>`;
}

function placeComposer(look) {
  const full = look === "c";
  const oldZ = `<div class="ic-zorza">
    <div class="ic-zph">Zapytaj o cokolwiek, @ plik albo / polecenie</div>
    <div class="ic-zrow">
      <span class="ic-orb is-bad" title="Dodaj plik, skill albo narzędzie">${iSvg(ID.plus, 15)}</span>
      <span class="ic-orb is-bad" title="Załącz plik albo obrazek">${iSvg(ID.clip, 15)}</span>
      <span class="ic-pill">${iSvg(ID.shield, 14)} Pytaj o zgodę</span>
      <span class="ic-pill">${iSvg(ID.loop, 14)} Wytrwały</span>
      <span class="ic-pill">${iSvg(ID.swarm, 14)} Rój</span>
      <i class="ic-grow"></i>
      <span class="ic-pill">Opus 5.6 ⌄</span>
      <span class="ic-pill">34%</span>
      <span class="ic-orb" title="Dyktuj">${iSvg(ID.mic, 15)}</span>
      <span class="ic-orb is-bad" title="Rozmowa głosowa na żywo">${iSvg(ID.waves, 15)}</span>
      <span class="ic-send">${iSvg(ID.up, 15)}</span>
    </div>
  </div>`;
  const newZ = `<div class="ic-zorza">
    <div class="ic-zph">Zapytaj o cokolwiek, @ plik albo / polecenie</div>
    <div class="ic-zrow">
      ${tipBtn("plus", "Dodaj", "", full || look === "a")}
      <span class="ic-pill">${iSvg(ID.shield, 14)} Pytaj o zgodę</span>
      <span class="ic-pill">${iSvg(ID.loop, 14)} Wytrwały</span>
      <span class="ic-pill">${iSvg(ID.swarm, 14)} Rój</span>
      <i class="ic-grow"></i>
      <span class="ic-pill">Opus 5.6 ⌄</span>
      <span class="ic-pill">34%</span>
      ${tipBtn("mic", "Dyktuj", "", full)}
      ${tipBtn("waves", "Na żywo", "", true)}
      <button type="button" class="ic-send" aria-label="Wyślij">${iSvg(ID.up, 15)}<span class="ic-pop" role="tooltip"><b>Wyślij</b><kbd>↵</kbd></span></button>
    </div>
  </div>`;
  return `<div class="ic-stack">
    <div class="ic-col"><h4>Dziś — „+” dubluje spinacz, a 5 kresek wygląda jak equalizer</h4>${oldZ}<p class="ic-note">Pierwsza pozycja w „+” to też Załącznik. Ikona pięciu kresek obok mikrofonu bez podpisu nie mówi, że zaczyna rozmowę głosową na żywo.</p></div>
    <div class="ic-col"><h4>Po zmianie — jedno „+ Dodaj” i podpis „Na żywo” (układ Zorzy bez zmian)</h4>${newZ}<p class="ic-note">Układ przyjętej Zorzy zostaje nienaruszony: znika zdublowany spinacz (załącznik jest w „+ Dodaj” i przez wklejenie/przeciągnięcie), a rozmowa na żywo dostaje krótki podpis.</p></div>
  </div>`;
}

function placeRight(look) {
  const mode = look === "c" ? "wide" : "sub";
  const oldR = `<div class="ic-rpanel is-old">
    <span class="ic-orb is-bad" title="Panel plików">${iSvg(ID.sideR, 16)}</span>
    <span class="ic-orb is-bad" title="Przeglądarka">${iSvg(ID.globe, 16)}</span>
    <span class="ic-orb is-bad" title="Pamięć projektu">${iSvg(ID.brain, 16)}</span>
    <span class="ic-orb is-bad" title="Notatka sesji">${iSvg(ID.note, 16)}</span>
    <span class="ic-orb is-bad" title="Git">${iSvg(ID.git, 16)}</span>
  </div>`;
  const items = [
    ["folder", "Pliki", "⌘⌥F"],
    ["globe", "Strona", "⌘W"],
    ["book", "Pamięć", ""],
    ["note", "Notatka", ""],
    ["git", "Git", ""],
  ];
  const newR = `<div class="ic-rpanel is-${mode}">${items.map(([ic, n, k]) => `<button type="button" class="ic-rk" aria-label="${n}">${iSvg(ID[ic], 16)}<span>${n}</span><span class="ic-pop" role="tooltip"><b>${n}</b>${k ? `<kbd>${k}</kbd>` : ""}</span></button>`).join("")}</div>`;
  return `<div class="ic-cmp">
    <div class="ic-col"><h4>Dziś — 5 gołych ikon na prawej krawędzi</h4><div class="ic-rail-demo">${oldR}<div class="ic-why"><p><b class="ic-bad">Prostokąt z kreską</b> otwiera Pliki (trzecia taka sama ikona na jednym ekranie!).</p><p><b class="ic-bad">Mózg i kartka</b> nie mówią bez najechania, że to Pamięć projektu i Notatka sesji.</p></div></div></div>
    <div class="ic-col"><h4>Po zmianie — ikona folderu dla Plików i krótkie podpisy</h4><div class="ic-rail-demo">${newR}<div class="ic-why"><p><b>Folder = Pliki</b> (zamiast prostokąta paska), <b>Książka = Pamięć</b> (zamiast mózgu).</p><p>Każdy przycisk ma krótki podpis, więc od razu widać, co otwiera panel po prawej.</p></div></div></div>
  </div>`;
}

function placeRows(look) {
  const full = look === "c";
  const oldTile = `<div class="ic-tile">
    <b>acme-crm · Kolejka webhooków</b><i class="ic-grow"></i>
    <span class="ic-orb is-bad" title="Czat">${iSvg(ID.chat, 13)}</span>
    <span class="ic-orb is-bad" title="Terminal">${iSvg(ID.sessions, 13)}</span>
    <span class="ic-orb is-bad" title="Siatka">${iSvg(ID.oldGrid, 13)}</span>
    <span class="ic-orb is-bad" title="Zwiń">${iSvg(ID.chev, 13)}</span>
    <span class="ic-orb is-bad" title="Powiększ">${iSvg(ID.max, 13)}</span>
    <span class="ic-orb" title="Więcej opcji">${iSvg(ID.dots, 13)}</span>
    <span class="ic-orb" title="Zamknij projekt">${iSvg(ID.x, 13)}</span>
  </div>`;
  const newTile = `<div class="ic-tile">
    <b>acme-crm · Kolejka webhooków</b><i class="ic-grow"></i>
    ${tipBtn("max", "Powiększ", "", full)}
    ${tipBtn("dots", "Więcej", "", true, "", 'data-ic-more')}
    ${tipBtn("x", "Zamknij", "", false)}
  </div>
  <div class="k-menu ic-tmenu" role="menu">
    <button type="button" class="k-it" role="menuitem">${iSvg(ID.chat, 14)}<span>Przełącz na Czat</span></button>
    <button type="button" class="k-it" role="menuitem">${iSvg(ID.sessions, 14)}<span>Przełącz na Terminal</span></button>
    <button type="button" class="k-it" role="menuitem">${iSvg(ID.chev, 14)}<span>Zwiń kafelek</span></button>
    <div class="k-ln"></div>
    <button type="button" class="k-it" role="menuitem" data-bad>${iSvg(ID.trash, 14)}<span>Zamknij projekt</span></button>
  </div>`;
  return `<div class="ic-stack">
    <div class="ic-col"><h4>Dziś — 7 gołych ikon w nagłówku kafelka sesji (w siatce)</h4>${oldTile}<p class="ic-note">W nagłówku kafelka stoją obok siebie 3 ikony trybu, zwiń, powiększ, trzy kropki i krzyżyk. Wiersze Gałązki i Botów zostają czyste: + i × są uniwersalne.</p></div>
    <div class="ic-col"><h4>Po zmianie — rzadkie czynności w menu „Więcej” z nazwami</h4>${newTile}<p class="ic-note">Na wierzchu zostają tylko powszechne akcje i podpisane „Więcej” z pełnymi nazwami w środku. Przy najechaniu na wiersz bota (▶ ✎ 🗑) każda ikona dostaje szybki dymek z nazwą.</p></div>
  </div>`;
}

function placeTooltips() {
  return `<div class="ic-stack">
    <div class="ic-col"><h4>Zasada: dymek uzupełnia ikony powszechnie znane, nie ratuje niejasnych</h4>
      <div class="ic-tip-grid">
        <div class="ic-tip-box"><div class="ic-tip-lbl">Sama ikona + szybki dymek (mysz i Tab)</div><div class="ic-tip-4">
          <div>${tipBtn("search", "Szukaj", "⌘P", false, "is-show")}</div>
          <div>${tipBtn("plus", "Nowa", "⌘D", false, "is-show")}</div>
          <div>${tipBtn("copy", "Kopiuj", "⌘C", false, "is-show")}</div>
          <div>${tipBtn("x", "Zamknij", "Esc", false, "is-show")}</div>
        </div></div>
        <div class="ic-tip-box"><div class="ic-tip-lbl">Zawsze z podpisem (nawet gdyby był dymek)</div><div class="ic-tip-row">
          ${tipBtn("clock", "Historia", "", true)}
          ${tipBtn("split", "Obok", "", true)}
          ${tipBtn("sliders", "Widok sesji", "", true)}
          ${tipBtn("waves", "Na żywo", "", true)}
        </div></div>
      </div>
      <p class="ic-note">Wszystkie 9 przycisków ze spisu, którym dziś brakuje <code>title</code> (m.in. czyszczenie filtra botów bez <code>aria-label</code>, zapis nazwy rozmowy, odświeżanie panelu plików), dostaje polski dymek i dostępność z klawiatury.</p>
    </div>
  </div>`;
}

export function renderPlace(m) {
  const fn = { rail: placeRail, topbar: placeTopbar, composer: placeComposer, right: placeRight, rows: placeRows, tooltips: placeTooltips }[m.place] || placeRail;
  return `<div class="ic-stage k" data-look="a">${fn(m.look)}</div>`;
}

export function narrowDemo() {
  return `<div class="ic-narrow k" data-look="a">
    <div class="ic-nrail">
      ${[["search", "Szukaj"], ["home", "Start"], ["sessions", "Sesje", true], ["chat", "Rozmowy"], ["mockups", "Makiety"], ["bot", "Boty"], ["sep"], ["bell", "Dzwonek"], ["layers", "Ekrany"], ["sliders", "Ustawienia"]].map(([ic, n, on]) =>
        ic === "sep" ? '<i class="ic-sep"></i>' : `<button type="button" class="ic-rk${on ? " is-on" : ""}" aria-label="${n}">${iSvg(ID[ic], 16)}<span class="ic-pop" role="tooltip"><b>${n}</b></span></button>`
      ).join("")}
    </div>
    <div class="ic-nmain">
      <div class="ic-bar">
        ${tipBtn("sideL", "Ukryj pasek", "⌘S", false)}
        <span class="ic-tab is-on">Kolejka webhooków</span>
        <i class="ic-grow"></i>
        ${tipBtn("diff", "Zmiany", "⌘⇧D", true)}
        ${tipBtn("sliders", "Widok", "", true)}
        ${tipBtn("dots", "Więcej", "", true)}
      </div>
      <div class="ic-nbody">
        <p><b>Co się dzieje poniżej 900 px?</b></p>
        <p>1. Lewy pasek zwęża się z 76 px do 56 px (zostają wyraźnie różne ikony + szybki dymek na myszy i Tabie).</p>
        <p>2. W pasku górnym „Historia” i „Obok” wchodzą do podpisanego menu <b>„Więcej”</b> — zamiast zamieniać się z powrotem w gołe, niejasne ikony.</p>
        <p>3. „Zmiany” i „Widok” zachowują krótkie podpisy.</p>
      </div>
    </div>
  </div>`;
}
