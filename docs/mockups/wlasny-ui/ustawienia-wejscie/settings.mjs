// Makieta „Własny UI: jedno wejście do ustawień, od Claude”.
// Wspólne ikony i układ paska z makietą „ikony, które się rozumie” — obie dotyczą tego samego lewego paska.
const uIc = (d, s = 16, w = 1.75) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
export const UD = {
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16 16l5 5",
  home: "m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  // Wyraźnie różne od siebie ikony: Sesje = terminal/okna pracy, Makiety = ołówek na planszy, Ekrany = warstwy/katalog (nie trzecia siatka kwadratów!)
  sessions: "M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8 9l3 3-3 3M13 15h4",
  chat: "M21 14a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  mockups: "M4 4h16v12H4zM8 20h8M12 16v4M8 9h4M8 12h8",
  bot: "M5 8a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3zM12 2v3M9 12h.01M15 12h.01M9 16h6",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  globe: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M2 12h20M12 2a14 14 0 0 1 0 20M12 2a14 14 0 0 0 0 20",
  git: "M6 3v12M18 9a9 9 0 0 1-9 9M6 18a2.5 2.5 0 1 0 0 .01M18 6a2.5 2.5 0 1 0 0 .01",
  bolt: "M13 2 3 14h9l-1 8 10-12h-9z",
  user: "M12 8a4 4 0 1 0 0 .01M5 20a7 7 0 0 1 14 0",
  server: "M3 4h18v6H3zM3 14h18v6H3zM7 7h.01M7 17h.01",
  box: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
  spark: "M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5z",
  bell: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0",
  voice: "M5 10v4M9 6v12M13 9v6M17 5v14M21 10v4",
  layers: "m12 3 9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5",
  sliders: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4a2 2 0 1 0 0 4 2 2 0 1 0 0-4M9 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4M17 16a2 2 0 1 0 0 4 2 2 0 1 0 0-4",
  lock: "M5 11h14v10H5zM7 11V7a5 5 0 0 1 10 0v4",
  power: "M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0",
  pin: "m14 3 7 7-3 1-5 5-1 4-8-8 4-1 5-5zM8 16l-5 5",
  check: "m5 12.5 4.5 4.5L19 7.5",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  x: "m6 6 12 12M6 18 18 6",
  // Stare ikony z „dziś” dla porównania
  oldGrid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  oldSess: "M3 3h7v10H3zM14 3h7v6h-7zM14 13h7v8h-7zM3 17h7v4H3z",
  oldMock: "M3 3h18v7H3zM3 14h9v7H3zM16 14h5v7h-5z",
  oldGear: "M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  coffee: "M17 8h1a4 4 0 1 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4zM6 2v2M10 2v2M14 2v2",
  palette: "M12 2a10 10 0 0 0 0 20c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4A5.6 5.6 0 0 0 22 9.8C22 5.5 17.5 2 12 2z",
  drop: "M3 4h18v16H3zM3 8h18m-9 3v6m-3-3 3 3 3-3",
};

export const FIXED_SCREENS = [
  { id: "sesje", name: "Sesje", ic: "sessions", key: "⌘1–9" },
  { id: "rozmowa", name: "Rozmowy", ic: "chat", key: "⌘R" },
  { id: "makiety", name: "Makiety", ic: "mockups", key: "⌘⌥M", wait: 1 },
  { id: "boty", name: "Boty", ic: "bot", key: "⌘⌥B" },
];
export const OPTIONAL_SCREENS = [
  { id: "start", name: "Start", ic: "home" },
  { id: "pliki", name: "Pliki", ic: "folder", key: "⌘F" },
  { id: "przegladarka", name: "Przeglądarka", ic: "globe" },
  { id: "przeglad", name: "Przegląd", ic: "git" },
  { id: "automaty", name: "Automaty", ic: "bolt" },
  { id: "konta", name: "Konta", ic: "user" },
  { id: "serwery", name: "Serwery", ic: "server" },
  { id: "docker", name: "Docker", ic: "box" },
  { id: "nowosci", name: "Co nowego", ic: "spark", note: "1 nowa" },
];

