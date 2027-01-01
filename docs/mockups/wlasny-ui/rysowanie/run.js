const $ = (q) => document.querySelector(q), $$ = (q) => [...document.querySelectorAll(q)];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const REST = [420, 150];
/** `k`: skończone pociągnięcia, `part`: ile bieżącego już jest, `at`: gdzie stoi mysz. */
let st = "ask", k = 0, part = 0, at = REST, answer = "ask", turn = 0, timer = 0;
const SAY = {
  ask: "Jedna zgoda na cały rysunek. Bursztynowa ramka pokazuje, gdzie mysz będzie rysować.",
  draw: "Desk prowadzi mysz z wciśniętym przyciskiem, kreska po kresce. Kliknij płótno albo naciśnij dwa razy Esc, żeby mu przerwać.",
  hold: "Gdy ruszysz myszą, Desk od razu puszcza przycisk i oddaje Ci mysz. Potem kończy kreskę od tego samego miejsca.",
  done: "Napis znika po 6 sekundach. „Cofnij rysunek” zabiera tylko to, co narysował Desk.",
  stop: "Dwa razy Esc zatrzymuje także w środku kreski. Przycisk myszy nigdy nie zostaje wciśnięty.",
  lost: "Przed każdą kreską Desk sprawdza, czy płótno jest tam, gdzie było.",
  none: "Koniec. Kliknij „Od początku”, żeby zobaczyć to jeszcze raz.",
};
function show(name, comes = true) {
  clearTimeout(timer); turn += 1; st = name;
  const pc = $(".pc");
  pc.innerHTML = desktop({ st: name, k, part, at });
  pc.classList.toggle("comes", comes); pc.classList.remove("goes");
  $(".say").textContent = SAY[name]; $(".talk-card").innerHTML = chat(answer);
  $$("[data-s]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === name)));
  if (name === "draw") run(turn);
  if (name === "done" || name === "stop") timer = setTimeout(gone, 6000);
}
function gone() { clearTimeout(timer); $(".pc").classList.add("goes"); timer = setTimeout(() => show("none", false), calm.matches ? 0 : 140); }

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const ease = (t) => t * t * (3 - 2 * t);
/** Klatka po klatce, dopóki to nadal ten sam przebieg. */
const over = (ms, mine, step) => new Promise((done) => {
  const from = performance.now();
  const tick = (now) => { if (mine !== turn) return done(false); const t = Math.max(0, Math.min(1, (now - from) / ms)); step(t); if (t < 1) requestAnimationFrame(tick); else done(true); };
  requestAnimationFrame(tick);
});
const put = (x, y) => { at = [x, y]; $(".pt-pointer").style.transform = `translate(${x}px,${y}px)`; };
async function run(mine) {
  for (; k < ALL; k++, part = 0) {
    const path = $(`.pt-canvas path[data-i="${k}"]`), long = path.getTotalLength(), begin = part, from = at, to = path.getPointAtLength(long * begin);
    $$(".pt-color").forEach((c) => c.toggleAttribute("data-on", c.dataset.c === STROKES[k].color));
    $(".ds-at").textContent = `${k + 1} z ${ALL}`;
    if (calm.matches) { put(to.x, to.y); await wait(250); if (mine !== turn) return; }
    else if (!await over(Math.min(260, 90 + Math.hypot(to.x - from[0], to.y - from[1]) * 0.4), mine, (t) => put(from[0] + (to.x - from[0]) * ease(t), from[1] + (to.y - from[1]) * ease(t)))) return;
    path.style.visibility = "visible";
    const ink = (t) => { part = begin + (1 - begin) * t; const p = path.getPointAtLength(long * part); path.style.strokeDashoffset = String(1 - part); put(p.x, p.y); };
    if (calm.matches) ink(1); else if (!await over(Math.max(160, long * 1.15 * (1 - begin)), mine, ink)) return;
    $(".ds-bar i").style.transform = `scaleX(${(k + 1) / ALL})`;
    await wait(40); if (mine !== turn) { k += 1; part = 0; return; }
  }
  show("done");
}
const clean = () => { k = 0; part = 0; at = REST; };
const act = {
  yes: () => { answer = "yes"; clean(); show("draw"); }, no: () => { answer = "no"; clean(); show("stop"); },
  hold: () => show("hold"), go: () => show("draw"), stop: () => show("stop"), undo: () => { clean(); gone(); },
};
document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-act]"); if (!a) return;
  const far = a.closest(".talk-card"); act[a.dataset.act]();
  if (far) $(".hold").scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "center" });
});
$(".pc").addEventListener("pointerdown", (e) => { if (st === "draw" && e.target.closest(".pt")) show("hold"); });
let esc = -1000;
document.addEventListener("keydown", (e) => { if (e.key !== "Escape" || !["draw", "hold"].includes(st)) return; const now = performance.now(); if (now - esc < 600) show("stop"); esc = now; });
$$("[data-s]").forEach((b) => { b.onclick = () => { const n = b.dataset.s; turn += 1; answer = n === "ask" ? "ask" : "yes"; clean(); k = { hold: 7, stop: 7, lost: 9, done: ALL }[n] ?? 0; if (k) at = undefined; show(n); at ??= REST; }; });

