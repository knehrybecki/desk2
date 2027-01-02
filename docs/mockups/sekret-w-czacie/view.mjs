// Klikalna makieta: Sekret w czacie (/secret i menu załączników).
export function prototype(A, staticOnly) {
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const state = {
    theme: "zorza",
    viewport: "desktop", // desktop | narrow | phone
    draft: "",
    plusOpen: false,
    slashOpen: false,
    detectBanner: null, // { kind, suggestedName, raw }
    dialog: null, // { name, value, showValue, errorName, errorValue, saveError, fromPaste }
    toast: "",
    draftSecrets: [
      { id: "sec_draft_1", name: "STRIPE_TEST_KEY", ttl: "24h" },
    ],
    messages: [
      {
        id: "m1",
        role: "user",
        time: "13:18",
        text: "Sprawdź proszę połączenie z API płatności i uruchom test webhooka.",
        secrets: [
          { id: "sec_1", name: "STRIPE_WEBHOOK_SECRET", status: "active", ttl: "23h 54m" },
        ],
      },
      {
        id: "m2",
        role: "agent",
        time: "13:19",
        text: "Odczytałem klucz z prywatnego pliku przekazanego przez Desk i uruchomiłem test podpisu. Webhook odpowiada poprawnie (HTTP 200). Wartość sekretu nie została wypisana ani zapisana w projekcie.",
      },
      {
        id: "m3",
        role: "user",
        time: "Wczoraj",
        text: "Zaloguj się do środowiska testowego i sprawdź logi kolejki.",
        secrets: [
          { id: "sec_old", name: "STAGING_API_TOKEN", status: "expired", ttl: "Wygasł po 24h" },
        ],
      },
    ],
  };

  function detectKeyInText(text) {
    const m = text.match(/\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})\b/);
    if (!m) return null;
    const raw = m[1];
    const suggestedName = raw.startsWith("sk-") ? "OPENAI_API_KEY" : raw.startsWith("ghp_") ? "GITHUB_TOKEN" : "GOOGLE_API_KEY";
    return { raw, suggestedName };
  }

  function renderPill(sec, mode) {
    const expired = sec.status === "expired";
    const revoked = sec.status === "revoked";
    const cls = revoked ? "is-revoked" : expired ? "is-expired" : "";
    const icon = (revoked || expired) ? A.LockOpen : A.LockKeyhole;
    const meta = mode === "draft"
      ? "tylko lokalnie · 24h"
      : revoked ? "Usunięto" : expired ? "Wygasł (24h)" : `wygasa za ${sec.ttl}`;
    const action = mode === "draft"
      ? `<button type="button" class="secret-act is-danger" data-act="remove-draft" data-id="${esc(sec.id)}" title="Usuń sekret i plik z dysku" aria-label="Usuń ${esc(sec.name)}">${A.X}</button>`
      : (!revoked && !expired)
        ? `<button type="button" class="secret-act is-danger" data-act="revoke-sent" data-id="${esc(sec.id)}" title="Usuń plik sekretu natychmiast">Usuń teraz</button>`
        : "";
    return `<span class="secret-pill ${cls}">
      <span class="ic ic-lock">${icon}</span>
      <span class="s-name mono">${esc(sec.name)}</span>
      <span class="s-meta tnum">· ${esc(meta)}</span>
      ${action}
    </span>`;
  }

  function renderDialog() {
    const d = state.dialog;
    if (!d) return "";
    return `<div class="dlg-scrim" data-act="close-dialog-scrim">
      <div class="dlg-card" role="dialog" aria-modal="true" aria-labelledby="dlg-secret-title">
        <div class="dlg-head">
          <div class="dlg-head-l">
            <div class="dlg-icon">${A.LockKeyhole}</div>
            <h2 class="dlg-title" id="dlg-secret-title">Dodaj sekret dla agenta</h2>
          </div>
          <button type="button" class="btn btn-quiet" data-act="close-dialog" aria-label="Zamknij">${A.X}</button>
        </div>
        <div class="dlg-body">
          ${d.saveError ? `<div class="dlg-alert" role="alert"><span class="ic">${A.TriangleAlert}</span><div><strong>Nie udało się zapisać pliku sekretu.</strong><br>${esc(d.saveError)}</div></div>` : ""}
          <div class="fld-group">
            <label class="fld-label" for="sec-name">Nazwa (widoczna w czacie)</label>
            <input id="sec-name" class="fld-input mono" data-bind="name" value="${esc(d.name)}" placeholder="np. STRIPE_TEST_KEY" aria-invalid="${d.errorName ? "true" : "false"}">
            ${d.errorName ? `<div class="fld-err" role="alert">${A.TriangleAlert} ${esc(d.errorName)}</div>` : ""}
          </div>
          <div class="fld-group">
            <label class="fld-label" for="sec-val">Wartość (zasłonięta, nigdy nie trafia do czatu)</label>
            <div class="fld-wrap">
              <input id="sec-val" class="fld-input mono" type="${d.showValue ? "text" : "password"}" data-bind="value" value="${esc(d.value)}" placeholder="Wklej hasło lub klucz API" style="padding-right:36px" aria-invalid="${d.errorValue ? "true" : "false"}">
              <button type="button" class="fld-eye" data-act="toggle-eye" aria-label="${d.showValue ? "Ukryj wartość" : "Pokaż wartość"}">${d.showValue ? A.EyeOff : A.Eye}</button>
            </div>
            ${d.errorValue ? `<div class="fld-err" role="alert">${A.TriangleAlert} ${esc(d.errorValue)}</div>` : ""}
          </div>
          <div class="dlg-info">
            <span class="ic">${A.ShieldCheck}</span>
            <div>Wartość zostanie zapisana w prywatnym pliku poza folderem projektu (<span class="mono">0600</span> / ACL właściciela). Nie trafi do historii rozmowy ani chmury modelu. Plik zniknie sam po <strong>24 godzinach</strong> albo po usunięciu znaczka.</div>
          </div>
        </div>
        <div class="dlg-foot">
          <button type="button" class="btn btn-quiet" data-act="sim-save-error" title="Pokaż stan błędu zapisu">Symuluj błąd</button>
          <div class="dlg-foot-r">
            <button type="button" class="btn btn-quiet" data-act="close-dialog">Anuluj</button>
            <button type="button" class="btn btn-primary" data-act="submit-secret">Dodaj sekret</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderPlusMenu() {
    if (!state.plusOpen) return "";
    if (state.viewport === "phone") {
      return `<div class="sheet-scrim" data-act="close-plus">
        <div class="phone-sheet" role="dialog" aria-label="Dodaj do wiadomości">
          <div class="sheet-handle"></div>
          <button type="button" class="sheet-item" data-act="open-secret-dialog"><span class="ic" style="color:var(--accent)">${A.LockKeyhole}</span><span>Sekret / hasło <span class="pop-item-note">· znika po 24h</span></span></button>
          <button type="button" class="sheet-item" data-act="close-plus"><span class="ic">${A.Image}</span><span>Zdjęcie z galerii</span></button>
          <button type="button" class="sheet-item" data-act="close-plus"><span class="ic">${A.Camera}</span><span>Zrób zdjęcie</span></button>
          <button type="button" class="sheet-item" data-act="close-plus"><span class="ic">${A.Paperclip}</span><span>Plik</span></button>
        </div>
      </div>`;
    }
    return `<div class="pop-menu" role="menu" aria-label="Dodaj">
      <div class="pop-head">Dodaj</div>
      <button type="button" class="pop-item" role="menuitem" data-act="close-plus">
        <span class="pop-item-l"><span class="ic">${A.Paperclip}</span><span>Załącznik</span></span>
      </button>
      <button type="button" class="pop-item is-selected" role="menuitem" data-act="open-secret-dialog">
        <span class="pop-item-l"><span class="ic" style="color:var(--accent)">${A.LockKeyhole}</span><span>Sekret / hasło</span></span>
        <span class="kbd-tag mono">/secret</span>
      </button>
      <div class="pop-head">Plik · @</div>
      <button type="button" class="pop-item" role="menuitem" data-act="close-plus">
        <span class="pop-item-l mono"><span class="ic">${A.FileText}</span><span>src/payments/webhook.ts</span></span>
      </button>
    </div>`;
  }

  function renderSlashMenu() {
    if (!state.slashOpen) return "";
    return `<div class="pop-menu" role="listbox" aria-label="Komendy">
      <div class="pop-head">Komendy Deska</div>
      <button type="button" class="pop-item is-selected" role="option" aria-selected="true" data-act="open-secret-dialog">
        <span class="pop-item-l">
          <span class="ic" style="color:var(--accent)">${A.LockKeyhole}</span>
          <span><strong class="mono">/secret</strong> <span class="pop-item-note">— przekaż hasło lub klucz poza historią czatu</span></span>
        </span>
      </button>
    </div>`;
  }

  function render() {
    const isPhone = state.viewport === "phone";
    const isNarrow = state.viewport === "narrow";
    const frameCls = isPhone ? "is-phone" : isNarrow ? "is-narrow" : "";
    const canSend = state.draft.trim().length > 0 || state.draftSecrets.length > 0;

    return `<div class="mk-shell">
      <header class="mk-bar">
        <span class="mk-title">Makieta: Sekret w czacie (/secret)</span>
        <span class="mk-sep"></span>
        <div class="mk-group" role="group" aria-label="Widok">
          <button type="button" class="btn ${state.viewport === "desktop" ? "btn-primary" : "btn-ghost"}" data-act="vp" data-v="desktop"><span class="ic">${A.Monitor}</span> Komputer</button>
          <button type="button" class="btn ${isNarrow ? "btn-primary" : "btn-ghost"}" data-act="vp" data-v="narrow"><span class="ic">${A.Columns2}</span> 800×500</button>
          <button type="button" class="btn ${isPhone ? "btn-primary" : "btn-ghost"}" data-act="vp" data-v="phone"><span class="ic">${A.Smartphone}</span> Telefon</button>
        </div>
        <span class="mk-sep"></span>
        <div class="mk-group" role="group" aria-label="Motyw">
          <button type="button" class="btn ${state.theme === "zorza" ? "btn-primary" : "btn-ghost"}" data-act="theme" data-v="zorza"><span class="ic">${A.Moon}</span> Ciemny</button>
          <button type="button" class="btn ${state.theme === "light" ? "btn-primary" : "btn-ghost"}" data-act="theme" data-v="light"><span class="ic">${A.Sun}</span> Jasny</button>
        </div>
        <span class="mk-sep"></span>
        <div class="mk-group" role="group" aria-label="Scenariusze">
          <button type="button" class="btn btn-ghost" data-act="scene-plus">Menu + Dodaj</button>
          <button type="button" class="btn btn-ghost" data-act="scene-slash">Wpisz /secret</button>
          <button type="button" class="btn btn-ghost" data-act="scene-paste">Wklej klucz</button>
          <button type="button" class="btn btn-ghost" data-act="scene-error">Błąd zapisu</button>
        </div>
      </header>

      <main class="mk-stage">
        <section class="app-frame ${frameCls}" aria-label="Podgląd Deska">
          <div class="chat-head">
            <div class="chat-head-left">
              ${A.claude}
              <span class="chat-head-name">Płatności i webhooki</span>
              ${isPhone ? "" : `<span class="chat-head-sub">· Claude · Edycja</span>`}
            </div>
            <span class="chat-head-sub mono">desk_2.0</span>
          </div>

          ${state.toast ? `<div class="mk-toast" role="status"><span class="ic">${A.Check}</span><span>${esc(state.toast)}</span></div>` : ""}

          <div class="chat-body">
            ${state.messages.map(m => m.role === "user" ? `
              <div class="msg-user-wrap">
                ${m.secrets?.length ? `<div class="secret-row">${m.secrets.map(s => renderPill(s, "sent")).join("")}</div>` : ""}
                <div class="msg-user">${esc(m.text)}</div>
                <span class="msg-time tnum">${esc(m.time)}</span>
              </div>
            ` : `
              <div class="msg-agent">
                ${A.claude}
                <div class="msg-agent-body">
                  <div class="msg-agent-meta"><strong>Claude</strong><span class="tnum">${esc(m.time)}</span></div>
                  <div>${esc(m.text)}</div>
                </div>
              </div>
            `).join("")}
          </div>

          ${state.detectBanner ? `
            <div class="detect-bar" role="status">
              <div class="detect-left">
                <span class="ic">${A.KeyRound}</span>
                <div class="detect-text">
                  <span class="detect-title">Wykryto klucz — zapisać prywatnie?</span>
                  <span class="detect-sub">Wklejona wartość wygląda na klucz (<span class="mono">${esc(state.detectBanner.suggestedName)}</span>). Zapisanie jej prywatnie usunie ją z treści czatu.</span>
                </div>
              </div>
              <div class="detect-actions">
                <button type="button" class="btn btn-primary" data-act="convert-pasted">Zapisz prywatnie</button>
                <button type="button" class="btn btn-quiet" data-act="dismiss-detect">Zostaw w tekście</button>
              </div>
            </div>
          ` : ""}

          <div class="composer-zone">
            ${renderPlusMenu()}
            ${renderSlashMenu()}
            <div class="composer-box">
              ${state.draftSecrets.length ? `<div class="secret-row">${state.draftSecrets.map(s => renderPill(s, "draft")).join("")}</div>` : ""}
              <textarea class="composer-input" data-bind="draft" rows="${isNarrow ? 1 : 2}" placeholder="Napisz wiadomość, @ plik albo /secret…">${esc(state.draft)}</textarea>
              <div class="composer-tools">
                <button type="button" class="ctool-btn" data-act="toggle-plus" aria-expanded="${state.plusOpen ? "true" : "false"}" aria-label="Dodaj plik lub sekret">
                  <span class="ic">${A.Plus}</span>${isPhone ? "" : `<span>Dodaj</span>`}
                </button>
                ${isPhone ? "" : `<button type="button" class="ctool-btn" data-act="open-secret-dialog" title="Dodaj sekret (/secret)">
                  <span class="ic">${A.LockKeyhole}</span><span>/secret</span>
                </button>`}
                <span class="composer-grow"></span>
                <button type="button" class="send-btn" data-act="send" ${canSend ? "" : "disabled"} aria-label="Wyślij">
                  ${isPhone ? `<span class="ic">${A.ArrowUp}</span>` : `<span>Wyślij</span><span class="ic">${A.Send}</span>`}
                </button>
              </div>
            </div>
          </div>

          ${renderDialog()}
        </section>
      </main>
    </div>`;
  }

  if (staticOnly) return render();

  let toastTimer = null;
  function flash(msg) {
    state.toast = msg;
    draw();
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { state.toast = ""; draw(); }, 2600);
  }

  function openDialog(opts = {}) {
    state.plusOpen = false;
    state.slashOpen = false;
    state.dialog = {
      name: opts.name || "",
      value: opts.value || "",
      showValue: false,
      errorName: "",
      errorValue: "",
      saveError: opts.saveError || "",
      fromPaste: Boolean(opts.fromPaste),
    };
    draw();
  }

  function draw() {
    document.documentElement.setAttribute("data-theme", state.theme);
    const active = document.activeElement?.getAttribute("data-bind");
    const pos = document.activeElement?.selectionStart;
    document.body.innerHTML = render();
    if (active) {
      const el = document.querySelector(`[data-bind="${active}"]`);
      if (el) {
        el.focus();
        if (typeof pos === "number" && el.setSelectionRange) el.setSelectionRange(pos, pos);
      }
    }
  }

  document.body.addEventListener("input", e => {
    const bind = e.target.getAttribute("data-bind");
    if (!bind) return;
    const val = e.target.value;
    if (bind === "draft") {
      state.draft = val;
      state.slashOpen = /^\/s(e(c(r(et?)?)?)?)?$/i.test(val.trim());
      const found = detectKeyInText(val);
      if (found && !state.detectBanner) {
        state.detectBanner = found;
        draw();
        return;
      }
      if (!found && state.detectBanner) {
        state.detectBanner = null;
        draw();
        return;
      }
      if (state.slashOpen !== Boolean(document.querySelector(".pop-menu[role='listbox']"))) draw();
    } else if (state.dialog) {
      state.dialog[bind] = val;
      if (bind === "name") state.dialog.errorName = "";
      if (bind === "value") state.dialog.errorValue = "";
    }
  });

  document.body.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      if (state.dialog) { state.dialog = null; draw(); }
      else if (state.plusOpen || state.slashOpen) { state.plusOpen = false; state.slashOpen = false; draw(); }
    }
    if (e.key === "Enter" && e.target.getAttribute("data-bind") === "draft" && state.slashOpen) {
      e.preventDefault();
      state.draft = "";
      openDialog();
    }
  });

  document.body.addEventListener("click", e => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const act = btn.getAttribute("data-act");
    if (act === "vp") { state.viewport = btn.getAttribute("data-v"); state.plusOpen = false; draw(); }
    else if (act === "theme") { state.theme = btn.getAttribute("data-v"); draw(); }
    else if (act === "toggle-plus") { state.plusOpen = !state.plusOpen; state.slashOpen = false; draw(); }
    else if (act === "close-plus") { if (e.target === btn || btn.tagName === "BUTTON") { state.plusOpen = false; draw(); } }
    else if (act === "open-secret-dialog") { if (state.slashOpen) state.draft = ""; openDialog(); }
    else if (act === "close-dialog") { state.dialog = null; draw(); }
    else if (act === "close-dialog-scrim") { if (e.target === btn) { state.dialog = null; draw(); } }
    else if (act === "toggle-eye" && state.dialog) { state.dialog.showValue = !state.dialog.showValue; draw(); }
    else if (act === "sim-save-error" && state.dialog) {
      state.dialog.saveError = "Brak uprawnień do zapisu w katalogu chat-secrets/ (EACCES). Wartość nie została wysłana.";
      draw();
    }
    else if (act === "submit-secret" && state.dialog) {
      const name = state.dialog.name.trim();
      const value = state.dialog.value.trim();
      state.dialog.errorName = name ? "" : "Podaj nazwę sekretu (np. STRIPE_TEST_KEY).";
      state.dialog.errorValue = value ? "" : "Wklej wartość sekretu.";
      if (!name || !value) { draw(); return; }
      if (state.dialog.fromPaste && state.detectBanner) {
        state.draft = state.draft.replace(state.detectBanner.raw, "").replace(/\s{2,}/g, " ").trim();
        state.detectBanner = null;
      }
      state.draftSecrets.push({ id: "sec_" + Date.now(), name, ttl: "24h" });
      state.dialog = null;
      flash(`Zapisano prywatnie: ${name} (plik wygaśnie za 24h)`);
    }
    else if (act === "remove-draft") {
      const id = btn.getAttribute("data-id");
      state.draftSecrets = state.draftSecrets.filter(s => s.id !== id);
      flash("Usunięto sekret i plik z dysku");
    }
    else if (act === "revoke-sent") {
      const id = btn.getAttribute("data-id");
      for (const m of state.messages) {
        for (const s of (m.secrets || [])) {
          if (s.id === id) s.status = "revoked";
        }
      }
      flash("Plik sekretu został natychmiast usunięty z dysku");
    }
    else if (act === "dismiss-detect") { state.detectBanner = null; draw(); }
    else if (act === "convert-pasted" && state.detectBanner) {
      openDialog({ name: state.detectBanner.suggestedName, value: state.detectBanner.raw, fromPaste: true });
    }
    else if (act === "send") {
      if (!state.draft.trim() && !state.draftSecrets.length) return;
      state.messages.push({
        id: "m_" + Date.now(),
        role: "user",
        time: "Teraz",
        text: state.draft.trim() || "Przekazuję sekret do zadania.",
        secrets: state.draftSecrets.map(s => ({ ...s, status: "active", ttl: "23h 59m" })),
      });
      state.draft = "";
      state.draftSecrets = [];
      state.detectBanner = null;
      state.slashOpen = false;
      draw();
    }
    else if (act === "scene-plus") { state.dialog = null; state.slashOpen = false; state.plusOpen = true; draw(); }
    else if (act === "scene-slash") { state.dialog = null; state.plusOpen = false; state.draft = "/sec"; state.slashOpen = true; draw(); }
    else if (act === "scene-paste") {
      state.dialog = null; state.plusOpen = false; state.slashOpen = false;
      const demoKey = ["sk", "proj", "9a8b7c6d5e4f3a2b1c0d"].join("-");
      state.draft = `Użyj tego klucza do testu: ${demoKey}`;
      state.detectBanner = detectKeyInText(state.draft);
      draw();
    }
    else if (act === "scene-error") {
      openDialog({ name: "OPENAI_API_KEY", value: ["sk", "proj", "9a8b7c6d5e4f3a2b1c0d"].join("-"), saveError: "Brak uprawnień do zapisu w katalogu chat-secrets/ (EACCES). Wartość nie została wysłana." });
    }
  });

  draw();
}
