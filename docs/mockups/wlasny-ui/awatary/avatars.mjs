// Awatary: jeden komplet znaczników, wygląd zmienia data-v na przodku (a Stworki, b Szkło, c Pierścień), stan data-s.
const TAU = Math.PI * 2, UP = -Math.PI / 2;
const near = (a, at, w) => { const d = Math.atan2(Math.sin(a - at), Math.cos(a - at)); return Math.exp(-((d / w) ** 2)); };
const oval = (a, x, y, n = 2) => (Math.abs(Math.cos(a) / x) ** n + Math.abs(Math.sin(a) / y) ** n) ** (-1 / n);
// Obrys z kół: promień do najdalszego brzegu, potem wygładzony.
const puffs = (list) => (a) => { let s = 0; for (let k = -4; k <= 4; k++) { const t = a + k * .045; s += Math.max(...list.map(([x, y, r]) => { const b = x * Math.cos(t) + y * Math.sin(t), d = b * b - (x * x + y * y - r * r); return d < 0 ? 0 : b + Math.sqrt(d); })); } return s / 9; };
const petals = (n, base, amp, turn = 0) => (a) => base + amp * Math.cos(n * (a + turn));
/** Kształty liczone tym samym wzorem i z tą samą liczbą punktów, dlatego każdy płynnie przechodzi w każdy. */
export const FORM = {
  star: [(a) => .77 + .2 * Math.cos(5 * (a - UP)) + .02 * Math.cos(10 * (a - UP)), 3], clover: [petals(4, .84, .13, Math.PI / 4)], drop: [(a) => .8 + .24 * near(a, UP, .42), 5],
  cloud: [puffs([[-.42, .12, .5], [.02, -.24, .6], [.46, .1, .48], [0, .24, .52]]), 0], pebble: [(a) => .88 + .07 * Math.cos(2 * a + .7) + .035 * Math.cos(3 * a + 1)],
  bloom: [petals(6, .88, .075, Math.PI / 6)], square: [(a) => oval(a, .86, .86, 4)], pill: [(a) => oval(a, .98, .74, 3.2)], sprout: [(a) => .78 + .24 * near(a, UP - .55, .27) + .24 * near(a, UP + .55, .27), 6],
  round: [() => .9], sun: [petals(12, .9, .045)], hex: [petals(6, .9, .035, 0)], tri: [(a) => .83 + .11 * Math.cos(3 * (a - UP)), 4],
  cog: [petals(8, .89, .075)], bubble: [(a) => .86 + .3 * near(a, 2.3, .2), -2], slump: [(a) => (Math.sin(a) > 0 ? oval(a, .98, .56, 3) : oval(a, .98, .62, 2.1)), 16],
};
export function outline(name) {
  const [f, dy = 0] = FORM[name], n = 80;
  const p = Array.from({ length: n }, (_, i) => { const a = (i / n) * TAU, r = f(a) * 48; return [50 + Math.cos(a) * r, 50 + dy + Math.sin(a) * r]; });
  const mid = (q, w) => `${((q[0] + w[0]) / 2).toFixed(1)} ${((q[1] + w[1]) / 2).toFixed(1)}`;
  return `M${mid(p[n - 1], p[0])}` + p.map((q, i) => `Q${q[0].toFixed(1)} ${q[1].toFixed(1)} ${mid(q, p[(i + 1) % n])}`).join("") + "Z";
}
export const shapes = () => Object.keys(FORM).map((k) => `--p-${k}:path("${outline(k)}");`).join("");

const line = (w, d, c = "currentColor") => `<g style="stroke:var(--mk,${c})" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${d}</g>`;
const ray = (d) => Array.from({ length: 12 }, (_, i) => `<path d="M12 12V${i % 2 ? 4.4 : 2.4}" transform="rotate(${i * 30} 12 12)"/>`).join("");
const MARK = {
  claude: line(2.2, ray(), "#D97757"),
  codex: line(1.55, [0, 60, 120, 180, 240, 300].map((r) => `<rect x="8.600" y="2.600" width="6.800" height="12.400" rx="3.400" transform="rotate(${r} 12 12)"/>`).join("")),
  gemini: '<path style="fill:var(--mk,url(#g-gem))" d="M12 1.500C12.600 7 17 11.400 22.500 12 17 12.600 12.600 17 12 22.500 11.400 17 7 12.600 1.500 12 7 11.400 11.400 7 12 1.500Z"/>',
  antigravity: '<path style="fill:var(--mk,url(#g-agy))" d="M5.500 19.500C8 14.500 10 5 12 5C14 5 16 14.500 18.500 19.500C16.200 16.800 14.200 15.200 12 15.200C9.800 15.200 7.800 16.800 5.500 19.500Z"/>',
  grok: line(2.1, '<path d="M17.500 6.200A8 8 0 1 0 19.600 15"/><path d="M5 19 19.500 4.500"/>'),
  opencode: line(2, '<rect x="4" y="4" width="16" height="16" rx="2.500"/>') + '<rect x="9" y="9" width="6" height="6" rx=".8" style="fill:var(--mk,currentColor)"/>',
  cursor: line(1.7, '<path d="M12 2.500 20.500 7.400v9.200L12 21.500 3.500 16.600V7.400L12 2.500Z"/><path d="M12 12.200v9.300M12 12.200l8.500-4.800M12 12.200 3.500 7.400"/>'),
  mistral: ["M2 3h4v4H2zM18 3h4v4h-4z", "M2 7h8v3.500H2zM14 7h8v3.500h-8z", "M2 10.500h20V14H2z", "M2 14h4v3.500H2zM10 14h4v3.500h-4zM18 14h4v3.500h-4z", "M2 17.500h4V21H2zM18 17.500h4V21h-4z"].map((d, i) => `<path style="fill:var(--mk,${["#FFD800", "#FFAF00", "#FF8205", "#FA500F", "#E10500"][i]})" d="${d}"/>`).join(""),
  shell: line(2.2, '<path d="m5 7 5 5-5 5"/><path d="M13 17h6"/>', "var(--fg-muted)"),
};
export const GRADS = '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="g-gem" x2="1" y2="1"><stop stop-color="#4F8CF7"/><stop offset=".6" stop-color="#9B72F2"/><stop offset="1" stop-color="#D96570"/></linearGradient><linearGradient id="g-agy" x2="1" y2="1"><stop stop-color="#38BDF8"/><stop offset=".55" stop-color="#818CF8"/><stop offset="1" stop-color="#34D399"/></linearGradient></defs></svg>';
export const mark = (id) => `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${MARK[id]}</svg>`;

