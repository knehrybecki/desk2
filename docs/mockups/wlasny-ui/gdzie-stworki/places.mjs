// 12 miejsc w Desku: prawdziwy wycinek „dziś” i „ze Stworkiem” z jednego źródła Stworków (../awatary/avatars.mjs).
import { AVATAR_PATHS, resolveAvatarSpec } from "../../../../packages/protocol/src/avatar.ts";
import { face, mark, WHO } from "../awatary/avatars.mjs";

const ic = (d, s = 16, w = 1.8) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2m-7.07-2.93 1.41-1.41M17.66 6.34l1.41-1.41M2 12h2M20 12h2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3"/>',
  merge: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/>',
  spark: '<path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/>',
  down: '<path d="M12 4v12m-5-5 5 5 5-5M5 20h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  play: '<path d="m6 4 14 8-14 8z"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  bot: '<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
};

let uid = 0;
/** Dzisiejszy awatar z aplikacji (dokładnie te same ścieżki i klasy co w apps/desktop/src/styles/avatars.css). */
export function oldAv(id, size = 28, state = "idle") {
  const [, , , , , bot] = WHO[id];
  if (!bot) {
    return `<span class="av desk-av desk-av--brand" data-state="${state}" data-av-brand="${id}" style="--av:${size}px" aria-hidden="true">${mark(id).replace("<svg", '<svg class="desk-av__brand"')}</span>`;
  }
  const s = resolveAvatarSpec(bot), { e1x, e2x, ey, ew, eh } = s.eyeLayout;
  const g = `og-${++uid}`;
  const eye = (x) => `<span class="desk-av__eye" style="left:${x}%;top:${ey}%;width:${ew}%;height:${eh}%"></span>`;
  return `<span class="av desk-av desk-av--bot" data-state="${state}" style="--av:${size}px;--av-base:${s.baseColor};--av-hi:${s.highlightColor};--av-lo:${s.shadowColor};--av-eye:${s.eyeColor}" aria-hidden="true"><span class="desk-av__stage"><span class="desk-av__body"><svg class="desk-av__svg" viewBox="0 0 100 100"><defs><linearGradient id="${g}" x1=".18" y1=".12" x2=".82" y2=".88"><stop stop-color="${s.highlightColor}" stop-opacity=".92"/><stop offset=".46" stop-color="${s.baseColor}"/><stop offset="1" stop-color="${s.shadowColor}"/></linearGradient></defs><path d="${AVATAR_PATHS[s.shape]}" fill="url(#${g})"/></svg><span class="desk-av__eyes" style="transform-origin:50% ${ey}%">${eye(e1x)}${eye(e2x)}</span></span></span></span>`;
}

/** Krótkie etykiety pod-zakładek trzymamy na definicji miejsca, żeby wyświetlały się raz nad porównaniem. */

// 1. Start: pracujący agenci
function placeStart(withStworek) {
  const rows = [
    ["claude", "Wolna lista zamówień", "sklep-demo · pisze kod", "work", "thinking", 58, "14 min"],
    ["antigravity", "Układ karty produktu", "sklep-demo · analizuje", "think", "thinking", 22, "4 min"],
    ["codex", "Testy płatności i koszyka", "sklep-demo · w tle", "bg", "thinking", 82, "31 min"],
    ["ceny", "Sprawdzenie cen u dostawcy", "bot · czeka na zgodę", "wait", "waiting-for-approval", 34, "6 min"],
  ];
  return `<div class="cut cut-start">
    <div class="d-hd"><span class="d-dot is-work" aria-hidden="true"></span><b>Pracuje: 4</b><span class="d-link">Wszystkie sesje</span></div>
    <div class="st-scale"><span>godzinę temu</span><span>teraz</span></div>
    <div class="st-rows">
      ${rows.map(([id, title, sub, s, os, pct, time]) => `<div class="st-r">
        ${withStworek ? face(id, 28, s, true) : oldAv(id, 28, os)}
        <div class="st-info"><b>${title}</b><span class="muted">${sub}</span></div>
        <span class="st-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
        <span class="st-t">${time}</span>
      </div>`).join("")}
    </div>
  </div>`;
}

