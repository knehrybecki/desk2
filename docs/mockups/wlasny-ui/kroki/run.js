const $$ = (q, r = document) => [...r.querySelectorAll(q)], $ = (q, r = document) => r.querySelector(q);
const all = $$(".w"), N = 5, KINDS = ["think", "read", "read", "read", "search", "search", "edit", "edit", "shell"];
// Stany, które pokazują jeden zatrzymany krok zwykłej pracy.
const ONE = { read: 1, edit: 3, run: 4 };
const SAY = {
  read: "Czyta: niebieski, obok pliki, które otworzył.",
  edit: "Zmienia pliki: zielony, od razu widać dodane i usunięte wiersze.",
  run: "Uruchamia polecenie: pomarańczowy, obok samo polecenie.",
  plan: "Plan: ten sam wygląd, numery zamiast ikon. Zrobione dostają ptaszka, następne czekają przygaszone.",
  help: "Pomocnicy: każdy ma swoją gałąź i swój kolor. Kilku może pracować naraz.",
  think: "Agent dopiero zaczyna: znak faluje na fioletowo, jest jedna linia.",
  work: "Kroki przychodzą po kolei. Świeci tylko ten, który trwa, a skończone cichną.",
  many: "Długa praca: starsze kroki chowają się za jednym przyciskiem.",
  bad: "Krok się nie udał: krzyżyk i słowa, co poszło źle. Agent pracuje dalej.",
  ask: "Agent czeka na Twoją zgodę: ruch staje.",
  done: "Gotowe: kroki zwijają się w jedną linię. Kliknij ją, żeby je zobaczyć.",
};
const TITLE = { read: "Claude pracuje", edit: "Claude pracuje", run: "Claude pracuje", plan: "Plan: 2 z 4", help: "Pracuje 2 z 3 pomocników", think: "Claude myśli", work: "Claude pracuje", many: "Claude pracuje", bad: "Claude pracuje", ask: "Czeka na Ciebie", done: "Przeczytał 3 pliki, zmienił 2, testy przechodzą" };
const TODAY = { read: "Czyta pliki", edit: "Przeczytał 3 pliki, przeszukał kod", run: "Przeczytał 3 pliki, przeszukał kod", plan: "Plan 2 z 4", help: "3 pomocników", think: "Claude myśli…", work: "Przeczytał 3 pliki, przeszukał kod", many: "Przeczytał 14 plików, przeszukał kod", bad: "Przeczytał 3 pliki, przeszukał kod", ask: "Przeczytał 3 pliki, przeszukał kod", done: "Przeczytał 3 pliki, przeszukał kod" };
let state = "work", timers = [], began = 0, ticker = 0;
const clear = () => { timers.forEach(clearTimeout); timers = []; clearInterval(ticker); };
const later = (f, ms) => timers.push(setTimeout(f, ms));
const clock = (s) => {
  $$(".w .ck, .env .clock").forEach((e) => { e.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; });
  $(".working span").textContent = s < 60 ? `Pracuje · ${s} s` : `Pracuje · ${Math.round(s / 60)} min`;
};
/** Kroki do `at` są skończone, `at` trwa (albo się nie udał), reszty jeszcze nie ma. */
function at(i, st = "run", from = 0) {
  all.forEach((w) => {
    $$("ol.main li", w).forEach((li, n) => { li.dataset.st = n < from || n > i ? "todo" : n < i ? "done" : st; li.toggleAttribute("data-last", n === Math.min(i, N - 1)); });
    const on = state === "many" ? 21 : Math.min(9, [1, 4, 6, 8, 9][Math.min(i, 4)]);
    $$(".ticks i", w).forEach((t, n) => { const k = KINDS[n % 9]; t.dataset.k = k; t.style.setProperty("--t", { think: .45, read: .6, search: .5, edit: .85, shell: 1 }[k]); t.toggleAttribute("data-on", n < on); t.toggleAttribute("data-now", n === on - 1 && st === "run"); });
  });
}
const open = (w, on) => { w.dataset.open = on ? "1" : "0"; $(".hd", w).setAttribute("aria-expanded", String(on)); };
function go(s) {
  clear(); state = s; began = Date.now();
  $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === s)));
  $(".say0").textContent = SAY[s];
  all.forEach((w) => { w.dataset.s = s in ONE ? "work" : s; $(".ti", w).textContent = (w.dataset.v === "0" ? TODAY : TITLE)[s]; open(w, s !== "done" && !(w.dataset.v === "0" && !["think", "plan", "help"].includes(s))); });
  $$(".env .f").forEach((f) => { const live = !["ask", "done"].includes(s); f.dataset.s = live ? "work" : "rest"; $$(".st b", f).forEach((b) => { b.textContent = s === "think" ? "Claude myśli" : "Claude pracuje"; }); $$(".st .sub", f).forEach((b) => { b.textContent = ""; }); });
  $$(".answer").forEach((a) => { a.hidden = s !== "done"; });
  $(".working").hidden = ["done", "ask", "think"].includes(s);
  const base = { read: 6, edit: 19, run: 33, plan: 64, help: 95, think: 2, work: 0, many: 312, bad: 41, ask: 37, done: 48 }[s];
  clock(base);
  if (!["ask", "done"].includes(s)) ticker = setInterval(() => { if (!document.hidden) clock(base + Math.floor((Date.now() - began) / 1000)); }, 1000);
  if (s in ONE) at(ONE[s]);
  if (s === "help" || s === "plan") at(2, "todo");
  if (s === "think") at(0);
  if (s === "work") { at(0); [1, 2, 3, 4].forEach((i) => later(() => at(i), i * 1900)); later(() => go("done"), 11200); }
  if (s === "many") at(4, "run", 1);
  if (s === "bad") at(4, "bad");
  if (s === "ask") at(3);
  if (s === "done") at(N);
}
all.forEach((w) => { $(".hd", w).onclick = () => open(w, w.dataset.open !== "1"); $(".early", w).onclick = (e) => { $$("ol.main li", w).forEach((li) => { if (li.dataset.st === "todo") li.dataset.st = "done"; }); e.target.style.display = "none"; }; });
$$(".states button").forEach((b) => { b.onclick = () => { $$(".early").forEach((e) => { e.style.display = ""; }); go(b.dataset.s); }; });
$$("[data-variant]").forEach((b) => { b.onclick = () => { $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); $$(".w:not([data-fixed])").forEach((w) => { w.dataset.v = b.dataset.variant; }); go(state === "done" ? "work" : state); }; });
function theme(id) { const light = ["light", "mgla", "sakura"].includes(id), r = document.documentElement; r.dataset.theme = id; r.classList.toggle("light", light); $$(".sw button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id))); $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.mode === "light") === light))); }
$$(".sw button").forEach((b) => { b.onclick = () => theme(b.dataset.id); }); $$("[data-mode]").forEach((b) => { b.onclick = () => theme(b.dataset.mode === "light" ? "light" : "obsidian"); });
document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("page-hidden", document.hidden));
go("work");
