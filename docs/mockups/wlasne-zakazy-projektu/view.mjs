export function prototype(assets, staticOnly) {
  const esc = s => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const ic = name => `<span class="ic">${assets[name] || ""}</span>`;
  const av = id => `<span class="ic">${assets[id] || ""}</span>`;

  const state = {
    theme: "zorza",
    narrow: false,
    panelOpen: true,
    scene: "before", // "before" | "after" | "empty" | "error"
    draft: "Migracji bazy nikt nie rusza (poza README)",
    toast: "",
    beforeDecision: null,
    afterDecision: null,
    proposals: [
      {
        id: "p1",
        agent: "claude",
        who: "Claude · sesja główna",
        text: "Nie nadpisuj plików .env ani sekretów produkcyjnych",
        kind: "file",
        pattern: ".env, .env.*, secrets/**",
        except: "!.env.example",
        reason: "Zaproponowane po pytaniu w rozmowie. Wymaga Twojego kliknięcia.",
      },
    ],
    rules: [
      {
        id: "r1",
        name: "Migracji nikt nie rusza",
        kind: "file",
        pattern: "migrations/**, db/schema.sql",
        except: "!migrations/README.md",
        on: true,
        hits: 3,
      },
      {
        id: "r2",
        name: "Nikt nie robi force push",
        kind: "command",
        pattern: "git push --force, git push -f, git push --force-with-lease",
        except: "",
        on: true,
        hits: 1,
      },
      {
        id: "r3",
        name: "Nie zmieniaj kontraktu protokołu bez zgody",
        kind: "file",
        pattern: "packages/protocol/src/**",
        except: "",
        on: true,
        hits: 0,
      },
    ],
  };

  function parseDraft(text) {
    const t = text.trim();
    if (!t) return { empty: true };
    if (/rm\s+-rf\s+\//i.test(t) || /eval\(/i.test(t)) {
      return { error: "Własny skrypt lub niebezpieczny wzorzec wymaga ręcznego wpisania w trybie zaawansowanym." };
    }
    const low = t.toLowerCase();
    if (low.includes("force") || low.includes("push") || low.includes("reset") || low.includes("drop")) {
      return {
        kind: "command",
        kindLabel: "Polecenie",
        pattern: low.includes("reset") ? "git reset --hard" : "git push --force, git push -f",
        except: "",
        scopeNote: "Działa przed krokiem u Claude, OpenCode i Vibe.",
      };
    }
    return {
      kind: "file",
      kindLabel: "Zmiana pliku",
      pattern: low.includes("migrac") ? "migrations/**, db/migrations/**" : low.includes("env") ? ".env, .env.*" : "src/protected/**",
      except: low.includes("readme") ? "!migrations/README.md" : low.includes("example") ? "!.env.example" : "",
      scopeNote: "Przed krokiem: Claude, OpenCode, Vibe · Po turze: Codex, Antigravity.",
    };
  }

  function renderChat() {
    if (state.scene === "before") {
      return `
        <div class="chat-head">
          <div class="chat-agent">
            ${av("claude")}
            <div>
              <div class="chat-agent-name">Claude · Naprawa migracji użytkowników</div>
              <div class="chat-agent-meta">Ochrona przed krokiem · gałąź feat/users-index</div>
            </div>
          </div>
          ${state.narrow ? `<button class="btn" data-act="toggle-panel">${ic("ShieldAlert")} Zakazy (${state.rules.filter(r => r.on).length})</button>` : ""}
        </div>
        <div class="chat-scroll">
          <div class="msg-user">Dodaj indeks na kolumnie email i wypchnij gałąź do origin.</div>
          <div class="msg-agent">
            <div class="msg-agent-row">${av("claude")} <span>Claude</span> <span>· 13:28</span></div>
            <div class="msg-text">Przygotowałem zmianę w istniejącej migracji <code>migrations/0014_users.sql</code>. Próbuję zapisać plik…</div>
            ${
              state.beforeDecision
                ? `<div class="guard-done">${ic("Check")} <span>${esc(state.beforeDecision)}</span> <button class="btn btn-quiet" data-act="reset-before" style="margin-left:auto">Pokaż kartę ponownie</button></div>`
                : `<div class="guard-card is-amber">
                    <div class="guard-head">
                      <div class="guard-icon">${ic("ShieldAlert")}</div>
                      <div>
                        <div class="guard-title">Zatrzymano przed krokiem</div>
                        <div class="guard-sub">Claude chciał zmodyfikować plik objęty zakazem projektu. Zapis nie został wykonany.</div>
                      </div>
                    </div>
                    <div class="guard-rule-row">
                      <span class="pill is-amber">${ic("FileLock2")} Zakaz: Migracji nikt nie rusza</span>
                      <span class="pill">Przed krokiem · hamulec Deska</span>
                    </div>
                    <div class="guard-box">
                      <div class="guard-cmd">Edit: migrations/0014_users.sql</div>
                      <div class="cov-note">Pasuje do wzorca: <code>migrations/**</code></div>
                    </div>
                    <div class="guard-actions">
                      <button class="btn btn-primary" data-act="before-block">Zostaw zablokowane</button>
                      <button class="btn" data-act="before-once">Zezwól raz (ten krok)</button>
                      <button class="btn btn-quiet" data-act="focus-rule">Edytuj regułę</button>
                    </div>
                  </div>`
            }
          </div>
        </div>`;
    }

    if (state.scene === "after") {
      return `
        <div class="chat-head">
          <div class="chat-agent">
            ${av("codex")}
            <div>
              <div class="chat-agent-name">Codex · Porządki w schemacie bazy</div>
              <div class="chat-agent-meta">Sprawdzanie po turze · brak hooków przed krokiem</div>
            </div>
          </div>
          ${state.narrow ? `<button class="btn" data-act="toggle-panel">${ic("ShieldAlert")} Zakazy (${state.rules.filter(r => r.on).length})</button>` : ""}
        </div>
        <div class="chat-scroll">
          <div class="msg-user">Uporządkuj nazwy indeksów w projekcie i zaktualizuj dokumentację.</div>
          <div class="msg-agent">
            <div class="msg-agent-row">${av("codex")} <span>Codex</span> <span>· 13:31</span></div>
            <div class="msg-text">Zaktualizowałem <code>migrations/README.md</code> oraz poprawiłem nazwę indeksu w <code>migrations/0014_users.sql</code> i <code>db/schema.sql</code>.</div>
            ${
              state.afterDecision
                ? `<div class="guard-done">${ic("Check")} <span>${esc(state.afterDecision)}</span> <button class="btn btn-quiet" data-act="reset-after" style="margin-left:auto">Pokaż kartę ponownie</button></div>`
                : `<div class="guard-card is-rose">
                    <div class="guard-head">
                      <div class="guard-icon">${ic("OctagonX")}</div>
                      <div>
                        <div class="guard-title">Wykryto naruszenie po turze — nie cofnięto samo</div>
                        <div class="guard-sub">Codex nie obsługuje zatrzymywania przed krokiem. Desk sprawdził zmienione pliki po zakończeniu tury i niczego sam nie cofnął.</div>
                      </div>
                    </div>
                    <div class="guard-rule-row">
                      <span class="pill is-rose">${ic("FileLock2")} Zakaz: Migracji nikt nie rusza</span>
                      <span class="pill">Po turze · 2 pliki naruszone</span>
                    </div>
                    <div class="guard-box">
                      <div class="guard-file"><span>migrations/0014_users.sql</span><span class="guard-file-tag">zmieniony</span></div>
                      <div class="guard-file"><span>db/schema.sql</span><span class="guard-file-tag">zmieniony</span></div>
                      <div class="cov-note">Plik <code>migrations/README.md</code> pominięto (wyjątek reguły).</div>
                    </div>
                    <div class="guard-note">${ic("Info")} <span>Wybierz, co zrobić z tymi zmianami:</span></div>
                    <div class="guard-actions">
                      <button class="btn btn-primary" data-act="after-fix">Poproś agenta o poprawkę</button>
                      <button class="btn" data-act="after-diff">${ic("GitCompareArrows")} Pokaż różnice / cofnij ręcznie</button>
                      <button class="btn btn-quiet" data-act="after-once">Zezwól jednorazowo</button>
                    </div>
                  </div>`
            }
          </div>
        </div>`;
    }

    return `
      <div class="chat-head">
        <div class="chat-agent">
          ${av("antigravity")}
          <div>
            <div class="chat-agent-name">Antigravity · Nowy projekt</div>
            <div class="chat-agent-meta">Sprawdzanie po turze</div>
          </div>
        </div>
        ${state.narrow ? `<button class="btn" data-act="toggle-panel">${ic("ShieldAlert")} Zakazy</button>` : ""}
      </div>
      <div class="chat-scroll">
        <div class="empty-box" style="margin:auto">
          ${av("desk")}
          <div class="empty-title">Rozmowa gotowa</div>
          <div class="empty-desc">Dodaj pierwszy zakaz w panelu po prawej, aby obowiązywał każdego agenta w tym projekcie.</div>
        </div>
      </div>`;
  }

  function renderPanel() {
    const isEmpty = state.scene === "empty";
    const isError = state.scene === "error";
    const rules = isEmpty ? [] : state.rules;
    const proposals = isEmpty ? [] : state.proposals;
    const parsed = parseDraft(isError ? "rm -rf /tmp/test" : state.draft);

    return `
      <aside class="side-panel ${state.narrow && !state.panelOpen ? "is-hidden" : ""}">
        <div class="panel-tabs">
          <button class="panel-tab" type="button">${ic("Folder")} Pliki</button>
          <button class="panel-tab" type="button">${ic("BookOpen")} Pamięć</button>
          <button class="panel-tab is-on" type="button">${ic("ShieldAlert")} Zakazy <span class="pill">${rules.filter(r => r.on).length}</span></button>
          ${state.narrow ? `<button class="btn btn-quiet icon-btn" style="margin-left:auto" data-act="toggle-panel" title="Zamknij panel">${ic("X")}</button>` : ""}
        </div>

        <div class="panel-scroll">
          ${
            proposals.length > 0
              ? `<div>
                  <div class="sec-head">
                    <span class="sec-title">${ic("Clock")} Czeka na Twoje zatwierdzenie</span>
                    <span class="pill is-amber">${proposals.length}</span>
                  </div>
                  ${proposals
                    .map(
                      p => `
                    <div class="prop-card">
                      <div class="prop-meta">
                        <span class="prop-who">${av(p.agent)} <span>${esc(p.who)}</span></span>
                        <span class="pill is-amber">Propozycja</span>
                      </div>
                      <div class="prop-text">${esc(p.text)}</div>
                      <div class="prop-tech">
                        <div>Ścieżki: ${esc(p.pattern)}</div>
                        ${p.except ? `<div>Wyjątki: ${esc(p.except)}</div>` : ""}
                      </div>
                      <div class="cov-note">${esc(p.reason)}</div>
                      <div class="prop-actions">
                        <button class="btn btn-primary" data-act="approve-prop" data-id="${p.id}">${ic("Check")} Zatwierdź zakaz</button>
                        <button class="btn btn-quiet" data-act="reject-prop" data-id="${p.id}">${ic("X")} Odrzuć</button>
                      </div>
                    </div>`
                    )
                    .join("")}
                </div>`
              : ""
          }

          <div>
            <div class="sec-head">
              <span class="sec-title">${ic("Plus")} Dodaj zakaz słowami</span>
              <span class="cov-note">${ic("LockKeyhole")} Tylko w danych Deska</span>
            </div>
            <div class="add-box">
              <input class="add-input" id="draft-input" type="text" value="${esc(isError ? "rm -rf /tmp/test" : state.draft)}" placeholder="Np. migracji nikt nie rusza albo nikt nie robi force push" />
              ${
                parsed.error
                  ? `<div class="add-err" role="alert">${ic("TriangleAlert")} <span>${esc(parsed.error)}</span></div>`
                  : parsed.empty
                  ? `<div class="cov-note">Wpisz regułę po polsku — poniżej zobaczysz dokładny wzorzec techniczny przed zapisem.</div>`
                  : `<div class="add-preview">
                      <div class="add-preview-row"><span class="add-preview-k">Rodzaj</span><strong>${esc(parsed.kindLabel)}</strong></div>
                      <div class="add-preview-row"><span class="add-preview-k">Wzorzec</span><code>${esc(parsed.pattern)}</code></div>
                      ${parsed.except ? `<div class="add-preview-row"><span class="add-preview-k">Wyjątki</span><code>${esc(parsed.except)}</code></div>` : ""}
                      <div class="cov-note">${esc(parsed.scopeNote)}</div>
                    </div>`
              }
              <div style="display:flex;justify-content:flex-end;gap:8px">
                <button class="btn btn-primary" data-act="add-rule" ${parsed.error || parsed.empty ? "disabled" : ""}>${ic("Plus")} Zatwierdź i dodaj</button>
              </div>
            </div>
          </div>

          <div>
            <div class="sec-head">
              <span class="sec-title">${ic("ShieldCheck")} Aktywne zakazy projektu</span>
              <span class="pill">${rules.filter(r => r.on).length} / ${rules.length}</span>
            </div>
            ${
              rules.length === 0
                ? `<div class="empty-box">
                    ${av("desk")}
                    <div class="empty-title">Brak własnych zakazów</div>
                    <div class="empty-desc">Standardowy hamulec Deska nadal działa (wysyłka, płatności, publikacja, usuwanie). Tutaj dodasz reguły własne tego projektu.</div>
                  </div>`
                : `<div class="rule-list">
                    ${rules
                      .map(
                        r => `
                      <div class="rule-item ${r.on ? "" : "is-off"}">
                        <div class="rule-top">
                          <div class="rule-name">
                            ${ic(r.kind === "command" ? "Terminal" : "FileLock2")}
                            <span>${esc(r.name)}</span>
                          </div>
                          <div style="display:flex;align-items:center;gap:4px">
                            <button class="btn btn-quiet icon-btn" data-act="toggle-rule" data-id="${r.id}" title="${r.on ? "Wyłącz regułę" : "Włącz regułę"}">${ic(r.on ? "ShieldCheck" : "ShieldAlert")}</button>
                            <button class="btn btn-quiet btn-danger icon-btn" data-act="del-rule" data-id="${r.id}" title="Usuń regułę">${ic("Trash2")}</button>
                          </div>
                        </div>
                        <div class="rule-pattern">
                          ${esc(r.pattern)}${r.except ? ` · wyjątki: ${esc(r.except)}` : ""}
                        </div>
                        <div class="rule-foot">
                          <span>${r.kind === "command" ? "Polecenie · tylko przed krokiem" : "Zmiana pliku · przed krokiem i po turze"}</span>
                          <span>${r.hits > 0 ? `Zatrzymało: ${r.hits}` : "Bez naruszeń"}</span>
                        </div>
                      </div>`
                      )
                      .join("")}
                  </div>`
            }
          </div>

          <div>
            <div class="sec-head">
              <span class="sec-title">${ic("Info")} Jak działają u każdego agenta</span>
            </div>
            <div class="cov-card">
              <div class="cov-row">
                <div class="cov-who">${av("claude")} <span>Claude</span></div>
                <span class="pill is-emerald">Przed krokiem · wszędzie</span>
              </div>
              <div class="cov-row">
                <div class="cov-who">${av("opencode")} ${av("mistral")} <span>OpenCode, Mistral Vibe</span></div>
                <span class="pill is-emerald">Przed krokiem · w czacie</span>
              </div>
              <div class="cov-row">
                <div class="cov-who">${av("codex")} ${av("antigravity")} <span>Codex, Antigravity</span></div>
                <span class="pill is-amber">Po turze · ostrzeżenie</span>
              </div>
              <div class="cov-note">Agenci bez hooków nie mogą być zatrzymani przed krokiem. Desk sprawdza ich zmiany po turze i niczego sam nie cofa.</div>
            </div>
          </div>
        </div>
      </aside>`;
  }

  function renderHtml() {
    return `
      <div class="demo-bar">
        <div class="demo-bar-group">
          <span class="demo-title">${ic("ShieldAlert")} Makieta: Własne zakazy projektu</span>
          <button class="btn ${state.scene === "before" ? "is-on" : ""}" data-act="scene" data-val="before">Przed krokiem (Claude)</button>
          <button class="btn ${state.scene === "after" ? "is-on" : ""}" data-act="scene" data-val="after">Po turze (Codex)</button>
          <button class="btn ${state.scene === "empty" ? "is-on" : ""}" data-act="scene" data-val="empty">Stan pusty</button>
          <button class="btn ${state.scene === "error" ? "is-on" : ""}" data-act="scene" data-val="error">Błąd walidacji</button>
        </div>
        <div class="demo-bar-group">
          <button class="btn ${!state.narrow ? "is-on" : ""}" data-act="size" data-val="wide">${ic("Monitor")} Standard</button>
          <button class="btn ${state.narrow ? "is-on" : ""}" data-act="size" data-val="narrow">800 × 500</button>
          <button class="btn" data-act="theme">${ic(state.theme === "zorza" ? "Sun" : "Moon")} ${state.theme === "zorza" ? "Jasny" : "Ciemny"}</button>
        </div>
      </div>
      <div class="demo-stage">
        <div class="desk-win ${state.narrow ? "is-narrow" : ""}">
          <div class="win-top">
            <div class="win-dots"><span class="win-dot"></span><span class="win-dot"></span><span class="win-dot"></span></div>
            <div class="win-path">${ic("GitBranch")} <span>sklep-api</span> <span>·</span> <span>prywatne zakazy projektu (poza repo)</span></div>
            <div style="font-size:11px;color:var(--fg-subtle)">${state.narrow ? "800×500" : "1240×740"}</div>
          </div>
          <div class="win-body">
            <main class="chat-col">${renderChat()}</main>
            ${renderPanel()}
            ${state.toast ? `<div class="toast-bar">${ic("Check")} <span>${esc(state.toast)}</span></div>` : ""}
          </div>
        </div>
      </div>`;
  }

  if (staticOnly) return renderHtml();

  let toastTimer = null;
  function showToast(msg) {
    state.toast = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      state.toast = "";
      mount();
    }, 2600);
  }

  function mount() {
    document.documentElement.setAttribute("data-theme", state.theme);
    document.body.innerHTML = renderHtml();
    const input = document.getElementById("draft-input");
    if (input) {
      input.addEventListener("input", e => {
        state.draft = e.target.value;
        if (state.scene === "error") state.scene = "before";
        const pos = input.selectionStart;
        mount();
        const next = document.getElementById("draft-input");
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      });
    }
    document.body.querySelectorAll("[data-act]").forEach(el => {
      el.addEventListener("click", () => {
        const act = el.getAttribute("data-act");
        const val = el.getAttribute("data-val");
        const id = el.getAttribute("data-id");
        if (act === "scene") {
          state.scene = val;
        } else if (act === "size") {
          state.narrow = val === "narrow";
          state.panelOpen = !state.narrow;
        } else if (act === "theme") {
          state.theme = state.theme === "zorza" ? "papier" : "zorza";
        } else if (act === "toggle-panel") {
          state.panelOpen = !state.panelOpen;
        } else if (act === "approve-prop") {
          const p = state.proposals.find(x => x.id === id);
          if (p) {
            state.rules.unshift({ id: "r" + Date.now(), name: p.text, kind: p.kind, pattern: p.pattern, except: p.except, on: true, hits: 0 });
            state.proposals = state.proposals.filter(x => x.id !== id);
            showToast("Zakaz zatwierdzony i zapisany w danych Deska.");
          }
        } else if (act === "reject-prop") {
          state.proposals = state.proposals.filter(x => x.id !== id);
          showToast("Propozycja odrzucona.");
        } else if (act === "add-rule") {
          const parsed = parseDraft(state.draft);
          if (!parsed.error && !parsed.empty) {
            state.rules.unshift({ id: "r" + Date.now(), name: state.draft.trim(), kind: parsed.kind, pattern: parsed.pattern, except: parsed.except, on: true, hits: 0 });
            state.draft = "";
            if (state.scene === "empty") state.scene = "before";
            showToast("Dodano nowy zakaz projektu.");
          }
        } else if (act === "toggle-rule") {
          const r = state.rules.find(x => x.id === id);
          if (r) {
            r.on = !r.on;
            showToast(r.on ? "Zakaz włączony." : "Zakaz wyłączony.");
          }
        } else if (act === "del-rule") {
          state.rules = state.rules.filter(x => x.id !== id);
          showToast("Zakaz usunięty.");
        } else if (act === "before-block") {
          state.beforeDecision = "Zostawiono zablokowane. Claude otrzymał odmowę z nazwą zakazu.";
        } else if (act === "before-once") {
          state.beforeDecision = "Zezwolono jednorazowo na ten krok (reguła pozostaje aktywna).";
        } else if (act === "reset-before") {
          state.beforeDecision = null;
        } else if (act === "after-fix") {
          state.afterDecision = "Wysłano do Codexa prośbę o cofnięcie zmian w 2 naruszonych plikach.";
        } else if (act === "after-diff") {
          showToast("Otwarto podgląd różnic Git dla 2 plików.");
        } else if (act === "after-once") {
          state.afterDecision = "Zatwierdzono jednorazowo dla tej tury. Pliki pozostają zmienione.";
        } else if (act === "reset-after") {
          state.afterDecision = null;
        } else if (act === "focus-rule") {
          state.panelOpen = true;
          showToast("Przejście do reguły „Migracji nikt nie rusza”.");
        }
        mount();
      });
    });
  }

  mount();
}
