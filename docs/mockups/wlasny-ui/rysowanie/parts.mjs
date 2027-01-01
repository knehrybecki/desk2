// Desk rysuje myszą w cudzym programie i płynnie przewija: te same funkcje rysują stronę przy budowaniu i w przeglądarce.
export const W = 1160, H = 600;
export const COLORS = { black: "#22262b", red: "#c8402f", green: "#3f8a4a", brown: "#80553a", yellow: "#e0a21b" };
const s = (color, d, width = 5) => ({ color, d, width });
/** Jedno pociągnięcie = przycisk wciśnięty raz. Kolejność jak u człowieka, kolorami. */
export const STROKES = [
  s("green", "M60 296C210 284 430 304 900 290", 6),
  s("black", "M300 292L300 172L470 170L470 294"),
  s("black", "M366 290L366 228L406 228L406 291"),
  s("black", "M320 194L350 193L351 222L321 223Z", 4),
  s("black", "M422 194L452 193L452 222L422 222Z", 4),
  s("red", "M278 174L385 94L494 173Z", 6),
  s("red", "M432 126L432 94L454 93L454 142"),
  s("black", "M443 82C430 68 458 60 446 46C438 34 456 28 462 16", 3),
  s("brown", "M640 290C645 256 639 234 642 212"),
  s("brown", "M666 291C661 256 667 234 663 212"),
  s("green", "M600 208C556 198 562 150 602 148C604 100 692 98 700 146C746 148 746 202 706 210C678 226 628 224 600 208Z", 6),
  s("yellow", "M834 82C834 102 818 116 800 116C781 116 766 101 766 82C766 63 781 48 800 48C819 48 834 63 834 82Z", 6),
  s("yellow", "M748 82L726 82"), s("yellow", "M764 118L748 134"), s("yellow", "M800 134L800 156"),
];
export const ALL = STROKES.length;
const words = (n) => `${n} ${n === 1 ? "kreska" : n % 10 > 1 && n % 10 < 5 && (n < 12 || n > 14) ? "kreski" : "kresek"}`;
const COUNT = new Set(STROKES.map((p) => p.color)).size;
export const WHAT = `Domek z drzewem i słońcem\n${words(ALL)}, ${COUNT} kolorów, tylko na płótnie`;
const CANVAS = { w: 960, h: 328 };

