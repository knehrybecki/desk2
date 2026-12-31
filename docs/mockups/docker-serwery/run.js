// Makieta: zdalne serwery na ekranie Docker. Dane są zmyślone, adresy z puli dokumentacyjnej (RFC 5737).
const $ = (q, r = document) => r.querySelector(q), $$ = (q, r = document) => [...r.querySelectorAll(q)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const ico = (d, n = 16) => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  pc: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  chev: '<path d="m6 9 6 6 6-6"/>', plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
  dots: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  again: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  open: '<path d="M7 11V7a5 5 0 0 1 9.9-1"/><rect x="3" y="11" width="18" height="11" rx="2"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  off: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
  spin: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>', ok: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>', warn: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>',
};

const c = (name, image, ports, cpu, mem, on, health, up) => ({ name, image, ports, cpu, mem, on, health, up });
const HOSTS = {
  local: { name: "Ten komputer", url: "", stats: ["18%", "3,1 GB", "24 GB"], groups: [
    { name: "acme-crm", meta: "~/projekty/acme-crm · docker-compose.yml", rows: [
      c("acme-crm-api-1", "acme/crm-api:dev", [":3000"], "4,2%", "312 MB", 1, "zdrowy", "działa 3 godz."),
      c("acme-crm-db-1", "postgres:16", [":5432"], "0,8%", "96 MB", 1, "zdrowy", "działa 3 godz.")] }] },
  docker1: { name: "Produkcja", url: "ssh://deploy@192.0.2.10", stats: ["41%", "11,6 GB", "86 GB"], groups: [
    { name: "sklep", meta: "/srv/sklep · compose.yml", rows: [
      c("sklep-web-1", "nginx:1.27", [":8080"], "2,1%", "48 MB", 1, "zdrowy", "działa 12 dni"),
      c("sklep-app-1", "acme/sklep:4.8.1", [], "18%", "640 MB", 1, "zdrowy", "działa 12 dni"),
      c("sklep-worker-1", "acme/sklep:4.8.1", [], "—", "—", 0, "zatrzymany", "kod 1 · 20 min temu")] },
    { name: "raporty", meta: "/srv/raporty · compose.yml", rows: [
      c("raporty-api-1", "acme/raporty:2.3", [":9000"], "6,4%", "210 MB", 1, "zdrowy", "działa 5 dni")] }] },
  docker2: { name: "Testowy", url: "tcp://192.0.2.20:2375", stats: ["9%", "2,4 GB", "31 GB"], groups: [
    { name: "sklep", meta: "/srv/sklep-test · compose.yml", rows: [
      c("sklep-web-1", "nginx:1.27", [":8080"], "0,3%", "22 MB", 1, "zdrowy", "działa 2 dni"),
      c("sklep-app-1", "acme/sklep:main", [], "3,9%", "380 MB", 1, "zdrowy", "działa 2 dni")] }] },
  stary: { name: "Stary serwer", url: "tcp://192.0.2.30:2375", down: true, groups: [] },
  dlugi: { name: "Serwer raportów miesięcznych działu sprzedaży zagranicznej", url: "ssh://raporty-operator@raporty-miesieczne.dzial-sprzedazy.example.internal:2222", stats: ["3%", "1,2 GB", "12 GB"], groups: [
    { name: "raporty-miesieczne-eksport-dla-ksiegowosci", meta: "/srv/raporty/miesieczne/eksport/ksiegowosc · docker-compose.production.yml", rows: [
      c("raporty-miesieczne-eksport-dla-ksiegowosci-worker-1", "registry.example.internal:5000/raporty/eksport:2026.12.30-build.418", [":18080", ":18443"], "1,1%", "164 MB", 1, "zdrowy", "działa 31 dni")] }] },
};
const S = { variant: "a", host: "docker1", ids: ["local", "docker1", "docker2", "stary"], menu: false, more: false, dlg: null, load: false, kind: "ssh", test: null, err: false, busy: false };