// 2. Puste ekrany i pierwsze kroki
function placeEmpty(withStworek) {
  const pane = (key, hidden, icon, stw, title, sub, btns) => `<div class="empty-box" data-pane="${key}"${hidden ? " hidden" : ""}>
    <div class="empty-visual">${withStworek ? stw : icon}</div>
    <div class="empty-copy">
      <b>${title}</b>
      <p class="muted">${sub}</p>
      ${btns ? `<div class="d-acts">${btns}</div>` : ""}
    </div>
  </div>`;
  return `<div class="cut cut-empty" data-subroot="empty">
    ${pane("first", false, `<span class="old-ic lg">${ic(I.folder, 22)}</span>`, face("antigravity", 88, "rest", true), "Zacznij od pierwszego projektu", "Wskaż folder, w którym agent ma pracować. Nic jeszcze nie działa w tle.", `<span class="d-btn pri">Dodaj projekt</span><span class="d-btn">Rozmowa bez projektu</span>`)}
    ${pane("quiet", true, `<span class="old-ic lg">${ic(I.bell, 22)}</span>`, face("raporty", 80, "sleep", true), "Nic na Ciebie nie czeka", "Wszystkie prośby załatwione. Gdy agent zapyta albo skończy, pojawi się tutaj.", "")}
    ${pane("bots", true, `<span class="old-ic lg">${ic(I.bot, 22)}</span>`, face("ceny", 80, "rest", true), "Nie masz jeszcze żadnego bota", "Bot może pilnować cen, poczty albo raportów w tle i budzić się tylko, gdy trzeba.", `<span class="d-btn pri">Nowy bot</span>`)}
  </div>`;
}

// 3. Rój: kto pracuje i komu oddaje pracę
function placeSwarm(withStworek) {
  const node = (id, role, status, s, os, tone, pct, badge) => `<div class="sw-card" data-tone="${tone}">
    <div class="sw-top">
      ${withStworek ? face(id, 28, s, true) : oldAv(id, 28, os)}
      <b>${role}</b>
      ${badge ? `<span class="sw-ok" aria-hidden="true">${ic(I.check, 13, 2.5)}</span>` : ""}
    </div>
    <div class="sw-st"><span class="d-dot is-${tone}" aria-hidden="true"></span><span>${status}</span></div>
    <div class="sw-lim"><i class="sw-track"><i style="width:${pct}%"></i></i><span>${pct}% limitu</span></div>
  </div>`;
  return `<div class="cut cut-swarm">
    <div class="d-hd"><b>Zwroty biletów</b><span class="muted">4 agenci · 2 z 4 części</span><span class="sw-dashes" aria-hidden="true"><i data-tone="done"></i><i data-tone="work"></i><i data-tone="work"></i><i data-tone="wait"></i></span></div>
    <div class="sw-grid">
      <div class="sw-col">
        ${node("claude", "Kierownik", "Podzielił zadania", "done", "idle", "done", 14, true)}
      </div>
      <div class="sw-links" aria-hidden="true">
        <svg viewBox="0 0 48 164" fill="none">
          <path class="sw-wire" d="M0 82 C20 82, 24 28, 48 28"/>
          <path class="sw-wire is-live" d="M0 82 C22 82, 22 82, 48 82"/>
          <path class="sw-wire is-wait" d="M0 82 C20 82, 24 136, 48 136"/>
        </svg>
        ${withStworek ? `<span class="sw-pass p1" style="--pcol:var(--agent-claude)"></span><span class="sw-pass p2" style="--pcol:var(--emerald)"></span>` : ""}
      </div>
      <div class="sw-col">
        ${node("codex", "Baza i API", "Zmienia query.ts", "work", "thinking", "work", 28, false)}
        ${node("gemini", "Ekran zwrotu", "Czeka na zgodę", "wait", "waiting-for-approval", "wait", 18, false)}
        ${node("grok", "Testy E2E", "Sprawdza w tle", "bg", "thinking", "work", 9, false)}
      </div>
    </div>
  </div>`;
}

