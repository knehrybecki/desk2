const UV = {
  pasek: ["Jedno główne wejście „Ustawienia” na dole paska z podpisem. Na każdym ekranie z opcjami widoku stoi ten sam przycisk w prawym górnym rogu.", { screen: "sesje", moreOpen: false, editPins: false, viewOpen: false }],
  ekrany: ["Menu „Ekrany” pokazuje wyłącznie nieprzypięte ekrany — nic nie powtarza się dwa razy. Blokada i zakończenie są oddzielone pod linią „Aplikacja”.", { screen: "sesje", moreOpen: true, editPins: false, viewOpen: false }],
  przypinanie: ["Tryb „Edytuj pasek”: przypnij lub odepnij dowolny ekran (np. Pliki albo Start). Po wyjściu przypięte znikają z listy „Ekrany”.", { screen: "sesje", moreOpen: true, editPins: true, viewOpen: false }],
  "widok-sesji": ["Widok sesji: stały przycisk w prawym górnym rogu, nazwany po tym, co zmienia, z przejściem do pełnych Ustawień.", { screen: "sesje", moreOpen: false, editPins: false, viewOpen: true }],
  "widok-rozmow": ["Widok rozmów: dokładnie to samo miejsce i wzór w Rozmowach.", { screen: "rozmowa", moreOpen: false, editPins: false, viewOpen: true }],
  "widok-makiet": ["Widok makiet: ten sam wzór w Makietach, bez mylącej ikony koła zębatego.", { screen: "makiety", moreOpen: false, editPins: false, viewOpen: true }],
  ustawienia: ["Ustawienia (⌘O): jedno miejsce na motyw, kawę, wysuwane okno, powiadomienia i aktualizacje w czterech zrozumiałych grupach.", { screen: "ustawienia", group: "wyglad", q: "", focus: "", moreOpen: false, viewOpen: false }],
  szukanie: ["Szukanie w Ustawieniach: wpisz np. „kawa”, „motyw”, „skróty” albo „dysk” — pokazuje konkretne ustawienia z nazwą grupy.", { screen: "ustawienia", group: "wyglad", q: "kawa", focus: "", moreOpen: false, viewOpen: false }],
};
const UM = { look: "a", screen: "sesje", pins: new Set(["start"]), moreOpen: false, editPins: false, viewOpen: false, group: "wyglad", q: "", focus: "", state: "pasek" };

function drawU() {
  const focusQ = document.activeElement?.matches?.("[data-uq]") ? document.activeElement.selectionStart : null;
  $$("[data-u-stage]").forEach((el) => { el.innerHTML = appWin(UM, false); });
  $$("[data-u-narrow]").forEach((el) => { el.innerHTML = appWin({ ...UM, moreOpen: false, viewOpen: UM.state === "widok-sesji" }, true); });
  if (focusQ !== null) { const i = $("[data-u-stage] [data-uq]"); i?.focus(); i?.setSelectionRange(focusQ, focusQ); }
  $(".say0").textContent = UV[UM.state][0];
  $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === UM.state)));
  $$("[data-variant]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.variant === UM.look)));
}
function goU(st) {
  UM.state = st;
  Object.assign(UM, { moreOpen: false, editPins: false, viewOpen: false, q: "", focus: "" }, UV[st][1]);
  if (UM.look === "b" && (st === "ekrany" || st === "przypinanie")) UM.screen = "wszystkie";
  drawU();
}
$("main").addEventListener("click", (e) => {
  if (e.target.closest(".states, [data-variant]")) return;
  const b = e.target.closest("[data-u]");
  if (!b) { if (UM.moreOpen || UM.viewOpen) { UM.moreOpen = false; UM.viewOpen = false; drawU(); } return; }
  e.preventDefault();
  const [act, a, c] = b.dataset.u.split(":");
  if (act === "go") { UM.screen = a; UM.moreOpen = false; UM.viewOpen = false; UM.editPins = false; }
  if (act === "more") { UM.moreOpen = !UM.moreOpen; UM.viewOpen = false; if (!UM.moreOpen) UM.editPins = false; }
  if (act === "editpins") UM.editPins = !UM.editPins;
  if (act === "pin") { UM.pins.has(a) ? UM.pins.delete(a) : UM.pins.add(a); }
  if (act === "view") { UM.viewOpen = !UM.viewOpen; UM.moreOpen = false; }
  if (act === "set") { UM.screen = "ustawienia"; UM.group = a; UM.focus = c || ""; UM.q = ""; UM.viewOpen = false; }
  if (act === "grp") { UM.group = a; UM.q = ""; UM.focus = ""; }
  if (act === "jump") { UM.group = a; UM.focus = c; UM.q = ""; }
  if (act === "clearq") UM.q = "";
  if (act === "noop") { UM.moreOpen = false; UM.viewOpen = false; }
  drawU();
});
$("main").addEventListener("input", (e) => { if (e.target.matches("[data-uq]")) { UM.q = e.target.value; drawU(); } });
$("main").addEventListener("keydown", (e) => { if (e.key === "Escape") { UM.moreOpen = false; UM.viewOpen = false; drawU(); } });
$$(".states button").forEach((b) => { b.onclick = () => goU(b.dataset.s); });
$$("[data-variant]").forEach((b) => { b.onclick = () => { UM.look = b.dataset.variant; if (UM.look === "b") { UM.moreOpen = false; if (UM.state === "ekrany" || UM.state === "przypinanie") UM.screen = "wszystkie"; } else if (UM.screen === "wszystkie") UM.screen = "sesje"; drawU(); }; });
goU("pasek");
