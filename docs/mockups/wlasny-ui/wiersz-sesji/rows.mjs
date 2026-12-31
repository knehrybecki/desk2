// Wiersze Sesji, karty, „Czeka na Ciebie”, Rozmowy i Boty. Jedna treść, wygląd zmienia data-look na przodku (0 dziś, a Gałązka, b Kartoniki, c Rejestr).
// Ten plik działa w budowaniu i na stronie; twarze rysuje awatary/avatars.mjs.
import { face, WHO } from "../awatary/avatars.mjs";
const tIc = (d, s = 14, w = 1.75) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const TD = {
  chev: "m6 9 6 6 6-6", plus: "M12 5v14M5 12h14", x: "m6 6 12 12M6 18 18 6", folder: "M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", mac: "M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20", far: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01", cloud: "M17.500 19H9a7 7 0 1 1 6.710-9h1.790a4.500 4.500 0 1 1 0 9Z",
  bell: "M10.268 21a2 2 0 0 0 3.464 0M17 17H4a1 1 0 0 1-.74-1.673C4.590 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742M2 2l20 20M8.668 3.010A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.050", save: "M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4z", play: "m8 5 11 7-11 7z", pen: "m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z", bin: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13", clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2",
  crown: "M11.562 3.266a.5.5 0 0 1 .876 0L15.390 8.870a1 1 0 0 0 1.516.294L21.183 5.500a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.810a1 1 0 0 1-.957-.734L2.020 6.020a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z",
};
/** stan: [słowo, znak z aplikacji, twarz] */
export const ST = {
  work: ["pracuje", "M21 12a9 9 0 1 1-6.219-8.560", "work"], bg: ["pracuje w tle", "M3.540 8.920a9 9 0 0 1 16.920 0M20.460 15.080a9 9 0 0 1-16.920 0", "bg"], wait: ["czeka na Ciebie", "M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0", "wait"],
  done: ["gotowe", "m5 12 4 4L19 6", "done"], idle: ["gotowe", "m5 12 4 4L19 6", "rest"], err: ["błąd", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v6m0 3h.01", "err"], sleep: ["uśpiona", "M20 14.500A8 8 0 1 1 9.500 4a6.500 6.500 0 0 0 10.500 10.500z", "sleep"], queue: ["w kolejce", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2", "rest"],
};
const mk = (st) => `<span class="t-mk" data-st="${st}" role="img" aria-label="${ST[st][0]}" title="${ST[st][0]}">${tIc(ST[st][1], 14, 1.9)}</span>`;
// Drugi odcień światła jak w Stworkach: ciepły idzie w stronę różu, bo żółty znaczyłby „czeka”.
const hue = (id) => { const h = WHO[id][2]; return `--h:${h};--c:${WHO[id][3]};--hh:${h > 20 && h < 110 ? h - 50 : h + 55}`; };
const model = { claude: "Opus 5.6", codex: "GPT-6.3-Astra", gemini: "Gemini 4 Neon", grok: "Grok 5", mistral: "Vibe", cursor: "Cursor", antigravity: "Gemini 4 Neon", opencode: "OpenCode", shell: "terminal" };
const chev = (open) => `<span class="t-chev" data-open="${open}">${tIc(TD.chev, 12, 2)}</span>`;

