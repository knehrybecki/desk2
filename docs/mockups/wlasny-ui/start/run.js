const SAY9 = {
  czeka: "Coś czeka: najpierw jedna sprawa w całości, w świetle Latarni. Odpowiedz, a następna wejdzie na jej miejsce.",
  work: "Praca trwa: nikt o nic nie pyta. Długość nici mówi, jak długo ktoś pracuje, a zielony koniec to „teraz”.",
  spokoj: "Nic się nie dzieje: możesz wrócić do ostatniej rozmowy. Na ekranie nic się nie rusza.",
  pusty: "Pierwszy raz w Desku: jeden wyraźny krok, pod nim pierwsze kroki.",
  rano: "Rano: niebo jest najjaśniejsze. Zwykłe decyzje przyjmiesz jednym przyciskiem, zgody zawsze osobno.",
  koniec: "Wieczór: okno „Kończę na dziś” mówi, co będzie trwało do rana i o co jeszcze pyta.",
  cisza: "Cisza: niebo prawie gaśnie, Stworek śpi, a wyniki zbierają się na rano.",
  duzo: "Dużo naraz i długie nazwy: cała treść prośby zostaje na widoku, a reszta czeka pod jednym przyciskiem.",
  blad: "Nie udało się odczytać limitów: reszta ekranu działa dalej.",
};
const S9 = { view: "czeka", look: "a", gone: new Set(), took: false, all: false, open: -1 }, OLD9 = { pusty: "pusty", work: "start", spokoj: "start", blad: "start", rano: "rano", cisza: "cisza", koniec: "cisza" };
function draw9(top) {
  $$("[data-scr]").forEach((e) => { const at = top ? 0 : e.scrollTop; e.innerHTML = start(S9); e.scrollTop = at; });
  $$("[data-over]").forEach((e) => { e.innerHTML = S9.view === "koniec" ? ending() : ""; });
  $(".say0").textContent = SAY9[S9.view]; $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === S9.view)));
  $$(".today img").forEach((i) => { i.hidden = i.dataset.old !== (OLD9[S9.view] ?? "pytania"); });
}
function go9(view) { Object.assign(S9, { view, gone: new Set(), took: false, all: false, open: -1 }); draw9(true); }
$("main").addEventListener("click", (e) => {
  const p = e.target.closest("[data-pick]"); if (p) { const on = p.getAttribute("aria-pressed") === "true"; $$("[data-pick]", p.parentElement).forEach((x) => x.setAttribute("aria-pressed", "false")); p.setAttribute("aria-pressed", String(!on)); return; }
  const b = e.target.closest("[data-act]"); if (!b) return; const [what, id] = b.dataset.act.split(":");
  if (what === "go") return go9(id);
  if (what === "rec") { const c = $("[data-pick][data-rec]", b.closest("section")); $$("[data-pick]", c.parentElement).forEach((x) => x.setAttribute("aria-pressed", String(x === c))); return; }
  if (what === "answer") S9.gone.add(id); if (what === "all") S9.all = true; if (what === "take") S9.took = true; if (what === "undo") S9.took = false;
  draw9();
});
$$(".states button").forEach((b) => { b.onclick = () => go9(b.dataset.s); });
$$("[data-variant]").forEach((b) => { b.onclick = () => { S9.look = b.dataset.variant; $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); draw9(); }; });
draw9();