export const SETTING_GROUPS = [
  {
    id: "wyglad",
    name: "Wygląd i język",
    items: [
      { id: "motyw", name: "Motyw okna i kolory", hint: "Obsydian, Papier, Mgła, Wysoki kontrast (wcześniej też w „Więcej”)", val: "Obsydian", kw: "motyw ciemny jasny kolory wygląd temat theme" },
      { id: "jezyk", name: "Język aplikacji", hint: "Polski lub English", val: "Polski", kw: "język polski english" },
      { id: "dropdown", name: "Wysuwane okno (Dropdown)", hint: "Wysuwanie Deska z góry ekranu (wcześniej też w „Więcej”)", val: "Włączone · ⌘`", kw: "wysuwane okno dropdown skrót" },
      { id: "skroty", name: "Skróty klawiszowe", hint: "Wszystkie skróty (⌘O, ⌘K, ⌘B, ⌘` bez zmian)", val: "Domyślne", kw: "skróty klawisze kombinacje" },
    ],
  },
  {
    id: "praca",
    name: "Praca i agenci",
    items: [
      { id: "agenci", name: "Agenci i zgody", hint: "Domyślny agent, tryb zgód i aktualizacje CLI", val: "Pytaj o zgodę", kw: "agenci claude codex gemini zgody yolo" },
      { id: "czat", name: "Czat i głos", hint: "Wygląd rozmów, mikrofon, dyktowanie i czytanie na głos", val: "Zwykły", kw: "czat głos mikrofon dyktowanie rozmowy szerokość" },
      { id: "przegladarka", name: "Przeglądarka i komputer", hint: "Profile logowania i zgody systemu macOS", val: "Brave", kw: "przeglądarka komputer dostępność ekran" },
      { id: "projekty", name: "Projekty i miejsce na dysku", hint: "Foldery, autostart i czyszczenie worktree", val: "3 projekty", kw: "projekty foldery dysk worktree autostart" },
    ],
  },
  {
    id: "spokoj",
    name: "Spokój i zasilanie",
    items: [
      { id: "powiadomienia", name: "Powiadomienia", hint: "Kiedy pojawia się karta, dźwięk i powiadomienie na telefon", val: "Tylko gdy czeka", kw: "powiadomienia dzwonek wycisz telefon karty" },
      { id: "kawa", name: "Temperatura i kawa", hint: "Nie usypiaj komputera i ochrona przed przegrzaniem (wcześniej w „Więcej”)", val: "Kawa wył. · ⌘K", kw: "kawa usypianie bateria klapka temperatura procesor" },
      { id: "plynna", name: "Płynna praca", hint: "Kolejka kompilacji i testów, żeby komputer nie zwalniał", val: "Auto", kw: "płynna praca kolejka pamięć obciążenie" },
    ],
  },
  {
    id: "aplikacja",
    name: "Aplikacja",
    items: [
      { id: "aktualizacje", name: "Aktualizacje", hint: "Sprawdzanie nowych wersji Deska (wcześniej też w „Więcej”)", val: "Dostępna 2.0.24", badge: true, kw: "aktualizacje wersja update" },
      { id: "pierwsze", name: "Pierwsze kroki", hint: "Lista startowa 3 z 8 (zamiast osobnego kółka na pasku)", val: "3 / 8", kw: "pierwsze kroki kreator onboarding" },
      { id: "prywatnosc", name: "Prywatność i dane", hint: "Gdzie leżą pliki, historia i czyszczenie danych", val: "Lokalnie", kw: "prywatność dane lokalnie historia" },
    ],
  },
];

