const SAY = {
  many: "Dużo naraz: dwie najpilniejsze sprawy w całości, reszta w jednej linii z twarzami, a skończone na jednej karcie.", appr: "Prośba o zgodę: bursztyn z góry jak w Latarni i całe polecenie. Przyciski budzą się po chwili, żeby nie kliknąć przez pomyłkę.", ques: "Pytanie: gotowe odpowiedzi są od razu na karcie.", live: "Polecenie z rozmowy na żywo: najpierw do której sesji, potem cała treść.", cut: "Za długa prośba: treść przewija się w środku, a zgodzić można się dopiero po otwarciu.", fail: "Praca stanęła: różowe światło i przyklapnięty Stworek, bo to nie jest pytanie do Ciebie.", mock: "Makieta do oceny: rzecz bez agenta ma znak zamiast twarzy.", done: "Skończone: zielone światło błyska raz i gaśnie. Zostaje uśmiech i ptaszek.", short: "Krótka odpowiedź: znika sama po 8 sekundach. Pod myszą odliczanie się zatrzymuje.", back: "Powrót do komputera: jedna karta zamiast wielu.", toast: "Krótkie komunikaty Deska: z cofnięciem, bez przycisku i z błędem.", box: "Skrzynka pod dzwonkiem: czeka, skończone i wcześniejsze.", empty: "Pusta skrzynka: śpiący Stworek i jedno zdanie.",
};
let state = "many", look = "a", ids = [], opened = new Set(), shown = "", timer = 0;
const roots = () => $$("[data-main]"), kind = () => (state === "box" || state === "empty" ? "box" : state);
function html(l) { return shown === "box" ? box(ids) : state === "back" && shown !== "none" ? back() : state === "toast" && shown !== "none" ? toasts() : stack(ids, l, opened); }
function draw(calm) {
  for (const r of roots()) { const l = r.dataset.n, top = $(".n-bb", r)?.scrollTop ?? 0; r.classList.toggle("n-boxed", shown === "box" || state === "back"); r.classList.toggle("n-ts", state === "toast"); if (r.closest(".corner") && shown === "box") { r.innerHTML = ""; continue; } r.innerHTML = html(l) || (r.closest(".corner") ? "" : '<p class="muted" style="text-align:center;padding:40px 0">Wszystko załatwione. Wybierz stan niżej, żeby zobaczyć go jeszcze raz.</p>'); if (calm) $$(".n-w > *", r).forEach((x) => { x.style.animation = "none"; }); const bb = $(".n-bb", r); if (bb) bb.scrollTop = top; }
  $(".under .n").innerHTML = shown === "box" ? box(ids) : ""; const c = count(state === "back" ? SETS.many : ids), b = $(".bell i"); b.textContent = state === "toast" ? "" : c.n || ""; b.toggleAttribute("data-waits", c.waits);
}
/* Ta sama ochrona co dziś: odpowiedzi działają dopiero, gdy karta chwilę postoi. */
function settle() { $$('[data-answer]:not([data-say^="Otwórz"], [data-say^="Zobacz"], [data-say="Oceń"], [data-say="Przeczytaj"])').forEach((b) => { b.disabled = true; }); setTimeout(() => $$("[data-answer]").forEach((b) => { b.disabled = false; }), 700); }
function go(s) { clearTimeout(timer); state = s; ids = [...SETS[s]]; opened = new Set(); shown = ["box", "empty"].includes(s) ? "box" : ""; $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === s))); $(".say0").textContent = SAY[s]; draw(); settle(); if (s === "short") wait(); }
function wait() { const c = $(".stage .n-clock"); if (!c) return; c.addEventListener("animationend", () => gone(["short"])); }
/** Karta odjeżdża w prawo, reszta zsuwa się na jej miejsce. */
function gone(list) { const out = list.flatMap((id) => $$(`[data-main] .n-w[data-w="${id}"]`)); out.forEach((w) => { w.dataset.leave = ""; }); ids = ids.filter((i) => !list.includes(i)); list.forEach((i) => opened.delete(i)); setTimeout(() => draw(true), 210); }
$("main").addEventListener("click", (e) => {
  const b = e.target.closest("button"); $$(".n-menu").forEach((m) => m.remove()); if (!b || !b.closest(".n, .bell")) return; const d = b.dataset;
  if (d.answer) return gone([d.answer]); if (d.close) return gone([d.close]); if ("closeDone" in d) return gone(ids.filter((i) => NK[NOTES[i].kind][1] === "ok"));
  if ("closeMe" in d) { const w = b.closest(".n-w"); w.dataset.leave = ""; return void setTimeout(() => w.remove(), 210); }
  if ("closeAll" in d) { b.closest(".n-w").dataset.leave = ""; return void setTimeout(() => { shown = "none"; draw(true); }, 210); }
  if (d.openOne) { opened = new Set([d.openOne]); draw(true); return settle(); }
  if ("box" in d) { if (state === "back") ids = [...SETS.many]; shown = "box"; return draw(); } if ("shut" in d) { shown = ""; if (state === "back") { state = "many"; } return draw(true); }
  if ("read" in d) { ids = ids.filter((i) => NK[NOTES[i].kind][1] !== "ok"); return draw(true); }
  if ("more" in d) { const at = b.closest(".n-c, .n-r"), t = document.createElement("template"); t.innerHTML = menu($(".n-who b, .n-nm", at).textContent); at.style.overflow = "visible"; at.append(t.content); return; }
  if (b.classList.contains("bell")) { shown = shown === "box" ? "" : "box"; if (state === "toast" || state === "back") { state = "many"; ids = [...SETS.many]; } draw(true); }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if ($(".n-menu")) $$(".n-menu").forEach((m) => m.remove()); else if (shown === "box") { shown = ""; draw(true); } } });
$$(".states button").forEach((b) => { b.onclick = () => go(b.dataset.s); });
$$("[data-variant]").forEach((b) => { b.onclick = () => { look = b.dataset.variant; $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); $$(".n:not([data-fixed])").forEach((x) => { x.dataset.n = look; }); go(state); }; });
go("many");