/** Wiersz sesji. s: {id, a, n, st, age, key, d, lead, cloud, mute, boss, unread, more} */
export function sessionRow(s, m = {}) {
  const st = s.st, word = st === "wait" ? "czeka" : st === "err" ? "błąd" : "", d = s.d ?? 0;
  const sub = `${s.lead ? '<span class="t-lead">główna</span><i>·</i>' : ""}${s.cloud ? `<span class="t-cloud" title="Pracuje w chmurze, nie na tym Macu">${tIc(TD.cloud, 12)}</span>` : ""}<span class="cut">${model[s.a]}</span>${word ? `<i class="t-new">·</i><span class="t-word t-new" data-st="${st}">${word}</span>` : ""}${s.age || st === "sleep" ? `<i>·</i><span class="t-age">${st === "sleep" ? "uśpiona" : s.age}</span>` : ""}`;
  return `<div class="t-row" data-id="${s.id}" data-st="${st}" data-d="${d}"${s.last ? " data-last" : ""}${s.more ? " data-more" : ""}${m.sel === s.id ? " data-on" : ""}${m.hover === s.id ? " data-hover" : ""}${s.unread ? " data-unread" : ""} style="${hue(s.a)}"><button type="button" class="t-item" data-go="${s.id}"${m.sel === s.id ? ' aria-current="true"' : ""} title="${s.n} · ${ST[st][0]}"><span class="t-face">${face(s.a, m.big ?? 24, ST[st][2], true)}${s.boss ? `<span class="t-crown" role="img" aria-label="Kierownik" title="Kierownik">${tIc(TD.crown, 12).replace('fill="none"', 'fill="currentColor"')}</span>` : ""}</span><span class="t-txt"><span class="t-l1"><b class="cut">${s.n}</b>${s.mute ? `<span class="t-mute" title="Powiadomienia wyciszone">${tIc(TD.bell, 13)}</span>` : ""}${mk(st)}</span><span class="t-l2"><span class="t-sub">${sub}</span>${s.key ? `<kbd>${s.key}</kbd>` : ""}</span></span></button>${s.kids ? `<button type="button" class="t-ib t-fold" data-fold="${s.id}" aria-expanded="${!m.shut?.has(s.id)}" aria-label="${m.shut?.has(s.id) ? "Pokaż" : "Zwiń"} podsesje" title="${m.shut?.has(s.id) ? "Pokaż" : "Zwiń"} podsesje">${chev(!m.shut?.has(s.id))}</button>` : ""}</div>`;
}
const small = (k, more) => `<button type="button" class="t-help" data-kind="${k.kind ?? "help"}" data-st="${k.st}" data-d="1"${more ? " data-more" : ""}><i class="t-knot"></i><span class="t-ht"><b>${k.n}</b> <span>${k.t}</span></span><em>${k.w}</em></button>`;
const fold = (s, more) => { const by = {}; s.kids.forEach((k) => { by[k.st] = (by[k.st] ?? 0) + 1; }); return `<button type="button" class="t-help t-under" data-fold="${s.id}" data-d="1"${more ? " data-more" : ""}><i class="t-knot"></i><span class="t-ht"><span>Podsesje</span> ${s.kids.length}</span>${["wait", "err", "work"].filter((k) => by[k]).map((k) => `${mk(k)}<em>${by[k]}</em>`).join("")}</button>`; };

