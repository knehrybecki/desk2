const SAY = {
  rest: "Spoczynek: własny kształt i nic się nie rusza. Oczy dużego awatara patrzą za kursorem.",
  think: "Myśli: rozgląda się i zerka w górę, a kolory powoli się mienią.",
  work: "Pracuje: wzrok chodzi po wierszach, a kształt przeskakuje jak tarcza zegara.",
  wait: "Czeka na Ciebie: kiwa dwa razy, potem długo stoi. Wykrzyknik zostaje na widoku.",
  bg: "Pracuje w tle: to samo co praca, tylko wolno, i trzy kropki. Nie odciąga wzroku.",
  listen: "Słucha: przechyla głowę i szeroko otwiera oczy, a poświata zbiera się do środka z Twoim głosem.",
  speak: "Mówi: poświata rozchodzi się na zewnątrz razem z głosem.",
  sleep: "Uśpiony: zamknięte oczy i mniej światła. Nic się nie rusza.",
  done: "Gotowe: jeden podskok, uśmiech i ptaszek. Potem stoi.",
  err: "Błąd: kolor gaśnie, a znak mówi, że coś się nie udało.",
};
const WORD = { rest: "Odpoczywa", think: "Myśli", work: "Pracuje", wait: "Czeka na Ciebie", speak: "Mówi", bg: "Pracuje w tle", listen: "Słucha", sleep: "Uśpiony", done: "Gotowe", err: "Coś się nie udało" };
const OLD = { rest: "idle", think: "thinking", work: "thinking", wait: "waiting-for-approval", speak: "speaking", bg: "thinking", listen: "thinking", sleep: "idle", done: "idle", err: "error" };
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let state = "work", raf = 0, level = 0;
function go(s) {
  state = s;
  $$(".states button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === s)));
  $(".say0").textContent = SAY[s];
  $$(".a:not([data-own])").forEach((a) => { a.dataset.s = s; a.dataset.moved = ""; look(a, 0, 0); });
  $$(".old .desk-av").forEach((a) => { a.dataset.state = OLD[s]; });
  $$("[data-word]").forEach((e) => { e.textContent = WORD[s]; });
  if (!raf) raf = requestAnimationFrame(voice);
}
function look(a, x, y) { a.style.setProperty("--ex", `${x.toFixed(1)}px`); a.style.setProperty("--ey", `${y.toFixed(1)}px`); }
/** Udawany głos; w Desku jest tu prawdziwy poziom. Pętla żyje tylko, gdy ktoś mówi. */
function voice(now) {
  raf = 0;
  const t = now / 1000, who = $$('.a:is([data-s="speak"], [data-s="listen"]),.old [data-state="speaking"]');
  if (!who.length || document.hidden || calm.matches) { who.forEach((a) => a.style.setProperty("--lvl", "0")); return; }
  const aim = Math.max(0, Math.sin(t * 1.3) * .6 + .55) * (.45 + .35 * Math.abs(Math.sin(t * 9.1)) + .3 * Math.abs(Math.sin(t * 5.3 + 1)));
  level += (Math.min(1, aim) - level) * .22;
  who.forEach((a) => { a.style.setProperty("--lvl", level.toFixed(3)); a.style.setProperty("--av-level", (level * .4).toFixed(3)); });
  raf = requestAnimationFrame(voice);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && !raf) raf = requestAnimationFrame(voice); });
document.addEventListener("pointermove", (e) => {
  if (!["rest", "wait"].includes(state) || calm.matches) return;
  const a = $(".hero .a"), r = a.getBoundingClientRect(), x = e.clientX - r.x - r.width / 2, y = e.clientY - r.y - r.height / 2, d = Math.hypot(x, y) || 1, m = Math.min(1, d / 220) * 8;
  look(a, (x / d) * m, (y / d) * m);
}, { passive: true });
function who(id) {
  const [name] = WHO[id];
  $$(".pick button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.who === id)));
  $(".hero .av0").innerHTML = face(id, 208, state);
  $(".hero b").textContent = name;
  $$(".sizes [data-px]").forEach((e) => { e.innerHTML = face(id, +e.dataset.px, state); });
}
$$(".pick button").forEach((b) => { b.onclick = () => who(b.dataset.who); });
$$(".states button").forEach((b) => { b.onclick = () => go(b.dataset.s); });
$$("[data-variant]").forEach((b) => { b.onclick = () => { $$("[data-variant]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); $$("[data-look]").forEach((z) => { z.dataset.v = b.dataset.variant; }); }; });
for (const [q, t] of [[".st b", "Claude pracuje"], [".st .sub", "Zmienia pliki"], [".clock", "2:14"]]) $$(`.env .f ${q}`).forEach((e) => { e.textContent = t; });
Object.assign(window, { face, WHO }); // do pomiaru
who("ceny"); go("work");
