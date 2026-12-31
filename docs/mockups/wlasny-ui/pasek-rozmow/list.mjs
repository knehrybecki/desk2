// Pasek Rozmów: jedna treść, wygląd zmienia data-r (a Gałązka rozmów, b Jedna linia). Działa w budowaniu i na stronie; twarze rysuje awatary/avatars.mjs, przyciski i menu mają klasy z czesci/parts.css.
import { face, WHO } from "../awatary/avatars.mjs";
const cIc = (d, s = 14, w = 1.75) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const CD = {
  plus: "M12 5v14M5 12h14", chev: "m6 9 6 6 6-6", x: "m6 6 12 12M6 18 18 6", find: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16 16l5 5", side: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 3v18", save: "M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4z", pen: "m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z", ok: "m5 12.500 4.500 4.500L19 7.500", chat: "M4 4h16v12H9l-5 4z", clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2", screen: "M3 5h18v11H3zM8 20h8M12 16v4", live: "M5 10v4M9 6v12M13 9v6M17 5v14M21 10v4",
  home: "M4 11 12 4l8 7v9H4z", grid: "M4 4h7v9H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 17h7v3H4z", draw: "M4 5h16v6H4zM4 15h7v4H4zM15 15h5v4h-5z", bot: "M5 9h14v10H5zM12 9V5M9 14h.01M15 14h.01", bell: "M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8M10 20.500h4", gear: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4",
};
const cHue = (id) => { const h = WHO[id][2]; return `--h:${h};--c:${WHO[id][3]};--hh:${h > 20 && h < 110 ? h - 50 : h + 55}`; };
/** stan: [słowo, twarz, znak] */
const CST = { work: ["pracuje", "work", "M21 12a9 9 0 1 1-6.219-8.560"], bg: ["pracuje w tle", "bg", "M3.540 8.920a9 9 0 0 1 16.920 0M20.460 15.080a9 9 0 0 1-16.920 0"], wait: ["czeka", "wait", "M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0"], err: ["błąd", "err", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v6m0 3h.01"] };
const pl9 = (n, a, b, c) => (n === 1 ? a : n % 10 > 1 && n % 10 < 5 && (n % 100 < 12 || n % 100 > 14) ? b : c).replace("#", n);
const hit = (t, q) => { const i = q ? t.toLowerCase().indexOf(q.toLowerCase()) : -1; return i < 0 ? t : `${t.slice(0, i)}<mark>${t.slice(i, i + q.length)}</mark>${t.slice(i + q.length)}`; };

/** Rozmowa: {id, a, n nazwa, l ostatnie zdanie, me: napisał właściciel, p projekt, t godzina, st, now: co robi, nu nieprzeczytana, tmp, sv zapisana, live: [minuty, polecenia]} */
const R = (id, a, n, t, l, more = {}) => ({ id, a, n, t, l, ...more });
const DAY = () => [
  ["Dzisiaj", [
    R("vat", "claude", "Czym różni się faktura od paragonu", "21:40", "Paragon bez NIP nie wystarczy, żeby odliczyć VAT."),
    R("narty", "gemini", "Plan wyjazdu na narty", "20:15", "A ile zajmie dojazd z Wrocławia?", { me: true, p: "wyjazdy" }),
    R("rabat", "codex", "Tabela rabatów na styczeń", "18:02", "Gotowe. Tabela ma 12 wierszy i sumę na dole.", { p: "sklep-demo", nu: true }),
  ]],
  ["Wczoraj", [
    R("winda", "claude", "List do wspólnoty w sprawie windy", "19:26", "Skróciłem list do jednej strony i dodałem datę usterki."),
    R("live", "claude", "Ekran na żywo", "17:52", "", { kids: LIVE9 }),
    R("logo", "grok", "Pomysły na nazwę kawiarni", "12:08", "Mam jeszcze pięć krótszych, wszystkie po polsku.", { sv: true }),
  ]],
  ["Ostatnie 7 dni", [
    R("prezent", "gemini", "Prezent dla taty do 200 zł", "26.12", "Weź tę latarkę czołową, ma dobre opinie.", { me: true }),
    R("pompa", "claude", "Jak działa pompa ciepła", "24.12", "W skrócie: przenosi ciepło, zamiast je wytwarzać."),
  ]],
];
const LIVE9 = [
  { id: "l1", n: "Otwórz Brave i znajdź lot do Rzymu", t: "17:52", m: 6, k: 14 }, { id: "l2", n: "Przenieś faktury z Pobranych do folderu 2026", t: "15:47", m: 3, k: 9 }, { id: "l3", n: "Zmniejsz zdjęcie do 2 MB", t: "15:46", m: 1, k: 4 },
  { id: "l4", n: "Ustaw ciemny motyw w Kalendarzu", t: "15:44", m: 1, k: 3 }, { id: "l5", n: "Bez polecenia", t: "15:42", m: 0, k: 0 },
];
const MORE = ["Umowa najmu na rok", "Menu na sylwestra dla ośmiu osób", "Skąd bierze się zorza", "Porównanie ubezpieczeń auta", "Ćwiczenia na plecy przy biurku", "Tłumaczenie instrukcji zmywarki", "Bardzodługanazwabezżadnejspacjiktóramusisięgdzieśuciąć", "Rozkład jazdy do Krakowa i z powrotem, z przesiadką w Katowicach i noclegiem", "Reklamacja butów", "Lista rzeczy na biwak"];
export const FIRST = "vat";
/** Dane widoku. over: {id: zmiany}, gone: usunięte */
export function data(view, over = {}, gone = new Set()) {
  if (view === "pusto") return [];
  const g = DAY();
  if (view === "duzo") { let i = 0; const who = ["claude", "codex", "gemini", "grok", "mistral", "antigravity"]; g.push(["Starsze", Array.from({ length: 48 }, () => { const k = i++; return R(`m${k}`, who[k % 6], MORE[k % 10], `${String(28 - (k % 27)).padStart(2, "0")}.${11 - Math.floor(k / 27)}`, k % 3 ? "Poprawiłem i dopisałem krótkie podsumowanie na końcu." : "Dziękuję, to wystarczy.", { me: !(k % 3) }); })]); }
  if (view === "tymcz") g[0][1].unshift(R("tmp", "claude", "Rozmowa tymczasowa", "21:52", "Hasło do sieci gości ma co najmniej 12 znaków.", { tmp: true }));
  return g.map(([d, list]) => [d, list.filter((r) => !gone.has(r.id)).map((r) => ({ ...r, ...over[r.id] }))]).filter(([, l]) => l.length);
}
export const everyone = (g) => g.flatMap(([, l]) => l.flatMap((r) => (r.kids ? r.kids.map((k) => ({ ...r, ...k, kids: undefined, live: true, l: "" })) : [r])));

const sign9 = (r) => (r.st ? `<span class="c-mk" data-st="${r.st}" role="img" aria-label="${CST[r.st][0]}" title="${CST[r.st][0]}">${cIc(CST[r.st][2], 12, 2)}</span>` : r.nu ? '<i class="c-new" role="img" aria-label="Nowe" title="Nowa odpowiedź"></i>' : "");
const tool = (act, id, ic, words) => `<button type="button" class="c-ib" data-c="${act}:${id}" aria-label="${words}" title="${words}">${cIc(CD[ic], 13)}</button>`;
const under = (r, q) => (r.st && r.st !== "bg" ? `<b data-st="${r.st}">${CST[r.st][0]}</b><i>·</i><span class="cut">${r.now ?? r.l}</span>` : r.tmp ? `<b>tymczasowa</b><i>·</i><span class="cut">znika po zamknięciu</span>` : `${r.p ? `<span class="c-p">${hit(r.p, q)}</span><i>·</i>` : ""}<span class="cut">${r.me ? "Ty: " : ""}${hit(r.l, q)}</span>`);
/** Wiersz rozmowy. */
const row9 = (r, m) => (m.edit === r.id
  ? `<div class="c-row c-ed" data-id="${r.id}" style="${cHue(r.a)}">${face(r.a, 24, "rest", true)}<input class="k-in" aria-label="Nazwa rozmowy" value="${r.n}" data-name="${r.id}" spellcheck="false">${tool("named", r.id, "ok", "Zapisz nazwę")}${tool("unedit", r.id, "x", "Anuluj zmianę nazwy")}</div>`
  : `<div class="c-row" data-id="${r.id}" data-st="${r.st ?? ""}"${m.sel === r.id ? " data-on" : ""}${r.nu ? " data-new" : ""}${r.tmp ? " data-tmp" : ""} style="${cHue(r.a)}"><button type="button" class="c-it" data-c="go:${r.id}"${m.sel === r.id ? ' aria-current="true"' : ""} title="${r.n}">${face(r.a, 24, r.st ? CST[r.st][1] : "rest", true)}<span class="c-tx"><span class="c-l1"><b class="cut">${hit(r.n, m.q)}</b><time>${r.t}</time></span><span class="c-l2">${under(r, m.q)}${sign9(r)}</span></span></button>${r.tmp ? "" : `<span class="c-tools">${r.sv ? tool("edit", r.id, "pen", "Zmień nazwę") + tool("save", r.id, "x", "Usuń z zapisanych") : tool("save", r.id, "save", "Zapisz rozmowę") + tool("drop", r.id, "x", "Usuń rozmowę")}</span>`}</div>`);
const kid9 = (k, m, last) => `<button type="button" class="c-kid" data-c="go:${k.id}"${m.sel === k.id ? " data-on" : ""}${last ? "" : " data-more"}${k.nu ? " data-new" : ""} title="${k.n}" style="${cHue("claude")}"><i class="c-knot"></i><span class="c-kt"><span class="cut">${hit(k.n, m.q)}</span><small>${k.t} · ${k.m ? `${k.m} min · ${pl9(k.k, "# czynność", "# czynności", "# czynności")}` : "zakończona od razu"}</small></span>${k.nu ? '<i class="c-new" role="img" aria-label="Nowe" title="Nowa odpowiedź"></i>' : ""}</button>`;
/** Rozmowy na żywo z jednego dnia to jeden wiersz i jego gałązki. */
const live9 = (r, m) => { const open = m.q || m.open.has(r.id), nu = r.kids.filter((k) => k.nu).length, kids = m.q ? r.kids.filter((k) => k.n.toLowerCase().includes(m.q.toLowerCase())) : r.kids; return `<div class="c-row c-lv" data-id="${r.id}"${!open && r.kids.some((k) => k.id === m.sel) ? " data-holds" : ""} style="${cHue(r.a)}"><button type="button" class="c-it" data-c="fold:${r.id}" aria-expanded="${!!open}" title="${open ? "Zwiń" : "Pokaż"} rozmowy na żywo"><span class="c-scr">${cIc(CD.live, 14)}</span><span class="c-tx"><span class="c-l1"><b class="cut">Ekran na żywo</b><small class="c-n">${kids.length}</small>${cIc(CD.chev, 12, 2)}</span><span class="c-l2"><span class="cut">${open ? "sterowanie ekranem głosem" : r.kids.slice(0, 2).map((k) => k.n).join(", ")}</span>${nu && !open ? `<small class="c-nn">${pl9(nu, "# nowa", "# nowe", "# nowych")}</small>` : ""}</span></span></button></div>${open ? kids.map((k, i) => kid9(k, m, i === kids.length - 1)).join("") : ""}`; };

/** Cały pasek. m: {view, sel, q, open: Set, edit, menu, over, gone} */
export function panel(m) {
  const all = data(m.view, m.over, m.gone), ok = (r) => !m.q || [r.n, r.p, r.l].some((x) => (x ?? "").toLowerCase().includes(m.q.toLowerCase())) || r.kids?.some((k) => k.n.toLowerCase().includes(m.q.toLowerCase()));
  const flat = all.flatMap(([, l]) => l).filter(ok), saved = flat.filter((r) => r.sv), waits = flat.filter((r) => r.st === "wait" && !r.sv), rest = all.map(([d, l]) => [d, l.filter((r) => ok(r) && !r.sv && r.st !== "wait")]).filter(([, l]) => l.length);
  const part = (n, list, more = "") => (list.length ? `<section class="c-sec"${more}><h4>${n}</h4>${list.map((r) => (r.kids ? live9(r, m) : row9(r, m))).join("")}</section>` : "");
  const found = saved.length + waits.length + rest.reduce((n, [, l]) => n + l.reduce((s, r) => s + (r.kids ? r.kids.filter((k) => k.n.toLowerCase().includes((m.q || "").toLowerCase())).length : 1), 0), 0);
  return `<header class="c-top"><h3>Rozmowy</h3><span class="c-split"><button type="button" class="k-b" data-kind="plain" data-c="new" title="Nowa rozmowa w czystym folderze (⌘R)">${cIc(CD.plus, 14, 2)}<span>Nowa</span></button><button type="button" class="k-b" data-kind="plain" data-c="menu" aria-haspopup="menu" aria-expanded="${!!m.menu}" aria-label="Rodzaj nowej rozmowy" title="Rodzaj nowej rozmowy">${cIc(CD.chev, 12, 2)}</button>${m.menu ? `<div class="k-menu c-menu" role="menu"><button type="button" class="k-it" role="menuitem" data-c="new">${cIc(CD.chat)}<span>Nowa rozmowa</span><kbd>⌘R</kbd></button><button type="button" class="k-it" role="menuitem" data-c="temp">${cIc(CD.clock)}<span>Tymczasowa<small>znika po zamknięciu albo po 24 h</small></span></button></div>` : ""}</span><button type="button" class="k-b" data-kind="icon" data-c="hide" aria-label="Ukryj listę" title="Ukryj listę (⌘S)">${cIc(CD.side, 16)}</button></header>
<label class="c-find">${cIc(CD.find, 14)}<input type="search" aria-label="Szukaj rozmowy" placeholder="Szukaj rozmowy…" value="${m.q}" data-q spellcheck="false">${m.q ? `<button type="button" class="c-ib" data-c="clear" aria-label="Wyczyść szukanie" title="Wyczyść szukanie">${cIc(CD.x, 13)}</button>` : ""}</label>
<div class="c-list" data-list>${m.q && found ? `<p class="c-found" role="status">${pl9(found, "Znaleziono # rozmowę", "Znaleziono # rozmowy", "Znaleziono # rozmów")}</p>` : ""}${part("Czeka na Ciebie", waits, " data-wait")}${part("Zapisane", saved)}${rest.map(([d, l]) => part(d, l)).join("")}${all.length ? (found ? "" : `<div class="c-none">${face("raporty", 48, "sleep", true)}<p>Brak pasujących rozmów.</p><button type="button" class="k-b" data-kind="plain" data-c="clear"><span>Wyczyść szukanie</span></button></div>`) : `<div class="c-none">${face("raporty", 48, "rest", true)}<p>Tu pojawią się Twoje rozmowy.</p></div>`}</div>`;
}
export const cTabs = (list, m) => list.map((r) => `<div class="c-tab"${m.sel === r.id ? " data-on" : ""} data-st="${r.st ?? ""}" style="${cHue(r.a)}"><button type="button" data-c="go:${r.id}">${face(r.a, 20, r.st ? CST[r.st][1] : "rest", true)}<b class="cut">${r.n}</b></button>${tool("shut", r.id, "x", "Zamknij kartę")}${m.view === "dymek" && m.sel === r.id ? `<div class="k-tip c-tip" role="tooltip">${r.n}</div>` : ""}</div>`).join("");
export const openBtn = (waits) => `<button type="button" class="k-b c-open" data-kind="icon" data-c="show" aria-label="Pokaż listę" title="Pokaż listę (⌘S)">${cIc(CD.side, 16)}${waits ? `<em>${waits}</em>` : ""}</button>`;
export const cRail = () => `<nav class="c-rail" aria-label="Pasek">${["find", "home", "grid", "chat", "draw", "bot", "", "live", "bell", "gear"].map((k) => (k ? `<span${k === "chat" ? " data-on" : ""}>${cIc(CD[k], 18)}</span>` : "<i></i>")).join("")}</nav>`;