const svg = (path, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICON = {
  pen: '<path d="M4 20l1-4.500L16.500 4a2 2 0 0 1 3 3L8 18.500z"/><path d="m14.500 6 3 3"/>',
  done: '<path d="m4.500 12.800 4.700 4.700L19.500 7"/>',
  pause: '<path d="M9 6v12M15 6v12"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  lost: '<path d="M12 8v5M12 16.500v.1"/><circle cx="12" cy="12" r="9"/>',
};
const kbd = (text) => `<kbd>${text}</kbd>`;

/** Co mówi pasek. `k`: ile pociągnięć już jest. */
export function saying(st, k) {
  return {
    ask: { tone: "ask", who: "Claude", say: `Narysować w Paincie? ${words(ALL)}`, acts: [["yes", "Zezwól", "main"], ["no", "Odrzuć"]] },
    draw: { who: "Rysuję", at: `${Math.min(k + 1, ALL)} z ${ALL}`, say: "Domek z drzewem i słońcem", part: k / ALL, acts: [["hold", "Pauza"], ["stop", `Zatrzymaj ${kbd("Esc")} ${kbd("Esc")}`]] },
    hold: { icon: "pause", say: "Pauza, mysz jest Twoja", line: `Narysowane ${k} z ${ALL}. Resztę dokończę, gdy pozwolisz.`, acts: [["go", "Dokończ", "main"], ["stop", "Zakończ"]] },
    done: { icon: "done", tone: "done", say: "Gotowe", line: `${words(ALL)} w aplikacji Paint`, acts: [["undo", "Cofnij rysunek"]] },
    stop: { icon: "stop", say: "Zatrzymane", line: k ? `Zostało to, co już jest: ${k} z ${ALL}.` : "Nic nie narysowano.", acts: k ? [["undo", "Cofnij rysunek"]] : [] },
    lost: { icon: "lost", tone: "bad", say: "Okno Paint się przesunęło", line: "Przycisk myszy puszczony. Nie rysuję poza płótnem.", acts: [["go", "Rysuj dalej", "main"], ["stop", "Zakończ"]] },
  }[st];
}
export function control(v) {
  if (!v) return "";
  const light = '<span class="ds-light" aria-hidden="true"><i></i><i></i><i></i></span>';
  const acts = v.acts?.length ? `<div class="ds-acts">${v.acts.map(([id, text, main]) => `<button type="button" class="ds-b${main ? " is-main" : ""}" data-act="${id}">${text}</button>`).join("")}</div>` : "";
  const open = `<div class="ds" data-theme="obsidian" data-tone="${v.tone ?? "show"}" role="status"`;
  if (v.icon) return `${open} data-msg>${light}<div class="ds-msg"><span class="ds-ico">${svg(ICON[v.icon])}</span><div><b>${v.say}</b><p>${v.line}</p></div></div>${acts}</div>`;
  return `${open}>${light}<div class="ds-top"><span class="ds-who"><span class="ds-sign"></span>${v.who}</span><span class="ds-at">${v.at ?? ""}</span></div><div class="ds-row"><b>${v.say}</b>${acts}</div>${v.part === undefined ? "" : `<span class="ds-bar"><i style="transform:scaleX(${v.part})"></i></span>`}</div>`;
}

const startOf = (k) => STROKES[Math.min(k, ALL - 1)].d.match(/M([\d.]+) ([\d.]+)/).slice(1).map(Number);
const POINTER = '<svg width="24" height="24" viewBox="0 0 30 30" aria-hidden="true"><path d="M6.2 4.4 24.6 12.700c1 .5.9 1.900-.1 2.200l-7.300 2.200-3.400 7c-.5 1-1.900.9-2.200-.2L4.400 6c-.3-1.100.8-2.100 1.800-1.600z" fill="#fff" stroke="#0A0A0B" stroke-width="1.7" stroke-linejoin="round"/></svg>';

/** Cudzy program do rysowania: celowo inny niż Desk. `part`: ile bieżącego pociągnięcia już jest, `at`: gdzie stoi mysz. */
export function paint({ st, k, part = 0, at }) {
  const color = STROKES[Math.min(k, ALL - 1)].color, [x, y] = at ?? startOf(k);
  const tools = ["Ołówek", "Pędzel", "Gumka", "Tekst"].map((n, i) => `<span class="pt-tool"${i === 1 ? " data-on" : ""}>${n}</span>`).join("");
  const ink = (i) => (i < k ? 1 : i === k ? part : 0);
  return `<div class="pt" data-st="${st}"><div class="pt-title"><i></i><i></i><i></i><b>Bez nazwy, Paint</b></div><div class="pt-tools">${tools}<span class="pt-gap"></span>${Object.entries(COLORS).map(([id, c]) => `<span class="pt-color" data-c="${id}"${id === color ? " data-on" : ""} style="background:${c}"></span>`).join("")}</div>
<svg class="pt-canvas" width="${CANVAS.w}" height="${CANVAS.h}" viewBox="0 0 ${CANVAS.w} ${CANVAS.h}" aria-label="Płótno">${STROKES.map((p, i) => `<path d="${p.d}" pathLength="1" stroke="${COLORS[p.color]}" stroke-width="${p.width}" data-i="${i}" style="stroke-dashoffset:${1 - ink(i)};visibility:${ink(i) ? "visible" : "hidden"}"/>`).join("")}</svg>
${st === "ask" ? '<span class="pt-ring"></span>' : ""}<span class="pt-pointer" style="transform:translate(${x}px,${y}px)">${POINTER}</span></div>`;
}
export const desktop = (o) => `<div class="pc-paper"></div><div class="pc-sys"><span>Paint</span><span>pt. 1 sty 17:40</span></div><div class="pc-notch"></div>${paint(o)}<div class="host">${control(saying(o.st, o.k))}</div>`;

/** Długa strona do przewijania. */
const MONTHS = ["Styczeń", "Luty", "Marzec", "Kwiecień", "Maj", "Czerwiec"], THINGS = ["Szafa przesuwna, dąb", "Stół rozkładany", "Komoda, 4 szuflady", "Łóżko 160, szare", "Regał wiszący", "Biurko narożne", "Witryna, orzech"];
export const page = (id) => `<div class="sc" data-pane="${id}" tabindex="0" role="region" aria-label="Lista zamówień"><div class="sc-in">${MONTHS.map((m, i) => `<h4 data-month="${m}">${m}</h4>${THINGS.map((t, j) => `<p><span>ZS-${1040 + i * 10 + j}</span><span>${t}</span></p>`).join("")}`).join("")}</div></div>`;

/** Karta w czacie: jedna zgoda na cały rysunek, potem jedna linia. */
export function chat(st) {
  if (st === "ask") return `<section class="kw-card kw-consent" aria-label="Narysować w aplikacji Paint?"><div class="kw-lamp" aria-hidden="true"><i></i><i></i><i></i></div><header class="kw-ask"><span class="kw-medal" aria-hidden="true">${svg(ICON.pen, 20)}</span><div class="kw-two"><b>Narysować w aplikacji Paint?</b><span class="kw-soft kw-where">Claude · Bez nazwy</span></div></header><div class="kw-what"><pre tabindex="0" aria-label="Czego dotyczy prośba">${WHAT}</pre></div><footer class="kw-answers"><button type="button" class="btn-primary" data-act="yes">Zezwól</button><button type="button" class="btn-ghost" data-act="no">Odrzuć</button></footer></section>`;
  const ok = st !== "no";
  return `<p class="kw-answered" role="status" data-allowed="${ok}"><span class="kw-knot" aria-hidden="true">${svg(ok ? '<path d="m5 12.500 4.500 4.500L19 7.500"/>' : '<path d="M6 6l12 12M18 6 6 18"/>', 14)}</span><span>${ok ? "Zezwolono" : "Odrzucono"}: rysunek w aplikacji Paint, ${words(ALL)}</span></p>`;
}
