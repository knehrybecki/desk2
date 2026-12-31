/** stan z przycisku: [scena, stan wybranej sesji, zdanie] */
const VIEW6 = {
  day: ["day", "work", "Zwykły dzień: jedna sesja otwarta, inne pracują, czekają, śpią. Każdy wiersz i każdą strzałkę można kliknąć."],
  on: ["day", "idle", "Wybrana: światło w kolorze agenta leży pod wierszem i pod jego kartą u góry, więc widać, że to jedno."],
  hover: ["day", "idle", "Najechana: samo spokojne tło, bez ruchu. Listę przegląda się dziesiątki razy dziennie."],
  work: ["day", "work", "Pracuje: Stworek ma osiem płatków, a kółko się kręci. Pod twarzą stoi mała poświata."],
  bg: ["day", "bg", "Pracuje w tle: to samo, tylko wolniej, i trzy kropki przy twarzy."],
  wait: ["day", "wait", "Czeka na Ciebie: bursztyn z góry, jak w Latarni. Sesja jest też w bloku nad drzewem, z pytaniem w dwóch liniach."],
  done: ["day", "done", "Właśnie skończyła: uśmiech, ptaszek i kropka „nowe”. Po otwarciu zostaje sam ptaszek."],
  err: ["day", "err", "Błąd: Stworek szarzeje i klapnie, obok krzyżyk, znak i słowo „błąd”."],
  sleep: ["day", "sleep", "Uśpiona: zamknięte oczy albo „z”, spokojniejszy tekst i słowo „uśpiona”."],
  far: ["far", "work", "Na innym komputerze: osobna grupa z nazwą komputera. Chmurka znaczy: pracuje w chmurze."],
  kids: ["kids", "work", "Z podsesjami: praca zlecona dalej odchodzi od nici łukiem. Strzałka przy sesji zwija ją do jednej linii."],
  shut: ["day", "work", "Zwinięta gałąź: jedna linia mówi, ile jest sesji i co robią. Dziś widać wtedy tylko kropkę."],
  long: ["long", "work", "Bardzo długa nazwa: ucina się na końcu, a stan, model i czas zostają. Całą nazwę pokazuje podpowiedź."],
  many: ["many", "work", "40 sesji: czekający są zebrani u góry, zwinięte gałęzie mówią, co jest w środku. Lista się przewija."],
  slim: ["slim", "work", "Najwęższy pasek, 248 px, i skróty z Windows. Gdy brakuje miejsca, znika skrót, nigdy nazwa ani stan."],
};
const M = { view: "day", look: "a", sel: FOCUS, hover: "", shut: new Set(), over: {}, allWait: false };
const put = (q, html) => $$(q).forEach((e) => { e.innerHTML = html; });
function draw() {
  const [scene, , words] = VIEW6[M.view], data = hosts(scene), list = all(data).map((s) => (M.over[s.id] ? { ...s, st: M.over[s.id], unread: M.over[s.id] === "done" } : s)), now = list.find((s) => s.id === M.sel) ?? list[0], near = M.hover ? list.find((s) => s.id === M.hover) : now;
  const open = list.filter((s) => !s.d).slice(0, M.view === "slim" ? 7 : 4); if (!open.includes(now)) open[open.length - 1] = now;
  // Miejsce przewinięcia zostaje przy klikaniu.
  const at = $$(".scrl").map((e) => e.scrollTop);
  put("[data-tree]", tree(data, M)); put("[data-wait]", waiting(data, M)); put("[data-tabs]", tabs(open, M)); put("[data-lens]", sessionRow({ ...near, kids: undefined, last: true }, { sel: M.sel, hover: M.hover }));
  put("[data-talk]", TALKS(now.st).map(talk).join("")); put("[data-bots]", BOTS(now.st).map(bot).join("")); put("[data-count]", String(list.length));
  $$(".scrl").forEach((e, i) => { e.scrollTop = at[i]; });
  $(".say0").textContent = words; document.documentElement.style.setProperty("--side", M.view === "slim" ? "248px" : "292px"); $$(".app > .side, .today .side").forEach((e) => { e.style.width = M.view === "slim" ? "248px" : ""; });
  $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === M.view)));
  // Rozmowa obok drzewa robi to, co mówi wybrany wiersz.
  const busy = now.st === "work" || now.st === "bg"; $("[data-sess]").textContent = now.n; $("[data-ask]").hidden = now.st !== "wait";
  $$(".app .w").forEach((w) => { w.dataset.s = busy ? "work" : "done"; w.dataset.open = busy ? "1" : "0"; $(".ti", w).textContent = busy ? `${WHO[now.a][0]} pracuje` : "Przeczytał 3 pliki, zmienił 2 pliki, uruchomił testy"; $$("ol.main li", w).forEach((li, i) => { li.dataset.st = busy && i > 3 ? "todo" : busy && i === 3 ? "run" : "done"; li.toggleAttribute("data-last", i === (busy ? 3 : 4)); }); });
  $$(".app .f").forEach((f) => { f.dataset.s = busy ? "work" : "rest"; $$(".st b", f).forEach((b) => { b.textContent = `${WHO[now.a][0]} pracuje`; }); $$(".st .sub", f).forEach((b) => { b.textContent = "Czyta orders/query.ts"; }); });
}
function go(view) {
  const [scene, st] = VIEW6[view];
  Object.assign(M, { view, sel: view === "hover" ? "filtr" : FOCUS, hover: view === "hover" ? FOCUS : "", over: { [FOCUS]: st }, allWait: false, shut: new Set(view === "shut" ? ["n2", "n3"] : view === "many" ? ["m11", "m21", "m30", "m31", "m41"] : []) });
  $$(".scrl").forEach((e) => { e.scrollTop = 0; }); draw();
}
$("main").addEventListener("click", (e) => {
  const b = e.target.closest("[data-go], [data-fold], [data-allwait]"); if (!b) return;
  if (b.dataset.fold) M.shut.has(b.dataset.fold) ? M.shut.delete(b.dataset.fold) : M.shut.add(b.dataset.fold);
  else if (b.dataset.go) { M.sel = b.dataset.go; M.hover = ""; if (M.over[M.sel] === "done") M.over[M.sel] = "idle"; }
  else M.allWait = !M.allWait;
  draw();
});
$$(".states button").forEach((b) => { b.onclick = () => go(b.dataset.s); });
$$("[data-variant]").forEach((b) => { b.onclick = () => { M.look = b.dataset.variant; $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); $$(".t:not([data-fixed])").forEach((t) => { t.dataset.look = M.look; }); draw(); }; });
go("day");