// 4. Rozmowa na żywo i dzwoniący bot
function placeVoice(withStworek) {
  const modes = [
    ["listen", "Słucha", "antigravity", "listen", "thinking", "„Sprawdź, czy testy w sklepie już przeszły i co blokuje wydanie.”", "Słucham… · 0:24", false],
    ["think", "Myśli", "antigravity", "think", "thinking", "Sprawdzam status sesji i wynik ostatnich testów…", "Myślę… · 0:26", false],
    ["speak", "Mówi", "antigravity", "speak", "speaking", "„Trzy z czterech zadań gotowe. Została jedna prośba o zgodę w koszyku.”", "Antigravity mówi · 0:29", false],
    ["ring", "Dzwoni bot", "raporty", "wait", "waiting-for-approval", "„Poranny raport gotowy — dwie dostawy mają opóźnienie o 3 dni.”", "Raporty dzwoni · pilne", true],
  ];
  return `<div class="cut cut-voice" data-subroot="voice">
    ${modes.map(([k, , id, s, os, quote, st, isCall], i) => `<div class="vc-stage" data-pane="${k}" data-mode="${k}"${i ? " hidden" : ""}>
      <div class="vc-aura" aria-hidden="true"></div>
      <div class="vc-hero">
        ${withStworek
          ? face(id, 96, s, true)
          : (isCall
            ? `<div class="vc-old-ring">${oldAv(id, 64, os)}</div>`
            : `<div class="vc-orb" data-mode="${k}" aria-hidden="true"><i></i><i></i></div>`)}
      </div>
      <span class="vc-status">${st}</span>
      <p class="vc-cap">${quote}</p>
      <div class="vc-bar">
        ${isCall
          ? `<span class="d-btn pri">${ic(I.phone, 14)}Odbierz</span><span class="d-btn">Napisz</span><span class="d-btn danger">Odrzuć</span>`
          : `<span class="d-btn">${ic(I.mic, 14)}Wycisz</span><span class="d-btn">Napisz</span><span class="d-btn danger">Zakończ</span>`}
      </div>
    </div>`).join("")}
  </div>`;
}

// 5. Powiadomienia w rogu (z Latarnią)
function placeNotices(withStworek) {
  return `<div class="cut cut-notices">
    <div class="nz-card is-lit">
      <div class="nz-lamp" aria-hidden="true"><i></i><i></i></div>
      <div class="nz-top">
        ${withStworek ? face("claude", 28, "wait", true) : oldAv("claude", 28, "waiting-for-approval")}
        <div class="nz-who"><b>Lista zamówień</b><span class="muted">sklep-demo</span></div>
        <span class="nz-age muted">2 min</span>
      </div>
      <p class="nz-msg">Uruchomić <code>pnpm test orders</code> przed scaleniem?</p>
      <div class="d-acts"><span class="d-btn pri sm">Zezwól</span><span class="d-btn sm">Zawsze</span><span class="d-btn sm">Odrzuć</span></div>
    </div>
    <div class="nz-card">
      <div class="nz-top">
        ${withStworek ? face("raporty", 28, "done", true) : `<span class="old-ic ok">${ic(I.check, 15, 2.4)}</span>`}
        <div class="nz-who"><b>Raporty</b><span class="muted">bot</span></div>
        <span class="nz-age muted">przed chwilą</span>
      </div>
      <p class="nz-msg">Podsumowanie tygodnia zapisane. Bez błędów.</p>
    </div>
  </div>`;
}

// 6. „Kończę na dziś” i strona rano
function placeEveningMorning(withStworek) {
  return `<div class="cut cut-day" data-subroot="day">
    <div class="day-pane" data-pane="evening">
      <div class="day-hd">
        ${withStworek ? face("raporty", 52, "sleep", true) : `<span class="kd-moon">${ic(I.moon, 18)}</span>`}
        <div><b>Kończę na dziś</b><span class="muted">Cisza do 7:00 · komputer nie uśnie, dopóki praca trwa</span></div>
      </div>
      <div class="day-rows">
        <div class="day-r">${withStworek ? face("codex", 22, "bg", true) : oldAv("codex", 22, "thinking")}<span>Testy koszyka i płatności</span><span class="muted">pracuje w nocy</span></div>
        <div class="day-r">${withStworek ? face("ceny", 22, "sleep", true) : oldAv("ceny", 22, "idle")}<span>Ceny u dostawców</span><span class="muted">czeka do rana</span></div>
      </div>
      <div class="d-acts"><span class="d-btn pri">Włącz ciszę do 7:00</span><span class="d-btn">Anuluj</span></div>
    </div>
    <div class="day-pane" data-pane="morning" hidden>
      <div class="day-hd">
        ${withStworek ? face("raporty", 52, "done", true) : `<span class="kd-moon">${ic(I.sun, 18)}</span>`}
        <div><b>Dzień dobry — 2 sprawy do decyzji</b><span class="muted">Zajmie około 2 minut · przez noc nic nie stanęło</span></div>
      </div>
      <div class="day-counts"><span>Gotowe: <b>4</b></span><span>Do decyzji: <b>2</b></span><span>Pracuje dalej: <b>1</b></span></div>
      <div class="day-rows">
        <div class="day-r">${withStworek ? face("codex", 22, "done", true) : `<span class="d-dot is-done"></span>`}<span>Testy koszyka przeszły (42/42)</span><span class="muted">02:18</span></div>
        <div class="day-r">${withStworek ? face("ceny", 22, "wait", true) : `<span class="d-dot is-wait"></span>`}<span>3 ceny różnią się o ponad 12%</span><span class="muted">czeka</span></div>
      </div>
    </div>
  </div>`;
}

