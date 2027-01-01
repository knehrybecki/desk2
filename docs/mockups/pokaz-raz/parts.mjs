// „Pokaż raz, Desk powtórzy”: te same funkcje rysują stronę przy budowaniu i w przeglądarce.
// `DESK` (ikony, Stworek) wstawia build.mjs, wprost z komponentów Deska.
export const SIZES = { wide: { w: 1240, h: 720 }, small: { w: 800, h: 500 } };
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const count = (n) => `${n} ${n === 1 ? "krok" : n % 10 > 1 && n % 10 < 5 && (n % 100 < 12 || n % 100 > 14) ? "kroki" : "kroków"}`;
const svg = (d, size = 16, width = 1.75) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d.startsWith("<") ? d : `<path d="${d}"/>`}</svg>`;
const I = {
  play: "M6 4a1 1 0 0 1 1.500-.9l13 8a1 1 0 0 1 0 1.800l-13 8A1 1 0 0 1 6 20z", rec: '<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="3.500" fill="currentColor"/>',
  edit: "m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z", trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5", shield: "M12 3 5 6v5c0 4.500 3 8.300 7 10 4-1.700 7-5.500 7-10V6z",
  send: "M21 3 10 14M21 3l-7 18-4-7-7-4z", back: "M19 12H5m6 6-6-6 6-6", pause: "M9 6v12M15 6v12", done: "m4.500 12.800 4.700 4.700L19.500 7", stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  lost: '<path d="M12 8v5M12 16.500v.1"/><circle cx="12" cy="12" r="9"/>', point: "M5 4l7 16 2.300-6.700L21 11z", ask: "M7.500 8.500a4.500 4.500 0 1 1 6.800 3.900c-1.500.9-2.300 1.600-2.300 3.600M12 20.500v.1", close: "m6 6 12 12M6 18 18 6", lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
};

/* ---- Kroki ---- */
const press = (name, more) => ({ k: "press", name, role: "przycisk", win: "Sprzedaż", ...more });
export const RISK = /^(wyśl|wysył|usuń|skasuj|zapłać|kup|opublikuj|przelej)/i;
export const mainSteps = () => [
  { k: "open", name: "Sprzedaż" }, press("Faktury", { role: "pozycja menu", near: "między „Zamówienia” i „Klienci”" }),
  { k: "type", name: "Miesiąc", role: "pole", win: "Faktury", value: "grudzień 2026", ask: true }, press("Eksportuj CSV", { win: "Faktury", near: "obok pola „Miesiąc”" }),
  press("Zapisz", { win: "Zapisz plik", near: "obok „Anuluj”" }), press("Przekaż księgowej", { win: "Faktury", near: "obok „Eksportuj CSV”" }),
  { k: "secret", name: "Hasło do poczty", role: "pole hasła", win: "Wiadomość do księgowej" }, press("Wyślij", { win: "Wiadomość do księgowej", near: "obok „Anuluj”" }),
];
export const samples = () => [
  { id: "raport", name: "Raport faktur dla księgowej", keys: "⌃⌥F", voice: "zrób raport faktur", last: "dziś 9:12", ok: true, steps: mainSteps() },
  { id: "arkusz", name: "Zamówienia do arkusza", keys: "⌃⌥Z", voice: "", last: "wczoraj 16:40", ok: true, steps: [{ k: "open", name: "Sprzedaż" }, press("Zamówienia", { role: "pozycja menu" }), { k: "keys", name: "⌘A", does: "zaznacz wszystko" }, { k: "keys", name: "⌘C", does: "kopiuj" }, { k: "open", name: "Arkusz" }, { k: "keys", name: "⌘V", does: "wklej" }] },
  { id: "kasa", name: "Zamknięcie dnia w kasie i wydruk podsumowania dla magazynu", keys: "", voice: "zamknij dzień w kasie", last: "30 grudnia", ok: false, bad: 2, why: "lost", steps: [{ k: "open", name: "Kasa" }, press("Podsumowanie dnia", { win: "Kasa" }), press("Drukuj", { win: "Podsumowanie dnia" })] },
];
export const words = (s) => s.label || {
  open: `Otwórz program ${s.name}`, press: `Kliknij „${s.name}”`, keys: `Naciśnij ${s.name}: ${s.does}`, secret: `${s.name}: wpisujesz Ty`,
  type: s.ask ? `Wpisz w polu „${s.name}” to, co podasz przed startem` : `Wpisz „${s.value}” w polu „${s.name}”`,
}[s.k];
const where = (s) => (s.k === "type" && s.ask ? `Ostatnio: ${s.value}` : s.k === "secret" ? "Desk nie zapisał, co tu było" : s.win ? `Okno ${s.win}` : s.k === "open" ? "Gdy jest zamknięty, Desk go uruchomi" : "W programie, który jest na wierzchu");
/** Wycinek obrazu celu z chwili nagrania. */
const crop = (s) => `<span class="pw-crop" data-k="${s.k}" aria-hidden="true">${s.k === "open" ? `<i>${esc(s.name[0])}</i>` : s.k === "secret" ? svg(I.lock, 14) : `<b>${esc(s.k === "type" ? s.name : s.name)}</b>`}</span>`;
const tags = (s) => [s.ask && ["ask", "Zapytaj przed startem"], RISK.test(s.name) && s.k === "press" && ["shield", "Zawsze pyta o zgodę"], s.k === "secret" && ["lock", "Twój krok"]].filter(Boolean).map(([i, t]) => `<span class="badge">${svg(I[i], 12, 2)}${t}</span>`).join("");

/* ---- Okno Deska ---- */
const railItem = (icon, word, more = "") => `<button type="button" class="dk" tabindex="-1" ${more} aria-label="${word}">${DESK.icons[icon]}<span class="dk-word">${word}</span></button>`;
const rail = (small) => `<nav class="dock" data-thin="${small}" data-tight="${small}" aria-label="Ekrany"><div class="traffic rail-traffic"><span></span><span></span><span></span></div>${railItem("IconSearch", "Szukaj")}<span class="sep"></span>${[["IconHome", "Start"], ["IconSessions", "Sesje"], ["IconChat", "Rozmowy"], ["IconMockup", "Makiety"], ["IconBot", "Boty"]].map(([i, w]) => railItem(i, w)).join("")}${railItem("IconBolt", "Automaty", 'data-active="true" aria-current="page"')}<span class="push"></span>${railItem("IconBell", "Skrzynka")}${railItem("IconLayers", "Ekrany")}${railItem("IconSliders", "Ustawienia").replace('"dk"', '"dk dk-set"')}</nav>`;
const btn = (act, text, kind = "ghost", icon = "", more = "") => `<button type="button" class="btn-${kind}" data-act="${act}" ${more}>${icon ? svg(I[icon], 14, 2) : ""}${text}</button>`;
const iconBtn = (act, icon, label, more = "") => `<button type="button" class="icon-btn" data-act="${act}" aria-label="${esc(label)}" title="${esc(label.split(":")[0])}" ${more}>${svg(I[icon], 15)}</button>`;
const lastOf = (r) => (!r.last ? "jeszcze nie uruchomiona" : r.ok ? `${r.last}, udana` : `${r.last}, `) + (r.last && !r.ok ? (r.why === "lost" ? `<span class="t-rose">zatrzymana na kroku ${r.bad + 1}</span>` : `przerwana na kroku ${r.bad + 1}`) : "");

const row = (r, on) => `<li class="pw-item"${on ? ' data-on="true"' : ""}><button type="button" class="pw-open" data-act="open" data-id="${r.id}"${on ? ' aria-current="true"' : ""}><b>${esc(r.name)}</b><span>${r.ok || !r.last ? `${count(r.steps.length)} · ${lastOf(r)}` : lastOf(r)}</span></button>${iconBtn("start", "play", `Uruchom: ${r.name}`, `data-id="${r.id}"`)}</li>`;

function launch(r, m) {
  const keys = m.field === "keys" ? `<input class="field" data-f="keys" readonly value="" placeholder="Naciśnij skrót…" aria-label="Skrót"${m.err ? ' aria-invalid="true" aria-describedby="pw-err"' : ""}>${btn("unfield", "Anuluj", "quiet")}`
    : `${r.keys ? `<kbd class="kbd">${esc(r.keys)}</kbd>` : '<span class="muted">brak</span>'}${btn("field", r.keys ? "Zmień" : "Dodaj", "quiet", "", 'data-id="keys" aria-label="Zmień skrót"')}`;
  const voice = m.field === "voice" ? `<input class="field" data-f="voice" value="${esc(r.voice)}" placeholder="na przykład: zrób raport" aria-label="Komenda głosowa"${m.err ? ' aria-invalid="true" aria-describedby="pw-err"' : ""}>${btn("savevoice", "Zapisz", "ghost")}`
    : `${r.voice ? `<span class="pw-say">„${esc(r.voice)}”</span>` : '<span class="muted">brak</span>'}${btn("field", r.voice ? "Zmień" : "Dodaj", "quiet", "", 'data-id="voice" aria-label="Zmień komendę głosową"')}`;
  return `<div class="pw-launch"><div><span class="pw-lab">Skrót</span>${keys}</div><div><span class="pw-lab">Głosem</span>${voice}</div>${m.err ? `<p class="field-err" id="pw-err" role="alert">${svg(I.lost, 14)}${esc(m.err)}</p>` : ""}</div>`;
}

function editor(s, i) {
  const target = s.k === "press" || s.k === "type" || s.k === "secret";
  return `<div class="pw-edit"><label><span class="pw-lab">Opis kroku</span><input class="field" data-f="label" data-i="${i}" value="${esc(words(s))}"></label>${s.k === "type" ? `<label><span class="pw-lab">${s.ask ? "Podpowiedź" : "Tekst"}</span><input class="field" data-f="value" data-i="${i}" value="${esc(s.value)}"></label><div class="pw-switch"><button type="button" class="switch" role="switch" aria-checked="${!!s.ask}" aria-labelledby="pw-ask${i}" data-act="ask" data-i="${i}" data-f="ask${i}"></button><div id="pw-ask${i}"><b>Zapytaj przed startem</b><span>Desk pokaże pole z ostatnią wartością, zanim zacznie.</span></div></div>` : ""}${target ? `<div class="pw-target"><span class="pw-lab">Czego Desk szuka</span><p>${s.role[0].toUpperCase() + s.role.slice(1)} „${esc(s.name)}” w oknie „${esc(s.win)}”${s.near ? `, ${s.near}` : ""}. Miejsce na ekranie się nie liczy.</p></div>` : ""}${RISK.test(s.name) && s.k === "press" ? `<p class="pw-note">${svg(I.shield, 14)}Desk zapyta Cię o zgodę przy każdej powtórce. Tego nie da się wyłączyć.</p>` : ""}<div class="pw-acts">${btn("close", "Gotowe")}${target ? btn("repick", "Wskaż cel od nowa", "quiet", "point", `data-i="${i}"`) : ""}</div></div>`;
}

const stuck = (r, i) => r.last && !r.ok && r.bad === i && r.why === "lost";
const step = (s, i, r, m) => `<li class="pw-step" data-row="${i}"${stuck(r, i) ? ' data-bad="true"' : ""}${m.edit === i ? ' data-open="true"' : ""}><div class="pw-line"><span class="pw-num">${i + 1}</span>${crop(s)}<div class="pw-two"><b>${esc(words(s))}</b><span class="pw-sub"><span>${stuck(r, i) ? '<span class="t-rose">Tu stanęła: nie było takiego celu</span>' : esc(where(s))}</span>${tags(s)}</span></div><div class="pw-tools">${iconBtn("edit", "edit", `Zmień krok: ${i + 1}`, `data-i="${i}" aria-expanded="${m.edit === i}" data-f="edit${i}"`)}${iconBtn("drop", "trash", `Usuń krok: ${i + 1}`, `data-i="${i}"`)}</div></div>${m.edit === i ? editor(s, i) : ""}</li>`;

function detail(r, m) {
  const name = m.field === "name" ? `<div class="pw-name"><input class="field" data-f="name" value="${esc(r.name)}" aria-label="Nazwa powtórki">${btn("savename", "Zapisz", "ghost")}</div>` : `<div class="pw-name"><h2>${esc(r.name)}</h2>${iconBtn("field", "edit", "Zmień nazwę", 'data-id="name"')}</div>`;
  const steps = r.steps.length ? `<ol class="pw-steps">${r.steps.map((s, i) => step(s, i, r, m)).join("")}</ol>` : `<p class="pw-none muted">Nie ma już żadnego kroku. Nagraj je od nowa albo usuń powtórkę.</p>`;
  return `<section class="pw-detail" aria-label="${esc(r.name)}">${m.size === "small" ? btn("list", "Wróć do listy", "quiet", "back") : ""}<header class="pw-head"><div>${name}<p class="muted">${count(r.steps.length)} · ${lastOf(r)}</p></div><div class="pw-acts">${btn("start", "Uruchom", "primary", "play", `data-id="${r.id}"${r.steps.length ? "" : " disabled"}`)}${btn("first", "Nagraj od nowa", "ghost", "rec", `data-id="${r.id}"`)}${btn("askdel", "Usuń", "ghost danger")}</div></header>${m.fresh ? `<p class="pw-fresh" role="status">${svg(I.done, 15, 2)}<span>Nagrane. Nadaj nazwę i sprawdź kroki. Haseł i kliknięć w samym Desku nie ma w nagraniu.</span></p>` : ""}${launch(r, m)}<h3>Kroki</h3>${steps}</section>`;
}

function dialog(m, r) {
  const box = (attrs, title, sub, inner, foot) => `<div class="scrim"><div class="dialog" role="dialog" aria-modal="true" aria-label="${title}" ${attrs}><div class="dlg-head"><div class="dlg-head-copy"><h2 class="dlg-title">${title}</h2>${sub ? `<p class="dlg-sub">${sub}</p>` : ""}</div></div>${inner}<div class="dlg-foot">${foot}</div></div></div>`;
  if (m.dialog === "first") return box("", "Zanim zaczniesz nagrywać", "Zrób wszystko tak jak zwykle. Desk zapisze, co klikasz, a nie gdzie.", `<ul class="pw-facts"><li>${svg(I.done, 16, 2)}<span><b>Zapisze</b> nazwy przycisków i pól, wpisany tekst, skróty i mały obrazek celu</span></li><li>${svg(I.lock)}<span><b>Nie zapisze</b> haseł, zawartości schowka, menedżera haseł ani terminala</span></li><li>${svg(I.shield)}<span><b>Zostaje na tym komputerze.</b> Żaden agent tego nie dostaje, dopóki nie poprosisz go o pomoc</span></li></ul><div class="pw-perm">${["Dostępność", "Monitorowanie wejścia", "Nagrywanie ekranu"].map((p) => (m.noPerm && p === "Monitorowanie wejścia" ? `<span class="badge badge--amber">${svg(I.lost, 12, 2.4)}${p}: brak</span>` : `<span class="badge badge--emerald">${svg(I.done, 12, 2.4)}${p}</span>`)).join("")}<span class="muted">${m.noPerm ? "Bez tej zgody Desk nie widzi Twoich kliknięć w innych programach." : "Zgody macOS są włączone"}</span></div>`, `${btn("nodialog", "Anuluj", "quiet")}${m.noPerm ? btn("perm", "Otwórz ustawienia macOS", "primary", "", "autofocus") : btn("record", "Zacznij nagrywać", "primary", "rec", "autofocus")}`);
  if (m.dialog === "before") {
    const asks = r.steps.map((s, i) => [s, i]).filter(([s]) => s.ask), own = r.steps.findIndex((s) => s.k === "secret"), risky = r.steps.findIndex((s) => s.k === "press" && RISK.test(s.name));
    return box('data-small="true"', "Przed startem", esc(r.name), `${asks.map(([s, i]) => `<label class="pw-ask"><span class="pw-lab">${esc(s.name)}</span><input class="field" data-f="before" data-i="${i}" value="${esc(s.value)}"></label>`).join("")}${own >= 0 || risky >= 0 ? `<p class="muted">${[own >= 0 && `W kroku ${own + 1} wpiszesz hasło.`, risky >= 0 && `Przed krokiem ${risky + 1} Desk poprosi o zgodę.`].filter(Boolean).join(" ")}</p>` : ""}`, `${btn("nodialog", "Anuluj", "quiet")}${btn("go", "Uruchom", "primary", "play")}`);
  }
  return box('data-small="true" data-tone="bad"', "Usunąć powtórkę?", esc(r.name), `<ul class="dlg-will"><li>Nagrane kroki<b>${r.steps.length}</b></li>${r.keys ? `<li>Skrót<b>${esc(r.keys)}</b></li>` : ""}${r.voice ? "<li>Komenda głosowa<b>1</b></li>" : ""}</ul>`, `${btn("nodialog", "Anuluj", "quiet", "", "autofocus")}${btn("del", "Usuń", "danger-solid")}`);
}

export function deskWindow(m) {
  const small = m.size === "small", r = m.recs.find((x) => x.id === m.sel), one = small && r && m.open;
  const list = `<ul class="pw-list" aria-label="Powtórki">${m.recs.map((x) => row(x, !small && x.id === m.sel)).join("")}</ul>`;
  const empty = `<div class="pw-empty">${DESK.face}<h2>Pokaż raz, Desk powtórzy</h2><p class="muted">Nagraj coś, co klikasz co tydzień: eksport, formularz, raport. Potem uruchomisz to skrótem albo głosem, bez agenta i bez zużywania limitu.</p>${btn("first", "Nagraj kroki", "primary", "rec")}</div>`;
  const body = m.tab === "jobs" ? '<p class="muted">Ta zakładka zostaje taka jak dziś.</p>' : !m.recs.length ? empty : small ? (one ? detail(r, m) : list) : `<div class="pw-cols">${list}${r ? detail(r, m) : ""}</div>`;
  return `<div class="win app2">${rail(small)}<div class="page">${one ? "" : `<header class="page-head"><h1 class="hero-title">Automatyzacje</h1>${m.recs.length && m.tab !== "jobs" ? btn("first", "Nagraj kroki", small ? "primary" : "ghost", "rec") : ""}</header><div class="tabs" role="group" aria-label="Widok"><button type="button" data-act="jobs" aria-pressed="${m.tab === "jobs"}">Automatyzacje <span class="badge">4</span></button><button type="button" data-act="replays" aria-pressed="${m.tab !== "jobs"}">Powtórki <span class="badge">${m.recs.length}</span></button></div>`}<div class="pw-body">${body}</div></div>${m.dialog ? dialog(m, r) : ""}${m.toast ? `<div class="toast-stack"><div class="toast" role="status">${svg(I.done, 15, 2)}<span>${esc(m.toast.text)}</span>${m.toast.undo ? btn("undo", "Cofnij", "ghost") : ""}</div></div>` : ""}</div>`;
}

/* ---- Cudzy program: celowo inny niż Desk ---- */
const ROWS = [["FV 412", "Jan Przykładowy", "1 240,00 zł"], ["FV 413", "Biuro Wzór", "3 980,00 zł"], ["FV 414", "Sklep Testowy", "615,50 zł"], ["FV 415", "Anna Przykładowa", "2 100,00 zł"], ["FV 416", "Hotel Wzorcowy", "8 450,00 zł"]];
const LIST = { Zamówienia: [["ZS 1040", "Szafa przesuwna", "nowe"], ["ZS 1041", "Stół rozkładany", "w produkcji"], ["ZS 1042", "Komoda", "wysłane"]], Faktury: ROWS, Klienci: [["Jan Przykładowy", "Poznań", "4 zamówienia"], ["Biuro Wzór", "Kalisz", "11 zamówień"]] };
const file = (a) => `faktury-${(a.month || "wszystkie").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").trim().replace(/\s+/g, "-")}.csv`;
export const fileName = file;
export const newApp = () => ({ view: "Zamówienia", month: "", dlg: null, pass: "", note: "" });
/** Co program robi po naciśnięciu. */
export function pressed(a, name) {
  if (LIST[name]) return { ...a, view: name, note: "" };
  if (name === "Eksportuj CSV" || name === "Pobierz CSV") return { ...a, dlg: "save" };
  if (name === "Przekaż księgowej") return { ...a, dlg: "send", pass: "" };
  if (name === "Zapisz" || name === "Zastąp") return { ...a, dlg: null, note: `Zapisano ${file(a)}` };
  if (name === "Wyślij") return { ...a, dlg: null, pass: "", note: "Wysłano do ksiegowa@przyklad.pl" };
  return { ...a, dlg: null };
}
export function program(a, variant) {
  const b = (n, main) => `<button type="button" class="ap-b${main ? " is-main" : ""}" data-n="${n}">${n}</button>`, csv = variant === "renamed" ? "Pobierz CSV" : "Eksportuj CSV";
  const month = `<label class="ap-f">Miesiąc<input data-n="Miesiąc" value="${esc(a.month)}" autocomplete="off"></label>`, tools = a.view !== "Faktury" ? `<span class="ap-gap"></span>` : variant === "moved" ? `${b("Przekaż księgowej")}${b(csv)}<span class="ap-gap"></span>${month}` : `${month}<span class="ap-gap"></span>${b(csv)}${b("Przekaż księgowej")}`;
  const dlg = { save: ["Zapisz plik", `<label class="ap-f is-wide">Nazwa<input value="${file(a)}" readonly tabindex="-1"></label>`, "Zapisz"], send: ["Wiadomość do księgowej", `<p>Do: ksiegowa@przyklad.pl</p><p>Załącznik: ${file(a)}</p><label class="ap-f is-wide">Hasło do poczty<input type="password" data-n="Hasło do poczty" data-secret value="${esc(a.pass)}" autocomplete="off"></label>`, "Wyślij"], exists: ["Plik już istnieje", `<p>${file(a)} jest już w folderze. Zastąpić go?</p>`, "Zastąp"] }[a.dlg];
  return `<div class="ap" data-variant="${variant}"><div class="ap-title"><i></i><i></i><i></i><b>Sprzedaż</b><span>${a.view}</span></div><div class="ap-main"><nav>${Object.keys(LIST).map((n) => `<button type="button" data-n="${n}"${n === a.view ? " data-on" : ""}>${n}</button>`).join("")}</nav><div class="ap-view"><div class="ap-tools"><h4>${a.view}</h4>${tools}</div><div class="ap-rows">${LIST[a.view].map((r) => `<p>${r.map((c) => `<span>${c}</span>`).join("")}</p>`).join("")}</div>${a.note ? `<p class="ap-note" role="status">${a.note}</p>` : ""}</div></div>${dlg ? `<div class="ap-veil"></div><section class="ap-dlg" aria-label="${dlg[0]}"><b>${dlg[0]}</b>${dlg[1]}<div class="ap-foot">${b("Anuluj")}${b(dlg[2], true)}</div></section>` : ""}</div>`;
}

/* ---- Pasek nad systemem ---- */
const kbd = '<kbd>Esc</kbd><kbd>Esc</kbd>';
function bar(v) {
  const acts = (v.acts ?? []).map(([id, text, main]) => `<button type="button" class="dov-b${main ? " is-main" : ""}" data-act="${id}">${text}</button>`).join("");
  const head = `<div class="dov dov-draw pw-bar" data-theme="obsidian" data-host="bar" data-state="${v.st}"${v.icon ? " data-msg" : ""}><span class="dov-light" aria-hidden="true"><i></i><i></i><i></i></span>`;
  if (v.icon) return `${head}<div class="dov-msg"><span class="dov-ico">${svg(I[v.icon], 16, 2)}</span><div role="status"><b>${v.say}</b>${v.line ? `<p>${v.line}</p>` : ""}</div>${v.old ? `<figure>${v.old}<figcaption>przy nagraniu</figcaption></figure>` : ""}</div>${acts ? `<div class="dov-acts">${acts}</div>` : ""}</div>`;
  return `${head}<div class="dov-top"><span class="dov-who"><span class="dov-sign" aria-hidden="true"></span>${v.who}</span><span class="dov-clock">${v.at ?? ""}</span></div>${v.say ? `<div class="dov-row"><div><b role="status">${v.say}</b>${v.line ? `<p>${v.line}</p>` : ""}</div><div class="dov-acts">${acts}</div></div>` : ""}${v.part === undefined ? "" : `<span class="dov-bar" aria-hidden="true"><i style="transform:scaleX(${v.part})"></i></span>`}</div>`;
}
const LATER = { lost: 1, pick: 1, picked: 1, agent: 1, found: 1 };
export function control(m) {
  const r = m.recs.find((x) => x.id === m.sel), all = r?.steps.length ?? 0, s = r?.steps[m.k], n = m.taken.length, at = `${Math.min(m.k + 1, all)} z ${all}`, old = s && LATER[m.scene] ? crop(s) : "";
  const save = m.solo ? "Zapamiętaj" : "Zapamiętaj i idź dalej";
  const v = {
    record: { st: "listen", who: "Nagrywam", at: count(n), say: n ? esc(words(m.taken[n - 1])) : "Zrób to raz, tak jak zwykle", acts: [["recpause", "Pauza"], ["finish", "Zakończ", true]] },
    secret: { st: "pass", who: "Nie nagrywam: pole hasła", at: count(n), say: "Hasła nie zapisuję", line: "Przy powtórce wpiszesz je samodzielnie.", acts: [["recpause", "Pauza"], ["finish", "Zakończ", true]] },
    recpause: { st: "hold", icon: "pause", say: "Nagrywanie wstrzymane", line: `Zapisane: ${count(n)}. Tego, co robisz teraz, Desk nie zapisuje.`, acts: [["resume", "Nagrywaj dalej", true], ["finish", "Zakończ"]] },
    run: { st: "draw", who: "Powtarzam", at, say: s ? esc(words(s.ask ? { ...s, ask: false } : s)) : "Kończę", part: m.k / (all || 1), acts: [["hold", "Pauza"], ["halt", `Zatrzymaj ${kbd}`]] },
    hold: { st: "hold", icon: "pause", say: "Pauza, mysz jest Twoja", line: `Zrobione ${m.k} z ${all}. Nie ruszę dalej, dopóki nie klikniesz „Dokończ”.`, acts: [["cont", "Dokończ", true], ["halt", "Zakończ"]] },
    own: { st: "ask", icon: "lock", say: `Twoja kolej: ${s ? esc(s.name.toLowerCase()) : ""}`, line: "Nie widzę, co wpisujesz. Gdy skończysz, kliknij „Dalej”.", acts: [["ownok", "Dalej", true], ["halt", "Zakończ"]] },
    ask: { st: "ask", who: "Czekam na zgodę", at },
    lost: { st: "lost", icon: "lost", say: `Zatrzymano na kroku ${m.k + 1}`, line: `Nie ma tu „${s ? esc(s.name) : ""}”. Nic nie kliknięto.`, old, acts: [["pick", "Pokaż nowy przycisk", true], ["agent", "Poproś agenta"], ["halt", "Zakończ"]] },
    window: { st: "lost", icon: "lost", say: `Zatrzymano na kroku ${m.k + 1}`, line: m.miss ? "To okno nadal czeka na odpowiedź. Odpowiedz w nim, a potem kliknij „Dokończ”." : "Program pokazał okno, którego nie było przy nagraniu. Odpowiedz w nim i kliknij „Dokończ”.", acts: [["cont", "Dokończ", true], ["halt", "Zakończ"]] },
    pick: { st: "listen", who: "Wskaż cel", at: m.solo ? "" : at, say: `Kliknij to, co zastępuje „${s ? esc(s.name) : ""}”`, line: m.miss ? "To nie jest przycisk ani pole. Wskaż coś innego." : "To kliknięcie tylko wskazuje, program go nie dostanie.", acts: [["unpick", "Anuluj"]] },
    picked: { st: "hold", icon: "point", say: `„${esc(m.pick ?? "")}” zamiast „${s ? esc(s.name) : ""}”?`, line: "Następnym razem Desk od razu znajdzie nowy.", acts: [["keep", save, true], ["pick", "Wskaż inny"]] },
    agent: { st: "draw", who: "Claude szuka", at: "z Twojego limitu", say: `Szuka, co zastępuje „${s ? esc(s.name) : ""}”`, line: "Tylko patrzy na to jedno okno. Niczego nie klika.", acts: [["halt", "Zatrzymaj"]] },
    found: { st: "hold", icon: "point", say: `Claude: to samo robi teraz „${esc(m.pick ?? "")}”`, line: "Stoi w tym samym miejscu i otwiera ten sam zapis pliku.", acts: [["keep", save, true], ["pick", "Wskażę inny"]] },
    done: { st: "done", icon: "done", say: "Gotowe", line: `${count(all)} w ${m.secs ?? 14} s, bez agenta`, acts: [["toDesk", "Pokaż w Desku"]] },
    halted: { st: "pass", icon: "stop", say: "Zatrzymane", line: `Zrobione ${m.k} z ${all}. Tego, co już się stało, Desk nie cofa.`, acts: [["toDesk", "Pokaż w Desku"]] },
  }[m.scene];
  return v ? bar(v) : "";
}
/** Prawdziwa karta zgody hamulca. Staje po tej stronie, po której nie zasłania przycisku. */
export function consent(m) {
  const r = m.recs.find((x) => x.id === m.sel), s = r?.steps[m.k];
  if (m.scene !== "ask" || !s) return "";
  const mail = s.name === "Wyślij";
  return `<section class="kw-card kw-consent" data-brake data-new="true" aria-label="Wysłać wiadomość?"><div class="kw-lamp" aria-hidden="true"><i></i><i></i><i></i></div><header class="kw-ask"><span class="kw-medal" aria-hidden="true">${svg(I.send, 20)}</span><div class="kw-two"><b>${mail ? "Wysłać wiadomość?" : `Kliknąć „${esc(s.name)}”?`}</b><span class="kw-soft kw-where">Powtórka · krok ${m.k + 1} z ${r.steps.length}</span></div><span class="kw-brake">${svg(I.shield, 13)}Hamulec</span></header><div class="kw-what"><h4>Co się stanie</h4><ul><li>${svg(I.send, 15)}<span>Wyśle wiadomość</span><span class="kw-code">${mail ? "ksiegowa@przyklad.pl" : esc(s.win ?? "")}</span></li></ul><pre tabindex="0" aria-label="Czego dotyczy prośba">Okno: ${esc(s.win ?? "")}
Przycisk: ${esc(s.name)}${mail ? `\nZałącznik: ${file(m.app)}` : ""}</pre><p class="kw-soft">Zgoda jest na ten jeden raz.</p></div><footer class="kw-answers"><button type="button" class="btn-primary" data-act="yes">Zezwól</button><button type="button" class="btn-ghost" data-act="no">Odrzuć</button></footer></section>`;
}
export const outside = (m) => `<div class="pc-paper"></div><div class="pc-sys"><span>Sprzedaż</span><span>pt. 1 sty 17:40</span></div><div class="pc-notch"></div><div class="pc-app">${program(m.app, m.variant)}</div><span class="pc-ring" hidden></span><div class="pc-card app2">${consent(m)}</div><div class="pc-bar">${control(m)}</div>`;
export const IN_DESK = ["desk"];
export const stage = (m) => (IN_DESK.includes(m.scene) ? deskWindow(m) : outside(m));
export const fresh = () => ({ scene: "desk", size: "wide", variant: "same", tab: "replays", recs: samples(), sel: "raport", open: true, edit: null, field: null, err: "", dialog: null, toast: null, fresh: false, app: newApp(), taken: [], k: 0, pick: null, solo: false, miss: false });