const VIEW_MENUS = {
  sesje: {
    btn: "Widok sesji",
    head: "Widok sesji",
    groups: [
      { title: "Tryb", items: [["Czat", true], ["Terminal", false]] },
      { title: "Układ", items: [["Jedna sesja", true, "⌘E"], ["Siatka", false], ["Przeglądarka", false, "⌘W"]] },
      { title: "Rozmiar tekstu · 13 px", items: [["Powiększ", false, "⌘="], ["Pomniejsz", false, "⌘−"], ["Przywróć", false, "⌘0"]] },
    ],
    link: ["Wszystkie ustawienia sesji", "praca", "agenci"],
  },
  rozmowa: {
    btn: "Widok rozmów",
    head: "Widok rozmów",
    groups: [
      { title: "Rozmiar tekstu · 14 px", items: [["Powiększ", false, "⌘="], ["Pomniejsz", false, "⌘−"], ["Przywróć", false, "⌘0"]] },
      { title: "Szerokość", items: [["Wąska", false], ["Zwykła", true], ["Szeroka", false]] },
    ],
    link: ["Ustawienia czatu i głosu", "praca", "czat"],
  },
  makiety: {
    btn: "Widok makiet",
    head: "Widok makiet",
    groups: [
      { title: "Układ", items: [["Siatka kart", true], ["Plansza", false]] },
      { title: "Pokazuj", items: [["Tylko czekające i przyjęte", true], ["Pokaż także odrzucone", false]] },
    ],
    link: ["Wszystkie ustawienia", "wyglad", "motyw"],
  },
};

function rail(m, narrow = false) {
  const pinned = OPTIONAL_SCREENS.filter((s) => m.pins.has(s.id));
  const topList = [
    ...pinned.filter((s) => s.id === "start"),
    ...FIXED_SCREENS,
    ...pinned.filter((s) => s.id !== "start"),
  ];
  const unpinned = OPTIONAL_SCREENS.filter((s) => !m.pins.has(s.id));
  const item = (s, active) => `<button type="button" class="u-rk" data-u="go:${s.id}"${active ? ' data-on aria-current="page"' : ""} title="${s.name}${s.key ? ` · ${s.key}` : ""}">${uIc(UD[s.ic], 17)}<span>${s.name}</span>${s.wait ? '<i class="u-dot" aria-label="Czeka 1"></i>' : ""}</button>`;
  const moreMenu = m.moreOpen && m.look === "a" ? `<div class="k-menu u-pop" role="menu" aria-label="Więcej ekranów">
    <div class="k-hd"><span>${m.editPins ? "Przypnij do paska" : "Pozostałe ekrany"}</span><button type="button" class="u-link" data-u="editpins">${m.editPins ? "Gotowe" : "Edytuj pasek"}</button></div>
    ${m.editPins
      ? OPTIONAL_SCREENS.map((s) => `<button type="button" class="k-it" role="menuitemcheckbox" aria-checked="${m.pins.has(s.id)}" data-u="pin:${s.id}">${uIc(UD[s.ic], 15)}<span class="cut">${s.name}</span><span class="u-chk">${m.pins.has(s.id) ? uIc(UD.check, 12, 2.4) : ""}</span></button>`).join("")
      : (unpinned.length
          ? unpinned.map((s) => `<button type="button" class="k-it" role="menuitem" data-u="go:${s.id}">${uIc(UD[s.ic], 15)}<span class="cut">${s.name}</span>${s.note ? `<small>${s.note}</small>` : s.key ? `<kbd>${s.key}</kbd>` : ""}</button>`).join("")
          : `<p class="k-none">Wszystkie ekrany są przypięte na pasku.</p>`)
    }
    <div class="k-ln"></div>
    <div class="k-hd"><span>Aplikacja</span></div>
    <button type="button" class="k-it" role="menuitem" data-u="noop">${uIc(UD.lock, 15)}<span>Zablokuj Deska</span><kbd>⌘B</kbd></button>
    <button type="button" class="k-it" role="menuitem" data-u="noop" data-bad>${uIc(UD.power, 15)}<span>Zakończ Desk</span></button>
  </div>` : "";
  return `<nav class="u-rail${narrow ? " is-thin" : ""}" aria-label="Główny pasek">
    <button type="button" class="u-rk" data-u="noop" title="Szukaj · ⌘P">${uIc(UD.search, 16)}<span>Szukaj</span></button>
    <i class="u-sep"></i>
    ${topList.map((s) => item(s, m.screen === s.id)).join("")}
    <i class="u-push"></i>
    <button type="button" class="u-rk" data-u="noop" title="Powiadomienia · 1 czeka">${uIc(UD.bell, 16)}<span>Dzwonek</span><em class="u-cnt">1</em></button>
    ${m.look === "a"
      ? `<div class="u-rel"><button type="button" class="u-rk" data-u="more" aria-haspopup="menu" aria-expanded="${!!m.moreOpen}" title="Pozostałe ekrany i aplikacja">${uIc(UD.layers, 16)}<span>Ekrany</span></button>${moreMenu}</div>`
      : `<button type="button" class="u-rk" data-u="go:wszystkie"${m.screen === "wszystkie" ? ' data-on aria-current="page"' : ""} title="Wszystkie ekrany">${uIc(UD.layers, 16)}<span>Ekrany</span></button>`
    }
    <button type="button" class="u-rk u-set" data-u="go:ustawienia"${m.screen === "ustawienia" ? ' data-on aria-current="page"' : ""} title="Ustawienia · ⌘O">${uIc(UD.sliders, 16)}<span>Ustawienia</span><i class="u-dot u-upd" title="Dostępna aktualizacja"></i></button>
  </nav>`;
}

