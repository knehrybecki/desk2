// Rysowanie po ekranie: te same funkcje rysują stronę przy budowaniu i potem w przeglądarce.
export const W = 1160, H = 600;

/** Przyciski, które Desk pokazuje: miejsce na pulpicie makiety i strona, po której jest miejsce na podpis. */
export const AT = {
  share: { x: 956, y: 102, w: 108, h: 28, side: "below-left", name: "Udostępnij" },
  search: { x: 440, y: 102, w: 280, h: 28, side: "below-right", name: "Szukaj" },
  file: { x: 96, y: 138, w: 52, h: 28, side: "below-right", name: "Plik" },
  export: { x: 100, y: 274, w: 216, h: 32, side: "right", name: "Eksportuj do PDF" },
  save: { x: 660, y: 420, w: 104, h: 28, side: "below-right", tight: true, name: "Zapisz PDF" },
};
export const STEPS = [
  { at: "file", text: "Kliknij „Plik”", sub: "Otworzy się menu" },
  { at: "export", text: "Wybierz „Eksportuj do PDF”", sub: "" },
  { at: "save", text: "Kliknij „Zapisz PDF”", sub: "Plik trafi do folderu Dokumenty" },
];

const svg = (path, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
export const ICON = {
  show: svg('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M9 21h6M12 17v4M8 8.500l3.500 4 1-2.500 2.500-1z"/>'),
  done: svg('<path d="m4.500 12.800 4.700 4.700L19.500 7"/>'),
  hidden: svg('<path d="M3 3l18 18M10.600 6.100A9.500 9.500 0 0 1 12 6c5 0 8.500 4 9.500 6a14 14 0 0 1-2.700 3.500M6.300 7.800A14 14 0 0 0 2.500 12c1 2 4.500 6 9.500 6a9 9 0 0 0 4-.900"/>'),
  lost: svg('<circle cx="11" cy="11" r="6.500"/><path d="m20 20-4.300-4.300M9 9l4 4M13 9l-4 4"/>'),
  lock: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  wait: svg('<path d="M9 6v12M15 6v12"/>'),
};
const kbd = (text) => `<kbd>${text}</kbd>`;
const LONG = "Kliknij „Udostępnij”, a potem wpisz adres osoby, która ma zobaczyć zamówienia";

/** Co widać w danym stanie. `at`: co jest obrysowane, `say`: co mówi sterowanie, `acts`: jego przyciski. */
export function look(st, step = 0) {
  const s = STEPS[step], n = `Krok ${step + 1} z ${STEPS.length}`;
  const hide = ["hide", `Ukryj ${kbd("Esc")}`];
  return {
    one: { at: "share", text: "Tu jest „Udostępnij”", sub: "Wyślesz stąd link do arkusza", who: "Desk", say: "Pokazuję „Udostępnij”", acts: [hide] },
    long: { at: "share", text: LONG, sub: "", who: "Desk", say: "Pokazuję „Udostępnij”", acts: [hide] },
    edge: { at: "search", text: "Tu wpisz numer zamówienia", sub: "", who: "Desk", say: "Pokazuję „Szukaj”", acts: [hide], low: true, up: 64 },
    guide: { at: s.at, n: step + 1, text: s.text, sub: s.sub, who: n, say: s.text, acts: [["do", "Zrób to za mnie"], ["next", "Dalej"], hide], step },
    seek: { who: step ? n : "Desk", say: "Szukam przycisku na ekranie", tone: "seek", acts: [hide], step: step || undefined },
    ask: { at: s.at, tone: "ask", who: n, say: `Kliknąć „${AT[s.at].name}” za Ciebie?`, acts: [["yes", "Zezwól", "main"], ["no", "Odrzuć"]], step },
    done: { icon: "done", tone: "done", say: "Gotowe, plik zapisany", line: `Zrobione ${STEPS.length} kroki` },
    hidden: { icon: "hidden", say: "Rysunek ukryty", line: "Zniknie też ten napis.", acts: [["again", "Pokaż znowu"], ["off", "Wyłącz rysowanie"]] },
    off: { icon: "hidden", say: "Rysowanie wyłączone", line: "Włączysz je w ustawieniach, „Przeglądarka i komputer”." },
    lost: { icon: "lost", tone: "bad", say: `Nie widzę już „${AT[s.at].name}”`, line: "Nic nie rysuję, żeby nie wskazać złego miejsca.", acts: [["again", "Szukaj ponownie", "main"], ["end", "Zakończ"]] },
    late: { icon: "wait", tone: "ask", say: `Przewodnik czeka na kroku ${step + 1}`, line: "Rysunek zniknął, bo przez 2 minuty nic się nie działo.", acts: [["again", "Pokaż znowu", "main"], ["end", "Zakończ"]] },
    pass: { icon: "lock", say: "Teraz Twoja kolej: hasło", line: "Przy polu hasła Desk nie rysuje i nie patrzy. Wróci po zalogowaniu.", acts: [["end", "Zakończ"]] },
  }[st];
}

/** Strzałka i miejsce podpisu. Podpis trzyma się krawędzi od strony strzałki, więc jego wysokość niczego nie przesuwa. */
function place(t) {
  const gap = 5, b = { x: t.x - gap, y: t.y - gap, w: t.w + 2 * gap, h: t.h + 2 * gap };
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  if (t.side === "right") {
    const ex = b.x + b.w + 8, sx = ex + 92, sy = cy + 40;
    return { b, cap: `left:${sx + 6}px;top:${sy - 22}px`, d: `M${sx} ${sy}C${sx - 44} ${sy} ${ex + 56} ${cy} ${ex} ${cy}`, head: `M${ex + 11} ${cy - 8}L${ex} ${cy}L${ex + 11} ${cy + 8}`, from: `${sx}px ${sy}px` };
  }
  if (t.side === "above-right") {
    const ey = b.y - 8, sy = ey - 56, sx = cx + 48;
    return { b, cap: `left:${sx + 6}px;bottom:${H - sy - 22}px`, d: `M${sx} ${sy}Q${cx} ${sy} ${cx} ${ey}`, head: `M${cx - 8} ${ey - 11}L${cx} ${ey}L${cx + 8} ${ey - 11}`, from: `${sx}px ${sy}px` };
  }
  const left = t.side === "below-left" ? -1 : 1, ey = b.y + b.h + 8, sy = ey + 56, sx = cx + left * 48;
  return { b, cap: `${left > 0 ? `left:${sx + 6}px` : `right:${W - sx + 6}px`};top:${sy - 22}px`, d: `M${sx} ${sy}Q${cx} ${sy} ${cx} ${ey}`, head: `M${cx - 8} ${ey + 11}L${cx} ${ey}L${cx + 8} ${ey + 11}`, from: `${sx}px ${sy}px` };
}

const button = ([id, text, main]) => `<button type="button" class="ds-b${main ? " is-main" : ""}" data-act="${id}">${text}</button>`;
const bar3 = (v) => v.step === undefined ? "" : `<span class="ds-steps" aria-hidden="true">${STEPS.map((_, i) => `<i data-is="${i < v.step ? "was" : i === v.step ? "now" : "next"}"></i>`).join("")}</span>`;

/** Ramka, strzałka i podpis. Całość przepuszcza mysz. */
export function drawing(v, host) {
  if (!v.at) return "";
  const spot = AT[v.at], t = { ...spot, y: spot.y - (v.up ?? 0), side: host === "near" && spot.tight ? "above-right" : spot.side }, p = place(t), box = `<span class="dr-box" style="left:${p.b.x}px;top:${p.b.y}px;width:${p.b.w}px;height:${p.b.h}px"></span>`;
  if (v.tone === "ask") return `<div class="dr" data-tone="ask">${box}</div>`;
  const own = host === "near" ? `<div class="dr-own">${bar3(v)}<div class="dr-acts">${v.acts.map(button).join("")}</div></div>` : "";
  return `<div class="dr" data-tone="show">${box}<svg class="dr-arrow" style="transform-origin:${p.from}" width="${W}" height="${H}" aria-hidden="true"><g class="dr-under"><path d="${p.d}"/><path d="${p.head}"/></g><g class="dr-over"><path d="${p.d}"/><path d="${p.head}"/></g></svg><div class="dr-cap" style="${p.cap}">${v.n ? `<span class="dr-n">${v.n}</span>` : ""}<div><b>${v.text}</b>${v.sub ? `<p>${v.sub}</p>` : ""}${own}</div></div></div>`;
}

/** Sterowanie: osobne małe okno, które przyjmuje mysz, ale nie bierze klawiatury. */
export function control(v, host) {
  if (!v.say || (host === "near" && v.at && v.tone !== "ask")) return "";
  const light = '<span class="ds-light" aria-hidden="true"><i></i><i></i><i></i></span>';
  const acts = v.acts?.length ? `<div class="ds-acts">${v.acts.map(button).join("")}</div>` : "";
  const where = `class="ds" data-host="${host}" data-tone="${v.tone ?? "show"}"${v.low ? " data-low" : ""} role="status"`;
  if (v.icon) return `<div ${where} data-msg>${light}<div class="ds-msg"><span class="ds-ico">${ICON[v.icon]}</span><div><b>${v.say}</b><p>${v.line}</p></div></div>${acts}</div>`;
  return `<div ${where}>${light}<div class="ds-top"><span class="ds-who"><span class="ds-sign"></span>${v.who}</span>${bar3(v)}</div><div class="ds-row"><b>${v.say}</b>${acts}</div></div>`;
}

/** Wayland: system nie pozwala postawić okna w wybranym miejscu, więc krok stoi słowami w zwykłym oknie Deska. */
export const words = (v) => v.at || v.icon ? `<div class="dw" role="status"><header>Desk<span>${v.who ?? ""}</span></header><div class="dw-in"><b>${v.say}</b><p>${v.at ? { file: "Lewa strona, pod nazwą arkusza.", export: "Czwarta pozycja w otwartym menu.", save: "Prawy dolny róg okienka.", share: "Prawy górny róg okna Arkusz.", search: "Środek górnego paska okna Arkusz." }[v.at] : v.line}</p><div class="dw-acts">${(v.acts ?? []).filter(([id]) => id !== "do").map(([id, text, main]) => `<button type="button" class="${main || id === "next" ? "btn-primary" : "btn-ghost"}" data-act="${id}">${id === "hide" ? "Zakończ" : text}</button>`).join("")}</div></div></div>` : "";

const ROWS = [["ZS-1042", "Szafa przesuwna, dąb", "Spakowane"], ["ZS-1043", "Stół rozkładany", "W produkcji"], ["ZS-1044", "Komoda, 4 szuflady", "Czeka na transport"], ["ZS-1045", "Łóżko 160, szare", "Spakowane"], ["ZS-1046", "Regał wiszący", "Nowe"], ["ZS-1047", "Krzesła, 6 sztuk", "W produkcji"], ["ZS-1048", "Biurko narożne", "Nowe"]];
const box = ({ x, y, w, h }) => `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;

/** Cudzy program na pulpicie: celowo inny niż Desk. */
export function program(open) {
  return `<div class="pc-app"><div class="pc-title"><i></i><i></i><i></i><b>Zamówienia, styczeń</b></div>
<input class="pc-search" data-at="search" style="${box(AT.search)}" placeholder="Szukaj" aria-label="Szukaj w arkuszu"><button type="button" class="pc-b is-blue" data-at="share" style="${box(AT.share)}">Udostępnij</button>
<button type="button" class="pc-b" data-at="file" style="${box(AT.file)}"${open === "menu" ? " data-on" : ""}>Plik</button>${["Edycja", "Widok", "Wstaw", "Dane"].map((n, i) => `<button type="button" class="pc-b" style="left:${156 + i * 68}px;top:138px;width:64px;height:28px">${n}</button>`).join("")}
<table><thead><tr><th>Numer</th><th>Mebel</th><th>Stan</th></tr></thead><tbody>${ROWS.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
${open === "menu" ? `<div class="pc-menu">${["Nowy", "Otwórz…", "Zapisz kopię", "Eksportuj do PDF", "Drukuj…"].map((n, i) => `<button type="button"${i === 3 ? ' data-at="export"' : ""}>${n}</button>`).join("")}</div>` : ""}
${open === "dialog" ? `<div class="pc-dlg"><b>Eksport do PDF</b><label>Nazwa pliku<span>zamowienia-styczen.pdf</span></label><label>Zakres<span>Cały arkusz</span></label></div><button type="button" class="pc-b" data-close style="left:572px;top:420px;width:80px;height:28px">Anuluj</button><button type="button" class="pc-b is-blue" data-at="save" style="${box(AT.save)}">Zapisz PDF</button>` : ""}
${open === "login" ? `<div class="pc-dlg"><b>Zaloguj się do dysku firmy</b><label>Adres<span>biuro@przyklad.pl</span></label><label>Hasło<input type="password" aria-label="Hasło na pokaz"></label></div><button type="button" class="pc-b is-blue" style="${box(AT.save)}">Zaloguj</button>` : ""}`;
}

/** Jedno ujęcie pulpitu. */
export function desktop({ v, host, os, open }) {
  const over = os === "wayland" ? words(v) : `<div class="over">${drawing(v, host)}</div>${control(v, host)}`;
  return `<div class="pc-paper"></div><div class="pc-sys"><span>${os === "win" ? "" : os === "mac" ? "Arkusz" : "Programy"}</span><span>${os === "win" ? "Start" : ""}</span><span>pt. 1 sty 17:20</span></div>${os === "mac" ? '<div class="pc-notch"></div>' : ""}<div class="pc-prog" style="top:-${v.up ?? 0}px">${program(open)}</div>${over}`;
}

/** Karta w czacie: prośba o kliknięcie z trzecią drogą, potem przewodnik na Nici, na końcu jedna linia. */
export function chat(st, step) {
  const path = (d, size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  if (st === "ask") return `<section class="kw-card kw-consent" aria-label="Kliknąć w aplikacji Arkusz?"><div class="kw-lamp" aria-hidden="true"><i></i><i></i><i></i></div><header class="kw-ask"><span class="kw-medal" aria-hidden="true">${path('<path d="M5 4l14 6.500-5.800 2L11 18.500z"/>', 20)}</span><div class="kw-two"><b>Kliknąć w aplikacji Arkusz?</b><span class="kw-soft kw-where">Claude · Zamówienia, styczeń</span></div></header><div class="kw-what"><pre tabindex="0" aria-label="Czego dotyczy prośba">Kliknięcie: „Plik”</pre></div><footer class="kw-answers"><button type="button" class="btn-primary" data-chat="allow">Zezwól</button><button type="button" class="btn-ghost" data-chat="deny">Odrzuć</button><span class="kw-aside"><button type="button" class="kw-quiet show-me" data-chat="show">${ICON.show}Pokaż mi zamiast klikać</button></span></footer></section>`;
  const end = (ok, text) => `<p class="kw-answered" role="status" data-allowed="${ok}"><span class="kw-knot" aria-hidden="true">${path(ok ? '<path d="m5 12.500 4.500 4.500L19 7.500"/>' : '<path d="M6 6l12 12M18 6 6 18"/>', 14)}</span><span>${text}</span></p>`;
  if (st === "allowed") return end(true, "Zezwolono: kliknięcie „Plik” w aplikacji Arkusz");
  if (st === "denied") return end(false, "Odrzucono: kliknięcie „Plik” w aplikacji Arkusz");
  if (st === "shown") return end(true, "Pokazano 3 kroki w aplikacji Arkusz. Klikasz Ty.");
  const is = (i) => (i < step ? "done" : i === step ? "run" : "todo");
  return `<section class="kw-trail kw-plan" aria-label="Przewodnik"><header class="kw-trail-head"><span class="kw-title">Pokazuję na ekranie</span><span class="kw-num">${step} z ${STEPS.length}</span></header><ol class="kw-steps">${STEPS.map((s, i) => `<li data-state="${is(i)}" data-kind="${i < step ? "edit" : "read"}"${i === step ? ' aria-current="step"' : ""}><span class="kw-knot">${i < step ? path('<path d="m5 12.500 4.500 4.500L19 7.500"/>', 13) : `<span aria-hidden="true">${i + 1}</span>`}</span><div class="kw-step"><span class="kw-said">${s.text}</span></div></li>`).join("")}</ol><div class="g-acts">${st === "paused" ? '<button type="button" class="btn-primary" data-chat="again">Pokaż znowu</button>' : '<button type="button" class="btn-ghost" data-chat="hide">Ukryj rysunek</button>'}<button type="button" class="btn-quiet" data-chat="end">Zakończ</button></div></section>`;
}
