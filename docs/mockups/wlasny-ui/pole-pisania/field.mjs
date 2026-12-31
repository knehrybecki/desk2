// Znaczniki pola pisania z makiety 1; używają ich też następne makiety.
export const svg = (d, s = 18, w = 1.75) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const I = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  clip: '<path d="m20 11-9.2 9.2a5.66 5.66 0 0 1-8-8l9.1-9.1a4 4 0 1 1 5.7 5.7l-9.1 9.1a2 2 0 0 1-2.8-2.8l8.4-8.4"/>',
  perm: '<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z"/>',
  loop: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  swarm: '<circle cx="12" cy="12" r="3"/><circle cx="4.5" cy="5" r="2"/><circle cx="19.5" cy="5" r="2"/><circle cx="4.5" cy="19" r="2"/><circle cx="19.5" cy="19" r="2"/><path d="m6 6.4 3.8 3.5M18 6.4l-3.8 3.5M6 17.6l3.8-3.5M18 17.6l-3.8-3.5"/>',
  chev: '<path d="m6 9 6 6 6-6"/>', mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3"/>',
  up: '<path d="M12 20V4m-7 7 7-7 7 7"/>', host: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  dir: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', branch: '<path d="M6 3v12M18 9a9 9 0 0 1-9 9"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/>',
  doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/>', full: '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>', x: '<path d="m6 6 12 12M6 18 18 6"/>',
  mark: '<path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4"/>',
};
const stopIcon = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor"/></svg>';
const bars = '<span class="bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
const status = (cls) => `<div class="state st ${cls}"><div><div class="row" role="status"><span class="sign" aria-hidden="true"></span><b></b><span class="sub"></span><span class="grow"></span><span class="clock workonly">0:00</span><button type="button" class="sb callonly mutebtn">Wycisz</button><button type="button" class="sb callonly" aria-label="Pełny ekran" title="Pełny ekran">${svg(I.full, 14)}</button><button type="button" class="sb callonly endbtn" aria-label="Zakończ rozmowę" title="Zakończ rozmowę">${svg(I.x, 14)}</button></div></div></div>`;
const opt = (n, note, on) => `<button type="button" role="menuitemradio" data-name="${n}" aria-checked="${!!on}">${n}<small>${note}</small></button>`;
// Kształt startowy, żeby stworek był widoczny także bez skryptów.
const pebble = "M42 0C42 24 24 42 0 42S-42 24 -42 0S-24 -42 0 -42S42 -24 42 0Z";
const pet = (id) => `<div class="pet" aria-hidden="true"><svg viewBox="-54 -54 108 108"><defs><clipPath id="${id}k"><path class="shape" d="${pebble}"/></clipPath>
<radialGradient id="${id}1"><stop offset="0" style="stop-color:var(--c2)"/><stop offset="1" style="stop-color:var(--c2);stop-opacity:0"/></radialGradient>
<radialGradient id="${id}2"><stop offset="0" style="stop-color:var(--c3)"/><stop offset="1" style="stop-color:var(--c3);stop-opacity:0"/></radialGradient>
<radialGradient id="${id}3"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<radialGradient id="${id}4" cx=".38" cy=".3" r=".78"><stop offset=".45" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".42"/></radialGradient>
<filter id="${id}n" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1.6 -.72"/></filter></defs>
<g clip-path="url(#${id}k)"><rect x="-56" y="-56" width="112" height="112" style="fill:var(--c1)"/><circle class="sh" cx="14" cy="14" r="46" fill="url(#${id}1)"/><circle class="sh" cx="-20" cy="10" r="44" fill="url(#${id}2)"/><circle class="sh" cx="-10" cy="-20" r="30" fill="url(#${id}3)"/><rect x="-56" y="-56" width="112" height="112" fill="url(#${id}4)"/><rect x="-56" y="-56" width="112" height="112" filter="url(#${id}n)" opacity=".28"/></g>
<g class="eyes"><g transform="translate(-11 -3)"><rect class="eye" x="-4" y="-10" width="8" height="20" rx="4" fill="#fff"/></g><g transform="translate(11 -3)"><rect class="eye" x="-4" y="-10" width="8" height="20" rx="4" fill="#fff"/></g></g></svg></div>`;