function viewBtn(m, scr) {
  const v = VIEW_MENUS[scr];
  if (!v) return "";
  const pop = m.viewOpen ? `<div class="k-menu u-vpop" role="menu" aria-label="${v.head}">
    ${v.groups.map((g, gi) => `${gi ? '<div class="k-ln"></div>' : ""}<div class="k-hd"><span>${g.title}</span></div>${g.items.map(([lbl, on, kbd]) => `<button type="button" class="k-it" role="menuitemradio" aria-checked="${on}" data-u="noop"><span class="cut">${lbl}</span>${on ? `<span class="k-on">${uIc(UD.check, 14, 2.2)}</span>` : ""}${kbd ? `<kbd>${kbd}</kbd>` : ""}</button>`).join("")}`).join("")}
    <div class="k-ln"></div>
    <button type="button" class="k-it u-to-set" role="menuitem" data-u="set:${v.link[1]}:${v.link[2]}">${uIc(UD.sliders, 14)}<span class="cut">${v.link[0]}</span>${uIc(UD.arrow, 13)}</button>
  </div>` : "";
  return `<div class="u-rel"><button type="button" class="k-b u-vbtn" data-kind="quiet" data-u="view" aria-haspopup="menu" aria-expanded="${!!m.viewOpen}" title="${v.btn}">${uIc(UD.sliders, 14)}<span>${v.btn}</span></button>${pop}</div>`;
}

