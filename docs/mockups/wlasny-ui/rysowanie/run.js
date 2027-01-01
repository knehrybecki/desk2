const $ = (q) => document.querySelector(q), $$ = (q) => [...document.querySelectorAll(q)];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let st = "one", step = 0, host = "bar", os = "mac", open = "", talk = "ask", allowed = true, timer = 0, before = "one";
const SAY = {
  one: "Pytasz „gdzie jest udostępnianie?”, a Desk pokazuje. Kliknij „Udostępnij”, naciśnij Esc albo pisz w polu „Szukaj”: rysunek niczego nie blokuje. Sam zniknie po 30 sekundach.",
  long: "Długi podpis się łamie i rośnie w stronę od strzałki, więc nie wchodzi na przycisk.",
  edge: "Gdy cel jest pod paskiem Deska, sterowanie schodzi na dół ekranu.",
  guide: "Klikaj w programie to, co jest obrysowane. Desk widzi kliknięcie i pokazuje następny krok. „Dalej” jest dla kroków, których nie da się wykryć.",
  seek: "Zanim coś narysuje, Desk sprawdza w programie, gdzie ten przycisk naprawdę jest.",
  ask: "Ramka zmienia kolor na bursztynowy, bo teraz kliknie Desk. To ta sama zgoda co dziś.",
  done: "Zielone światło błyska raz. Napis znika po 1,6 sekundy.",
  hidden: "Jedno kliknięcie przywraca rysunek albo wyłącza rysowanie na stałe. Napis znika po 6 sekundach.",
  off: "Przełącznik w ustawieniach niżej też się wyłączył.",
  lost: "Okno zamknięto albo przycisk zniknął. Desk woli nic nie pokazać niż pokazać źle.",
  late: "Nic nie wisi na ekranie bez końca. Po 10 minutach przewodnik kończy się sam.",
  pass: "Przy polu hasła, pytaniu systemu o zgodę i na ekranie blokady nie ma żadnego rysunku.",
  none: "Koniec. Na ekranie nie zostało nic.",
};
const press = (q, test) => $$(q).forEach((b) => b.setAttribute("aria-pressed", String(test(b))));
const later = (ms, fn) => { clearTimeout(timer); timer = setTimeout(fn, ms); };
const SCREEN = { done: "", pass: "login" };
const needs = () => (["guide", "ask", "late"].includes(st) ? ["", "menu", "dialog"][step] : SCREEN[st] ?? (st === "lost" ? "" : open));

function paint(comes = true) {
  const pc = $(".pc"), typed = $(".pc-search")?.value ?? "", focus = document.activeElement?.matches?.(".pc-search");
  open = needs();
  pc.innerHTML = desktop({ v: st === "none" ? {} : look(st, step), host, os, open });
  pc.classList.toggle("comes", comes); pc.classList.remove("goes");
  for (const el of pc.querySelectorAll(".over, .ds")) el.dataset.theme = "obsidian";
  const search = $(".pc-search"); search.value = typed; if (focus) search.focus({ preventScroll: true });
  $(".say").textContent = os === "wayland" && st !== "none" ? "Na Waylandzie system nie pozwala rysować nad cudzym oknem w wybranym miejscu. Ten sam krok stoi słowami w oknie Deska, a dalej idzie się przyciskiem." : SAY[st];
  press("[data-s]", (b) => b.dataset.s === (st === "guide" ? `guide${step}` : st));
  $(".talk-card").innerHTML = chat(talk, step);
  $(".talk-card .btn-quiet")?.setAttribute("type", "button");
}
function go(name, n = step) {
  clearTimeout(timer);
  if (["one", "guide", "edge", "long"].includes(name) && !allowed) name = "off";
  if (["one", "guide", "edge", "long"].includes(name)) before = name;
  st = name; step = n;
  if (["guide", "ask"].includes(name)) talk = "guide";
  else if (["hidden", "late", "lost"].includes(name) && talk === "guide") talk = "paused";
  else if (name === "done") talk = "shown";
  else if (["one", "long", "edge", "pass"].includes(name)) talk = "ask";
  paint();
  if (name === "one") later(30000, gone);
  if (name === "done") later(1600, gone);
  if (name === "off") later(4000, gone);
  if (name === "hidden") later(6000, gone);
}
function gone() { $(".pc").classList.add("goes"); clearTimeout(timer); timer = setTimeout(() => { st = "none"; paint(false); }, calm.matches ? 0 : 140); }
function next() { if (step + 1 < STEPS.length) go("guide", step + 1); else { open = ""; go("done"); } }
const act = {
  hide: () => (os === "wayland" ? (talk = "ask", gone()) : go("hidden")), next, end: () => { if (talk !== "shown") talk = "ask"; open = ""; gone(); },
  do: () => go("ask"), yes: next, no: () => go("guide"),
  again: () => { st === "lost" ? (go("seek"), later(900, () => go("guide", step))) : go(before, step); },
  off: () => { allow(false); go("off"); },
};
function allow(on) { allowed = on; $(".draw-on").setAttribute("aria-checked", String(on)); }

