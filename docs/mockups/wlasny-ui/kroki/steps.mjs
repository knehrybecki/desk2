// Kroki pracy agenta: jeden komplet znaczników, wygląd zmienia data-v (0 dziś, a Nić, b Karta, c Taśma).
export const svg = (d, s = 14, w = 2) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const K = {
  think: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2"/>',
  read: '<path d="M2 5h6a4 4 0 0 1 4 4v11a3 3 0 0 0-3-3H2zM22 5h-6a4 4 0 0 0-4 4v11a3 3 0 0 1 3-3h7z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>', edit: '<path d="m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z"/>',
  shell: '<path d="m4 17 6-5-6-5M12 19h8"/>', doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/>',
};
export const STEPS = [
  { k: "think", now: "Zastanawia się, skąd biorą się 4 sekundy", was: "Ustalił, od czego zacząć" },
  { k: "read", now: "Czyta pliki", was: "Przeczytał 3 pliki", src: ["orders/list.ts", "orders/query.ts", "db/schema.ts"] },
  { k: "search", now: "Przeszukuje kod", was: "Przeszukał kod", src: ["loadPositions", "orderCount"] },
  { k: "edit", now: "Zmienia pliki", was: "Zmienił 2 pliki", diff: [["query.ts", 12, 31], ["list.ts", 4, 9]] },
  { k: "shell", now: "Uruchamia testy", was: "Uruchomił testy", cmd: "pnpm test orders", ms: "6,2 s" },
];
const chips = (s) => s.src ? `<span class="chips">${s.src.map((x) => `<span class="chip">${svg(s.k === "search" ? K.search : K.doc, 12)}${x}</span>`).join("")}</span>`
  : s.diff ? `<span class="chips">${s.diff.map(([f, a, d]) => `<span class="chip">${svg(K.doc, 12)}${f}<b class="plus">+${a}</b><b class="minus">−${d}</b></span>`).join("")}</span>`
  : s.cmd ? `<span class="chips"><code class="chip cmd">${s.cmd}</code></span>` : "";
const li = (s, i) => `<li data-i="${i}" data-k="${s.k}" data-st="todo"><div class="clip"><div class="row"><span class="node"><span class="ico">${svg(K[s.k])}</span><span class="ok">${svg('<path class="draw" d="m5 12.5 4.5 4.5L19 7.5"/>', 13, 2.6)}</span><span class="no">${svg('<path d="M6 6l12 12M18 6 6 18"/>', 13, 2.6)}</span></span><div class="what"><span class="say"><span class="nowt" data-t="${s.now}">${s.now}</span><span class="wast">${s.was}</span><span class="badt">Testy: 1 z 24 nie przechodzi</span></span>${chips(s)}</div><span class="ms">${s.ms ?? ""}</span></div></div></li>`;
/** Wiersz planu albo pomocnika: ta sama budowa co krok. */
const extra = (st, sign, text, note, ms, last) => `<li data-st="${st}"${last ? " data-last" : ""}><div class="clip"><div class="row"><span class="node"><span class="ico">${sign}</span><span class="ok">${svg('<path class="draw" d="m5 12.5 4.5 4.5L19 7.5"/>', 13, 2.6)}</span></span><div class="what"><span class="say">${text}</span>${note ? `<span class="note">${note}</span>` : ""}</div><span class="ms">${ms}</span></div></div></li>`;
const said = (t) => `<span class="nowt" data-t="${t}">${t}</span><span class="wast">${t}</span>`;
const FACE = svg('<path d="M9 9v4M15 9v4"/>', 18, 2.6);
const PLAN = [["done", "Znaleźć wolne zapytanie"], ["done", "Pobierać samą liczbę pozycji"], ["run", "Poprawić listę zamówień"], ["wait", "Dopisać test i zmierzyć czas"]].map(([st, t], i, all) => extra(st, `<span class="num">${i + 1}</span>`, said(t), "", "", i === all.length - 1)).join("");
const HELP = [["done", "Codex", "Znajdź inne miejsca z tym zapytaniem", "Znalazł 2 miejsca", "0:41"], ["run", "Claude", "Dopisz testy listy zamówień", "Czyta tests/orders.test.ts", "1:02"], ["run", "Grok", "Zmierz czas przed zmianą i po niej", "Uruchamia pnpm bench orders", "0:36"]].map(([st, who, t, note, ms], i) => extra(st, FACE, `<span class="who">${who}</span>${said(t)}`, note, ms, i === 2)).join("");
export const trail =(v, fixed) => `<div class="w" data-v="${v}" data-s="work" data-open="1"${fixed ? " data-fixed" : ""}><div class="glowb" aria-hidden="true"><i></i><i></i><i></i></div>
<button type="button" class="hd" aria-expanded="true"><span class="sg" aria-hidden="true">${"<i></i>".repeat(9)}${svg('<path class="draw" d="m5 12.5 4.5 4.5L19 7.5"/>', 16, 2.4)}</span><span class="ti">Claude pracuje</span><span class="kinds" aria-hidden="true">${["read", "search", "edit", "shell"].map((k) => `<span data-k="${k}">${svg(K[k], 12)}</span>`).join("")}</span><span class="ck">0:00</span><span class="cv">${svg('<path d="m6 9 6 6 6-6"/>')}</span></button>
<div class="fold"><div class="foldin"><button type="button" class="early">Wcześniej: 19 kroków</button><ol class="main">${STEPS.map(li).join("")}</ol><ol class="plan">${PLAN}</ol><ol class="help">${HELP}</ol></div></div>
<div class="ticks" aria-hidden="true">${"<i></i>".repeat(24)}</div></div>`;