/** id: [nazwa, kształt, odcień, siła koloru, środek twarzy, dzisiejszy id bota] */
export const WHO = {
  claude: ["Claude", "sun", 42, 1], codex: ["Codex", "bloom", 215, .8], gemini: ["Gemini", "clover", 265, 1], antigravity: ["Antigravity", "tri", 175, .9], grok: ["Grok", "round", 285, .9], opencode: ["OpenCode", "square", 350, .85], cursor: ["Cursor", "hex", 235, .3], mistral: ["Vibe", "square", 55, 1], shell: ["Terminal", "pill", 260, .14],
  ceny: ["Ceny", "star", 80, .85, 50, "bot-blob-yellow"], raporty: ["Raporty", "cloud", 250, .85, 50, "bot-blob-blue"], testy: ["Testy", "sprout", 150, .85, 56, "bot-blob-green"], zwroty: ["Zwroty", "bloom", 5, .9, 49, "bot-blob-pink"], poczta: ["Poczta", "drop", 38, 1, 56, "bot-blob-orange"], grafik: ["Grafik", "pebble", 300, .9, 48, "bot-blob-violet"], dostawy: ["Dostawy", "square", 190, .8, 47, "bot-blob-teal"], kopie: ["Kopie", "pill", 260, .16, 49, "bot-blob-grey"],
};
const sign = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
/** Rysunki dokładane przez inne makiety: id → [za bryłą, na twarzy]. */
export const EXTRA = {};
/** Inna makieta może podstawić własny rysunek firmy (twarze-firm/logos.mjs): draw(id, rozmiar, stan) → html albo nic. */
export const LOOK = { draw: null };
/** `own`: ten awatar ma stały stan i nie słucha przycisków. */
export function face(id, size, s = "rest", own = false) {
  const other = LOOK.draw?.(id, size, s); if (other) return other;
  const [name, shape, h, c, ey = 50] = WHO[id], bot = WHO[id].length > 4;
  const eyes = `<i class="e"></i><i class="e"></i><svg class="joy" viewBox="0 0 40 16" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" aria-hidden="true"><path d="M3 12Q8 1 13 12M27 12Q32 1 37 12"/></svg>`;
  return `<span class="a" data-id="${id}" data-kind="${bot ? "bot" : "agent"}" data-z="${size <= 28 ? "s" : size <= 64 ? "m" : "l"}" data-s="${s}"${own ? " data-own" : ""} style="--av:${size}px;--n:${size / 100};--h:${h};--c:${c};${h > 20 && h < 110 ? "--w2:-44;--w3:-22" : "--w2:62;--w3:-48"};--own:var(--p-${shape});--ofy:${ey}px" role="img" aria-label="${name}"><i class="fall"></i><i class="ring"><i></i></i><span class="w0"><span class="nod">${EXTRA[id]?.[0] ?? ""}<span class="sp"><i class="rim"></i><span class="in"><i class="b b1"></i><i class="b b2"></i><i class="b b3"></i><i class="gr0"></i></span></span><i class="gl"></i><span class="fc">${EXTRA[id]?.[1] ?? ""}${bot ? eyes : mark(id)}</span></span></span><i class="bdg">${sign('<path class="q" d="M12 5v8M12 19v.01"/><path class="k" d="m5 12.500 4.500 4.500L19 7.500"/><path class="x" d="M7 7l10 10M17 7 7 17"/><path class="d" d="M5 12v.01M12 12v.01M19 12v.01"/><path class="m" d="M8 7h8l-8 10h8"/>')}</i></span>`;
}