const remote = (h) => !!h.url;
const count = (h) => h.groups.reduce((n, g) => n + g.rows.length, 0);
const many = (n) => `${n} ${n === 1 ? "kontener" : n % 10 > 1 && n % 10 < 5 && (n % 100 < 12 || n % 100 > 14) ? "kontenery" : "kontenerów"}`;
const mark = (h) => h.down ? `<span class="ds-bad">${ico(I.x, 12)}</span>` : '<span class="dkr-dot dkr-dot--emerald" aria-hidden="true"></span>';
const line = (h) => h.down ? "nie odpowiada" : many(count(h));

const hostRow = (id, role) => { const h = HOSTS[id], on = id === S.host; return `<button type="button" class="ds-host" role="${role}" ${role === "menuitemradio" ? `aria-checked="${on}"` : `aria-current="${on}"`} data-host="${id}">
  ${ico(remote(h) ? I.server : I.pc)}<span class="ds-host-copy"><span class="ds-host-name" title="${esc(h.name)}">${esc(h.name)}</span><span class="ds-host-sub mono" title="${esc(h.url)}">${remote(h) ? esc(h.url) : "lokalny Docker"}</span></span>
  <span class="ds-host-state">${mark(h)}<span>${line(h)}</span></span></button>`; };

const picker = () => { const h = HOSTS[S.host]; return `<div class="dkr-menu-anchor ds-pick">
  <button type="button" class="btn-ghost ds-pick-btn" data-do="menu" aria-haspopup="menu" aria-expanded="${S.menu}" aria-label="Serwer Dockera: ${esc(h.name)}">${ico(remote(h) ? I.server : I.pc)}<span class="ds-pick-name">${esc(h.name)}</span>${ico(I.chev, 14)}</button>
  ${S.menu ? `<div class="menu ds-menu" role="menu" aria-label="Serwery Dockera">${S.ids.map((id) => hostRow(id, "menuitemradio")).join("")}<div class="sep"></div><button type="button" role="menuitem" data-do="add">${ico(I.plus)}Dodaj serwer…</button></div>` : ""}</div>`; };

const chip = (h) => S.load ? `<span class="dkr-engine-chip"><span class="is-loading-icon ds-spin">${ico(I.spin, 14)}</span>Łączę…</span>`
  : h.down ? `<span class="dkr-engine-chip is-off">${mark(h)}Nie odpowiada</span>`
  : `<span class="dkr-engine-chip">${mark(h)}Działa${remote(h) ? `<span class="ds-how">${ico(h.url.startsWith("ssh") ? I.lock : I.open, 14)}${h.url.startsWith("ssh") ? "SSH" : "TCP, bez szyfrowania"}</span>` : ""}</span>`;

const top = () => { const h = HOSTS[S.host]; return `<header class="dkr-top"><div class="ds-left"><div class="dkr-title-wrap"><span class="dkr-mark" aria-hidden="true">${ico(I.box, 18)}</span><h1 class="hero-title">Docker</h1></div>${S.variant === "a" ? picker() : ""}</div>
  <div class="dkr-top-right">${chip(h)}<div class="dkr-menu-anchor"><button type="button" class="icon-btn icon-btn-bordered" data-do="more" aria-haspopup="menu" aria-expanded="${S.more}" aria-label="Menu serwera" title="Menu serwera">${ico(I.dots)}</button>
  ${S.more ? `<div class="menu" role="menu" style="top: 38px; right: 0; width: 230px"><button type="button" role="menuitem" data-do="refresh">Odśwież stan</button><button type="button" role="menuitem">Pokaż nieużywane obrazy</button>${remote(h) ? '<div class="sep"></div><button type="button" role="menuitem" data-do="edit">Edytuj serwer…</button><button type="button" role="menuitem" class="danger" data-do="remove">Usuń serwer z listy…</button>' : ""}</div>` : ""}</div></div></header>`; };

