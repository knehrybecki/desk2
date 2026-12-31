// Żywe stany pola. Znaczniki są już w HTML; tu zmieniają się tylko atrybuty, słowa i kształt stworka.
const $$ = (q, r = document) => [...r.querySelectorAll(q)];
const $ = (q, r = document) => r.querySelector(q);
const fields = $$(".f");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const ASK = "Sprawdź, czemu lista zamówień wczytuje się 4 sekundy, i popraw to.";
const LONG = "Sprawdź, czemu lista zamówień wczytuje się 4 sekundy.\n\nZacznij od zapytań do bazy, bo wczoraj doszło filtrowanie po dacie. Potem zobacz, czy lista nie rysuje się dwa razy po powrocie ze szczegółów.\n\nNa koniec dopisz test, który złapie to następnym razem, i pokaż mi czasy przed i po.";
const HEARD = "Pokaż mi, które zamówienia czekają najdłużej";
const SPOKEN = "Najdłużej czekają trzy zamówienia z piątku. Przygotowałem listę, chcesz ją zobaczyć?";
const STEPS = ["Czyta orders/list.ts", "Szuka powolnych zapytań", "Zmienia 2 pliki", "Uruchamia testy"];
const SAY = {
  rest: "Nic się nie dzieje: pole stoi nieruchomo. Kliknij w nie i pisz.",
  type: "Jest co wysłać: światło się podnosi, a przycisk wysyłania zapala.",
  dict: "Dyktujesz: słowa wchodzą w pole, a fala rusza się w rytm głosu.",
  listen: "Rozmowa na żywo, Desk słucha: światło podnosi się razem z głosem.",
  think: "Desk myśli: kolor przechodzi w fiolet i przyspiesza.",
  speak: "Desk mówi: kolor zielony, ruch w rytm jego głosu.",
  mute: "Mikrofon wyciszony: wszystko staje, zostaje spokojny bursztyn.",
  work: "Agent pracuje: światło w jego kolorze, a w polu widać, co robi i jak długo. Nadal możesz pisać.",
  files: "Dołączone pliki stoją nad tekstem.",
  drop: "Przeciągasz plik nad pole.",
  improve: "Desk poprawia Twoje polecenie.",
  long: "Długi tekst: pole rośnie do granicy, potem przewija się w środku.",
};
const LABEL = {
  listen: ["Słucham", ""], think: ["Myślę", ""], speak: ["Mówię", ""], mute: ["Mikrofon wyciszony", "Desk Cię nie słyszy"],
  work: ["Claude pracuje", STEPS[0]], improve: ["Poprawiam polecenie", ""],
};
const LIVE = ["listen", "think", "speak", "mute"];
let state = "type", variant = "a", since = 0, level = 0, timers = [];

const later = (fn, ms) => timers.push(setTimeout(fn, ms));
const clear = () => { timers.forEach(clearTimeout); timers = []; };
const has = (f) => { const v = $("textarea", f).value.trim(); f.dataset.has = v ? "1" : "0"; $(".send", f).disabled = !v; };
const text = (v) => fields.forEach((f) => { $("textarea", f).value = v; has(f); });
function words(line, put, gap) {
  const all = line.split(" ");
  if (calm.matches) return put(all);
  all.forEach((_, i) => later(() => put(all.slice(0, i + 1)), 250 + i * gap));
}
const caption = (list) => fields.forEach((f) => {
  const p = $(".cap p", f);
  if (list.length < p.children.length || !list.length) p.replaceChildren();
  for (let i = p.children.length; i < list.length; i++) { const s = document.createElement("span"); s.textContent = list[i] + " "; p.append(s); }
});

