const $ = (q) => document.querySelector(q), $$ = (q) => [...document.querySelectorAll(q)];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const o = { os: "mac", enter: false, copy: false, text: SAID, secs: 4 };
let st = "listen", host = "bar", timers = [], playing = false, tick = 0;
const SAY = {
  start: "Widać od razu po naciśnięciu klawisza. Fala rusza dopiero wtedy, gdy mikrofon naprawdę coś słyszy.",
  listen: "Fala idzie za głosem, czas liczy się od pierwszego dźwięku, a na dole stoi, dokąd trafi tekst.",
  long: "Przy długim tekście widać dwie ostatnie linie. Nakładka nie rośnie i nie zasłania pracy.",
  pause: "Gdy zamilkniesz, trzymając klawisz, nakładka zostaje. Wpisane zdanie jest spokojniejsze.",
  work: "Fala staje, światło przechodzi w fiolet „Desk myśli”.",
  done: "Zostaje na 1,6 sekundy i znika. Zielone światło błyska raz.",
  copied: "Gdy okno nie przyjmie tekstu, nakładka mówi, gdzie on jest i jak go wkleić. Stoi 6 sekund.",
  unheard: "Nagranie zostaje w pamięci, więc nie trzeba mówić od nowa.",
  nomic: "Przycisk otwiera właściwe miejsce w ustawieniach systemu.",
  nodev: "Zdarza się po odłączeniu słuchawek albo monitora z mikrofonem.",
  pass: "Do pola hasła nic nie trafia, także przez schowek.",
};
const dk = () => $(".host .dk");
const clear = () => { timers.forEach(clearTimeout); timers = []; playing = false; };
const later = (ms, fn) => timers.push(setTimeout(fn, ms));
const press = (q, test) => $$(q).forEach((b) => b.setAttribute("aria-pressed", String(test(b))));

function field(text, sent) {
  $(".app-f").innerHTML = text ? `${text}<span class="caret"></span>` : '<span class="caret"></span><span class="ph">Napisz wiadomość</span>';
  $(".sent").hidden = !sent;
  $(".sent").textContent = sent || "";
}
function html(name) {
  if (name !== "pause") return overlay(name, o);
  return overlay("pause", { ...o, text: `<span class="was">${SAID}</span>` });
}
function show(name, comes) {
  const long = name === "long";
  st = long ? "listen" : name;
  if (!playing) { o.text = long ? LONG : SAID; o.secs = long ? 14 : 4; }
  const small = !["start", "listen", "pause", "work"].includes(st);
  $(".host").innerHTML = `<div class="dk${comes || small ? " comes" : ""}" data-host="${host}" data-st="${st}" role="status"${host === "bar" ? ' data-theme="obsidian"' : ""}>${html(st)}</div>`;
  $(".now").innerHTML = today(st, o);
  $(".new-look").innerHTML = `<div class="dk" data-host="${host}" data-st="${st}"${host === "bar" ? ' data-theme="obsidian"' : ""}>${html(st)}</div>`;
  press("[data-s]", (b) => b.dataset.s === name);
  $(".say").textContent = SAY[name];
  if (st === "done") field(o.enter ? "" : o.text, o.enter ? o.text : "");
  else field(st === "pause" ? SAID : "", "");
}

// Głos: sylaby i krótkie przerwy. Rusza się tylko transform, 16 razy na sekundę, tak często jak przychodzi poziom z mikrofonu.
const level = () => { tick += 1; const syl = Math.abs(Math.sin(tick * 0.61)) * (0.55 + 0.45 * Math.sin(tick * 0.23)); return Math.max(0.1, Math.min(1, syl * (Math.sin(tick * 0.07) > -0.75 ? 1 : 0.15) + Math.random() * 0.14)); };
let heard = Array.from({ length: BARS }, (_, i) => still(i));
setInterval(() => {
  if (document.hidden || st !== "listen") return;
  const now = level();
  heard = [...heard.slice(1), now];
  for (const el of $$(".dk[data-st='listen']")) {
    el.style.setProperty("--lvl", now.toFixed(2));
    if (!calm.matches) el.querySelectorAll(".dk-wave i").forEach((bar, i) => { bar.style.transform = `scaleY(${heard[i].toFixed(2)})`; });
  }
}, 62);
setInterval(() => {
  if (!["listen", "pause"].includes(st) || document.hidden) return;
  o.secs += 1;
  $$(".dk-clock").forEach((c) => { c.textContent = clock(o.secs); });
}, 1000);