// 7. Wczytywanie i dłuższe czekanie
function placeLoading(withStworek) {
  const states = [
    ["dl", "Pobieranie", "bg", "Pobieranie głosu ZONOS3-Mini…", "712 MB z 1,1 GB · około 2 min", 64, "Wstrzymaj"],
    ["pause", "Wstrzymane", "sleep", "Pobieranie wstrzymane", "Zapisano 712 MB · wznowi się od tego miejsca", 64, "Wznów"],
    ["ready", "Gotowe", "done", "Głos ZONOS3-Mini gotowy", "Suma SHA-256 sprawdzona · działa lokalnie", 100, "Przetestuj głos"],
  ];
  return `<div class="cut cut-load" data-subroot="load">
    ${states.map(([k, , s, title, sub, pct, btn], i) => `<div class="ld-box" data-pane="${k}"${i ? " hidden" : ""}>
      <div class="ld-top">
        ${withStworek ? face("dostawy", 44, s, true) : `<span class="old-ic ${k === "ready" ? "ok" : ""}">${ic(k === "ready" ? I.check : k === "pause" ? I.pause : I.down, 18)}</span>`}
        <div class="ld-copy"><b>${title}</b><span class="muted">${sub}</span></div>
        <span class="ld-pct">${pct}%</span>
      </div>
      <div class="ld-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
      <div class="d-acts"><span class="d-btn ${k === "ready" ? "pri" : ""} sm">${btn}</span><span class="muted ld-note">Aktualizacja Deska 2.5 używa tego samego paska</span></div>
    </div>`).join("")}
  </div>`;
}

// 8. Gdy coś padło
function placeError(withStworek) {
  return `<div class="cut cut-err">
    <div class="err-box">
      <div class="err-head">
        ${withStworek ? face("zwroty", 52, "err", true) : `<span class="old-ic bad">${ic(I.alert, 20)}</span>`}
        <div class="err-copy">
          <b>Bot „Zwroty” nie połączył się z pocztą</b>
          <p class="muted">Serwer IMAP odrzucił hasło (kod 535). Żadna wiadomość nie została wysłana ani usunięta.</p>
        </div>
      </div>
      <div class="d-acts"><span class="d-btn pri sm">Popraw hasło</span><span class="d-btn sm">Ponów</span><span class="d-btn ghost sm">Dziennik</span></div>
    </div>
    <div class="err-mini">
      ${withStworek ? face("claude", 28, "err", true) : `<span class="d-dot is-bad" aria-hidden="true"></span>`}
      <span><b>Konto Claude (praca)</b> · limit pusty, odnowi się o 23:00</span>
      <span class="d-btn sm">Zmień konto</span>
    </div>
  </div>`;
}

// 9. Skończona duża praca: krótka radość, raz
function placeDone(withStworek) {
  return `<div class="cut cut-done">
    <div class="dn-box">
      <div class="dn-top">
        ${withStworek ? `<span class="dn-av" data-joy-target>${face("claude", 56, "done", true)}</span>` : `<span class="old-ic ok lg">${ic(I.check, 22, 2.5)}</span>`}
        <div class="dn-copy">
          <b>Szybka lista zamówień gotowa</b>
          <p class="muted">3 agenci, 4 części, jedna zmiana · czas ładowania spadł z 4,1 s do 0,3 s (razem 18 min).</p>
        </div>
      </div>
      <div class="dn-files">
        <span><code>orders/query.ts</code> <em class="pl">+12</em> <em class="mi">−31</em></span>
        <span><code>orders/list.ts</code> <em class="pl">+4</em> <em class="mi">−9</em></span>
      </div>
      <div class="d-acts">
        <span class="d-btn pri">${ic(I.merge, 14)}Scal do main</span>
        <span class="d-btn">${ic(I.file, 14)}Zobacz pliki</span>
        ${withStworek ? `<button type="button" class="d-btn ghost joy-btn">${ic(I.refresh, 13)}Powtórz radość (raz)</button>` : ""}
      </div>
    </div>
  </div>`;
}

