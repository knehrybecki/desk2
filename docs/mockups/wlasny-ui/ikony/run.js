const IV = {
  rail: "Menu boczne: zamiast trzech podobnych siatek kwadratów (Sesje, Makiety, Więcej) — trzy różne kształty, krótkie podpisy i jedno wejście „Ustawienia” na dole.",
  topbar: "Pasek nad sesją i rozmową: „Historia”, „Zmiany”, „Obok” i „Widok sesji” mówią wprost, co robią; „+” i „×” zostają samymi ikonami z dymkiem.",
  composer: "Pole pisania (Zorza): jedno „+ Dodaj” bez dublowania spinacza i krótki podpis „Na żywo” zamiast gołych pięciu kresek. Układ Zorzy bez zmian.",
  right: "Panel po prawej: folder zamiast prostokąta paska dla Plików, książka zamiast mózgu dla Pamięci i podpisy przy każdym z 5 przycisków.",
  rows: "Karta i wiersz sesji (Gałązka): 7 gołych ikon na kafelku w siatce zamienione w podpisane menu „Więcej” z pełnymi nazwami. Wiersze zostają czyste.",
  tooltips: "Szybki dymek z nazwą i skrótem pojawia się myszką i klawiaturą (Tab), ale tylko przy ikonach powszechnie znanych — nie ratuje niejasnych.",
};
const IM = { look: "a", place: "rail" };
function drawI() {
  $$("[data-ic-stage]").forEach((el) => { el.innerHTML = renderPlace(IM); });
  $(".say0").textContent = IV[IM.place];
  $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === IM.place)));
  $$("[data-variant]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.variant === IM.look)));
}
$$(".states button").forEach((b) => { b.onclick = () => { IM.place = b.dataset.s; drawI(); }; });
$$("[data-variant]").forEach((b) => { b.onclick = () => { IM.look = b.dataset.variant; drawI(); }; });
drawI();