function go(next, { auto = false, keep = false } = {}) {
  clear();
  const from = state;
  state = next; since = performance.now();
  $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === next)));
  $(".say").textContent = SAY[next];
  if (!keep) text({ type: ASK, files: "Porównaj ten plik z tym, co widać na zrzucie.", improve: "zrob zeby lista szybciej dzialala", long: LONG }[next] ?? "");
  const [label, sub] = LABEL[next] ?? ["", ""];
  fields.forEach((f) => {
    // Pusty stan "long" zachowuje się jak zwykłe pisanie.
    f.dataset.s = next === "long" ? "type" : next;
    const today = f.dataset.v === "0";
    $$(".st", f).forEach((r) => {
      if (label) { $("b", r).textContent = today ? { listen: "Rozmowa na żywo · słucham…", think: "Myśli…", speak: "Mówi…", mute: "Wyciszony" }[next] ?? label : label; $(".sub", r).textContent = today ? "" : sub; }
      $(".mutebtn", r).textContent = next === "mute" ? "Odcisz" : "Wycisz";
    });
    $(".livebtn", f).setAttribute("aria-pressed", String(LIVE.includes(next)));
    const ta = $("textarea", f);
    ta.placeholder = next === "dict" ? "Mów teraz, słowa pojawią się tutaj…" : next === "work" && !today ? "Dopisz coś, a trafi do kolejki" : "Zapytaj o cokolwiek, @ plik albo / polecenie";
  });
  if (next === "listen") { caption([]); words(HEARD, caption, 330); }
  else if (next === "speak") { caption([]); words(SPOKEN, caption, 260); }
  else if (next === "think") caption(HEARD.split(" "));
  if (next === "dict") words(ASK, (l) => text(l.join(" ")), 330);
  if (next === "work") STEPS.forEach((s, i) => later(() => $$(".st .sub").forEach((e) => { if (e.closest(".f").dataset.v !== "0") e.textContent = s; }), i * 2400));
  if (auto) {
    if (next === "listen") later(() => go("think", { auto }), 3600);
    if (next === "think") later(() => go("speak", { auto }), 2600);
    if (next === "speak") later(() => go("listen", { auto }), 4600);
    if (next === "work") later(() => { done(); go("rest", { keep: true }); }, 9800);
  }
  if (from === "work" && next !== "work") $$(".now").forEach((e) => { e.hidden = true; });
  if (next === "work") $$(".now").forEach((e) => { e.hidden = false; });
  wake();
}
function sent(msg) {
  $$(".msgs").forEach((m) => {
    $$(".new", m).forEach((e) => e.remove());
    const b = document.createElement("div"); b.className = "me new"; b.textContent = msg;
    m.insertBefore(b, $(".now", m));
  });
}
function done() {
  $$(".msgs").forEach((m) => {
    const p = document.createElement("p"); p.className = "new"; p.textContent = "Gotowe. Lista wczytuje się teraz w 0,6 sekundy.";
    m.insertBefore(p, $(".now", m));
  });
}

fields.forEach((f) => {
  const ta = $("textarea", f);
  const send = () => { const v = ta.value.trim(); if (!v) return; sent(v); text(""); go("work", { auto: true }); };
  ta.addEventListener("input", () => {
    has(f);
    if (state === "work" || LIVE.includes(state)) return;
    const next = ta.value.trim() ? "type" : "rest";
    if (state !== next) go(next, { keep: true });
  });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
  $(".send", f).onclick = send;
  $(".stop", f).onclick = () => go("rest", { keep: true });
  $(".mic", f).onclick = () => go("dict");
  $(".dstop", f).onclick = () => go(ta.value ? "type" : "rest", { keep: true });
  $(".livebtn", f).onclick = () => (LIVE.includes(state) ? go("rest") : go("listen", { auto: true }));
  $$(".endbtn", f).forEach((b) => { b.onclick = () => go("rest"); });
  $$(".mutebtn", f).forEach((b) => { b.onclick = () => (state === "mute" ? go("listen", { auto: true }) : go("mute")); });
  $$(".pm", f).forEach((b) => { b.onclick = () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")); });
  $$(".pp > .t", f).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); const m = b.nextElementSibling, open = m.hasAttribute("data-open"); shut(); if (!open) { m.setAttribute("data-open", ""); b.setAttribute("aria-expanded", "true"); } }; });
  $$(".menu button", f).forEach((b) => { b.onclick = () => {
    const out = b.closest(".pp").querySelector("[data-pick]");
    if (out && b.dataset.name) { out.textContent = b.dataset.name; $$("button", b.parentElement).forEach((x) => x.setAttribute("aria-checked", String(x === b))); }
    shut();
  }; });
  $(".pet", f).onclick = () => ta.focus();
});
const shut = () => $$(".menu[data-open]").forEach((m) => { m.removeAttribute("data-open"); m.previousElementSibling.setAttribute("aria-expanded", "false"); });
document.addEventListener("click", shut);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") shut(); });