function begin() {
  clear(); playing = true; o.text = ""; o.secs = 0; heard = heard.map(() => 0.1);
  show("start", true);
  later(300, () => {
    show("listen");
    const all = SAID.split(" ");
    all.forEach((_, i) => later(350 + i * 240, () => { o.text = all.slice(0, i + 1).join(" "); $$(".dk-words p").forEach((p) => { p.textContent = o.text; }); const t = $(".now .pk-big"), f = $(".now .fn-hold-text"); if (t) t.textContent = f.textContent = o.text; }));
  });
}
function finish() {
  if (!playing) return;
  const said = o.text, secs = o.secs;
  clear();
  if (!said) { o.text = ""; gone(); return; }
  playing = true; o.text = said; o.secs = Math.max(1, secs);
  show("work");
  later(650, () => { show("done"); later(1600, gone); });
}
function gone() { const el = dk(); if (el) el.classList.add("goes"); playing = false; $(".say").textContent = "Koniec. Nakładka zniknęła sama."; press("[data-s]", () => false); }

$$("[data-s]").forEach((b) => { b.onclick = () => { clear(); show(b.dataset.s, true); }; });
$$("[data-host-pick]").forEach((b) => { b.onclick = () => { host = b.dataset.hostPick; $(".scene").dataset.host = host; press("[data-host-pick]", (x) => x === b); show(st === "listen" && o.text === LONG ? "long" : st, true); }; });
$$("[data-mode]").forEach((b) => { b.onclick = () => { document.documentElement.dataset.theme = b.dataset.mode; press("[data-mode]", (x) => x === b); }; });
$$("[data-os]").forEach((b) => { if (b.tagName !== "BUTTON") return; b.onclick = () => { o.os = b.dataset.os; $(".scene").dataset.os = document.documentElement.dataset.os = o.os; $(".hold-key").textContent = KEYS[o.os].hold; press("button[data-os]", (x) => x === b); if (!playing) show(st === "listen" && o.text === LONG ? "long" : st); }; });
$$("[data-opt]").forEach((b) => { b.onclick = () => { const k = b.dataset.opt, on = !o[k]; o[k] = on; $$(`[data-opt="${k}"]`).forEach((x) => x.setAttribute("aria-checked", String(on))); if (!playing) show(st === "listen" && o.text === LONG ? "long" : st); }; });
$$("[data-rest]").forEach((b) => { b.onclick = () => press("[data-rest]", (x) => x === b); });
$(".glob").onclick = (e) => e.currentTarget.setAttribute("aria-checked", String(e.currentTarget.getAttribute("aria-checked") !== "true"));
$(".play").onclick = () => { begin(); later(300 + 350 + SAID.split(" ").length * 240 + 350, finish); };
const hold = $(".hold");
hold.onpointerdown = (e) => { hold.setPointerCapture(e.pointerId); begin(); };
hold.onpointerup = hold.onpointercancel = finish;
hold.onkeydown = (e) => { if ([" ", "Enter"].includes(e.key)) { e.preventDefault(); if (!e.repeat) begin(); } };
hold.onkeyup = (e) => { if ([" ", "Enter"].includes(e.key)) finish(); };
document.addEventListener("click", (e) => { const b = e.target.closest(".host .dk-b"); if (!b) return; if (b.textContent === "Rozpoznaj ponownie") { clear(); playing = true; o.text = SAID; o.secs = 4; show("work"); later(650, () => { show("done"); later(1600, gone); }); } else gone(); });
document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("page-hidden", document.hidden));
show("listen");