const row = (r, h) => `<div class="dkr-c-wrap"><div class="dkr-c-row">
  <div class="dkr-c-name-cell"><span class="dkr-dot dkr-dot--${r.on ? "emerald" : "subtle"}"></span><span class="dkr-c-name" title="${esc(r.name)}">${esc(r.name)}</span></div>
  <span class="mono dkr-c-img" title="${esc(r.image)}">${esc(r.image)}</span>
  <div class="dkr-ports">${r.ports.map((p) => `<button type="button" class="dkr-port-chip mono" title="Otwórz http://${remote(h) ? esc(h.url.replace(/^\w+:\/\/(.*@)?|:\d+$/g, "")) : "localhost"}${p}">${p}</button>`).join("") || '<span class="mono subtle">—</span>'}</div>
  <div class="dkr-metrics mono"><span class="dkr-metrics-top">${r.cpu}</span><span>${r.mem}</span></div>
  <div class="dkr-state-cell"><div class="dkr-state-line"><span class="dkr-pill dkr-pill--${r.on ? "emerald" : "subtle"}">${r.health}</span></div><span class="dkr-uptime mono">${r.up}</span></div>
  <div class="dkr-c-actions"><button type="button" class="switch sw-run" role="switch" aria-checked="${!!r.on}" aria-label="Uruchomiony: ${esc(r.name)}" data-stop="${r.on ? esc(r.name) : ""}"></button><button type="button" class="icon-btn" data-restart="${esc(r.name)}" aria-label="Restartuj ${esc(r.name)}" title="Restartuj">${ico(I.again, 15)}</button><button type="button" class="btn-ghost btn-sm">Logi</button><button type="button" class="btn-ghost btn-sm" ${r.on ? "" : "disabled"}>Terminal</button><button type="button" class="icon-btn" aria-label="Więcej akcji" title="Więcej akcji">${ico(I.dots, 15)}</button></div></div></div>`;

const group = (g, h) => `<section class="dkr-group"><div class="dkr-group-head"><div class="dkr-group-info"><span class="ds-layers">${ico(I.layers, 17)}</span><div class="dkr-group-meta"><div class="dkr-group-title-row"><h2 class="subheading">${esc(g.name)}</h2><span class="dkr-pill dkr-pill--${g.rows.every((r) => r.on) ? "emerald" : "subtle"} mono">${g.rows.filter((r) => r.on).length}/${g.rows.length} działa</span></div><span class="mono dkr-group-path">${esc(g.meta)}</span></div></div>
  ${remote(h) ? "" : '<div class="dkr-group-actions"><button type="button" class="btn-ghost btn-sm">Uruchom wszystko</button><button type="button" class="btn-ghost btn-sm">Zatrzymaj wszystko</button></div>'}</div>
  <div class="dkr-col-head dkr-col-head--c" aria-hidden="true"><span>Kontener</span><span>Obraz</span><span>Porty</span><span>CPU / pamięć</span><span>Stan i zdrowie</span><span style="text-align: right">Akcje</span></div><div class="dkr-rows">${g.rows.map((r) => row(r, h)).join("")}</div></section>`;

// Uprawnienia dotyczą projektów na tym komputerze, więc przy zdalnym serwerze sekcji nie ma.
const access = (h) => `<section class="dkr-access"><h2 class="subheading">Dostęp agentów</h2><div class="dkr-agents">${h.groups.map((g) => `<div class="dkr-agent-card"><div class="dkr-agent-head"><span class="mono">${esc(g.name)}</span><span class="dkr-pill dkr-pill--emerald">Logi</span></div><div class="seg seg--sm" role="group" aria-label="Dostęp agentów: ${esc(g.name)}"><button type="button" aria-pressed="false">Brak</button><button type="button" aria-pressed="true">Logi</button><button type="button" aria-pressed="false">Pełny</button></div></div>`).join("")}</div></section>`;