$$(".states button").forEach((b) => { b.onclick = () => go(b.dataset.s); });
function pick(v) {
  variant = v;
  $$("[data-variant]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.variant === v)));
  $$('.f:not([data-fixed])').forEach((f) => { f.dataset.v = v; });
  $$("[data-note]").forEach((n) => { n.hidden = n.dataset.note !== v; });
  go(state);
}
$$("[data-variant]").forEach((b) => { b.onclick = () => pick(b.dataset.variant); });
function theme(id) {
  const root = document.documentElement;
  root.dataset.theme = id;
  const light = ["light", "mgla", "sakura"].includes(id);
  root.classList.toggle("light", light);
  $$(".sw button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id)));
  $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.mode === "light") === light)));
}
$$(".sw button").forEach((b) => { b.onclick = () => theme(b.dataset.id); });
$$("[data-mode]").forEach((b) => { b.onclick = () => theme(b.dataset.mode === "light" ? "light" : "obsidian"); });

/* ---- głos (tu udawany, w Desku prawdziwy poziom z mikrofonu i lektora) i kształt stworka ---- */
const SHAPE = { // siła fal 2..8 na obwodzie, obrót na sekundę, ile dokłada głos
  rest: [[.03, .05, 0, 0, 0, 0, 0], 0, 0], dict: [[.02, .03, .05, 0, 0, 0, 0], .25, .10], listen: [[.02, .03, .06, 0, 0, 0, 0], .3, .12],
  think: [[0, 0, 0, .13, 0, 0, 0], 1.1, 0], speak: [[.03, .09, 0, 0, 0, 0, 0], .35, .14], work: [[0, 0, 0, 0, 0, 0, .065], .7, 0], mute: [[.10, 0, 0, 0, 0, 0, 0], 0, 0],
};
const w = [0, 0, 0, 0, 0, 0, 0];
let turn = 0, eyeX = 0, eyeY = 0, eyeH = 1, toX = 0, toY = 0, last = 0, raf = 0, waveAt = 0;
const history = Array(90).fill(0);
const moving = () => ["dict", "listen", "think", "speak", "work", "improve"].includes(state);
function outline(lvl, extra) {
  const pts = [];
  for (let i = 0; i < 80; i++) {
    const a = (i / 80) * Math.PI * 2;
    let r = 1;
    for (let k = 0; k < 7; k++) r += w[k] * Math.cos((k + 2) * (a + turn * (k % 2 ? 1 : -.8)));
    r += lvl * extra * Math.cos(6 * a - turn * 5) * .55;
    r *= 42 * (1 + lvl * extra * .8);
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const mid = (p, q) => `${((p[0] + q[0]) / 2).toFixed(1)} ${((p[1] + q[1]) / 2).toFixed(1)}`;
  return `M${mid(pts[79], pts[0])}` + pts.map((p, i) => `Q${p[0].toFixed(1)} ${p[1].toFixed(1)} ${mid(p, pts[(i + 1) % 80])}`).join("") + "Z";
}
function frame(now) {
  raf = 0;
  const dt = Math.min(.05, (now - last) / 1000 || .016); last = now;
  const t = now / 1000, still = calm.matches, k = still ? 1 : 1 - Math.exp(-dt * 8);
  const talks = ["dict", "listen", "speak"].includes(state);
  const phrase = Math.max(0, Math.sin(t * 1.3) * .6 + .55);
  const aim = talks && !still ? Math.min(1, phrase * (.45 + .35 * Math.abs(Math.sin(t * 9.1)) + .3 * Math.abs(Math.sin(t * 5.3 + 1)))) : 0;
  level += (aim - level) * (1 - Math.exp(-dt * 14));
  const [target, spin, extra] = SHAPE[state === "improve" ? "think" : state] ?? SHAPE.rest;
  let far = 0;
  target.forEach((v, i) => { w[i] += (v - w[i]) * k; far += Math.abs(v - w[i]); });
  if (!still) turn += spin * dt;
  const look = { type: [5, 1], dict: [4, 0], listen: [0, -1], think: [Math.sin(t * 1.4) * 5, -6], speak: [0, 0], work: [Math.sin(t * .9) * 6, 5], improve: [5, 3], files: [2, -6], long: [5, 1] }[state] ?? [toX, toY];
  eyeX += (look[0] - eyeX) * k; eyeY += (look[1] - eyeY) * k;
  const blink = moving() && !still && t % 3.7 < .13 ? .1 : state === "mute" ? .16 : state === "listen" ? 1.12 : 1;
  eyeH += (blink - eyeH) * (still ? 1 : 1 - Math.exp(-dt * 26));
  far += Math.abs(look[0] - eyeX) + Math.abs(look[1] - eyeY) + Math.abs(blink - eyeH);
  if (variant === "c") {
    const d = outline(level, extra);
    fields.forEach((f) => {
      if (f.dataset.v !== "c") return;
      $$(".shape", f).forEach((p) => p.setAttribute("d", d));
      $(".eyes", f).setAttribute("transform", `translate(${eyeX.toFixed(2)} ${eyeY.toFixed(2)})`);
      $$(".eye", f).forEach((e) => e.setAttribute("transform", `scale(1 ${eyeH.toFixed(2)})`));
      if (moving()) $$(".sh", f).forEach((c, i) => c.setAttribute("transform", `translate(${(Math.cos(t * (1.1 + i * .3) + i * 2.1) * 20).toFixed(1)} ${(Math.sin(t * (.9 + i * .25) + i * 2.1) * 20).toFixed(1)})`));
    });
  }
  if (variant === "a") fields.forEach((f) => { if (f.dataset.v === "a") { const s = talks && !still ? `scaleY(${(.72 + level * .75).toFixed(3)})` : ""; $(".aura .lv", f).style.transform = s; } });
  if (variant === "b") fields.forEach((f) => { if (f.dataset.v === "b") $(".halo", f).style.opacity = talks && !still ? (.16 + level * .5).toFixed(3) : ""; });
  if (state === "dict" && now - waveAt > 65) {
    waveAt = now; history.push(still ? .5 : level); history.shift();
    fields.forEach((f) => $$(".wave i", f).forEach((b, i, all) => { b.style.scale = `1 ${Math.max(.1, history[history.length - all.length + i]).toFixed(2)}`; }));
  }
  if (state === "work") { const s = Math.floor((now - since) / 1000), c = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; $$(".clock").forEach((e) => { if (e.textContent !== c) e.textContent = c; }); }
  // W spoczynku pętla się kończy: nic nie liczy i nic się nie rusza.
  if (!document.hidden && (moving() || far > .01 || level > .01)) raf = requestAnimationFrame(frame);
}
function wake() { if (!raf && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } }
document.addEventListener("visibilitychange", () => { document.documentElement.classList.toggle("page-hidden", document.hidden); wake(); });
document.addEventListener("pointermove", (e) => {
  if (variant !== "c" || moving() || calm.matches) return;
  const r = $(".stage .pet").getBoundingClientRect(), x = e.clientX - r.x - r.width / 2, y = e.clientY - r.y - r.height / 2, d = Math.hypot(x, y) || 1, m = Math.min(1, d / 160) * 7;
  toX = (x / d) * m; toY = (y / d) * m; wake();
}, { passive: true });

pick("a"); theme("obsidian");