// 10. Telefon
function placePhone(withStworek) {
  return `<div class="cut cut-phone" data-subroot="phone">
    <div class="ph-shell" data-pane="start">
      <div class="ph-bar"><span>9:41</span><span class="ph-pill"></span><span>5G</span></div>
      <div class="ph-title"><b>Desk</b><span class="muted">2 pracują · 1 czeka</span></div>
      <div class="ph-card is-wait">
        <div class="ph-row">
          ${withStworek ? face("claude", 32, "wait", true) : oldAv("claude", 32, "waiting-for-approval")}
          <div><b>Koszyk na telefonie</b><span class="muted">Uruchomić testy?</span></div>
        </div>
        <div class="ph-btns"><span class="d-btn pri sm">Zezwól</span><span class="d-btn sm">Odrzuć</span></div>
      </div>
      <div class="ph-card">
        <div class="ph-row">
          ${withStworek ? face("codex", 32, "work", true) : oldAv("codex", 32, "thinking")}
          <div><b>Filtry bukietów</b><span class="muted">Pisze kod · 6 min</span></div>
        </div>
      </div>
      <div class="ph-card">
        <div class="ph-row">
          ${withStworek ? face("ceny", 32, "done", true) : oldAv("ceny", 32, "idle")}
          <div><b>Poranny przegląd cen</b><span class="muted">Gotowe · 08:12</span></div>
        </div>
      </div>
    </div>
    <div class="ph-shell ph-call" data-pane="call" hidden>
      <div class="ph-bar"><span>9:42</span><span class="ph-pill"></span><span>5G</span></div>
      <div class="ph-call-body">
        ${withStworek ? face("raporty", 84, "speak", true) : oldAv("raporty", 72, "speaking")}
        <b>Raporty dzwoni</b>
        <span class="muted">„Dwie dostawy mają opóźnienie”</span>
      </div>
      <div class="ph-call-acts">
        <span class="d-btn danger">Odrzuć</span>
        <span class="d-btn pri">${ic(I.phone, 14)}Odbierz</span>
      </div>
    </div>
  </div>`;
}

// 11. Ekran „Co nowego” — ODRADZAM
function placeWhatsNew(withStworek) {
  return `<div class="cut cut-wn">
    <div class="wn-top">
      ${withStworek ? face("gemini", 52, "rest", true) : ""}
      <div>
        <b>Nowe w Desku 2.5</b>
        <p class="muted">29 grudnia 2026 · 3 zmiany dla Ciebie</p>
      </div>
    </div>
    <ul class="wn-list">
      <li><span class="wn-ic">${ic(I.spark, 16)}</span><div><b>Nowe pole pisania „Zorza”</b><span class="muted">Światło na dole pokazuje, kiedy agent pracuje albo słucha.</span></div><span class="d-btn sm">Pokaż</span></li>
      <li><span class="wn-ic">${ic(I.moon, 16)}</span><div><b>„Kończę na dziś” i strona rano</b><span class="muted">Cisza w nocy i jedna lista decyzji o 7:00.</span></div><span class="d-btn sm">Pokaż</span></li>
    </ul>
  </div>`;
}

