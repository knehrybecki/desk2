// @ts-nocheck -- logic ported from Opcje.dc.html (mockup runtime contract); "Ogólne" lives in routes/settings.tsx. Data and actions come from props (routes/settings.tsx).
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { DCLogic } from "@/dc/logic";
import { comboSignature, defaultCombo, OPTION_KEYS } from "@/lib/keys";
import { fmtKey } from "@/lib/platform";
import { formatMcpTodayUsage } from "../mcpModel";

export { OPTION_KEYS };
const AGENT_ART = { claude: 'claude', codex: 'codex', gemini: 'gemini', grok: 'grok', opencode: 'opencode', aider: 'aider', cursor: 'cursor' };
const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'opencode', shell: 'shell', aider: 'aider', cursor: 'Cursor' };
const PERM_DEFAULTS = [
  { id: 'ask', name: 'Pytaj o zgodę', hint: 'Agent pyta przed każdą zmianą pliku i poleceniem.' },
  { id: 'edits', name: 'Edytuj bez pytania', hint: 'Zmienia pliki sam, o polecenia w terminalu pyta.' },
  { id: 'yolo', name: 'YOLO', hint: 'Agent robi wszystko bez pytania. Zalecane tylko w worktree.' }
];
export const RELEASES_URL = 'https://github.com/knehrybecki/desk2/releases';

function formatSessionEntry(session) {
  const folder = String(session.path || '').split(/[\\/]/).filter(Boolean).pop() || session.path || session.slug;
  const agent = AGENT_NAME[session.agent] || session.agent || 'agent';
  return {
    slug: session.slug,
    label: `${agent} · ${folder} (${session.slug})`,
  };
}

function mergeUniqueSessions(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const session of list || []) {
      if (!session || !session.slug || seen.has(session.slug)) continue;
      seen.add(session.slug);
      out.push(session);
    }
  }
  return out;
}

