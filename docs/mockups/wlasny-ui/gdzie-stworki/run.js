const $$ = (q, r = document) => [...r.querySelectorAll(q)], $ = (q, r = document) => r.querySelector(q);
const calmMedia = matchMedia("(prefers-reduced-motion: reduce)");
let userCalm = false, raf = 0, level = 0;

function isCalm() { return userCalm || calmMedia.matches || document.hidden; }

// Motywy (wszystkie 12 z Deska)
function setTheme(id) {
  const light = ["light", "mgla", "sakura"].includes(id);
  const root = document.documentElement;
  root.dataset.theme = id;
  root.classList.toggle("light", light);
  $$(".sw button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.id === id)));
  $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.mode === "light") === light)));
}
$$(".sw button").forEach((b) => { b.onclick = () => setTheme(b.dataset.id); });
$$("[data-mode]").forEach((b) => { b.onclick = () => setTheme(b.dataset.mode === "light" ? "light" : "obsidian"); });

// Ruch / Spokój (WCAG 2.2.2 + reduced motion)
const calmBtn = $("#calm-toggle");
function syncCalm() {
  document.documentElement.dataset.calm = userCalm ? "1" : "0";
  if (calmBtn) calmBtn.textContent = userCalm ? "Włącz ruch" : "Zatrzymaj ruch";
  if (!isCalm() && !raf) raf = requestAnimationFrame(voiceTick);
}
if (calmBtn) calmBtn.onclick = () => { userCalm = !userCalm; syncCalm(); };

// Filtry listy miejsc
$$("[data-filter]").forEach((b) => {
  b.onclick = () => {
    const f = b.dataset.filter;
    $$("[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    $$(".place").forEach((card) => {
      const show = f === "all" || (f === "rec" && card.dataset.rec === "yes") || (f === "no-rec" && card.dataset.rec === "no") || (f === "want" && card.dataset.want === "yes");
      card.hidden = !show;
    });
  };
});

// Pod-zakładki w karcie (jedna belka przełącza oba porównania naraz)
$$(".place").forEach((card) => {
  $$(".subtab", card).forEach((btn) => {
    btn.onclick = () => {
      const target = btn.dataset.sub;
      $$(".subtab", card).forEach((t) => t.setAttribute("aria-selected", String(t.dataset.sub === target)));
      $$("[data-pane]", card).forEach((p) => { p.hidden = p.dataset.pane !== target; });
      if (!isCalm() && !raf) raf = requestAnimationFrame(voiceTick);
    };
  });
});

// Przełączniki „Chcę / Nie chcę” + żywa lista do skopiowania
const out = $("#pick-output"), cntYes = $("#cnt-yes"), cntNo = $("#cnt-no"), topCount = $("#top-count"), copyMsg = $("#copy-msg");

function refreshSummary() {
  const cards = $$(".place");
  const yes = [], no = [];
  for (const c of cards) {
    const line = `${c.dataset.num}. ${c.dataset.title}`;
    (c.dataset.want === "yes" ? yes : no).push(line);
  }
  if (cntYes) cntYes.textContent = String(yes.length);
  if (cntNo) cntNo.textContent = String(no.length);
  if (topCount) topCount.textContent = `${yes.length}/${cards.length}`;
  const lines = [
    `Stworki w Desku — chcę (${yes.length} z ${cards.length}):`,
    ...(yes.length ? yes.map((x) => `✓ ${x}`) : ["(nic nie wybrano)"]),
    "",
    `Nie chcę (${no.length}):`,
    ...(no.length ? no.map((x) => `✕ ${x}`) : ["(brak)"]),
  ];
  if (out) out.value = lines.join("\n");
}

function setWant(card, val) {
  card.dataset.want = val;
  $$(".vote button", card).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.choice === val)));
  const activeFilter = $("[data-filter][aria-pressed='true']")?.dataset.filter;
  if (activeFilter === "want") card.hidden = val !== "yes";
  refreshSummary();
}

$$(".place").forEach((card) => {
  $$(".vote button", card).forEach((b) => { b.onclick = () => setWant(card, b.dataset.choice); });
});

$("#reset-rec").onclick = () => {
  $$(".place").forEach((c) => setWant(c, c.dataset.rec));
  if (copyMsg) copyMsg.textContent = "Przywrócono zalecane.";
};
$("#pick-all").onclick = () => {
  $$(".place").forEach((c) => setWant(c, "yes"));
  if (copyMsg) copyMsg.textContent = "Zaznaczono wszystkie 12.";
};
$("#copy-list").onclick = async () => {
  if (!out) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(out.value);
    ok = true;
  } catch {
    out.focus();
    out.select();
    try { ok = document.execCommand("copy"); } catch { ok = false; }
  }
  if (copyMsg) copyMsg.textContent = ok ? "Skopiowano listę do schowka." : "Zaznaczono tekst — wciśnij ⌘C / Ctrl+C.";
};

// Skończona duża praca: jeden krótki podskok na kliknięcie, potem stoi
$$(".joy-btn").forEach((btn) => {
  btn.onclick = () => {
    const av = btn.closest(".dn-box")?.querySelector("[data-joy-target] .a");
    if (!av) return;
    delete av.dataset.moved;
    void av.offsetWidth;
    av.dataset.moved = "";
  };
});

// Symulacja poziomu głosu tylko dla widocznych Stworków w stanie listen / speak
function voiceTick(now) {
  raf = 0;
  const active = $$('.a:is([data-s="speak"], [data-s="listen"])').filter((el) => !el.closest("[hidden]"));
  if (!active.length || isCalm()) {
    active.forEach((a) => a.style.setProperty("--lvl", "0"));
    return;
  }
  const t = now / 1000;
  const aim = Math.max(0, Math.sin(t * 1.4) * .58 + .52) * (.42 + .35 * Math.abs(Math.sin(t * 8.6)) + .26 * Math.abs(Math.sin(t * 4.9 + 1)));
  level += (Math.min(1, aim) - level) * .22;
  active.forEach((a) => a.style.setProperty("--lvl", level.toFixed(3)));
  raf = requestAnimationFrame(voiceTick);
}

// Wzrok dużego bota w spoczynku (np. „Brak botów”) podąża za kursorem
document.addEventListener("pointermove", (e) => {
  if (isCalm()) return;
  for (const av of $$('.a[data-kind="bot"][data-s="rest"][data-z="l"]')) {
    if (av.closest("[hidden]")) continue;
    const r = av.getBoundingClientRect();
    const x = e.clientX - r.x - r.width / 2, y = e.clientY - r.y - r.height / 2;
    const d = Math.hypot(x, y) || 1, m = Math.min(1, d / 260) * 7;
    av.style.setProperty("--ex", `${((x / d) * m).toFixed(1)}px`);
    av.style.setProperty("--ey", `${((y / d) * m).toFixed(1)}px`);
  }
}, { passive: true });

document.addEventListener("visibilitychange", () => {
  document.documentElement.classList.toggle("page-hidden", document.hidden);
  if (!isCalm() && !raf) raf = requestAnimationFrame(voiceTick);
});
calmMedia.addEventListener("change", () => { if (!isCalm() && !raf) raf = requestAnimationFrame(voiceTick); });

setTheme("obsidian");
refreshSummary();
if (!isCalm()) raf = requestAnimationFrame(voiceTick);