const flat = (hosts) => hosts.flatMap((h) => h.projects.flatMap((p) => p.nodes.flatMap((n) => n.list.flatMap((s) => [{ ...s, proj: p.n }, ...(s.kids ?? []).map((k) => ({ ...k, d: 1, proj: p.n }))]))));
export const all = flat;
/** Drzewo. m: {sel, hover, shut:Set, over:{id:stan}} */
export function tree(hosts, m) {
  const set = (s) => (m.over?.[s.id] ? { ...s, st: m.over[s.id], unread: m.over[s.id] === "done" } : s);
  return hosts.map((h) => {
    const n = flat([h]).length, hOpen = !m.shut.has(h.id);
    return `<section class="t-hosts"><button type="button" class="t-host" data-fold="${h.id}" aria-expanded="${hOpen}">${tIc(h.far ? TD.far : TD.mac, 15)}<b>${h.n}</b><span class="t-det cut">${h.det ?? ""}</span><span class="t-num">${n}</span>${chev(hOpen)}</button>${hOpen ? h.projects.map((p) => {
      const pOpen = !m.shut.has(p.id), holds = !pOpen && flat([{ projects: [p] }]).some((s) => s.id === m.sel);
      return `<div class="t-proj"><button type="button" class="t-pb" data-fold="${p.id}" aria-expanded="${pOpen}"${holds ? " data-holds" : ""}>${chev(pOpen)}<span class="t-fo" style="color:${p.c}">${tIc(TD.folder, 15)}</span><b class="cut">${p.n}</b></button><button type="button" class="t-ib" aria-label="Nowa sesja w ${p.n}" title="Nowa sesja w ${p.n}">${tIc(TD.plus, 15)}</button></div>${pOpen ? p.nodes.map((w) => {
        const list = w.list.map(set), kids = list.flatMap((s) => s.kids ?? []).map(set), every = [...list, ...kids], open = !m.shut.has(w.id), on = every.some((s) => s.id === m.sel);
        const tone = ["wait", "err", "work", "bg"].find((k) => every.some((s) => s.st === k)) ?? "idle";
        const count = ["wait", "err", "work"].map((k) => [k, every.filter((s) => s.st === k).length]).filter((c) => c[1]);
        return `<div class="t-node"${on ? " data-on" : ""}${open ? "" : " data-shut"}><button type="button" class="t-work" data-fold="${w.id}" aria-expanded="${open}"${!open && on ? " data-holds" : ""}><i class="t-dot" data-st="${tone}"></i><span class="cut">${w.n}</span>${w.main ? "<small>główny</small>" : ""}<span class="t-gap"></span>${open ? "" : `<span class="t-sum t-new">${every.length}${count.map(([k, c]) => `${mk(k)}<em>${c}</em>`).join("")}</span>`}${chev(open)}</button>${open ? list.map((s, i) => {
          const more = i < list.length - 1, shut = m.shut.has(s.id), under = [...(s.notes ?? []), ...(shut || !s.kids ? [] : s.kids.map(set))];
          return sessionRow({ ...s, more: more || under.length > 0 || (shut && s.kids), last: !more && !under.length }, m) + under.map((k, j) => { const mr = more || j < under.length - 1 || (shut && s.kids); return k.a ? sessionRow({ ...k, d: 1, more: mr }, m) : small(k, mr); }).join("") + (shut && s.kids ? fold({ ...s, kids: s.kids.map(set) }, more) : "");
        }).join("") : ""}</div>`;
      }).join("") : ""}`;
    }).join("") : ""}</section>`;
  }).join("");
}
export function waiting(hosts, m) {
  const rows = flat(hosts).map((s) => (m.over?.[s.id] ? { ...s, st: m.over[s.id] } : s)).filter((s) => s.st === "wait"), shown = m.allWait ? rows : rows.slice(0, 4);
  if (!rows.length) return "";
  return `<section class="t-wait" aria-label="Czeka na Ciebie"><header><i class="t-dot" data-st="wait"></i><b>Czeka na Ciebie</b><span>${rows.length}</span></header>${shown.map((s) => `<button type="button" class="t-wr" data-go="${s.id}" style="${hue(s.a)}">${face(s.a, 24, "wait", true)}<span class="t-wt"><span class="t-w1"><b class="cut">${s.n}</b><span class="cut">${s.proj}</span><em>${s.age}</em></span><span class="t-w2"><span class="t-new">${s.proj} · </span>${s.asks ?? "Uruchomić to polecenie? pnpm test orders"}</span></span></button>`).join("")}${rows.length > 4 ? `<button type="button" class="t-rest" data-allwait>${m.allWait ? "Pokaż mniej" : `Jeszcze ${rows.length - 4}`}</button>` : ""}</section>`;
}
export const tabs = (list, m) => list.map((s) => `<div class="t-tab" data-st="${s.st}"${m.sel === s.id ? " data-on" : ""}${m.hover === s.id ? " data-hover" : ""} style="${hue(s.a)}"><button type="button" class="t-tb" data-go="${s.id}" aria-pressed="${m.sel === s.id}" title="${s.n} · ${ST[s.st][0]}">${mk(s.st)}${face(s.a, 20, ST[s.st][2], true)}<span class="t-tf"><b class="cut">${s.n}</b>${s.key ? `<kbd>${s.key}</kbd>` : ""}</span></button><button type="button" class="t-ib" aria-label="Zamknij i zakończ ${s.n}" title="Zamknij i zakończ sesję">${tIc(TD.x, 13)}</button></div>`).join("");
export const talk = (r) => `<div class="t-talk" data-st="${r.st ?? ""}"${r.on ? " data-on" : ""}${r.hover ? " data-hover" : ""}${r.unread ? " data-unread" : ""} style="${hue(r.a)}"><button type="button" class="t-item"><span class="t-face t-new">${face(r.a, 24, r.st ? ST[r.st][2] : "rest", true)}</span><span class="t-txt"><span class="t-l1"><b class="cut">${r.n}</b></span>${r.p ? `<span class="t-l2"><span class="t-sub"><span class="cut">${r.p}</span></span></span>` : ""}</span></button>${r.tmp ? '<small class="t-tmp">tymczasowa</small>' : ""}${r.st ? mk(r.st) : ""}<time>${r.t}</time><span class="t-acts"><button type="button" class="t-ib" aria-label="Zapisz rozmowę" title="Zapisz rozmowę">${tIc(TD.save, 13)}</button><button type="button" class="t-ib" aria-label="Usuń rozmowę" title="Usuń rozmowę">${tIc(TD.x, 13)}</button></span></div>`;
export const bot = (r) => `<div class="t-bot" data-st="${r.st}"${r.on ? " data-on" : ""}${r.hover ? " data-hover" : ""}${r.unread ? " data-unread" : ""} style="${hue(r.a)}"><button type="button" class="t-item"><span class="t-face">${face(r.a, 24, ST[r.st][2], true)}<i class="t-sd" data-st="${r.st}"></i></span><span class="t-txt"><span class="t-l1"><b class="cut">${r.n}</b>${r.mute ? `<span class="t-mute" title="Powiadomienia wyciszone">${tIc(TD.bell, 13)}</span>` : ""}${r.rut ? `<span class="t-rut" title="Aktywna rutyna">${tIc(TD.clock, 11, 2)}</span>` : ""}</span><span class="t-l2"><span class="t-sub"><span class="cut">${r.p}</span></span></span></span></button><span class="t-acts"><button type="button" class="t-ib" aria-label="Uruchom teraz" title="Uruchom teraz">${tIc(TD.play, 12)}</button><button type="button" class="t-ib" aria-label="Edytuj" title="Edytuj">${tIc(TD.pen, 13)}</button><button type="button" class="t-ib" aria-label="Usuń" title="Usuń">${tIc(TD.bin, 13)}</button></span></div>`;
export const TALKS = (st) => [{ a: "claude", n: "Czym różni się faktura od paragonu", t: "21:40", on: true, st }, { a: "gemini", n: "Plan wyjazdu na narty", p: "wyjazdy", t: "20:15", hover: true }, { a: "codex", n: "Tabela rabatów na styczeń", p: "sklep-demo", t: "18:02", unread: true }, { a: "grok", n: "Pomysł na nazwę", t: "wczoraj", tmp: true }];
export const BOTS = (st) => [{ a: "ceny", n: "Ceny", p: "Opus 5.6 · sklep-demo", st, on: true, rut: true }, { a: "poczta", n: "Poczta", p: "Sonnet 5.6", st: "idle", hover: true, mute: true }, { a: "raporty", n: "Raporty", p: "śpi do 6:00", st: "sleep", rut: true, unread: true }];

