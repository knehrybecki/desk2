const $ = (q, r = document) => r.querySelector(q), $$ = (q, r = document) => [...r.querySelectorAll(q)];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let m = fresh(), turn = 0, timer = 0, toastTimer = 0, gone = null, began = 0, target = null, startedFrom = null;
const SAY = {
  desk: "Kliknij „Nagraj kroki” i zrób coś w programie. Nagrywanie i powtarzanie działają w tej makiecie naprawdę.",
  record: "Klikaj w programie: Faktury, miesiąc, eksport, wysyłka. Każdy krok od razu widać w pasku.",
  secret: "W polu hasła Desk przestaje nagrywać, zanim naciśniesz pierwszy klawisz. Wraca, gdy wyjdziesz z pola.",
  recpause: "Podczas pauzy możesz zrobić coś innego. Te kliknięcia nie trafią do kroków.",
  run: "Desk szuka każdego celu po nazwie. Rusz myszą nad programem, kliknij w nim albo naciśnij dwa razy Esc, żeby przerwać.",
  hold: "Po przejęciu myszy Desk sam nie wraca do pracy. „Dokończ” najpierw sprawdza, czy okno jest to samo.",
  own: "Hasła nie ma w nagraniu, więc powtórka czeka na Ciebie.", ask: "Hamulec pyta za każdym razem. Bursztynowa ramka pokazuje, co zostanie kliknięte. Nie ma tu „Zawsze”.",
  lost: "Przycisk ma teraz inną nazwę. Desk nie zgaduje i nie klika w to, co stoi w starym miejscu.",
  window: "Nieznane okno zatrzymuje powtórkę, nawet gdy następny cel widać pod spodem.",
  pick: "Najedź na elementy programu i kliknij „Pobierz CSV”.", picked: "Zapamiętany cel zmienia tylko ten krok. Reszta nagrania zostaje.",
  agent: "Agent wchodzi dopiero na Twoją prośbę i tylko do tego jednego kroku.", found: "Agent podpowiada, a Ty zatwierdzasz. Potem powtórka znowu działa bez niego.",
  done: "Napis znika po 6 sekundach. Cała powtórka poszła bez agenta.", halted: "Dwa razy Esc zatrzymuje od razu, także między krokami.",
  none: "Koniec. Wybierz stan niżej albo wróć do listy.",
};
const rec = () => m.recs.find((r) => r.id === m.sel);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/* ---- Rysowanie. Fokus wraca na to samo pole. ---- */
function draw(comes = false) {
  const on = document.activeElement?.dataset?.f, top = $(".pw-detail")?.scrollTop ?? 0, listTop = $(".pw-body")?.scrollTop ?? 0;
  const pc = $(".pc");
  pc.innerHTML = stage(m); pc.classList.toggle("comes", comes); pc.classList.remove("goes"); pc.dataset.size = m.size; pc.dataset.scene = m.scene;
  if ($(".pw-detail")) $(".pw-detail").scrollTop = top; if ($(".pw-body")) $(".pw-body").scrollTop = listTop;
  $(".say").textContent = SAY[m.scene] ?? "";
  $$("[data-s]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === (m.mark ?? m.scene))));
  $$("[data-variant-pick]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.variantPick === m.variant)));
  const go = on && $(`.pc [data-f="${on}"]`); if (go) go.focus({ preventScroll: true });
  ring(); settle();
}
const drawBar = () => { $(".pc-bar").innerHTML = control(m); $(".say").textContent = SAY[m.scene] ?? ""; $$("[data-s]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === m.scene))); };
const drawApp = () => { $(".pc-app").innerHTML = program(m.app, m.variant); ring(); };
/** Odpowiedzi hamulca budzą się po 700 ms, jak w Desku. */
function settle() { const b = $$(".pc-card button"); if (!b.length) return; b.forEach((x) => { x.disabled = true; }); setTimeout(() => b.forEach((x) => { x.disabled = false; }), 700); }
const find = (name) => $$(".pc-app [data-n]").find((el) => el.dataset.n === name && (!m.app.dlg || el.closest(".ap-dlg")));
function ring() {
  const mark = $(".pc-ring"); if (!mark) return;
  const s = rec()?.steps[m.k], name = m.scene === "picked" || m.scene === "found" ? m.pick : ["run", "ask", "own"].includes(m.scene) && s?.k !== "open" ? (m.scene === "run" ? target : s?.name) : null;
  const el = name && find(name); mark.hidden = !el; if (!el) return;
  const z = scale(), a = $(".pc").getBoundingClientRect(), b = el.getBoundingClientRect();
  mark.dataset.tone = m.scene === "ask" || m.scene === "own" ? "ask" : "go";
  Object.assign(mark.style, { left: `${(b.left - a.left) / z - 4}px`, top: `${(b.top - a.top) / z - 4}px`, width: `${b.width / z + 8}px`, height: `${b.height / z + 8}px` });
}
function show(scene, change = {}, comes = true) {
  clearTimeout(timer); turn += 1; target = null; m = { ...m, mark: null, scene, ...change }; draw(comes);
  if (scene === "run") run(turn);
  if (scene === "agent") { const mine = turn; timer = setTimeout(() => { if (mine === turn) show("found", { pick: $$(".pc-app [data-n]").map((e) => e.dataset.n).find((n) => n === "Pobierz CSV") ?? "Eksportuj CSV" }); }, 2200); }
  if (scene === "done" || scene === "halted") timer = setTimeout(() => { $(".pc").classList.add("goes"); timer = setTimeout(() => show("none", {}, false), 140); }, 6000);
}
function toast(text, undo = null) { clearTimeout(toastTimer); gone = undo; m.toast = { text, undo: !!undo }; draw(); toastTimer = setTimeout(() => { m.toast = null; if (m.scene === "desk") draw(); }, 6000); }

/* ---- Nagrywanie: co program dostał, po nazwie ---- */
const near = { Faktury: "między „Zamówienia” i „Klienci”", "Eksportuj CSV": "obok pola „Miesiąc”", Zapisz: "obok „Anuluj”", Wyślij: "obok „Anuluj”", "Przekaż księgowej": "obok „Eksportuj CSV”" };
const winOf = (el) => el.closest(".ap-dlg")?.getAttribute("aria-label") ?? (el.closest("nav") ? "Sprzedaż" : m.app.view);
const take = (s) => { m.taken = [...m.taken, s]; };
let typed = null;
/** Tekst trafia do kroków dopiero po wyjściu z pola: jedna wartość, nie klawisze. */
function flush() { if (typed && typed.value !== typed.was) { const last = m.taken.at(-1), s = { k: "type", name: typed.name, role: "pole", win: typed.win, value: typed.value }; if (last?.k === "type" && last.name === s.name) m.taken = m.taken.slice(0, -1); take(s); } typed = null; }
document.addEventListener("focusin", (e) => {
  const el = e.target.closest?.(".pc-app input[data-n]"); if (!el || (m.scene !== "record" && m.scene !== "secret")) return;
  if ("secret" in el.dataset) { flush(); if (m.taken.at(-1)?.k !== "secret") take({ k: "secret", name: el.dataset.n, role: "pole hasła", win: winOf(el) }); m.scene = "secret"; drawBar(); }
  else typed = { name: el.dataset.n, was: m.app.month, value: m.app.month, win: winOf(el) };
});
document.addEventListener("focusout", (e) => {
  if (!e.target.closest?.(".pc-app input[data-n]")) return;
  if (m.scene === "secret") { m.scene = "record"; drawBar(); } else if (m.scene === "record") { flush(); drawBar(); }
});
document.addEventListener("input", (e) => {
  const el = e.target, f = el.dataset.f;
  if (el.closest(".pc-app")) { if ("secret" in el.dataset) m.app.pass = el.value; else { m.app.month = el.value; if (typed) typed.value = el.value; } return; }
  if (f === "label") rec().steps[+el.dataset.i].label = el.value.trim();
  if (f === "value" || f === "before") rec().steps[+el.dataset.i].value = el.value;
});

/* ---- Powtórka ---- */
async function run(mine) {
  const r = rec(); if (!m.k && !m.agreed) began = performance.now();
  const beat = calm.matches ? 300 : 620;
  for (; m.k < r.steps.length;) {
    const s = r.steps[m.k]; target = null; drawBar(); ring();
    if (s.k === "open" || s.k === "keys") { await wait(beat); if (mine !== turn) return; m.k += 1; continue; }
    await wait(120); if (mine !== turn) return;
    const el = find(s.name); if (!el) return show("lost");
    target = s.name; ring();
    if (s.k === "secret") return show("own");
    if (s.k === "press" && RISK.test(s.name) && m.agreed !== m.k) return show("ask");
    await wait(beat); if (mine !== turn) return;
    if (s.k === "type") { m.app.month = s.value; drawApp(); await wait(beat); if (mine !== turn) return; }
    else { m.app = pressed(m.app, s.name); target = null; drawApp(); }
    m.k += 1;
  }
  r.last = "przed chwilą"; r.ok = true; delete r.bad;
  show("done", { secs: Math.max(3, Math.round((performance.now() - began) / 1000)) });
}
const halt = () => { const r = rec(); r.last = "przed chwilą"; r.ok = false; r.bad = m.k; r.why = ["lost", "pick", "picked", "agent", "found"].includes(m.scene) ? "lost" : "user"; show("halted", { solo: false }); };
// Ręka odpoczęła nad programem i ruszyła: człowiek przejmuje mysz.
let rest = null;
document.addEventListener("pointermove", (e) => {
  if (m.scene !== "run" || !e.target.closest?.(".pc-app")) { rest = null; return; }
  const now = performance.now();
  if (!rest || (now - rest.seen < 500 && !rest.still)) { rest = { x: rest?.x ?? e.clientX, y: rest?.y ?? e.clientY, seen: now, still: false }; return; }
  if (!rest.still) rest = { x: e.clientX, y: e.clientY, seen: now, still: true };
  if (Math.hypot(e.clientX - rest.x, e.clientY - rest.y) > 24) { rest = null; show("hold"); }
});
let last = -1000;
document.addEventListener("keydown", (e) => {
  if (e.target.dataset?.f === "keys") return shortcut(e);
  if (e.key === "Enter" && ["name", "voice", "before"].includes(e.target.dataset?.f)) { e.preventDefault(); return act[{ name: "savename", voice: "savevoice", before: "go" }[e.target.dataset.f]](); }
  if (e.key !== "Escape") return;
  if (m.scene === "desk") { if (m.dialog) act.nodialog(); else if (m.field) act.unfield(); return; }
  if (m.scene === "pick") return act.unpick();
  if (!["run", "hold", "own", "ask", "lost", "window", "agent", "record", "recpause", "secret"].includes(m.scene)) return;
  const now = performance.now(); if (now - last < 600) { if (["record", "recpause", "secret"].includes(m.scene)) act.finish(); else halt(); } last = now;
});
const TAKEN = new Set(["C", "V", "X", "A", "Z", "S", "Q", "W", "P", "F", "T", "N"]);
function shortcut(e) {
  if (e.key === "Tab") return; e.preventDefault(); if (e.key === "Escape") return act.unfield();
  const key = /^Key|^Digit/.test(e.code) ? e.code.replace(/^Key|^Digit/, "") : /^F\d+$/.test(e.key) ? e.key : ""; if (!key) return;
  const mods = (e.ctrlKey ? "⌃" : "") + (e.altKey ? "⌥" : "") + (e.shiftKey ? "⇧" : "") + (e.metaKey ? "⌘" : ""), keys = mods + key, other = m.recs.find((r) => r.id !== m.sel && r.keys === keys);
  m.err = !mods && key.length === 1 ? "Dodaj ⌃, ⌥ albo ⌘, żeby skrót nie przeszkadzał w pisaniu." : other ? `${keys} uruchamia już „${other.name}”.` : mods.length === 1 && "⌘⌃".includes(mods) && TAKEN.has(key) ? `${keys} ma już swoje znaczenie w programach.` : "";
  if (!m.err) { rec().keys = keys; m.field = null; } draw();
}

/* ---- Przyciski ---- */
const replay = (steps, upto) => steps.slice(0, upto).reduce((a, s) => (s.k === "press" ? pressed(a, s.name) : s.k === "type" ? { ...a, month: s.value } : a), newApp());
const act = {
  jobs: () => { m.tab = "jobs"; draw(); }, replays: () => { m.tab = "replays"; draw(); }, list: () => { m.open = false; m.field = null; m.edit = null; m.fresh = false; draw(); },
  open: (b) => { m = { ...m, sel: b.dataset.id, open: true, edit: null, field: null, err: "", fresh: false }; draw(); },
  field: (b) => { m.field = b.dataset.id; m.err = ""; draw(); const f = $(`.pc [data-f="${m.field}"]`); f.focus(); f.select(); }, unfield: () => { m.field = null; m.err = ""; draw(); },
  savename: () => { rec().name = $('[data-f="name"]').value.trim() || rec().name; m.field = null; draw(); },
  savevoice: () => { const v = $('[data-f="voice"]').value.trim().toLowerCase(), other = m.recs.find((r) => r.id !== m.sel && v && r.voice === v); m.err = other ? `To samo mówisz już do „${other.name}”.` : /^(kliknij|otwórz|wpisz|przewiń|zamknij kartę)\b/.test(v) ? "Tak zaczyna się szybkie polecenie Deska. Zacznij inaczej, na przykład od „zrób”." : v && v.split(/\s+/).length < 2 ? "Podaj co najmniej dwa słowa, żeby Desk się nie pomylił." : ""; if (!m.err) { rec().voice = v; m.field = null; } draw(); },
  edit: (b) => { m.edit = m.edit === +b.dataset.i ? null : +b.dataset.i; draw(); }, close: () => { const i = m.edit; m.edit = null; draw(); $(`.pc [data-f="edit${i}"]`)?.focus({ preventScroll: true }); },
  ask: (b) => { const s = rec().steps[+b.dataset.i]; s.ask = !s.ask; delete s.label; draw(); },
  drop: (b) => { const r = rec(), i = +b.dataset.i, [s] = r.steps.splice(i, 1); m.edit = null; toast(`Usunięto krok ${i + 1}`, () => r.steps.splice(i, 0, s)); },
  undo: () => { gone?.(); gone = null; m.toast = null; draw(); },
  repick: (b) => { const i = +b.dataset.i; show("pick", { k: i, solo: true, miss: false, app: replay(rec().steps, i) }); },
  askdel: () => openDialog("del"), nodialog: () => { m.dialog = null; draw(); startedFrom?.focus?.(); },
  del: () => { const at = m.recs.findIndex((r) => r.id === m.sel), [r] = m.recs.splice(at, 1); m.dialog = null; m.sel = m.recs[0]?.id ?? null; m.open = false; toast("Usunięto powtórkę", () => { m.recs.splice(at, 0, r); m.sel = r.id; }); },
  first: (b) => { m.again = b.closest(".pw-detail") ? b.dataset.id : null; openDialog("first"); },
  record: () => show("record", { dialog: null, app: newApp(), taken: [{ k: "open", name: "Sprzedaż" }], open: true }),
  recpause: () => { flush(); show("recpause"); }, resume: () => show("record"),
  finish: () => {
    flush(); if (m.taken.length < 2) { m.taken = []; show("desk"); return toast("Nic nie nagrano, bo w programie nic się nie wydarzyło"); }
    const old = m.recs.find((r) => r.id === m.again), steps = m.taken; if (old) Object.assign(old, { steps, last: "", ok: true }); else m.recs.unshift({ id: `n${Date.now()}`, name: `Sprzedaż: ${steps.find((s) => s.k === "press")?.name ?? "nowa powtórka"}`, keys: "", voice: "", last: "", ok: true, steps });
    show("desk", { sel: old?.id ?? m.recs[0].id, field: old ? null : "name", fresh: true, edit: null, open: true, taken: [], tab: "replays" }); $('[data-f="name"]')?.select();
  },
  start: (b) => {
    const id = b.dataset.id ?? m.sel; m.sel = id; m.edit = null; m.field = null;
    if (!rec().steps.every((s) => s.k !== "open" || s.name === "Sprzedaż") || rec().steps.some((s) => s.k === "keys")) { m.open = true; return toast("W makiecie uruchamia się „Raport faktur dla księgowej” i to, co nagrasz"); }
    if (rec().steps.some((s) => s.ask)) openDialog("before"); else act.go();
  },
  go: () => show("run", { dialog: null, app: newApp(), k: 0, agreed: null, solo: false }), hold: () => show("hold"), halt, cont: () => (m.scene === "window" && m.app.dlg === "exists" ? show("window", { miss: true }, false) : show("run", { miss: false })), perm: () => { m.noPerm = false; draw(); $(".dialog [autofocus]")?.focus(); },
  ownok: () => show("run", { k: m.k + 1 }), yes: () => show("run", { agreed: m.k }), no: halt,
  pick: () => show("pick", { miss: false }), unpick: () => (m.solo ? show("desk", { solo: false, edit: m.k }) : show("lost")), agent: () => show("agent"),
  keep: () => { const s = rec().steps[m.k]; s.name = m.pick; delete s.label; if (m.solo) { show("desk", { solo: false, edit: m.k }); toast(`Krok ${m.k + 1} ma nowy cel`); } else show("run"); },
  toDesk: () => show("desk", { open: true, edit: null, fresh: false }),
};
function openDialog(name) { startedFrom = document.activeElement; m.dialog = name; draw(); ($(".dialog [autofocus]") ?? $(".dialog input") ?? $(".dialog .btn-primary"))?.focus(); }
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]"); if (b) return act[b.dataset.act](b);
  if (e.target.classList.contains("scrim")) return act.nodialog();
  const inApp = e.target.closest(".pc-app"); if (!inApp) return;
  const el = e.target.closest("[data-n]");
  if (m.scene === "pick") { e.preventDefault(); if (!el) { m.miss = true; return drawBar(); } return show("picked", { pick: el.dataset.n }); }
  if (m.scene === "run") return show("hold");
  if (!el || el.tagName === "INPUT") return;
  if (["ask", "agent", "found", "picked"].includes(m.scene)) return;
  if (m.scene === "secret") m.scene = "record";
  if (m.scene === "record") { flush(); take({ k: "press", name: el.dataset.n, role: el.closest("nav") ? "pozycja menu" : "przycisk", win: winOf(el), near: near[el.dataset.n] }); }
  m.app = pressed(m.app, el.dataset.n); drawApp(); drawBar();
});
// W trybie wskazywania pole nie dostaje fokusu: kliknięcie tylko wskazuje.
document.addEventListener("pointerdown", (e) => { if (m.scene === "pick" && e.target.closest(".pc-app")) e.preventDefault(); }, true);
document.addEventListener("mousedown", (e) => { if ((m.scene === "pick" && e.target.closest(".pc-app")) || e.target.closest(".dov-b")) e.preventDefault(); }, true);

/* ---- Skok do stanu ---- */
function jump(name) {
  const keep = { size: m.size, variant: m.variant }; m = { ...fresh(), ...keep }; const steps = rec().steps, at = (k, more) => ({ k, app: replay(steps, k), ...more });
  const desk = { list: { open: false }, steps: {}, edit: { edit: 2 }, empty: { recs: [], sel: null }, first: { dialog: "first" }, noperm: { dialog: "first", noPerm: true }, before: { dialog: "before" } }[name];
  if (desk) { show("desk", desk); m.mark = name; draw(); return; }
  const lost = { variant: "renamed" };
  const to = {
    record: { app: replay(steps, 4), taken: steps.slice(0, 4).map((s) => ({ ...s, ask: false })) }, secret: { app: replay(steps, 6), taken: steps.slice(0, 7) }, recpause: { app: replay(steps, 2), taken: steps.slice(0, 2) },
    run: at(0), hold: at(3), own: at(6), ask: at(7, { app: { ...replay(steps, 7), pass: "xxxxxxxx" } }), done: at(8, { secs: 14 }), halted: at(3),
    lost: at(3, lost), pick: at(3, lost), picked: at(3, { ...lost, pick: "Pobierz CSV" }), agent: at(3, lost), found: at(3, { ...lost, pick: "Pobierz CSV" }), window: at(5, { app: { ...replay(steps, 4), dlg: "exists" } }),
  }[name];
  if (!lost[name] && keep.variant === "renamed" && !["lost", "pick", "picked", "agent", "found", "run"].includes(name)) to.variant = "same";
  show(name, to);
}
/** Nagranie bez klikania: ta sama droga co przy prawdziwym kliknięciu. */
async function demo() {
  m = { ...fresh(), size: m.size, variant: "same" }; act.record(); const mine = turn, go = async (f) => { await wait(900); if (mine !== turn) return false; f(); return true; };
  for (const s of mainSteps().slice(1)) {
    const ok = await go(() => { const el = find(s.name); if (!el) return; if (s.k === "press") el.click(); else { el.focus({ preventScroll: true }); el.value = s.k === "secret" ? "xxxxxxxx" : s.value; el.dispatchEvent(new Event("input", { bubbles: true })); } });
    if (!ok) return; if (s.k !== "press") { await wait(s.k === "secret" ? 1600 : 700); if (mine !== turn) return; document.activeElement?.blur(); }
  }
  if (await go(() => {})) { await wait(600); if (mine === turn) act.finish(); }
}
$$("[data-s]").forEach((b) => { b.onclick = () => jump(b.dataset.s); });
$(".demo").onclick = demo;
$$("[data-variant-pick]").forEach((b) => { b.onclick = () => { m.variant = b.dataset.variantPick; if (m.scene === "desk") { jump("before"); } else if (["lost", "pick", "picked", "agent", "found"].includes(m.scene)) jump("run"); else { drawApp(); } $$("[data-variant-pick]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); }; });
$$("[data-mode]").forEach((b) => { b.onclick = () => { document.documentElement.dataset.theme = b.dataset.mode; $$("[data-mode]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); }; });
$$("[data-size-pick]").forEach((b) => { b.onclick = () => { m.size = b.dataset.sizePick; $$("[data-size-pick]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); draw(); fit(); }; });
const scale = () => Math.min(1, $(".hold").parentElement.clientWidth / SIZES[m.size].w);
function fit() { const { w, h } = SIZES[m.size], z = scale(); Object.assign($(".pc").style, { width: `${w}px`, height: `${h}px`, transform: z < 1 ? `scale(${z})` : "" }); Object.assign($(".hold").style, { width: `${w * z}px`, height: `${h * z}px` }); ring(); }
new ResizeObserver(fit).observe($(".hold").parentElement);
document.addEventListener("visibilitychange", () => { document.documentElement.dataset.pageHidden = String(document.hidden); });
m.mark = "steps"; draw(); fit();
