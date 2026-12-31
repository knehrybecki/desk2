const FS = { dir: "b", s: "rest" }, FW = { rest: "Spokój: samo logo, nic więcej i żadnego ruchu.", think: "Myśli: trzy kropki obok logo.", work: "Pracuje: zielone kółko się kręci, logo stoi.", bg: "Pracuje w tle: dwa łuki, wolniej.", listen: "Słucha: paski w kolorze motywu.", speak: "Mówi: zielone paski ruszają się z głosem.", wait: "Czeka na Ciebie: pełny bursztynowy znak z wykrzyknikiem.", done: "Gotowe: ptaszek, bez ruchu.", err: "Błąd: krzyżyk. Logo nie szarzeje, bo nie wolno zmieniać jego koloru.", sleep: "Śpi: litera z, bez ruchu." };
function drawF() {
  look(FS.dir); $("[data-fm-stage]").dataset.dir = FS.dir; $("[data-fm-stage]").innerHTML = scene(FS.s, FS.dir); $(".env").dataset.dir = FS.dir;
  const st = { think: "work", listen: "work", speak: "work", rest: "idle" }[FS.s] ?? FS.s;
  $("[data-fm-tree]").innerHTML = tree(hosts("day"), { sel: "lista", hover: "", shut: new Set(), over: { lista: st, filtr: st } });
  $("[data-fm-who]").innerHTML = `<div class="fm-line">${pic("claude", 24, FS.s)}<b>Claude</b><span class="muted">Opus 5.6</span></div><div class="m" data-v="a" style="--ag:oklch(.72 calc(.17 * ${WHO.claude[3]}) ${WHO.claude[2]});--ag2:oklch(.72 calc(.17 * ${WHO.claude[3]}) ${WHO.claude[2] - 34})"><div class="m-txt" style="padding-top:8px"><p>Lista pobierała wszystkie pozycje każdego zamówienia, choć pokazuje tylko ich liczbę.<i class="m-tail" style="animation:none"></i></p></div></div>`;
  $(".say0").textContent = FS.dir === "b" ? FW[FS.s] : `Stan: ${STATE9[FS.s]}`; $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === FS.s)));
}
$$(".states button").forEach((b) => { b.onclick = () => { FS.s = b.dataset.s; drawF(); }; });
$$("[data-variant]").forEach((b) => { b.onclick = () => { FS.dir = b.dataset.variant; $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); drawF(); }; });
drawF();