// 12. Pasek nad systemem — ODRADZAM
function placeSystemBar(withStworek) {
  return `<div class="cut cut-sysbar">
    <div class="mac-desk">
      <div class="mac-menu"><span>Finder</span><span class="mac-r">21:46</span></div>
      <div class="pk-mock">
        <div class="pk-top">
          ${withStworek ? `<span class="pk-av">${face("claude", 24, "work", true)}</span>` : `<span class="pk-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>`}
          <span class="pk-notch" aria-hidden="true"></span>
          <span class="pk-stop" aria-hidden="true">${ic(I.x, 12, 2.2)}</span>
        </div>
        <div class="pk-line">Claude sprawdza testy listy zamówień…</div>
      </div>
      <div class="mac-app">
        <div class="mac-win-bar"><i></i><i></i><i></i><span>Inna aplikacja (np. poczta albo przeglądarka)</span></div>
        <div class="mac-lines"><i></i><i class="s"></i><i class="m"></i></div>
      </div>
    </div>
  </div>`;
}

export const PLACES = [
  {
    id: "start",
    num: 1,
    title: "Start: żywa lista pracujących agentów",
    rec: "yes",
    summary: "Jednym rzutem oka odróżnisz na Starcie, kto pisze kod, kto myśli, kto działa w tle, a kto czeka na Ciebie.",
    today: placeStart(false),
    withStworek: placeStart(true),
    ruleNote: "Małe Stworki (28 px) zamiast jednakowych kafelków. Ruch ma tylko ten, kto naprawdę pracuje.",
  },
  {
    id: "empty",
    num: 2,
    title: "Puste ekrany i pierwsze kroki",
    rec: "yes",
    summary: "Pusty ekran przestaje wyglądać jak błąd albo niedokończony widok, a nieruchomy Stworek od razu daje poczucie spokoju.",
    tabs: ["Widok pusty", [["first", "Pierwsze kroki"], ["quiet", "Nic nie czeka"], ["bots", "Brak botów"]]],
    today: placeEmpty(false),
    withStworek: placeEmpty(true),
    ruleNote: "Jeden duży Stworek (80–88 px) na ekran. W spoczynku stoi bez ruchu; u dużego bota („Brak botów”) oczy patrzą za kursorem.",
  },
  {
    id: "swarm",
    num: 3,
    title: "Rój: agenci i przekazywanie pracy",
    rec: "yes",
    summary: "Na gęstej planszy Roju od razu widać kształtem, kto skończył i oddał zadanie dalej, kto pracuje, a gdzie rój utknął na pytaniu.",
    today: placeSwarm(false),
    withStworek: placeSwarm(true),
    ruleNote: "Każdy agent to mały Stworek (28 px); na aktywnej linii widać kierunek przekazania pracy.",
  },
  {
    id: "voice",
    num: 4,
    title: "Rozmowa na żywo i dzwoniący bot",
    rec: "yes",
    summary: "W rozmowie głosowej wreszcie widać, z kim rozmawiasz i czy Desk w tej sekundzie słucha Ciebie, myśli, czy mówi.",
    tabs: ["Stan rozmowy", [["listen", "Słucha"], ["think", "Myśli"], ["speak", "Mówi"], ["ring", "Dzwoni bot"]]],
    today: placeVoice(false),
    withStworek: placeVoice(true),
    ruleNote: "Jeden duży Stworek (96 px) nad napisami na żywo. Przechyla głowę przy słuchaniu i porusza się wyłącznie w rytm głosu.",
  },
  {
    id: "notices",
    num: 5,
    title: "Powiadomienia w rogu okna",
    rec: "yes",
    summary: "Kątem oka widzisz, który agent albo bot puka i czy potrzebuje zgody, bez dodawania ani jednego piksela do karty.",
    today: placeNotices(false),
    withStworek: placeNotices(true),
    ruleNote: "Tylko mały Stworek (28 px) w miejscu obecnej ikony, razem ze światłem Latarni. Stoi spokojnie po wejściu karty.",
  },
  {
    id: "day",
    num: 6,
    title: "„Kończę na dziś” i strona rano",
    rec: "yes",
    summary: "Wieczór wyraźnie zamyka dzień śpiącym Stworkiem, a rano pogodny Stworek porządkuje podsumowanie bez zabierania miejsca decyzjom.",
    tabs: ["Pora dnia", [["evening", "Kończę na dziś"], ["morning", "Strona rano"]]],
    today: placeEveningMorning(false),
    withStworek: placeEveningMorning(true),
    ruleNote: "Jeden średni Stworek (52 px) w nagłówku — wieczorem śpi bez ruchu, rano uśmiecha się bez pętli.",
  },
  {
    id: "loading",
    num: 7,
    title: "Wczytywanie i dłuższe czekanie",
    rec: "yes",
    summary: "Przy pobieraniu modelu głosu albo aktualizacji od razu widać, że proces żyje, został wstrzymany albo bezpiecznie się skończył.",
    tabs: ["Stan pobierania", [["dl", "Pobieranie"], ["pause", "Wstrzymane"], ["ready", "Gotowe"]]],
    today: placeLoading(false),
    withStworek: placeLoading(true),
    ruleNote: "Wolny ruch „w tle” (nie krzykliwy), na pauzie zasypia, po skończeniu raz pokazuje uśmiech i stoi.",
  },
  {
    id: "error",
    num: 8,
    title: "Gdy coś padło: błąd i koniec limitu",
    rec: "yes",
    summary: "Opadnięty, przygaszony Stworek łagodzi złość przy awarii, a komunikat obok nadal mówi wprost, co się stało i co kliknąć.",
    today: placeError(false),
    withStworek: placeError(true),
    ruleNote: "Kształt opadniętej bryły i brak koloru natychmiast odróżniają błąd od zwykłego komunikatu. Zero ruchu.",
  },
  {
    id: "done",
    num: 9,
    title: "Skończona duża praca: krótka radość, raz",
    rec: "yes",
    summary: "Po długim Roju albo dużym zadaniu Stworek daje krótką satysfakcję jednym podskokiem zamiast nudnego ptaszka — bez konfetti.",
    today: placeDone(false),
    withStworek: placeDone(true),
    ruleNote: "Jeden podskok (560 ms) przy pokazaniu wyniku, potem pełny spokój. Kliknij „Powtórz radość (raz)”, żeby sprawdzić.",
  },
  {
    id: "phone",
    num: 10,
    title: "Telefon: Start i połączenie od bota",
    rec: "yes",
    summary: "Na małym ekranie w biegu kształt Stworka mówi o stanie szybciej niż drobny opis pod tytułem sesji.",
    tabs: ["Ekran telefonu", [["start", "Start na telefonie"], ["call", "Bot dzwoni"]]],
    today: placePhone(false),
    withStworek: placePhone(true),
    ruleNote: "Wiersze mają 32 px Stworki, a dzwonienie — jednego dużego (84 px). Przyciski zachowują pełne cele dotyku.",
  },
  {
    id: "whatsnew",
    num: 11,
    title: "Ekran „Co nowego”",
    rec: "no",
    summary: "Odradzam: lista zmian nie ma żadnego żywego stanu agenta, więc Stworek byłby tu czystą ozdobą bez znaczenia.",
    whyNot: "Stworek ma mówić o stanie pracy albo pomagać. W „Co nowego” nic nie pracuje i nic nie czeka — warto pokazać go najwyżej raz, w wydaniu ogłaszającym same Stworki.",
    today: placeWhatsNew(false),
    withStworek: placeWhatsNew(true),
    ruleNote: "Wyjątek: pojedynczy, nieruchomy Stworek tylko w notce o wprowadzeniu Stworków.",
  },
  {
    id: "sysbar",
    num: 12,
    title: "Pasek nad systemem (przy wycięciu ekranu)",
    rec: "no",
    summary: "Odradzam: pasek wisi nad innymi aplikacjami i musi zostać czarną, spokojną belką, żeby nie odciągać wzroku od cudzego okna.",
    whyNot: "W belce 350 px nad pocztą czy przeglądarką kolorowy, kręcący się Stworek rozprasza jak powiadomienie reklamowe i ściska miejsce przy wycięciu ekranu. Pięć białych kresek fali działa tu lepiej.",
    today: placeSystemBar(false),
    withStworek: placeSystemBar(true),
    ruleNote: "Stworek czeka w środku Deska; pasek nad systemem zostaje oszczędny i monochromatyczny.",
  },
];

export const ALSO_NO = [
  ["Karta zgody z hamulcem (usuwanie, publikacja)", "Gdy agent chce coś skasować albo wypchnąć w świat, urocza twarz ocieplałaby ryzyko. Tam zostaje sama Latarnia z ikoną zagrożenia."],
  ["Paleta poleceń (⌘K) i Opcje", "Szybkie narzędzia do pisania z klawiatury i ustawień — Stworek nie niesie tam informacji o stanie i psułby równą kolumnę tekstu."],
  ["Karty sesji u góry okna", "Przy 6 otwartych kartach 16-pikselowy Stworek zamienia się w kolorową plamę; prosta kropka stanu jest czytelniejsza."],
];