// Mysz przechodzi przez rysunek: słucha tylko program pod spodem i przyciski sterowania.
$(".pc").addEventListener("mousedown", (e) => { if (e.target.closest("[data-act]")) e.preventDefault(); });
$(".pc").addEventListener("click", (e) => {
  const a = e.target.closest("[data-act]"); if (a) return act[a.dataset.act]();
  const at = e.target.closest("[data-at]")?.dataset.at, v = st === "none" ? {} : look(st, step);
  if (st === "guide" && at === v.at) return next();
  if (["one", "long", "edge"].includes(st) && at === v.at) return at === "search" ? undefined : gone();
  if (st !== "guide" && (at === "file" || (open === "menu" && !e.target.closest(".pc-menu")))) { open = open === "menu" ? "" : "menu"; return paint(false); }
  if (at === "export") { open = "dialog"; return paint(false); }
  if (at === "save" || e.target.closest("[data-close]")) { open = ""; return st === "guide" ? go("lost") : paint(false); }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && ["one", "long", "edge", "guide", "seek", "ask"].includes(st)) { e.preventDefault(); act.hide(); } });
$(".talk-card").addEventListener("click", (e) => {
  const c = e.target.closest("[data-chat]")?.dataset.chat; if (!c) return;
  if (c === "allow") { talk = "allowed"; paint(false); }
  else if (c === "deny") { talk = "denied"; paint(false); }
  else if (c === "end") act.end();
  else if (c === "hide") act.hide();
  else { if (c === "show") { step = 0; go("seek"); later(700, () => go("guide", 0)); } else go("guide", step); $(".hold").scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "center" }); }
});
$$("[data-s]").forEach((b) => { b.onclick = () => { const n = b.dataset.s; open = ""; n.startsWith("guide") ? go("guide", +n.slice(5)) : go(n, ["lost", "late", "ask"].includes(n) ? Math.max(step, n === "ask" ? 0 : 1) : 0); }; });
$$("[data-host-pick]").forEach((b) => { b.onclick = () => { host = b.dataset.hostPick; press("[data-host-pick]", (x) => x === b); if (st === "none") go("one"); else paint(); }; });
$$("[data-mode]").forEach((b) => { b.onclick = () => { document.documentElement.dataset.theme = b.dataset.mode; document.documentElement.classList.toggle("light", b.dataset.mode === "light"); press("[data-mode]", (x) => x === b); }; });
$$("[data-os-pick]").forEach((b) => { b.onclick = () => { os = b.dataset.osPick; document.documentElement.dataset.os = os; press("[data-os-pick]", (x) => x === b); if (st === "none") go("one"); else paint(); }; });
$$(".sw").forEach((b) => { b.onclick = () => { const on = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", String(on)); if (b.matches(".draw-on")) { allow(on); on ? go("one", 0) : go("off"); } }; });
$(".talk-again").onclick = () => { talk = "ask"; open = ""; step = 0; st = "none"; clearTimeout(timer); paint(false); };
const fit = () => { const k = Math.min(1, $(".hold").clientWidth / W); $(".pc").style.transform = k < 1 ? `scale(${k})` : ""; $(".hold").style.height = `${H * k}px`; };
new ResizeObserver(fit).observe($(".hold")); fit();
document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("page-hidden", document.hidden));
go("one", 0);