function splitNotesLines(notes) {
  if (!notes || typeof notes !== 'string') return [];
  return notes.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function optionCombo(e) {
  const special = { ' ': 'Spacja', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '↵', Backspace: '⌫', Escape: '⎋' };
  let key = special[e.key] || e.key;
  // Option can produce a composed symbol instead of the letter on the key.
  if ((e.altKey || key === 'Dead') && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  if (e.code === 'Backquote') key = '`';
  if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  if (key.length === 1) key = key.toUpperCase();
  return (e.metaKey ? '⌘' : '') + (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? '⌥' : '') + (e.shiftKey ? '⇧' : '') + key;
}

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    // Local-only (TODO(backend)): default permission mode, computer use, orchestration, agent leader.
    this.state = {
      permDefault: isBrowserPreview() ? 'yolo' : '', browserUse: isBrowserPreview(), browserSkill: false, cookies: false, computerUse: false, fnTalk: isBrowserPreview(),
      computerAsk: isBrowserPreview(), computerPause: isBrowserPreview(), orchSkill: false, nestLimit: isBrowserPreview() ? 4 : "", autoClose: isBrowserPreview(), coordApprove: false,
      speedRaw: undefined, mcpLimitRaw: undefined, editing: -1, invalid: -1, keyError: '', leader: isBrowserPreview() ? 'claude' : '', adding: false, name: '', command: '', agentError: '',
      installing: {}, query: '', preview: true, update: 'idle', found: null, confirmSessionList: null, unavailableReason: '', releasesUrl: RELEASES_URL
    };
  }
  keysOf() { return this.props.keys || {}; }
  comboOf(id, initial) { const k = this.keysOf()[id]; return k === undefined ? initial : k; }
  changeKey(index, combo) {
    const [id] = OPTION_KEYS[index];
    const initial = defaultCombo(id);
    const sig = combo ? comboSignature(combo) : null;
    const taken = sig ? OPTION_KEYS.findIndex(([otherId], i) => {
      if (i === index) return false;
      const other = this.comboOf(otherId, defaultCombo(otherId));
      return other && comboSignature(other) === sig;
    }) : -1;
    let error = '';
    if (['⌘C','⌘V','⌘Z'].includes(combo) || /^⌘[1-9]$/.test(combo)) error = this.tr('{combo} jest zarezerwowany.', { combo });
    else if (taken >= 0) error = this.tr('{combo} jest już zajęty: {name}', { combo, name: this.tr(OPTION_KEYS[taken][1]) });
    if (error) { this.setState({ invalid: index, keyError: error }); return; }
    Promise.resolve(this.props.actions.setKey(id, combo === initial ? null : combo))
      .catch((e) => this.setState({ invalid: index, keyError: String(e) }));
    this.setState({ editing: -1, invalid: -1, keyError: '' });
  }
  captureKey(index, e) {
    if (this.state.editing !== index) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { this.setState({ editing: -1, invalid: -1, keyError: '' }); return; }
    if (e.repeat || ['Meta','Alt','Shift','Control','AltGraph','CapsLock','Unidentified'].includes(e.key)) return;
    this.changeKey(index, optionCombo(e));
  }
  unavailable() { this.props.toast?.(this.tr(nativePl["native.unavailable"])); }
  installOrchSkill() {
    if (!isBrowserPreview()) { this.unavailable(); return; }
    this.setState({ orchSkill: true });
    (this.props.toast || (() => {}))(this.tr('Zainstalowano skill orkiestracji. Agenci widzą go po ponownym starcie sesji.'));
  }
  async addAgent() {
    const name = this.state.name.trim().toLowerCase(), command = this.state.command.trim();
    if (!name || !command) { this.setState({ agentError: this.tr('Podaj nazwę i komendę.') }); return; }
    if ((this.props.agents || []).some(agent => agent.id.toLowerCase() === name)) {
      this.setState({ agentError: this.tr('Agent o tej nazwie jest już na liście.') });
      return;
    }
    try { await this.props.actions.addAgent(name, command); }
    catch (e) { this.setState({ agentError: String(e) }); return; }
    this.setState({ name: '', command: '', adding: false, agentError: '' });
  }
  renderVals() {
    const go = this.props.go || (() => {});
    const toast = this.props.toast || (() => {});
    const actions = this.props.actions;
    const layout = this.props.layout || {};
    const s = this.state, p = this.props;
    const set = patch => () => !isBrowserPreview() && 'leader' in patch ? this.unavailable() : this.setState(patch);
    const toggle = key => () => !isBrowserPreview() && ['computerUse','computerAsk','computerPause','fnTalk','autoClose','coordApprove'].includes(key) ? this.unavailable() : this.setState(prev => ({ [key]: !prev[key] }));
    const input = (key, extra) => e => this.setState({ [key]: e.target.value, ...extra });
    const numberField = (key, min, max, disabled, current, commit) => {
      const bound = n => Math.max(min, Math.min(max, Math.round(Number(n) || 0)));
      const value = bound(current);
      const rawKey = key + 'Raw';
      return {
        value, raw: s[rawKey] === undefined ? current : s[rawKey], atMin: disabled || value <= min, atMax: disabled || value >= max,
        type: e => this.setState({ [rawKey]: e.target.value }),
        finish: () => { commit(bound(s[rawKey] === undefined ? current : s[rawKey])); this.setState({ [rawKey]: undefined }); },
        up: () => commit(bound(value + 1)), down: () => commit(bound(value - 1))
      };
    };
    const tab = this.props.tab;
    const is = {};
    ['general','dropdown','shortcuts','agents','browser','orchestration','projects','coffee','updates','privacy'].forEach(id => { is[id] = tab === id; });
    const bindings = OPTION_KEYS.map(([id, name], i) => {
      const initial = defaultCombo(id);
      const editing = i === s.editing, combo = this.comboOf(id, initial), changed = combo !== initial;
      const label = this.tr(name);
      const shown = combo ? fmtKey(combo) : this.tr('brak');
      return {
        name: label, editing, changed, display: editing ? this.tr('naciśnij…') : shown,
        label: label + ' · ' + (editing ? this.tr('naciśnij…') : shown),
        error: s.invalid === i ? s.keyError : '',
        edit: e => {
          e.currentTarget.focus();
          this.setState({ editing: editing ? -1 : i, invalid: -1, keyError: '' });
        },
        leave: () => { if (this.state.editing === i) this.setState({ editing: -1, invalid: -1, keyError: '' }); },
        capture: e => this.captureKey(i, e),
        disabled: !changed && !editing, resetLabel: this.tr('Przywróć {name} · {combo}', { name: label, combo: initial ? fmtKey(initial) : this.tr('brak') }),
        reset: () => this.changeKey(i, initial)
      };
    });
    const cancelAgent = set({ adding: false, name: '', command: '', agentError: '' });
    const agentRows = (p.agents || []).map(a => {
      const installing = !!s.installing[a.id];
      const missing = !a.installed && !installing;
      return {
        name: AGENT_NAME[a.id] || a.id, command: a.command || '$SHELL', art: AGENT_ART[a.id] || 'shell',
        leader: s.leader === a.id, leaderLabel: this.tr('Lider · {name}', { name: AGENT_NAME[a.id] || a.id }), pick: set({ leader: a.id }),
        ready: a.installed && !installing, missing, installing, unavailable: !a.installed,
        installLabel: this.tr('Zainstaluj {name}', { name: AGENT_NAME[a.id] || a.id }),
        // The first tile of a missing agent runs its official installer (backend: open_session).
        install: async () => {
          this.setState(prev => ({ installing: { ...prev.installing, [a.id]: true } }));
          try { await actions.installAgent(a.id); } catch (e) { toast(String(e)); }
          this.setState(prev => ({ installing: { ...prev.installing, [a.id]: false } }));
        }
      };
    });
    const q = s.query.trim().toLowerCase();
    const allProjects = (p.projects || []).filter(pr => !pr.worktreeOf);
    const startup = layout.autostart || [];
    const projects = allProjects.filter(pr => pr.name.toLowerCase().includes(q)).map(pr => ({
      name: pr.name, path: pr.path, on: startup.includes(pr.path),
      toggle: () => actions.setAutostart(pr.path, !startup.includes(pr.path))
    }));
    const folders = (layout.extraFolders || []).map(path => ({
      path, removeLabel: this.tr('Usuń folder {path}', { path }), remove: () => actions.removeFolder(path)
    }));
    const upd = s.update;
    const checking = upd === 'checking';
    const installing = upd === 'installing';
    const confirming = upd === 'confirming';
    const available = upd === 'available' || confirming || installing;
    const upToDate = upd === 'upToDate';
    const unavailable = upd === 'unavailable';
    const found = s.found;
    const canInstall = available && Boolean(found && found.installable);
    const needsManualDownload = available && Boolean(found && !found.installable);
    const notesLines = available && found ? splitNotesLines(found.notes) : [];
    const confirmSessions = (
      s.confirmSessionList !== null
        ? s.confirmSessionList
        : mergeUniqueSessions(p.sessions, p.hiddenSessions)
    ).map(formatSessionEntry);
    const releasesUrl = s.releasesUrl || RELEASES_URL;
    const downloadUrl = found && found.url ? found.url : releasesUrl;
    const version = p.version;
    const appName = p.isDev ? 'Desk Dev' : 'Desk';
    const supportDir = p.supportDir || (p.isDev ? '~/Library/Application Support/desk-dev/' : '~/Library/Application Support/desk/');
    const tmuxCommand = 'tmux -L ' + (p.tmuxSocket || (p.isDev ? 'desk-dev' : 'desk'));
    const runInstall = async () => {
      const target = this.state.found;
      if (!target || !target.installable || this.state.update === 'installing') return;
      this.setState({ update: 'installing', confirmSessionList: null });
      try { await actions.installUpdate(target.version); }
      catch (e) { this.setState({ update: 'available' }); toast(String(e)); }
    };
    const coffee = p.coffee || { helperInstalled: false };
    const dropOn = !!layout.dropdown;
    const height = layout.dropdownHeight || 64;
    const speedValue = layout.dropdownAnimation === undefined ? 140 : layout.dropdownAnimation;
    const speed = numberField('speed', 0, 2000, false, speedValue, n => actions.patchLayout({ dropdownAnimation: n }));
    return {
      is,
      // --- Dropdown ---
      s: { ...s, dropOn, height, hide: layout.dropdownAutohide !== false, adding: s.adding, name: s.name, command: s.command, agentError: s.agentError, query: s.query, permission: !!coffee.helperInstalled },
      previewOnly:isBrowserPreview(), nativeOnly:!isBrowserPreview(), nativeUnavailable:this.tr(nativePl["native.unavailable"]), previewTerminal:isBrowserPreview() ? 'acme-crm $' : this.tr('Podgląd układu'), previewTerminal2:isBrowserPreview() ? 'desk_2.0 $' : '', speed, toggleDrop: () => { actions.toggleDropdown(!dropOn); this.setState({ preview: !dropOn }); },
      toggleHide: () => actions.patchLayout({ dropdownAutohide: layout.dropdownAutohide === false }),
      previewDrop: toggle('preview'), previewAction: s.preview ? this.tr('Schowaj podgląd') : this.tr('Pokaż podgląd'),
      changeHeight: e => actions.patchLayout({ dropdownHeight: Number(e.target.value) }),
      offset: s.preview ? 0 : -101,
      // --- Skróty ---
      bindings, fixed: [{ name: this.tr('Wybierz kafelek'), combo: '⌘1–9' }, { name: this.tr('Kopiuj'), combo: '⌘C' }, { name: this.tr('Wklej'), combo: '⌘V' }],
      // --- Agenci ---
      permDefaults: PERM_DEFAULTS.map(d => ({ ...d, name: this.tr(d.name), selected: s.permDefault === d.id, pick: () => { if (!isBrowserPreview()) { this.unavailable(); return; } this.setState({ permDefault: d.id }); toast(this.tr('Domyślny tryb zgód: {name}', { name: this.tr(d.name) })); } })),
      permDefaultHint: !isBrowserPreview() ? this.tr(nativePl["native.unavailable"]) : this.tr((PERM_DEFAULTS.find(d => d.id === s.permDefault) || PERM_DEFAULTS[2]).hint),
      agents: agentRows, addAgentLabel: s.adding ? this.tr('Zamknij formularz') : this.tr('+ Dodaj agenta'),
      toggleAgentForm: s.adding ? cancelAgent : set({ adding: true }), cancelAgent,
      typeName: input('name', { agentError: '' }), typeCommand: input('command', { agentError: '' }),
      addAgent: () => this.addAgent(),
      agentFormKey: e => {
        if (e.key === 'Escape') cancelAgent();
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); this.addAgent(); }
      },
      // --- Przeglądarka i komputer ---
      browser: p.agentBrowser,
      toggleComputerUse: toggle('computerUse'),
      toggleComputerAsk: toggle('computerAsk'), toggleFnTalk: toggle('fnTalk'), toggleComputerPause: toggle('computerPause'),
      openLive: () => go('glos'),
      browserPrompts: (p.agentBrowser?.examples || []).map(text => ({ text, copy: () => actions.copyBrowserPrompt(text) })),
      // Mock browser controls from the MCP branch stay wired, but Options uses the real agentBrowser backend.
      installBrowserSkill: () => { if (!isBrowserPreview()) { this.unavailable(); return; } this.setState({ browserSkill: true }); toast(this.tr('Zainstalowano skill przeglądarki dla wszystkich agentów.')); },
      importCookies: () => { if (!isBrowserPreview()) { this.unavailable(); return; } this.setState({ cookies: true }); toast(this.tr('Zaimportowano logowania z Chrome do profilu Domyślny.')); },
      cookiesBtn: s.cookies ? this.tr('Importuj ponownie') : this.tr('Importuj'),
      cookiesHint: s.cookies ? this.tr('Zaimportowano logowania z Chrome do profilu Domyślny. Nowe karty agentów już ich używają.') : this.tr('Przenieś logowania do profilu Domyślny, żeby agenci używali ich w nowych kartach.'),
      // --- Orkiestracja (serwer MCP „desk”) ---
      recheck: () => toast(this.tr('Sprawdzono: skill przeglądarki {b}, MCP desk {m}.', {
        b: p.agentBrowser?.installed ? this.tr('zainstalowany') : this.tr('brak'),
        m: layout.mcpEnabled !== false ? this.tr('włączony') : this.tr('wyłączony')
      })),
      orchSkillBadge: s.orchSkill ? 'badge t-emerald' : 'badge t-amber', orchSkillText: s.orchSkill ? this.tr('Zainstalowany') : this.tr('Nie zainstalowany'),
      mcpEnabled: layout.mcpEnabled !== false,
      mcpDisabled: layout.mcpEnabled === false,
      mcpBadge: (layout.mcpEnabled !== false && p.mcpStatus && p.mcpStatus.running)
        ? 'badge t-emerald'
        : (layout.mcpEnabled !== false && p.mcpStatus && p.mcpStatus.error)
          ? 'badge t-rose'
          : 'badge t-amber',
      mcpBadgeText: (layout.mcpEnabled !== false && p.mcpStatus && p.mcpStatus.running)
        ? (p.mcpStatus.port ? '127.0.0.1:' + p.mcpStatus.port : this.tr('Działa'))
        : (layout.mcpEnabled !== false && p.mcpStatus && p.mcpStatus.error)
          ? this.tr('Błąd')
          : layout.mcpEnabled !== false
            ? this.tr('Uruchamianie…')
            : this.tr('Wyłączony'),
      mcpError: layout.mcpEnabled !== false && p.mcpStatus && p.mcpStatus.error ? p.mcpStatus.error : '',
      mcpUsageText: formatMcpTodayUsage(p.mcpStatus, layout.mcpDailyLimit === undefined ? 50 : layout.mcpDailyLimit),
      hasMcpUsage: !!formatMcpTodayUsage(p.mcpStatus, layout.mcpDailyLimit === undefined ? 50 : layout.mcpDailyLimit),
      mcpLimit: numberField(
        'mcpLimit',
        1,
        500,
        layout.mcpEnabled === false,
        layout.mcpDailyLimit === undefined ? 50 : layout.mcpDailyLimit,
        n => actions.patchLayout({ mcpDailyLimit: n })
      ),
      toggleMcp: () => {
        const next = layout.mcpEnabled === false;
        actions.patchLayout({ mcpEnabled: next });
        toast(this.tr(next ? 'Serwer MCP „desk” włączony.' : 'Serwer MCP „desk” wyłączony.'));
      },
      orchAgents: (p.agents || []).filter(a => a.id !== 'shell').map(a => {
        const auto = ['claude', 'codex', 'gemini'].includes(a.id);
        const on = layout.mcpEnabled !== false;
        return {
          name: AGENT_NAME[a.id] || a.id,
          art: AGENT_ART[a.id] || 'shell',
          state: !a.installed ? this.tr('brak') : !auto ? this.tr('jest') : on ? this.tr('MCP') : this.tr('wył.'),
          cls: a.installed && (!auto || on) ? 'caption t-emerald' : 'caption subtle'
        };
      }),
      nest: numberField('nestLimit', 1, 8, !isBrowserPreview(), s.nestLimit, n => isBrowserPreview() ? this.setState({ nestLimit: n }) : this.unavailable()),
      toggleAutoClose: toggle('autoClose'), toggleCoordApprove: toggle('coordApprove'),
      orchPrompts: [
        { title: 'Przekaż trwające zadanie', text: 'Przekaż to zadanie Codexowi w nowym worktree i daj mi znać, gdy testy będą zielone.' },
        { title: 'Przekaż do innego worktree', text: 'Przenieś poprawkę koszyka do worktree shop-frontend/fix-cart i dokończ ją tam.' },
        { title: 'Rozdziel na agentów', text: 'Niech Gemini przejrzy uprawnienia, a Grok w tym samym czasie napisze testy. Potem złóż wyniki.' }
      ].map(o => ({
        title: this.tr(o.title),
        text: this.tr(o.text),
        copy: () => {
          Promise.resolve(actions.copy(o.text))
            .then(() => toast(this.tr('Skopiowano przykład')))
            .catch((e) => toast(String(e)));
        }
      })),
      s2: s,
      // --- Projekty ---
      projects, projectCount: startup.length + ' / ' + allProjects.length, noneFound: !projects.length,
      filterProjects: input('query'), resetFilter: set({ query: '' }),
      folders, noFolders: !folders.length, hasExtra: false, addFolder: () => actions.addFolder(),
      // --- Kawa ---
      revoke: () => actions.revokeCoffee(), askPassword: !coffee.helperInstalled,
      // --- Aktualizacje ---
      appName, version, supportDir, tmuxCommand,
      checking, installing, confirming, available, updateFound: available, upToDate, unavailable,
      canCheck: !installing && !confirming,
      canInstall, needsManualDownload,
      checkLabel: checking ? this.tr('sprawdzam…') : this.tr('Sprawdź teraz'),
      installLabel: installing ? this.tr('Instaluję…') : this.tr('Pobierz i uruchom ponownie'),
      foundVersion: found ? found.version : '',
      foundDate: found && found.pubDate ? found.pubDate : '',
      hasNotes: notesLines.length > 0,
      noNotes: available && notesLines.length === 0,
      notesLines,
      manualReason: found && found.manualReason ? found.manualReason : this.tr('Ta instalacja wymaga ręcznego pobrania ze strony wydań GitHub.'),
      unavailableReason: s.unavailableReason,
      releasesUrl, downloadUrl,
      confirmSessions,
      openReleases: e => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        const target = available ? downloadUrl : releasesUrl;
        if (actions.openExternal) actions.openExternal(target);
      },
      checkUpdates: async () => {
        if (this.state.update === 'checking' || this.state.update === 'installing') return;
        this.setState({ update: 'checking', found: null, confirmSessionList: null, unavailableReason: '' });
        try {
          const result = await actions.checkUpdate();
          if (result && result.status === 'available') {
            this.setState({ update: 'available', found: result, unavailableReason: '', releasesUrl: RELEASES_URL });
          } else if (result && result.status === 'upToDate') {
            this.setState({ update: 'upToDate', found: null, unavailableReason: '' });
          } else if (result && result.status === 'unavailable') {
            this.setState({
              update: 'unavailable',
              found: null,
              unavailableReason: result.reason,
              releasesUrl: result.releasesUrl || RELEASES_URL,
            });
          } else {
            this.setState({
              update: 'unavailable',
              found: null,
              unavailableReason: this.tr('Nie udało się odczytać stanu aktualizacji.'),
              releasesUrl: RELEASES_URL,
            });
          }
        } catch (e) {
          this.setState({
            update: 'unavailable',
            found: null,
            unavailableReason: String(e),
            releasesUrl: RELEASES_URL,
          });
        }
      },
      installUpdate: async () => {
        if (this.state.update === 'installing' || this.state.update === 'confirming' || this._refreshingSessions) return;
        if (!this.state.found || !this.state.found.installable) return;
        let running = mergeUniqueSessions(this.props.sessions, this.props.hiddenSessions);
        if (this.props.actions.listSessions) {
          this._refreshingSessions = true;
          try {
            const backendSessions = await this.props.actions.listSessions();
            if (Array.isArray(backendSessions)) {
              running = mergeUniqueSessions(backendSessions);
            }
          } catch {
            // Fall back to visible + hidden sessions when backend refresh fails.
          } finally {
            this._refreshingSessions = false;
          }
          if (this.state.update !== 'available' || !this.state.found || !this.state.found.installable) return;
        }
        if (running.length > 0) {
          this.setState({ update: 'confirming', confirmSessionList: running });
          return;
        }
        await runInstall();
      },
      confirmInstall: async () => {
        if (this.state.update !== 'confirming' || !this.state.found || !this.state.found.installable) return;
        await runInstall();
      },
      cancelInstall: () => {
        if (this.state.update === 'confirming') this.setState({ update: 'available', confirmSessionList: null });
      }
    };
  }
}
