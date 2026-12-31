const SAY = {
  text: "Zwykła odpowiedź: akapit, nagłówek, lista, link i plik. Pod spodem kopiowanie, cytat i nowa rozmowa.",
  code: "Kod: nazwa języka i kopiowanie zawsze na widoku. Długi wiersz przewija się w środku.",
  table: "Tabela i lista: liczby stoją równo, szeroka tabela przewija się w swojej ramce.",
  file: "Obrazek i plik dołączone do Twojej wiadomości.",
  quote: "Cytat u Ciebie i w odpowiedzi. „Odpowiedz cytatem” wstawia go do pola pisania.",
  live: "Agent pisze: nowe słowa się pojawiają, a światło idzie za ostatnim wierszem.",
  queue: "Wiadomości w kolejce: dla każdej wybierasz, co się z nią stanie. Przyciski działają.",
  mid: "Dosłałeś coś w trakcie pracy: wiadomość stoi tam, gdzie agent ją przeczytał.",
  stop: "Praca przerwana: to, co powstało, zostaje, a słowo mówi, co się stało.",
  err: "Błąd: najpierw zwykłe zdanie, pod nim treść techniczna.",
};
let state = "text", timers = [];
// Trzymane osobno: treść wiadomości rysuje się od nowa przy każdym stanie.
const steps = $(".env .chat .w");
const calm = matchMedia("(prefers-reduced-motion: reduce)"), later = (f, ms) => timers.push(setTimeout(f, ms));
function write() {
  const flows = $$(".m-flow"); flows.forEach((f) => f.replaceChildren());
  const words = LIVE.flatMap((part, i) => part.split(" ").map((w, n) => [w, !n && i !== 1]));
  const put = ([w, first]) => flows.forEach((f) => { if (first) { f.querySelector(".m-tail")?.remove(); f.append(document.createElement("p")); } const p = f.lastChild, s = document.createElement("span"); s.className = "m-new"; s.textContent = `${w} `; const tail = p.querySelector(".m-tail"); if (tail) tail.before(s); else { const t = document.createElement("i"); t.className = "m-tail"; t.setAttribute("aria-hidden", "true"); p.append(s, t); } });
  if (calm.matches) return words.forEach(put);
  words.forEach((w, i) => later(() => put(w), 60 * i));
  later(() => { if (state === "live") write(); }, 60 * words.length + 5000);
}
function wire(root) {
  root.onclick = (e) => {
    const b = e.target.closest("button, a"); if (!b || !root.contains(b)) return; e.preventDefault();
    const { act: what, qx, mode } = b.dataset, q = b.closest(".m-q");
    if (what === "copy") { b.dataset.done = ""; b.title = "Skopiowano"; setTimeout(() => { delete b.dataset.done; b.title = "Kopiuj"; }, 1600); }
    if (what === "quote") { const said = b.closest(".m-me, .m-ans").querySelector(".m-bub p, .m-bub div, .m-txt p"); $$(".env .f textarea").forEach((t) => { t.value = `> ${said.textContent.trim().slice(0, 120)}\n\n`; t.closest(".f").dataset.has = "1"; }); $(".say0").textContent = "Cytat czeka w polu pisania, na dole strony."; }
    if (what === "fork") $(".say0").textContent = "W Desku otworzy się nowa rozmowa, która zna wszystko do tego miejsca.";
    if (q && (qx || mode)) {
      const li = b.closest("li"), id = li.dataset.q;
      $$(".m-q").forEach((x) => { const row = $(`li[data-q="${id}"]`, x); if (!row) return;
        if (mode && mode !== "later") $$("[data-mode]", row).forEach((m) => m.setAttribute("aria-pressed", String(m.dataset.mode === mode)));
        const note = $(".m-qn", row); if (note && mode) note.remove();
        if (qx || mode === "later") { row.remove(); const saved = $(".m-ql", x); if (mode) { x.dataset.saved = String(+(x.dataset.saved ?? 0) + 1); saved.hidden = false; saved.textContent = `Zapisane na później: ${x.dataset.saved}`; } const n = $$("li", x).length; $(".m-qt span", x).textContent = n; $(".m-qt", x).hidden = !n; } });
      if (qx === "edit") { const text = $("p", li).textContent; $$(".env .f textarea").forEach((t) => { t.value = text; t.closest(".f").dataset.has = "1"; }); $(".say0").textContent = "Wiadomość wróciła do pola pisania, na dole strony."; }
    }
  };
}
function go(s) {
  state = s; timers.forEach(clearTimeout); timers = [];
  $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === s))); $(".say0").textContent = SAY[s];
  $$(".m[data-swap]").forEach((m) => { m.innerHTML = VIEW[s](); m.dataset.s = s; });
  // W oknie kolejka stoi nad polem pisania, tak jak w aplikacji.
  $$(".qslot").forEach((slot) => { slot.replaceChildren(); const q = $(".msgs .m-q", slot.closest(".win")); if (q) slot.append(q); });
  const busy = ["live", "queue", "mid"].includes(s);
  [steps].forEach((w) => { w.hidden = !["text", "live", "queue"].includes(s); w.dataset.s = s === "queue" ? "work" : "done"; w.dataset.open = s === "queue" ? "1" : "0"; $(".ti", w).textContent = s === "queue" ? "Claude pracuje" : "Przeczytał 3 pliki, zmienił 2 pliki, uruchomił testy"; $(".hd", w).onclick = () => { w.dataset.open = w.dataset.open === "1" ? "0" : "1"; }; });
  $$("ol.main li", steps).forEach((li, i) => { const run = s === "queue"; li.dataset.st = run && i > 3 ? "todo" : run && i === 3 ? "run" : "done"; li.toggleAttribute("data-last", i === (run ? 3 : 4)); });
  // Kroki stoją między pytaniem a odpowiedzią.
  $(".env .chat .msgs .m-me").after(steps);
  $$(".env .chat .f").forEach((f) => { f.dataset.s = busy ? "work" : "rest"; f.dataset.has = "0"; $("textarea", f).value = ""; $$(".st b", f).forEach((b) => { b.textContent = "Claude pracuje"; }); $$(".st .sub", f).forEach((b) => { b.textContent = s === "live" ? "Pisze odpowiedź" : "Czyta orders/query.ts"; }); });
  if (s === "live") write();
}
wire(document.querySelector("main"));
$$(".states button").forEach((b) => { b.onclick = () => go(b.dataset.s); });
$$("[data-variant]").forEach((b) => { b.onclick = () => { $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); $$(".m:not([data-fixed]), .qslot").forEach((m) => { m.dataset.v = b.dataset.variant; }); go(state); }; });
go("text");