function settingsBody(m) {
  const q = (m.q || "").trim().toLowerCase();
  const hits = q
    ? SETTING_GROUPS.flatMap((g) => g.items.filter((it) => `${g.name} ${it.name} ${it.hint} ${it.kw}`.toLowerCase().includes(q)).map((it) => ({ ...it, gName: g.name, gId: g.id })))
    : [];
  const activeGroup = SETTING_GROUPS.find((g) => g.id === m.group) || SETTING_GROUPS[0];
  return `<div class="u-set-wrap">
    <aside class="u-set-nav">
      <div class="u-set-hd"><b>Ustawienia</b><kbd>⌘O</kbd></div>
      <label class="u-find">${uIc(UD.search, 14)}<input type="search" data-uq value="${m.q}" placeholder="Szukaj ustawień (np. kawa, motyw)…" aria-label="Szukaj ustawień" spellcheck="false">${m.q ? `<button type="button" class="u-x" data-u="clearq" aria-label="Wyczyść">${uIc(UD.x, 12)}</button>` : ""}</label>
      ${SETTING_GROUPS.map((g) => `<button type="button" class="u-gbtn"${!q && activeGroup.id === g.id ? " data-on" : ""} data-u="grp:${g.id}"><span>${g.name}</span><small>${g.items.length}</small></button>`).join("")}
      <div class="u-set-foot">Jedno miejsce dla motywu, kawy, wysuwanego okna, powiadomień i aktualizacji.</div>
    </aside>
    <div class="u-set-main">
      ${q
        ? `<h3>Wyniki dla „${m.q}” (${hits.length})</h3>
           ${hits.length
             ? `<div class="u-rows">${hits.map((it) => `<button type="button" class="u-srow" data-u="jump:${it.gId}:${it.id}"><div><b>${it.name}</b><small>${it.gName} · ${it.hint}</small></div><span class="u-val">${it.val}</span></button>`).join("")}</div>`
             : `<p class="u-empty">Brak pasujących ustawień. Spróbuj: motyw, kawa, skróty, powiadomienia.</p>`}`
        : `<h3>${activeGroup.name}</h3>
           <div class="u-rows">${activeGroup.items.map((it) => `<div class="u-srow"${m.focus === it.id ? " data-hi" : ""}><div><b>${it.name}</b><small>${it.hint}</small></div><span class="u-val"${it.badge ? " data-upd" : ""}>${it.val}</span></div>`).join("")}</div>`
      }
    </div>
  </div>`;
}

function allScreensBody(m) {
  return `<div class="u-all">
    <div class="u-all-hd"><div><h3>Wszystkie ekrany</h3><p>Przypnij na pasek tylko te, których używasz codziennie. Zawsze masz je też pod ⌘P.</p></div></div>
    <div class="u-all-grid">${OPTIONAL_SCREENS.map((s) => {
      const on = m.pins.has(s.id);
      return `<div class="u-card"><div>${uIc(UD[s.ic], 18)}<b>${s.name}</b></div><div class="u-card-a"><button type="button" class="k-b" data-kind="plain" data-u="go:${s.id}">Otwórz</button><button type="button" class="k-b" data-kind="${on ? "main" : "quiet"}" data-u="pin:${s.id}">${on ? "Przypięte" : "Przypnij"}</button></div></div>`;
    }).join("")}</div>
    <div class="u-all-app"><span>Aplikacja</span><button type="button" class="k-b" data-kind="plain" data-u="noop">${uIc(UD.lock, 14)}<span>Zablokuj Deska</span><kbd>⌘B</kbd></button><button type="button" class="k-b" data-kind="bad" data-u="noop">${uIc(UD.power, 14)}<span>Zakończ Desk</span></button></div>
  </div>`;
}

function screenBody(m) {
  if (m.screen === "ustawienia") return settingsBody(m);
  if (m.screen === "wszystkie") return allScreensBody(m);
  const titles = { sesje: ["Sesje", "Kolejka webhooków · acme-crm"], rozmowa: ["Rozmowy", "Czym różni się faktura od paragonu"], makiety: ["Makiety", "Własny UI: 1 czeka na Twoją ocenę"], boty: ["Boty", "Majster · gotowy"], start: ["Start", "Wszystko spokojne"] };
  const [name, sub] = titles[m.screen] || [m.screen, "Ekran Deska"];
  return `<div class="u-scr">
    <header class="u-bar">
      <div class="u-bar-l"><b>${name}</b><span>${sub}</span></div>
      <div class="u-bar-r">${viewBtn(m, m.screen)}</div>
    </header>
    <div class="u-canvas">
      <div class="u-note-card">
        <b>Gdzie są ustawienia?</b>
        <p>${VIEW_MENUS[m.screen]
          ? `Ustawienia samego widoku (układ, rozmiar tekstu) są zawsze w prawym górnym rogu pod przyciskiem <b>„${VIEW_MENUS[m.screen].btn}”</b>. Wszystkie pozostałe ustawienia Deska (motyw, kawa, skróty, powiadomienia) są w jednym miejscu: <b>„Ustawienia”</b> na dole lewego paska.`
          : `Wszystkie ustawienia Deska są w jednym miejscu: <b>„Ustawienia”</b> na dole lewego paska (⌘O).`}</p>
        <div class="u-note-a">
          ${VIEW_MENUS[m.screen] ? `<button type="button" class="k-b" data-kind="plain" data-u="view">Otwórz „${VIEW_MENUS[m.screen].btn}”</button>` : ""}
          <button type="button" class="k-b" data-kind="main" data-u="go:ustawienia">Otwórz Ustawienia (⌘O)</button>
        </div>
      </div>
    </div>
  </div>`;
}