const S = (id, a, n, st, age, more = {}) => ({ id, a, n, st, age, ...more });
export const FOCUS = "lista";
/** Dane scen. scene: day, kids, shut, long, many, far, slim */
export function hosts(scene) {
  const K = scene === "slim" ? (i) => `Ctrl+Shift+${i}` : (i) => `⌘${i}`;
  const mac = { id: "mac", n: "Ten Mac", projects: [
    { id: "p1", n: "sklep-demo", c: "#93a5c4", nodes: [
      { id: "n1", n: "main", main: true, list: [
        S("lista", "claude", scene === "long" ? "Lista zamówień: przyspieszyć wczytywanie, dodać filtr po dacie i sprawdzić wydruk na wszystkich drukarkach w magazynie" : "Lista zamówień", "work", "3 min", { key: K(1), lead: true, boss: scene === "kids",
          ...(["kids", "day"].includes(scene) ? { kids: [S("k1", "codex", "Testy listy", "work", "2 min"), S("k2", "gemini", "Opis zmian", "idle", "6 min")] } : {}),
          ...(scene === "kids" ? { notes: [{ kind: "queue", st: "queue", n: "Testy czekają", t: "na wolne miejsce", w: "1 min" }, { st: "work", n: "Explore", t: "Szuka miejsc z listą", w: "pracuje" }, { st: "done", n: "Tester", t: "Uruchamia testy filtra", w: "zakończony" }] } : {}) }),
        S("haki", "claude", "Kolejka webhooków", "wait", "4 min", { key: K(2), asks: "Uruchomić to polecenie? pnpm migrate:staging" }),
        S("filtr", "codex", "Filtr po dacie", "idle", "14 min", { key: K(3) }),
      ] },
      { id: "n2", n: scene === "long" ? "feat/bardzo-dlugi-opis-galezi-z-numerem-zadania-1284" : "feat/wydruk", list: [S("druk", "antigravity", "Wydruk etykiet", "bg", "12 min", { key: K(4), notes: scene === "kids" ? [{ kind: "bg", st: "bg", n: "1 w tle", t: "pnpm dev", w: "12 min" }] : undefined }), S("ceny", "grok", "Ceny w koszyku", "err", "20 min", { key: K(5) })] },
    ] },
    { id: "p2", n: "panel-demo", c: "#e0a458", nodes: [{ id: "n3", n: "main", main: true, list: [S("raport", "mistral", "Raport miesięczny", "done", "1 min", { key: K(6), unread: true }), S("noc", "claude", "Porządki nocne", "sleep", "", { mute: true }), S("term", "shell", "shell #2", "work", "5 min")] }] },
  ] };
  if (scene === "far") return [{ ...mac, projects: [{ ...mac.projects[1] }] }, { id: "mini", n: "Mac mini", det: "w biurze", far: true, projects: [{ id: "p3", n: "kopie-demo", c: "#5fbf9b", nodes: [{ id: "n4", n: "main", main: true, list: [S("lista", "claude", "Kopie nocne", "work", "3 min", { lead: true }), S("log", "codex", "Czytanie dzienników", "idle", "2 godz.")] }] }, { id: "p4", n: "chmura-demo", c: "#b79be0", nodes: [{ id: "n5", n: "feat/api", list: [S("api", "claude", "Nowe adresy API", "work", "9 min", { cloud: true })] }] }] }];
  if (scene === "many") {
    const who = ["claude", "codex", "gemini", "grok", "antigravity", "mistral", "cursor", "opencode"], sts = ["work", "idle", "idle", "work", "wait", "sleep", "bg", "idle", "err", "wait", "idle"], names = ["Lista zamówień", "Kolejka webhooków", "Filtr po dacie", "Wydruk etykiet", "Ceny w koszyku", "Raport miesięczny", "Zwroty", "Logowanie", "Mapa sklepu", "Zdjęcia produktów"];
    let i = 0;
    return [{ id: "mac", n: "Ten Mac", projects: ["sklep-demo", "panel-demo", "magazyn-demo", "poczta-demo", "raporty-demo"].map((n, p) => ({ id: `m${p}`, n, c: ["#93a5c4", "#e0a458", "#5fbf9b", "#b79be0", "#d98b8b"][p], nodes: [0, 1].map((w) => ({ id: `m${p}${w}`, n: w ? `feat/${["filtr", "wydruk", "skaner", "szablony", "wykresy"][p]}` : "main", main: !w, list: Array.from({ length: 4 }, () => { const k = i++; return S(k ? `s${k}` : "lista", who[(k * 3) % 8], names[k % 10] + (k > 9 ? ` ${Math.floor(k / 10) + 1}` : ""), sts[k % 11], `${(k * 7) % 55 + 1} min`, { key: k < 9 ? `⌘${k + 1}` : "" }); }) })) })) }];
  }
  return [mac];
}