export const field = (id, v, fixed) => `<div class="f" data-v="${v}" data-s="type" data-has="1"${fixed ? " data-fixed" : ""}>
<div class="halo" aria-hidden="true"><i></i><i></i><i></i></div>
<div class="tray">${status("st-out")}
<div class="card"><div class="aura" aria-hidden="true"><div class="lv"><i></i><i></i><i></i></div></div><div class="ring" aria-hidden="true"><i></i></div><div class="drop">Upuść, aby dołączyć</div>
<div class="in"><div class="files"><span class="file"><span class="thumb img"></span><span>zrzut.png<small>obrazek</small></span></span><span class="file"><span class="thumb">${svg(I.doc, 16)}</span><span>zamowienia.csv<small>18 KB</small></span></span></div>
<div class="top">${pet(id)}<div class="txt">${status("st-in")}<div class="cap" aria-live="polite"><p></p></div><textarea rows="2" aria-label="Treść wiadomości" placeholder="Zapytaj o cokolwiek, @ plik albo / polecenie">Sprawdź, czemu lista zamówień wczytuje się 4 sekundy, i popraw to.</textarea></div></div>
<div class="tools">
<span class="pp"><button type="button" class="t ic" aria-expanded="false" aria-label="Dodaj plik, skill albo narzędzie" title="Dodaj plik, skill albo narzędzie">${svg(I.plus, 19)}</button><div class="menu" role="menu"><button type="button">Załącznik<small>Plik albo obrazek</small></button><button type="button">Skill<small>Gotowa instrukcja dla agenta</small></button><button type="button">Popraw polecenie<small>Desk napisze je dokładniej</small></button></div></span>
<div class="wave" aria-hidden="true">${"<i></i>".repeat(90)}</div><button type="button" class="dstop" aria-label="Zatrzymaj dyktowanie" title="Zatrzymaj dyktowanie">${stopIcon}</button>
<button type="button" class="t ic clip hide-d" aria-label="Załącz plik albo obrazek" title="Załącz plik albo obrazek">${svg(I.clip, 17)}</button>
<span class="pp hide-d"><button type="button" class="t" aria-expanded="false" aria-label="Uprawnienia" title="Uprawnienia">${svg(I.perm)}<span class="w-perm" data-pick>Pytaj o zgodę</span></button><div class="menu" role="menu">${opt("Pytaj o zgodę", "Pyta przed każdą zmianą pliku i poleceniem", true)}${opt("Tylko odczyt", "Czyta i planuje, niczego nie zmienia")}${opt("YOLO", "Pracuje bez pytania")}</div></span>
<button type="button" class="t pm hide-d" aria-pressed="false" aria-label="Tryb wytrwały" title="Tryb wytrwały">${svg(I.loop, 17)}<span class="w-pm">Wytrwały</span></button>
<button type="button" class="t pm hide-d" aria-pressed="false" aria-label="Rój" title="Rój">${svg(I.swarm, 17)}<span class="w-pm">Rój</span></button>
<span class="imp">Poprawiam prompt…</span><span class="grow hide-d"></span>
<span class="pp hide-d"><button type="button" class="t model" aria-expanded="false" aria-label="Model" title="Model"><span class="mk">${svg(I.mark, 16, 2.4)}</span><b data-pick>Opus 5.6</b><span class="eff">Wysoki</span>${svg(I.chev, 14)}</button><div class="menu r" role="menu">${opt("Opus 5.6", "Najdokładniejszy", true)}${opt("Sonnet 5.6", "Szybszy, do zwykłych zadań")}${opt("Haiku 5.5", "Najszybszy")}</div></span>
<button type="button" class="t hide-d" aria-label="Kontekst: 34%" title="Kontekst: 34%"><svg width="18" height="18" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="8" fill="none" style="stroke:var(--hairline-strong)" stroke-width="2.5"/><circle cx="11" cy="11" r="8" fill="none" style="stroke:var(--fg-muted)" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="17 51" transform="rotate(-90 11 11)"/></svg><span class="w-ctx">34%</span></button>
<button type="button" class="t ic mic hide-d" aria-label="Dyktuj" title="Dyktuj">${svg(I.mic)}</button>
<button type="button" class="t ic livebtn hide-d" aria-pressed="false" aria-label="Rozmowa na żywo" title="Rozmowa na żywo">${bars}</button>
<button type="button" class="stop" aria-label="Zatrzymaj" title="Zatrzymaj">${stopIcon}</button><button type="button" class="send hide-d" aria-label="Wyślij" title="Wyślij">${svg(I.up, 18, 2)}</button>
</div></div></div>
<div class="meta"><button type="button">${svg(I.host, 14)}Ten Mac</button><button type="button">${svg(I.dir, 14)}sklep-demo</button><button type="button" class="m-branch">${svg(I.branch, 14)}main${svg(I.chev, 12)}</button><span class="grow"></span><button type="button" class="m-view">Zwykły${svg(I.chev, 12)}</button></div>
</div></div>`;