export function appWin(m, narrow = false) {
  return `<div class="u-win k${narrow ? " is-narrow" : ""}" data-look="a">${rail(m, narrow)}<div class="u-main">${screenBody(m)}</div></div>`;
}

export function todayBox() {
  return `<div class="u-today k" data-look="a">
    <div class="u-tr">
      <span>${uIc(UD.search, 15)}</span>
      <span>${uIc(UD.home, 15)}</span>
      <span class="u-dup" title="Sesje">${uIc(UD.oldSess, 15)}</span>
      <span>${uIc(UD.chat, 15)}</span>
      <span class="u-dup" title="Makiety">${uIc(UD.oldMock, 15)}</span>
      <span>${uIc(UD.bot, 15)}</span>
      <i></i>
      <span>${uIc(UD.bell, 15)}</span>
      <span class="u-dup u-on" title="Więcej">${uIc(UD.oldGrid, 15)}</span>
      <span class="u-ring" title="Pierwsze kroki"></span>
      <span class="u-dup2" title="Opcje">${uIc(UD.sliders, 15)}</span>
    </div>
    <div class="u-tmenu">
      <div class="u-trow u-tbad">${uIc(UD.home, 14)}<span>Start <em>(już na pasku!)</em></span>${uIc(UD.pin, 12)}</div>
      <div class="u-trow">${uIc(UD.folder, 14)}<span>Pliki</span>${uIc(UD.pin, 12)}</div>
      <div class="u-trow">${uIc(UD.user, 14)}<span>Konta</span>${uIc(UD.pin, 12)}</div>
      <div class="k-ln"></div>
      <div class="u-trow u-tbad">${uIc(UD.palette, 14)}<span>Motyw <em>(też w Opcjach)</em></span></div>
      <div class="u-trow u-tbad">${uIc(UD.coffee, 14)}<span>Kawa <em>(też w Opcjach)</em></span><kbd>⌘K</kbd></div>
      <div class="u-trow u-tbad">${uIc(UD.drop, 14)}<span>Wysuwane okno <em>(też w Opcjach)</em></span><kbd>⌘\`</kbd></div>
      <div class="u-trow">${uIc(UD.lock, 14)}<span>Zablokuj Deska</span><kbd>⌘B</kbd></div>
      <div class="u-trow">${uIc(UD.power, 14)}<span>Zakończ Desk</span></div>
      <div class="k-ln"></div>
      <div class="u-trow u-tbad"><small>Zużycie: 74% · 31% <em>(drugi link do Kont)</em></small></div>
    </div>
    <div class="u-tcall">
      <p><b>3 kłopoty naraz:</b></p>
      <p>1. „Więcej” i „Opcje” stoją obok siebie, a w „Więcej” siedzi połowa ustawień.</p>
      <p>2. Ikony Sesji, Makiet i „Więcej” to trzy siatki prostokątów bez podpisu.</p>
      <p>3. W Sesjach i Rozmowach jest jeszcze trzecia ikona ustawień (koło zębate ${uIc(UD.oldGear, 13)}).</p>
    </div>
  </div>`;
}