const body = () => { const h = HOSTS[S.host];
  if (S.load) return `<section class="dkr-empty" aria-live="polite"><span class="is-loading-icon ds-spin">${ico(I.spin, 24)}</span><p class="muted">Łączę z serwerem ${esc(h.name)}…</p></section>`;
  if (h.down) return `<section class="dkr-empty" aria-live="polite"><div class="dkr-empty-icon">${ico(I.off, 24)}</div><div class="stack" style="gap: 6px; align-items: center"><h2 class="heading">Serwer „${esc(h.name)}” nie odpowiada</h2><p class="muted" style="max-width: 440px">Desk czekał 10 sekund na <span class="mono">${esc(h.url)}</span>. Sprawdź, czy serwer działa i czy masz połączenie z jego siecią.</p></div><div class="ds-two"><button type="button" class="btn-ghost" data-do="edit">Edytuj serwer</button><button type="button" class="btn-primary" data-do="refresh">Spróbuj ponownie</button></div></section>`;
  const res = (n, v, w, sub) => `<div class="dkr-res-item"><div class="dkr-res-head"><span class="overline">${n}</span><span class="mono dkr-res-val">${v}</span></div><div class="bar"><i style="width: ${w}%; background: var(--fg-muted)"></i></div><span class="dkr-res-sub">${sub}</span></div>`;
  return `<section class="dkr-resources" aria-label="Zasoby Dockera">${res("CPU", h.stats[0], parseInt(h.stats[0]), "suma kontenerów")}${res("RAM", h.stats[1], 36, "suma kontenerów")}${res("Dysk (obrazy i wolumeny)", h.stats[2], 28, "obrazy i wolumeny")}</section>
  <nav class="tabs" aria-label="Sekcje Docker">${[["Kontenery", count(h)], ["Obrazy", 14], ["Wolumeny", 5], ["Sieci", 4]].map(([n, k], i) => `<button type="button" aria-pressed="${!i}"><span>${n}</span><span class="dkr-tab-count mono">${k}</span></button>`).join("")}</nav>
  <div class="dkr-groups">${h.groups.map((g) => group(g, h)).join("")}</div>${remote(h) ? "" : access(h)}`; };

