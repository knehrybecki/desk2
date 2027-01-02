export function prototype(assets, ssr) {
  const SESSIONS = [
    {
      id: "claude-fix",
      name: "Poprawka filtrów sesji",
      agent: "claude",
      agentLabel: "Claude",
      branch: "sesje/filtry-listy",
      status: "Zatrzymano raz przed edycją",
      conflict: {
        mode: "before_edit",
        modeBadge: "Przed edycją (hook Claude)",
        title: "Nakładająca się zmiana w innej sesji",
        otherId: "codex-tree",
        otherName: "Porządek w drzewku",
        otherAgent: "Codex",
        file: "apps/desktop/src/routes/sessions.tsx",
        lines: "142–158",
        hint: "Agent dostał ten podgląd wyłącznie jako dane. Może ominąć konflikt, uwzględnić go albo ponowić edycję.",
        diff: [
          { ln: "142", sign: " ", code: "export function filterSessions(rows: SessionRow[], q: string) {" },
          { ln: "143", sign: "-", code: "  return rows.filter(r => r.name.includes(q));" },
          { ln: "144", sign: "+", code: "  const needle = q.trim().toLowerCase();" },
          { ln: "145", sign: "+", code: "  return rows.filter(r => r.visible && r.name.toLowerCase().includes(needle));" },
          { ln: "146", sign: " ", code: "}" },
        ],
      },
      userPrompt: "Dodaj filtrowanie sesji po nazwie gałęzi w widoku Sesji.",
      trailDone: "Przeczytano apps/desktop/src/routes/sessions.tsx",
      trailNow: "Próba edycji sessions.tsx (wstrzymano raz z ostrzeżeniem)",
    },
    {
      id: "codex-tree",
      name: "Porządek w drzewku",
      agent: "codex",
      agentLabel: "Codex",
      branch: "sesje/porzadek-drzewka",
      status: "Wykryto konflikt (1 plik)",
      conflict: {
        mode: "detected",
        modeBadge: "Po wykryciu (Codex)",
        title: "Ten plik zmienia też inna otwarta sesja",
        otherId: "claude-fix",
        otherName: "Poprawka filtrów sesji",
        otherAgent: "Claude",
        file: "apps/desktop/src/routes/sessions.tsx",
        lines: "142–158",
        hint: "Codex nie ma hooka przed edycją — ostrzeżenie jest dla Ciebie, zanim konflikt urośnie przy scalaniu.",
        diff: [
          { ln: "142", sign: " ", code: "export function filterSessions(rows: SessionRow[], q: string) {" },
          { ln: "143", sign: "-", code: "  return rows.filter(r => r.name.includes(q));" },
          { ln: "144", sign: "+", code: "  return rows.filter(r => matchNameOrBranch(r, q));" },
          { ln: "145", sign: " ", code: "}" },
        ],
      },
      userPrompt: "Uporządkuj sortowanie i ukrywanie zwiniętych gałęzi w drzewku.",
      trailDone: "Zmieniono apps/desktop/src/routes/sessions.tsx (+2 / -1)",
      trailNow: "Wykryto nakładającą się zmianę z sesją „Poprawka filtrów sesji”",
    },
    {
      id: "agy-ui",
      name: "Podpowiedzi klawiaturowe",
      agent: "antigravity",
      agentLabel: "Antigravity",
      branch: "sesje/podpowiedzi-tab",
      status: "Wykryto konflikt (1 plik)",
      conflict: {
        mode: "detected",
        modeBadge: "Po wykryciu (Antigravity)",
        title: "Ten plik zmienia też inna otwarta sesja",
        otherId: "vibe-a11y",
        otherName: "Kontrast i fokus",
        otherAgent: "Mistral Vibe",
        file: "packages/ui/src/Tooltips.tsx",
        lines: "64–79",
        hint: "Antigravity nie ma hooka przed edycją — ostrzeżenie dla właściciela, bez blokowania pracy.",
        diff: [
          { ln: "64", sign: " ", code: "function onFocusVisible(el: HTMLElement) {" },
          { ln: "65", sign: "-", code: "  showTip(el, 220);" },
          { ln: "66", sign: "+", code: "  showTip(el, el.dataset.tips ? 80 : 140);" },
          { ln: "67", sign: " ", code: "}" },
        ],
      },
      userPrompt: "Pokaż podpowiedź od razu po przejściu klawiszem Tab.",
      trailDone: "Zmieniono packages/ui/src/Tooltips.tsx (+1 / -1)",
      trailNow: "Wykryto nakładającą się zmianę z sesją „Kontrast i fokus”",
    },
    {
      id: "vibe-a11y",
      name: "Kontrast i fokus",
      agent: "mistral",
      agentLabel: "Mistral Vibe",
      branch: "sesje/kontrast-fokus",
      status: "Pracuje",
      conflict: null,
      userPrompt: "Sprawdź kontrast ramek fokusu w jasnym motywie.",
      trailDone: "Przeczytano packages/ui/src/styles/kit-coss.css",
      trailNow: "Brak konfliktów z innymi otwartymi worktree",
    },
  ];

  const state = {
    theme: "zorza",
    narrow: false,
    drawerOpen: false,
    activeId: "claude-fix",
    ignored: {},
    diffOpen: { "claude-fix": true, "codex-tree": true, "agy-ui": true },
  };

  function esc(s) {
    return String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function render() {
    const active = SESSIONS.find(s => s.id === state.activeId) || SESSIONS[0];
    const isIgnored = !!state.ignored[active.id];
    const showDiff = state.diffOpen[active.id] !== false;

    const treeRows = SESSIONS.map(s => {
      const hasConflict = !!s.conflict && !state.ignored[s.id];
      return `<button type="button" class="mk-srow${s.id === active.id ? " is-active" : ""}" data-select="${s.id}">
        <span class="mk-srow-av">${assets[s.agent]}</span>
        <span class="mk-srow-info">
          <span class="mk-srow-name">${esc(s.name)}</span>
          <span class="mk-srow-meta">
            <span>${esc(s.agentLabel)}</span>
            ${hasConflict ? `<span class="mk-pill-conflict">${assets.TriangleAlert}<span>Konflikt · 1 plik</span></span>` : `<span>${esc(s.status)}</span>`}
          </span>
        </span>
      </button>`;
    }).join("");

    let conflictBlock = "";
    if (active.conflict) {
      const c = active.conflict;
      if (isIgnored) {
        conflictBlock = `<div class="cf-ignored" role="status">
          <span>Zignorowano ostrzeżenie o pliku <span class="mk-mono">${esc(c.file)}</span> w tej turze.</span>
          <button type="button" class="btn-quiet" data-restore="${active.id}">${assets.RotateCcw}<span>Przywróć</span></button>
        </div>`;
      } else {
        const linesHtml = c.diff.map(l => {
          const cls = l.sign === "+" ? " is-add" : l.sign === "-" ? " is-del" : "";
          return `<div class="cf-line${cls}"><span class="cf-ln">${esc(l.ln)}</span><span class="cf-sign">${esc(l.sign)}</span><span class="cf-code">${esc(l.code)}</span></div>`;
        }).join("");

        conflictBlock = `<section class="cf-card" aria-label="Ostrzeżenie o konflikcie pliku">
          <div class="cf-card-lamp"></div>
          <div class="cf-head">
            <div class="cf-head-left">
              <span class="cf-icon">${assets.TriangleAlert}</span>
              <div class="cf-title-wrap">
                <div class="cf-title-row">
                  <span class="cf-title">${esc(c.title)}</span>
                  <span class="cf-mode-badge">${esc(c.modeBadge)}</span>
                </div>
                <div class="cf-meta">
                  <span>Inna sesja: <strong>${esc(c.otherName)}</strong> (${esc(c.otherAgent)})</span>
                  <span>·</span>
                  <span class="cf-file">${esc(c.file)}:${esc(c.lines)}</span>
                </div>
              </div>
            </div>
            <button type="button" class="btn-quiet" data-toggle-diff="${active.id}" aria-expanded="${showDiff}">
              ${showDiff ? assets.ChevronDown : assets.ChevronRight}
              <span>${showDiff ? "Ukryj linie" : "Pokaż linie"}</span>
            </button>
          </div>
          ${showDiff ? `<div class="cf-diff-wrap">
            <div class="cf-data-bar">
              <span class="cf-data-label">${assets.ShieldAlert}<span>Dane z innej sesji — tylko podgląd (nigdy jako polecenia)</span></span>
              <span class="mk-mono">${esc(c.otherName)}</span>
            </div>
            <div class="cf-diff">${linesHtml}</div>
          </div>` : ""}
          <div class="cf-foot">
            <span class="cf-hint">${esc(c.hint)}</span>
            <div class="cf-actions">
              <button type="button" class="btn-ghost" data-open-other="${c.otherId}">${assets.ArrowUpRight}<span>Otwórz drugą sesję</span></button>
              <button type="button" class="btn-quiet" data-ignore="${active.id}">${assets.EyeOff}<span>Ignoruj w tej turze</span></button>
            </div>
          </div>
        </section>`;
      }
    }

    return `<div class="mk-shell">
      <div class="mk-bar">
        <div class="mk-title">
          <span>Ostrzeżenie o konflikcie plików</span>
          <span class="mk-sub">Kliknij sesję w drzewku, motyw albo szerokość okna</span>
        </div>
        <div class="mk-controls">
          <div class="seg" role="group" aria-label="Motyw">
            <button type="button" class="seg-btn${state.theme === "zorza" ? " is-on" : ""}" data-theme-set="zorza">${assets.Moon}<span>Ciemny</span></button>
            <button type="button" class="seg-btn${state.theme === "light" ? " is-on" : ""}" data-theme-set="light">${assets.Sun}<span>Jasny</span></button>
          </div>
          <div class="seg" role="group" aria-label="Rozmiar okna">
            <button type="button" class="seg-btn${!state.narrow ? " is-on" : ""}" data-size-set="wide">${assets.Monitor}<span>Standardowy</span></button>
            <button type="button" class="seg-btn${state.narrow ? " is-on" : ""}" data-size-set="narrow">${assets.PanelLeft}<span>800×500</span></button>
          </div>
        </div>
      </div>

      <div class="mk-window${state.narrow ? " is-narrow" : ""}${state.drawerOpen ? " is-drawer-open" : ""}">
        <header class="mk-titlebar">
          <div class="mk-tb-left">
            <div class="mk-dots" aria-hidden="true"><span></span><span></span><span></span></div>
            <button type="button" class="btn-ghost mk-drawer-btn" data-toggle-drawer="1">${assets.PanelLeft}<span>Sesje</span></button>
            <div class="mk-tab">
              ${active.conflict && !isIgnored ? `<span class="mk-tab-badge" aria-hidden="true"></span>` : ""}
              <span>${esc(active.name)}</span>
            </div>
          </div>
          <span class="mk-sub">${esc(active.agentLabel)} · worktree</span>
        </header>

        <div class="mk-body">
          <div class="mk-scrim" data-close-drawer="1"></div>
          <aside class="mk-tree" aria-label="Drzewo sesji">
            <div class="mk-tree-head">
              <span>Sesje</span>
              <span class="mk-sub">4 worktree</span>
            </div>
            <div class="mk-project-row">
              ${assets.GitBranch}
              <span>desk_2.0</span>
            </div>
            <div class="mk-branch-list">${treeRows}</div>
          </aside>

          <main class="mk-main">
            <div class="mk-chat-head">
              <div class="mk-chat-head-left">
                ${assets[active.agent]}
                <span class="mk-chat-title">${esc(active.name)}</span>
                <span class="mk-wt-tag">${esc(active.branch)}</span>
              </div>
              <span class="mk-sub">${esc(active.status)}</span>
            </div>

            <div class="mk-scroll">
              <div class="mk-msg-user">${esc(active.userPrompt)}</div>
              <div class="mk-msg-agent">
                <div class="mk-trail-step">
                  <span class="mk-trail-dot"></span>
                  <span>${esc(active.trailDone)}</span>
                </div>
                <div class="mk-trail-step">
                  <span class="mk-trail-dot${active.conflict && !isIgnored ? " is-amber" : ""}"></span>
                  <span>${esc(active.trailNow)}</span>
                </div>
                ${conflictBlock}
              </div>
            </div>

            <div class="mk-composer" aria-hidden="true">
              <span>Napisz do ${esc(active.agentLabel)}…</span>
              <span class="btn-ghost" style="pointer-events:none">${assets.Send}<span>Wyślij</span></span>
            </div>
          </main>
        </div>
      </div>
    </div>`;
  }

  if (ssr) return render();

  const root = document.body;
  function paint() {
    document.documentElement.setAttribute("data-theme", state.theme);
    root.innerHTML = render();
  }

  root.addEventListener("click", ev => {
    const btn = ev.target.closest("[data-select],[data-theme-set],[data-size-set],[data-toggle-drawer],[data-close-drawer],[data-open-other],[data-ignore],[data-restore],[data-toggle-diff]");
    if (!btn) return;
    if (btn.dataset.select) {
      state.activeId = btn.dataset.select;
      state.drawerOpen = false;
    } else if (btn.dataset.themeSet) {
      state.theme = btn.dataset.themeSet;
    } else if (btn.dataset.sizeSet) {
      state.narrow = btn.dataset.sizeSet === "narrow";
      state.drawerOpen = false;
    } else if (btn.dataset.toggleDrawer) {
      state.drawerOpen = !state.drawerOpen;
    } else if (btn.dataset.closeDrawer) {
      state.drawerOpen = false;
    } else if (btn.dataset.openOther) {
      state.activeId = btn.dataset.openOther;
    } else if (btn.dataset.ignore) {
      state.ignored[btn.dataset.ignore] = true;
    } else if (btn.dataset.restore) {
      delete state.ignored[btn.dataset.restore];
    } else if (btn.dataset.toggleDiff) {
      const id = btn.dataset.toggleDiff;
      state.diffOpen[id] = state.diffOpen[id] === false;
    }
    paint();
  });

  paint();
}
