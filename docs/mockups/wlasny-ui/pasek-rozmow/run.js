/** stan: [zdanie, zmiany] */
const CV = {
  dzien: ["Zwykły dzień: każda rozmowa ma twarz agenta i ostatnie zdanie. Pięć rozmów na żywo z jednego dnia to jeden wiersz.", {}],
  live: ["Rozmowy na żywo: nazwą jest pierwsze polecenie, obok stoi czas trwania i godzina.", { open: ["live"], over: { live: { kids: LIVE9.map((k, i) => ({ ...k, nu: i < 3 })) } } }],
  nowe: ["Nieprzeczytane: kropka stoi po prawej, w tym samym miejscu co znak stanu, a nazwa jest mocniejsza. Reszta jest spokojna.", { over: { narty: { nu: true, me: false, l: "Dojazd zajmie około 2 godzin i 10 minut." }, winda: { nu: true }, live: { kids: LIVE9.map((k) => ({ ...k, nu: true })) } } }],
  pracuje: ["Pracuje: zamiast ostatniego zdania widać, co agent teraz robi. Druga rozmowa pracuje w tle.", { over: { vat: { st: "work", now: "Szuka w przepisach o VAT" }, pompa: { st: "bg" } } }],
  czeka: ["Czeka na Ciebie: rozmowa przechodzi na samą górę i mówi, o co pyta. Bursztyn jak w Sesjach.", { over: { rabat: { st: "wait", nu: false, now: "Nadpisać plik rabaty.xlsx?" }, prezent: { st: "err", now: "Brak połączenia" } } }],
  otwarta: ["Otwarta: to samo światło w kolorze agenta ma wiersz i karta u góry.", { sel: "narty" }],
  zapisane: ["Zapisane: grupa jest tylko wtedy, gdy coś w niej jest. Nazwę zmienisz ołówkiem po najechaniu.", { over: { winda: { sv: true }, vat: { sv: true } }, edit: "winda" }],
  tymcz: ["Tymczasowa: przerywana obwódka i słowa, że zniknie. Tworzysz ją strzałką obok „Nowa”.", { sel: "tmp", menu: true }],
  szuka: ["Szukanie: pasujące słowa są podświetlone, także w ostatnim zdaniu i w poleceniach na żywo.", { q: "do" }],
  brak: ["Szukanie bez wyników: jedno zdanie i przycisk, który czyści pole.", { q: "rower" }],
  duzo: ["Dużo rozmów: góra stoi, przewija się tylko lista. Długie nazwy ucinają się na końcu.", {}],
  pusto: ["Pusto: bez nagłówków i bez zera przy zapisanych.", {}],
  dymek: ["Dymek karty: tylko gdy nazwa się nie mieści, pod kartą i najwyżej w dwóch liniach.", { over: { narty: { n: "Plan wyjazdu na narty w styczniu dla czterech osób, z noclegiem i karnetami" } }, sel: "narty" }],
  zwin: ["Zwinięty pasek: znika cały, tak jak dziś. Przycisk przy kartach mówi, ile rozmów czeka.", { hide: true, over: { rabat: { st: "wait", nu: false, now: "Nadpisać plik rabaty.xlsx?" } } }],
};
const CM = { look: "a" };
const cOpen = new Set();
function drawC(keep) {
  const g = data(CM.view, CM.over, CM.gone), all = everyone(g), focus = document.activeElement?.matches?.("[data-q]") ? [document.activeElement.closest("[data-c-root]"), document.activeElement.selectionStart] : null;
  $$("[data-c-root]").forEach((e) => { const top = keep ? $("[data-list]", e)?.scrollTop ?? 0 : 0; e.dataset.r = CM.look; e.innerHTML = panel(CM); $("[data-list]", e).scrollTop = top; });
  if (focus?.[0]) { const i = $("[data-q]", focus[0]); i.focus({ preventScroll: true }); i.setSelectionRange(focus[1], focus[1]); }
  const cards = ["vat", "narty", "tmp", CM.sel].filter((x, i, l) => l.indexOf(x) === i).map((id) => all.find((r) => r.id === id)).filter(Boolean), waits = all.filter((r) => r.st === "wait").length;
  $$("[data-c-tabs]").forEach((e) => { e.innerHTML = `<div class="k" data-look="a">${openBtn(waits)}</div>${cTabs(cards.map((r) => (r.live ? { ...r, n: `Na żywo: ${r.n}` } : r)), CM)}`; });
  $$(".stage .cside").forEach((e) => { e.hidden = CM.hide; });
  $(".say0").textContent = CV[CM.view][0]; $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === CM.view)));
}
function goC(view) { const w = CV[view][1]; Object.assign(CM, { view, sel: w.sel ?? (view === "pusto" ? "" : FIRST), q: w.q ?? "", over: structuredClone(w.over ?? {}), gone: new Set(), open: new Set(w.open ?? []), edit: w.edit ?? "", menu: !!w.menu, hide: !!w.hide }); drawC(); }
const put9 = (id, more) => { CM.over[id] = { ...CM.over[id], ...more }; };
$("main").addEventListener("click", (e) => {
  if (e.target.closest(".states, [data-variant]")) return;
  const b = e.target.closest("[data-c]"); if (!b) { if (CM.menu) { CM.menu = false; drawC(true); } return; } e.preventDefault(); const [what, id] = b.dataset.c.split(":"), now = everyone(data(CM.view, CM.over, CM.gone)).find((r) => r.id === id);
  if (what === "go") { CM.sel = id; if (now?.live) put9("live", { kids: (CM.over.live?.kids ?? LIVE9).map((k) => (k.id === id ? { ...k, nu: false } : k)) }); else put9(id, { nu: false }); }
  if (what === "fold") CM.open.has(id) ? CM.open.delete(id) : CM.open.add(id);
  if (what === "save") { put9(id, { sv: !now.sv }); $(".say0").textContent = ""; } if (what === "drop") CM.gone.add(id); if (what === "edit") CM.edit = id; if (what === "unedit") CM.edit = "";
  if (what === "named") { put9(id, { n: $(`[data-name="${id}"]`, b.closest("[data-c-root]")).value.trim() || now.n }); CM.edit = ""; }
  if (what === "hide") CM.hide = true; if (what === "show") CM.hide = false; if (what === "clear") CM.q = "";
  CM.menu = what === "menu" ? !CM.menu : false; if (what === "temp") { goC("tymcz"); CM.menu = false; drawC(); return; }
  drawC(true); if (what === "edit") $(`.stage [data-name="${id}"]`)?.select();
});
$("main").addEventListener("input", (e) => { if (e.target.matches("[data-q]")) { CM.q = e.target.value; drawC(); } });
$("main").addEventListener("keydown", (e) => { const id = e.target.dataset?.name; if (e.key === "Escape") { if (e.target.matches("[data-q]")) CM.q = ""; CM.edit = ""; CM.menu = false; drawC(true); } else if (e.key === "Enter" && id) { put9(id, { n: e.target.value.trim() || id }); CM.edit = ""; drawC(true); } });
$$(".states button").forEach((b) => { b.onclick = () => goC(b.dataset.s); });
$$("[data-variant]").forEach((b) => { b.onclick = () => { CM.look = b.dataset.variant; $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); drawC(true); }; });
goC("dzien");