const dialog = () => { const h = HOSTS[S.host], x = `<button type="button" class="icon-btn" data-do="close" aria-label="Zamknij">${ico(I.x, 15)}</button>`, small = 'data-small="true"';
  const wrap = (id, attrs, inner) => `<div class="scrim" data-scrim><div class="dialog" ${attrs} role="dialog" aria-modal="true" aria-labelledby="${id}">${inner}</div></div>`;
  if (S.dlg === "remove") return wrap("d1", `data-tone="bad" ${small}`, `<div class="dlg-head"><span class="dlg-sign">${ico(I.trash, 18)}</span><div class="dlg-head-copy"><h2 class="dlg-title" id="d1">Usunąć „${esc(h.name)}” z listy?</h2></div>${x}</div><p class="muted">Znika tylko wpis w Desku. Kontenery na serwerze działają dalej.</p><div class="dlg-foot"><button type="button" class="btn-quiet" data-do="close">Anuluj</button><button type="button" class="btn-danger-solid" data-do="close">Usuń z listy</button></div>`);
  if (S.dlg?.stop) return wrap("d4", small, `<div class="dlg-head"><span class="dlg-sign">${ico('<rect x="6" y="6" width="12" height="12" rx="2"/>', 18)}</span><div class="dlg-head-copy"><h2 class="dlg-title" id="d4">Zatrzymać ${esc(S.dlg.stop)}?</h2></div>${x}</div><p class="muted">Serwer: <b class="ds-strong">${esc(h.name)}</b><br><span class="mono">${esc(h.url)}</span></p><div class="dlg-foot"><button type="button" class="btn-quiet" data-do="close">Anuluj</button><button type="button" class="btn-primary" data-do="close">Zatrzymaj</button></div>`);
  if (S.dlg?.restart) return wrap("d2", small, `<div class="dlg-head"><span class="dlg-sign">${ico(I.again, 18)}</span><div class="dlg-head-copy"><h2 class="dlg-title" id="d2">Zrestartować ${esc(S.dlg.restart)}?</h2></div>${x}</div><p class="muted">Serwer: <b class="ds-strong">${esc(h.name)}</b><br><span class="mono">${esc(h.url)}</span></p><div class="dlg-foot"><button type="button" class="btn-quiet" data-do="close">Anuluj</button><button type="button" class="btn-primary" data-do="close">Restartuj</button></div>`);
  if (S.dlg !== "add" && S.dlg !== "edit") return "";
  const edit = S.dlg === "edit", ssh = S.kind === "ssh";
  const addr = S.err ? "192.0.2.20" : edit ? h.url.replace(/^\w+:\/\//, "") : S.test ? (ssh ? "deploy@192.0.2.10" : "192.0.2.20:2375") : "";
  const test = S.test === "ok" ? `<p class="ds-test" role="status"><span class="ds-good">${ico(I.ok, 14)}</span>Połączono. Docker 28.3, 4 kontenery.</p>` : S.test === "bad" ? `<p class="field-err" role="alert">${ico(I.x, 14)}<span>Serwer nie odpowiada po 10 sekundach. Możesz go dodać mimo to.</span></p>` : S.test === "wait" ? `<p class="ds-test" role="status"><span class="is-loading-icon ds-spin">${ico(I.spin, 14)}</span>Sprawdzam połączenie…</p>` : "";
  return wrap("d3", "", `<div class="dlg-head"><span class="dlg-sign">${ico(I.server, 18)}</span><div class="dlg-head-copy"><h2 class="dlg-title" id="d3">${edit ? "Edytuj serwer" : "Dodaj serwer Dockera"}</h2></div>${x}</div>
  <label class="ds-field"><span>Nazwa</span><input class="field" value="${edit ? esc(h.name) : S.test || S.err ? "Produkcja" : ""}" placeholder="np. Produkcja"></label>
  <div class="ds-field"><span id="ds-kind">Połączenie</span><div class="seg ds-kind" role="group" aria-labelledby="ds-kind"><button type="button" data-kind="ssh" aria-pressed="${ssh}">SSH</button><button type="button" data-kind="tcp" aria-pressed="${!ssh}">TCP</button></div></div>
  <label class="ds-field"><span>Adres</span><span class="ds-addr"><span class="mono ds-prefix">${ssh ? "ssh://" : "tcp://"}</span><input class="field mono" value="${esc(addr)}" placeholder="${ssh ? "użytkownik@serwer" : "serwer:2375"}" ${S.err ? 'aria-invalid="true" aria-describedby="ds-err"' : ""}></span>
  ${S.err ? `<span class="field-err" id="ds-err" role="alert">${ico(I.warn, 14)}Dopisz port, np. 192.0.2.20:2375.</span>` : ""}</label>
  <p class="ds-note">${ico(ssh ? I.lock : I.open, 15)}<span>${ssh ? "Szyfrowane. Klucz podaje program ssh z Twojego systemu, Desk go nie czyta." : "<b>Bez szyfrowania i bez hasła.</b> Kto ma dostęp do tej sieci, może sterować całym serwerem. Gdy możesz, wybierz SSH."}</span></p>${test}
  <div class="dlg-foot"><button type="button" class="btn-ghost ds-test-btn" data-do="test" ${S.test === "wait" ? 'disabled data-busy="true"' : ""}>Sprawdź połączenie</button><button type="button" class="btn-quiet" data-do="close">Anuluj</button><button type="button" class="btn-primary" data-do="close">${edit ? "Zapisz" : "Dodaj serwer"}</button></div>`); };

function draw() {
  $("#screen").innerHTML = `${S.menu || S.more ? '<div class="dkr-menu-dismiss" data-do="shut"></div>' : ""}<div class="ds-cols">${S.variant === "b" ? `<aside class="ds-side" aria-label="Serwery Dockera"><div class="ds-side-head"><h2 class="subheading">Serwery</h2><button type="button" class="icon-btn" data-do="add" aria-label="Dodaj serwer" title="Dodaj serwer">${ico(I.plus)}</button></div>${S.ids.map((id) => hostRow(id, "button")).join("")}</aside>` : ""}<div class="dkr-scroll"><div class="page">${top()}${body()}</div></div></div>${dialog()}`;
  $$("[data-variant]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.variant === S.variant)));
}

let timer;
const clean = { menu: false, more: false, dlg: null, load: false, test: null, err: false, kind: "ssh", ids: ["local", "docker1", "docker2", "stary"] };
const STATES = {
  remote: { host: "docker1" }, menu: { host: "docker1", menu: true }, local: { host: "local" }, tcp: { host: "docker2" }, none: { host: "local", ids: ["local"], menu: true },
  load: { host: "docker1", load: true }, down: { host: "stary" }, addssh: { host: "docker1", dlg: "add" }, addtcp: { host: "docker1", dlg: "add", kind: "tcp" }, adderr: { host: "docker1", dlg: "add", kind: "tcp", err: true },
  testok: { host: "docker1", dlg: "add", test: "ok" }, testbad: { host: "docker1", dlg: "add", test: "bad" }, more: { host: "docker1", more: true }, restart: { host: "docker1", dlg: { restart: "sklep-app-1" } }, stop: { host: "docker1", dlg: { stop: "sklep-app-1" } }, remove: { host: "docker1", dlg: "remove" }, long: { host: "dlugi", ids: ["local", "docker1", "dlugi"], menu: true },
};
function state(id) { clearTimeout(timer); Object.assign(S, clean, STATES[id]); $$("[data-s]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.s === id))); draw(); }
function width(w) { $("#frame").style.maxWidth = w === "full" ? "" : `${w}px`; $$("[data-w]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.w === w))); }
function theme(id) { document.documentElement.dataset.theme = id; $$("[data-t]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.t === id))); }

document.addEventListener("click", (e) => {
  const t = e.target.closest("button, [data-do]");
  if (e.target.matches("[data-scrim]")) { S.dlg = null; return draw(); }
  if (!t) return;
  const d = t.dataset;
  if (d.s) return state(d.s);
  if (d.w) return width(d.w);
  if (d.t) return theme(d.t);
  if (d.variant) { S.variant = d.variant; S.menu = false; return draw(); }
  if (d.host) { S.host = d.host; S.menu = false; S.load = true; draw(); clearTimeout(timer); timer = setTimeout(() => { S.load = false; draw(); }, 500); return; }
  if (d.kind) { S.kind = d.kind; S.test = null; S.err = false; return draw(); }
  if (d.stop) { if (remote(HOSTS[S.host])) { S.dlg = { stop: d.stop }; draw(); } return; }
  if (d.restart) { if (remote(HOSTS[S.host])) { S.dlg = { restart: d.restart }; draw(); } return; }
  const open = { menu: S.menu, more: S.more }, act = d.do;
  if (!act) return;
  S.menu = act === "menu" && !open.menu; S.more = act === "more" && !open.more;
  if (["add", "edit", "remove"].includes(act)) { S.dlg = act; S.test = null; S.err = false; S.kind = act === "edit" && HOSTS[S.host].url.startsWith("tcp") ? "tcp" : "ssh"; }
  if (act === "close") { S.dlg = null; S.test = null; }
  if (act === "refresh" || act === "test") { const k = act === "test"; if (k) S.test = "wait"; else S.load = true; clearTimeout(timer); timer = setTimeout(() => { if (k) S.test = "ok"; else S.load = false; draw(); }, 700); }
  draw();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { S.menu = S.more = false; S.dlg = null; draw(); } });

const q = new URLSearchParams(location.hash.slice(1));
if (q.get("v")) S.variant = q.get("v");
theme(q.get("t") || "obsidian"); width(q.get("w") || "full"); state(q.get("s") || "remote");
