const SAY = {
  command: "Zwykłe pytanie o polecenie. Światło raz rozbłyska, potem stoi i czeka.",
  file: "Zmiana w pliku: od razu widać, które wiersze.",
  publish: "Hamulec zatrzymał publikację: najpierw skutki, potem samo polecenie. „Zawsze” tu nie ma.",
  delete: "Hamulec zatrzymał usuwanie: światło jest cieplejsze.",
  long: "Długie żądanie przewija się w środku, a przyciski zawsze widać.",
  live: "Polecenie z rozmowy na żywo: najpierw, do której sesji pójdzie, potem cała wiadomość.",
  off: "Nie da się teraz odpowiedzieć: widać dlaczego, a przyciski są wygaszone.",
  yes: "Po zgodzie karta znika, a w rozmowie zostaje jedna linia.",
  always: "„Zawsze”: linia mówi, na co się zgodziłeś.",
  no: "Po odmowie: krzyżyk i słowo.",
};
let state = "publish", asked = "publish";
function go(s) {
  state = s;
  if (ASK[s]) asked = s;
  // „Zawsze” jest tylko przy zwykłych pytaniach.
  if (s === "always" && !ASK[asked].always) asked = "command";
  $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === s)));
  $(".say0").textContent = SAY[s];
  $$(".z").forEach((z) => {
    const box = document.createElement("div");
    box.className = s in SAID ? "box0 said" : "box0";
    box.innerHTML = card(s, asked);
    z.replaceChildren(box);
    z.toggleAttribute("data-brake", !!ASK[s]?.brake);
    const on = (q, to) => { const b = $(q, box); if (b) b.onclick = () => go(to); };
    const raw = $(".raw", box), said = raw?.textContent;
    if (raw) raw.onclick = () => {
      const open = $(".full", box);
      raw.textContent = open ? said : said.replace("Pokaż", "Ukryj");
      if (open) return open.remove();
      const pre = document.createElement("pre");
      pre.className = "full";
      pre.textContent = JSON.stringify(ASK[s].diff ? { file_path: about(s), old_string: ASK[s].diff[1][1][2], new_string: ASK[s].diff[1][2][2] } : s === "live" ? { do: "send", session: "sklep-claude-1", text: ASK[s].req } : { command: ASK[s].req, cwd: ASK[s].place }, null, 2);
      $(".body", box).append(pre);
    };
    on(".yes", "yes"); on(".alwb", "always"); on(".no", "no");
  });
  // Po odpowiedzi nić kroków rusza dalej albo gaśnie, a pole pisania świeci kolorem agenta.
  const answered = s === "yes" || s === "always";
  $$('.env li[data-i="4"]').forEach((li) => { const t = ASK[asked].diff ? "Zmienia plik" : "Uruchamia polecenie", n = $(".nowt", li); n.textContent = n.dataset.t = t; $(".cmd", li).textContent = about(asked); });
  // O wiadomość z rozmowy na żywo nie pyta agent tej sesji, więc jego kroki nic o niej nie mówią.
  $$(".env .w").forEach((w) => { w.hidden = asked === "live"; });
  $$(".env .w").forEach((w) => { w.dataset.s = answered ? "work" : "ask"; $(".ti", w).textContent = answered ? "Claude pracuje" : s === "no" ? "Claude myśli" : "Czeka na Ciebie"; });
  $$(".env .f").forEach((f) => { f.dataset.s = answered || s === "no" ? "work" : "rest"; $$(".st b", f).forEach((b) => { b.textContent = "Claude pracuje"; }); });
}
$$(".states button").forEach((b) => { b.onclick = () => go(b.dataset.s); });
$$("[data-variant]").forEach((b) => { b.onclick = () => { $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); $$(".z:not([data-fixed])").forEach((z) => { z.dataset.v = b.dataset.variant; }); go(state); }; });
go("publish");