// Przewijanie: po lewej jak dziś (Page Down przeskakuje), po prawej drobnymi porcjami co klatkę.
const old = $('[data-pane="old"]'), now = $('[data-pane="new"]');
let roll = 0;
const most = (el) => el.scrollHeight - el.clientHeight;
function glide(to) {
  const mine = ++roll, from = now.scrollTop, end = Math.max(0, Math.min(most(now), to)), ms = Math.min(900, 320 + Math.abs(end - from) * 0.35), start = performance.now();
  if (calm.matches) { now.scrollTop = end; return; }
  const tick = (t) => { if (mine !== roll) return; const p = Math.max(0, Math.min(1, (t - start) / ms)); now.scrollTop = from + (end - from) * (1 - (1 - p) ** 3); if (p < 1) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}
const reading = (on) => { $(".slow").textContent = on ? "Stop" : "Przewijaj powoli"; $(".slow").dataset.on = on ? "1" : ""; };
function slow() {
  const mine = ++roll; let last = performance.now(), place = now.scrollTop;
  const tick = (t) => { if (mine !== roll) return; place += Math.max(0, t - last) * 0.045; last = t; now.scrollTop = place; if (place < most(now)) requestAnimationFrame(tick); else reading(false); };
  reading(true); requestAnimationFrame(tick);
}
$$("[data-roll]").forEach((b) => { b.onclick = () => {
  reading(false);
  const way = b.dataset.roll, month = (el) => el.querySelector('[data-month="Maj"]').offsetTop - el.querySelector("h4").offsetTop;
  const to = (el) => (way === "down" ? el.scrollTop + el.clientHeight * 0.85 : way === "up" ? el.scrollTop - el.clientHeight * 0.85 : month(el));
  const end = to(old); old.scrollTop = end; glide(end);
}; });
$(".slow").onclick = () => { if ($(".slow").dataset.on) { roll += 1; reading(false); } else slow(); };
for (const kind of ["wheel", "pointerdown"]) now.addEventListener(kind, () => { roll += 1; reading(false); }, { passive: true });

$$("[data-mode]").forEach((b) => { b.onclick = () => { document.documentElement.dataset.theme = b.dataset.mode; $$("[data-mode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); }; });
const fit = () => { const z = Math.min(1, $(".hold").clientWidth / W); $(".pc").style.transform = z < 1 ? `scale(${z})` : ""; $(".hold").style.height = `${H * z}px`; };
new ResizeObserver(fit).observe($(".hold")); fit();
document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("page-hidden", document.hidden));
show("ask");
