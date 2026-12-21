// @ts-nocheck -- logic ported from Opcje.dc.html (mockup runtime contract); "Ogólne" lives in routes/settings.tsx. Data and actions come from props (routes/settings.tsx).
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { DCLogic } from "@/dc/logic";
import { chatSettings, hasTileChat, launchMode, normalizeChatContrast } from "@/lib/chatUi";
import { comboSignature, defaultCombo, OPTION_KEYS } from "@/lib/keys";
import { fmtKey } from "@/lib/platform";
import { formatMcpTodayUsage } from "../mcpModel";
import { agentBadge, customAgentError, installAction } from "@/lib/agentCatalog";

export { OPTION_KEYS };
const AGENT_ART = { claude: 'claude', codex: 'codex', gemini: 'gemini', grok: 'grok', opencode: 'opencode', aider: 'aider', cursor: 'cursor' };
const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'opencode', shell: 'shell', aider: 'aider', cursor: 'Cursor' };
const PERM_DEFAULTS = [
  { id: 'ask', name: 'Pytaj o zgodę', hint: 'Agent pyta przed każdą zmianą pliku i poleceniem.' },
  { id: 'edits', name: 'Edytuj bez pytania', hint: 'Zmienia pliki sam, o polecenia w terminalu pyta.' },
  { id: 'auto', name: 'Auto', hint: 'Agent sam zatwierdza bezpieczne akcje, o ryzykowne pyta. Agenci bez trybu Auto pytają jak zwykle.' },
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
    this.state = {
      permDefault: 'ask', browserUse: isBrowserPreview(), browserSkill: false, cookies: false, computerUse: false, fnTalk: isBrowserPreview(), fnError: '',
      computerAsk: true, computerPause: true, orchSkill: false, nestLimit: 4, autoClose: false, coordApprove: false,
      speedRaw: undefined, mcpLimitRaw: undefined, guardianIdleRaw: undefined, guardianSelftest: null, guardianTesting: false, editing: -1, invalid: -1, keyError: '', leader: 'claude', adding: false, addingFolder: false, name: '', command: '', acp: false, agentError: '',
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
    const problem = customAgentError(name, command, this.props.agents || []);
    if (problem) { this.setState({ agentError: this.tr(problem) }); return; }
    try { await this.props.actions.addAgent(name, command, this.state.acp); }
    catch (e) { this.setState({ agentError: String(e) }); return; }
    this.setState({ name: '', command: '', acp: false, adding: false, agentError: '' });
  }
  renderVals() {
    const go = this.props.go || (() => {});
    const toast = this.props.toast || (() => {});
    const actions = this.props.actions;
    const layout = this.props.layout || {};
    const s = this.state, p = this.props;
    const preview = isBrowserPreview();
    const set = patch => () => this.setState(patch);
    const toggle = key => () => this.setState(prev => ({ [key]: !prev[key] }));
    const permDefault = preview ? s.permDefault : (layout.permDefault || 'ask');
    const leader = preview ? s.leader : (layout.leaderAgent || 'claude');
    const nestLimit = preview ? s.nestLimit : (layout.nestLimit || 4);
    const autoClose = preview ? s.autoClose : !!layout.autoCloseWorkers;
    const coordApprove = false;
    const computerUse = preview ? s.computerUse : !!layout.computerUse;
    const computerAsk = preview ? s.computerAsk : (layout.computerAsk !== false);
    const computerPause = preview ? s.computerPause : (layout.computerPause !== false);
    const screenPerms = p.screenPerms || null;
    const computerUnsupported = !preview && !!(screenPerms && !screenPerms.supported);
    const computerReason = computerUnsupported
      ? (screenPerms.reason || this.tr(nativePl["native.unavailable"]))
      : (!preview && screenPerms && screenPerms.reason)
        ? screenPerms.reason
        : (!preview && p.screenPermsError ? p.screenPermsError : '');
    const computerHint = computerUnsupported
      ? computerReason
      : this.tr('Agent działa w zatwierdzonej aplikacji przez Dostępność. Gdy aplikacja nie obsługuje czynności, Desk zgłasza błąd zamiast przejmować kursor. Zrzut okna wymaga Nagrywania ekranu.');
    const fnTalk = preview ? s.fnTalk : !!(p.voiceShortcut && p.voiceShortcut.active === 'Fn');
    const fnTalkDisabled = !preview && (computerUnsupported || !!p.voiceShortcutError);
    const fnTalkHint = (computerUnsupported ? computerReason : '') || s.fnError || (!preview && p.voiceShortcutError ? p.voiceShortcutError : (!preview && p.voiceShortcut && p.voiceShortcut.active && p.voiceShortcut.active !== 'Fn' ? this.tr('Aktywny skrót: {shortcut}', { shortcut: p.voiceShortcut.active }) : ''));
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
    ['general','dropdown','shortcuts','agents','chat','browser','orchestration','projects','coffee','updates','privacy'].forEach(id => { is[id] = tab === id; });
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
    const cancelAgent = set({ adding: false, name: '', command: '', acp: false, agentError: '' });
    const agentRows = (p.agents || []).map(a => {
      const installing = !!s.installing[a.id];
      const missing = !a.installed && !installing;
      const title = AGENT_NAME[a.id] || a.name || a.id;
      const how = installAction(a);
      return {
        name: title, command: a.command || '$SHELL', art: AGENT_ART[a.id] || 'shell', color: `hsl(${agentBadge(a.id, title).hue} 55% 55%)`,
        acp: !!a.acp, how: how.text, howLink: how.kind === 'link',
        leader: leader === a.id, leaderLabel: this.tr('Lider · {name}', { name: title }),
        pick: () => {
          if (preview) this.setState({ leader: a.id });
          else return Promise.resolve(actions.patchLayout({ leaderAgent: a.id })).then(() => toast(this.tr('Lider agentów: {name}', { name: title }))).catch(e => toast(String(e)));
        },
        ready: a.installed && !installing, missing, canInstall: !!a.installable, installing, unavailable: !a.installed,
        installLabel: this.tr('Zainstaluj {name}', { name: title }),
        // The first tile of a missing agent runs its official installer (backend: open_session).
        install: async () => {
          this.setState(prev => ({ installing: { ...prev.installing, [a.id]: true } }));
          try { await actions.installAgent(a.id); } catch (e) { toast(String(e)); }
          this.setState(prev => ({ installing: { ...prev.installing, [a.id]: false } }));
        }
      };
    });
    const chat = { ...chatSettings(layout), contrast: s.chatContrastDraft ?? chatSettings(layout).contrast };
    const saveChat = (patch) => {
      this.chatPendingPatch = { ...this.chatPendingPatch, ...patch };
      if (this.state.chatSaving) return this.chatSavePromise;
      this.setState({ chatSaving: true });
      this.chatSavePromise = (async () => {
        try {
          while (this.chatPendingPatch) {
            const next = this.chatPendingPatch;
            this.chatPendingPatch = null;
            await actions.patchLayout(next);
          }
        } catch (e) { this.chatPendingPatch = null; toast(String(e)); }
        finally { this.setState({ chatSaving: false, chatContrastDraft: undefined }); }
      })();
      return this.chatSavePromise;
    };
    const chatAgents = (p.agents || []).map((agent, index) => {
      const row = agentRows[index];
      const supported = hasTileChat(agent.id);
      const mode = launchMode(agent.id, layout);
      const disabled = !chat.on || !!s.chatSaving;
      const setMode = (mode) => {
        if (disabled || (mode === 'chat' && !supported)) return;
        return saveChat({ launchModes: { ...layout.launchModes, [agent.id]: mode } });
      };
      return {
        ...row,
        chat: mode === 'chat', cli: mode === 'cli',
        chatDisabled: disabled || !supported, cliDisabled: disabled,
        installDisabled: disabled || !!s.installing[agent.id] || !agent.installable,
        install: () => { if (!disabled && agent.installable) return row.install(); },
        asChat: () => setMode('chat'), asCli: () => setMode('cli'),
        label: this.tr('Tryb uruchamiania: {name}', { name: row.name }),
        hint: supported ? '' : this.tr(agent.id === 'codex'
          ? 'Czat Codex jest osobną rozmową, nie rozmową z tego terminala. Kafelek otwiera się w CLI.'
          : 'Ten agent nie obsługuje czatu w kafelku. Otwiera się w CLI.'),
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
      chat: {
        ...chat, agents: chatAgents, saving: !!s.chatSaving,
        title: this.tr(chat.on ? 'Czat jest włączony' : 'Czat jest wyłączony'),
        hint: this.tr(chat.on ? 'Nowi agenci otwierają się w czacie.' : 'Nowi agenci otwierają się w terminalu (CLI).'),
        action: this.tr(chat.on ? 'Wyłącz' : 'Włącz'),
        toggle: () => saveChat({ chatUi: !chat.on }),
        toggleMatch: () => saveChat({ chatMatchTerminal: !chat.matchTerminal }),
        contrastChange: e => {
          const value = normalizeChatContrast(Number(e.currentTarget.value));
          this.setState({ chatContrastDraft: value });
          return saveChat({ chatContrast: value });
        },
      },
      // --- Dropdown ---
      s: { ...s, dropOn, height, hide: layout.dropdownAutohide !== false, computerUse, computerAsk, computerPause, fnTalk, autoClose, coordApprove, adding: s.adding, name: s.name, command: s.command, acp: s.acp, agentError: s.agentError, query: s.query, permission: !!coffee.helperInstalled },
      previewOnly:isBrowserPreview(), nativeOnly:!isBrowserPreview(), nativeUnavailable:this.tr(nativePl["native.unavailable"]), previewTerminal:isBrowserPreview() ? 'acme-crm $' : this.tr('Podgląd układu'), previewTerminal2:isBrowserPreview() ? 'desk_2.0 $' : '', speed, toggleDrop: () => { actions.toggleDropdown(!dropOn); this.setState({ preview: !dropOn }); },
      toggleHide: () => actions.patchLayout({ dropdownAutohide: layout.dropdownAutohide === false }),
      previewDrop: toggle('preview'), previewAction: s.preview ? this.tr('Schowaj podgląd') : this.tr('Pokaż podgląd'),
      changeHeight: e => actions.patchLayout({ dropdownHeight: Number(e.target.value) }),
      offset: s.preview ? 0 : -101,
      // --- Skróty ---
      bindings, fixed: [{ name: this.tr('Wybierz kafelek'), combo: '⌘1–9' }, { name: this.tr('Kopiuj'), combo: '⌘C' }, { name: this.tr('Wklej'), combo: '⌘V' }],
      // --- Agenci ---
      permDefaults: PERM_DEFAULTS.map(d => ({
        ...d,
        name: this.tr(d.name),
        selected: permDefault === d.id,
        pick: async () => {
          try {
            if (preview) this.setState({ permDefault: d.id });
            else await actions.patchLayout({ permDefault: d.id });
            toast(this.tr('Domyślny tryb zgód: {name}', { name: this.tr(d.name) }));
          } catch (e) { toast(String(e)); }
        }
      })),
      permDefaultHint: this.tr((PERM_DEFAULTS.find(d => d.id === permDefault) || PERM_DEFAULTS[0]).hint),
      agents: agentRows, addAgentLabel: s.adding ? this.tr('Zamknij formularz') : this.tr('+ Dodaj agenta'),
      toggleAgentForm: s.adding ? cancelAgent : set({ adding: true }), cancelAgent,
      typeName: input('name', { agentError: '' }), typeCommand: input('command', { agentError: '' }), toggleAcp: set({ acp: !s.acp }),
      addAgent: () => this.addAgent(),
      agentFormKey: e => {
        if (e.key === 'Escape') cancelAgent();
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); this.addAgent(); }
      },
      // --- Przeglądarka i komputer ---
      browser: p.agentBrowser,
      fnTalkDisabled,
      fnTalkHint,
      computerUnsupported,
      computerHint,
      computerPermWarn: computerReason,
      toggleComputerUse: () => {
        if (computerUnsupported) { toast(computerReason); return; }
        const next = !computerUse;
        if (preview) this.setState({ computerUse: next });
        else return Promise.resolve(actions.patchLayout({ computerUse: next })).catch(e => toast(String(e)));
      },
      toggleComputerAsk: () => {
        if (computerUnsupported) { toast(computerReason); return; }
        const next = !computerAsk;
        if (preview) this.setState({ computerAsk: next });
        else return Promise.resolve(actions.patchLayout({ computerAsk: next })).catch(e => toast(String(e)));
      },
      toggleFnTalk: () => {
        if (preview) { this.setState({ fnTalk: !fnTalk, fnError: '' }); return; }
        if (fnTalkDisabled) { toast(fnTalkHint); return; }
        this.setState({ fnError: '' });
        return Promise.resolve(actions.setFnTalk(!fnTalk)).catch(e => {
          const msg = String(e);
          this.setState({ fnError: msg });
          toast(msg);
        });
      },
      toggleComputerPause: () => {
        if (computerUnsupported) { toast(computerReason); return; }
        const next = !computerPause;
        if (preview) this.setState({ computerPause: next });
        else return Promise.resolve(actions.patchLayout({ computerPause: next })).catch(e => toast(String(e)));
      },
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
      nest: numberField('nestLimit', 1, 8, false, nestLimit, n => {
        if (preview) this.setState({ nestLimit: n });
        else return Promise.resolve(actions.patchLayout({ nestLimit: n })).catch(e => toast(String(e)));
      }),
      toggleAutoClose: () => {
        const next = !autoClose;
        if (preview) this.setState({ autoClose: next });
        else return Promise.resolve(actions.patchLayout({ autoCloseWorkers: next })).catch(e => toast(String(e)));
      },
      coordApproveDisabled: true,
      toggleCoordApprove: () => toast(this.tr('Zgody zatwierdza tylko osoba na komputerze lub sparowanym telefonie. Agent nie może zastępować tej decyzji.')),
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
      // --- Lokalny strażnik 24/7 (guardian/) ---
      ...(() => {
        const gCfg = {
          enabled: false,
          modelId: 'qwen3.5-0.8b-q4_k_m',
          idleUnloadSecs: 180,
          stuckAfterSecs: 300,
          dailyLlmCallsLimit: 200,
          autoRouteVoice: false,
          allowProposeWrites: false,
          limitAlertPercent: 90,
          ...(layout.guardian || {})
        };
        const gs = p.guardianStatus || null;
        const gState = gs ? gs.state : (gCfg.enabled ? 'missingModel' : 'disabled');
        const gModels = (gs && gs.models) ? gs.models : [
          { id: 'qwen3.5-0.8b-q4_k_m', name: 'Qwen3.5-0.8B (Q4_K_M)', license: 'Apache-2.0', sizeBytes: 532517120, estimatedRamMb: 850, recommended: true, state: 'missing', progress: 0, error: null },
          { id: 'qwen3-0.6b-q4_k_m', name: 'Qwen3-0.6B (Q4_K_M)', license: 'Apache-2.0', sizeBytes: 396705472, estimatedRamMb: 680, recommended: false, state: 'missing', progress: 0, error: null }
        ];
        const activeModel = gModels.find(m => m.id === gCfg.modelId) || gModels[0];
        const dl = p.guardianDownload && activeModel && p.guardianDownload.modelId === activeModel.id ? p.guardianDownload : null;
        const isDownloading = Boolean(dl) || (activeModel && activeModel.state === 'downloading');
        const progress = dl ? dl.percent : (activeModel ? activeModel.progress : 0);
        const isReady = Boolean(activeModel && activeModel.state === 'ready');
        const runtimePinned = Boolean(gs?.runtimeDownloadPinned);
        const canDownload = runtimePinned && !isDownloading && (!isReady || !gs.runtimeAvailable);
        const rssMb = gs && typeof gs.lastRssBytes === 'number' ? Math.round(gs.lastRssBytes / (1024 * 1024)) : null;
        const badgeTextMap = {
          disabled: this.tr('Wyłączony'),
          missingModel: this.tr('Brak modelu'),
          missingRuntime: this.tr('Brak llama-server'),
          downloading: this.tr('Pobieranie') + ' ' + progress + '%',
          ready: this.tr('Gotowy'),
          starting: this.tr('Uruchamianie…'),
          running: rssMb !== null ? this.tr('Działa') + ' · ' + rssMb + ' MB' : this.tr('Działa'),
          sleeping: this.tr('Uśpiony · model wyładowany'),
          error: this.tr('Błąd')
        };
        const badgeCls = (gState === 'running' || gState === 'ready' || gState === 'sleeping')
          ? 'badge t-emerald'
          : (gState === 'error' ? 'badge t-rose' : 'badge t-amber');
        const patchGuardian = patch => actions.patchLayout({ guardian: { ...gCfg, ...patch } });
        const statsParts = [];
        if (gs) {
          statsParts.push(this.tr('Reguły dziś') + ': ' + (gs.todayRuleEvents || 0));
          statsParts.push('LLM: ' + (gs.todayLlmCalls || 0) + '/' + (gs.dailyLlmCallsLimit || gCfg.dailyLlmCallsLimit));
          if (typeof gs.lastLatencyMs === 'number') statsParts.push(gs.lastLatencyMs + ' ms');
          if (rssMb !== null) statsParts.push('RSS: ' + rssMb + ' MB');
        }
        return {
          guardian: {
            enabled: Boolean(gCfg.enabled),
            disabled: !gCfg.enabled,
            badge: badgeCls,
            badgeText: badgeTextMap[gState] || gState,
            error: (gs && gs.error) || (activeModel && activeModel.error) || '',
            runtimeMissing: Boolean(gCfg.enabled && gs && !gs.runtimeAvailable && !runtimePinned),
            stats: statsParts.join(' · '),
            hasStats: statsParts.length > 0,
            modelName: activeModel ? activeModel.name : gCfg.modelId,
            modelMeta: activeModel
              ? (Math.round(activeModel.sizeBytes / (1024 * 1024)) + ' MB GGUF · ~' + activeModel.estimatedRamMb + ' MB RAM (szacunek) · ' + activeModel.license)
              : '',
            models: gModels.map(m => ({
              id: m.id,
              name: m.recommended ? (m.name + ' ★') : m.name,
              selected: gCfg.modelId === m.id,
              disabled: isDownloading,
              pick: () => { if (!isDownloading) patchGuardian({ modelId: m.id }); }
            })),
            isDownloading,
            progress,
            canDownload,
            downloadText: this.tr(isReady ? 'Pobierz runtime (SHA-256)' : 'Pobierz model i runtime (SHA-256)'),
            downloadProgressText: this.tr(dl?.part === 'runtime' ? 'Pobieram runtime' : 'Pobieram model') + ' · ' + progress + '%',
            canCancel: isDownloading,
            canRemove: isReady && !isDownloading,
            canSelftest: Boolean(gCfg.enabled && isReady && gs && gs.runtimeAvailable && !s.guardianTesting),
            selftestDisabled: !(gCfg.enabled && isReady && gs && gs.runtimeAvailable && !s.guardianTesting),
            selftestText: s.guardianTesting ? this.tr('Testuję…') : (s.guardianSelftest || this.tr('Test modelu')),
            autoRouteVoice: Boolean(gCfg.autoRouteVoice),
            allowProposeWrites: Boolean(gCfg.allowProposeWrites),
            idleUnload: numberField(
              'guardianIdle',
              0,
              3600,
              !gCfg.enabled,
              gCfg.idleUnloadSecs,
              n => patchGuardian({ idleUnloadSecs: n })
            ),
            toggle: () => {
              const next = !gCfg.enabled;
              Promise.resolve(actions.guardianSetEnabled(next))
                .then(() => toast(this.tr(next ? 'Lokalny strażnik włączony.' : 'Lokalny strażnik wyłączony.')))
                .catch(e => toast(String(e)));
            },
            toggleVoice: () => patchGuardian({ autoRouteVoice: !gCfg.autoRouteVoice }),
            toggleWrites: () => patchGuardian({ allowProposeWrites: !gCfg.allowProposeWrites }),
            download: () => {
              if (!activeModel || !canDownload) return;
              Promise.resolve(actions.guardianDownload(activeModel.id))
                .catch(e => toast(String(e)));
            },
            cancel: () => {
              if (!activeModel) return;
              Promise.resolve(actions.guardianCancel(activeModel.id))
                .catch(e => toast(String(e)));
            },
            remove: () => {
              if (!activeModel) return;
              Promise.resolve(actions.guardianRemove(activeModel.id))
                .then(() => toast(this.tr('Usunięto model strażnika.')))
                .catch(e => toast(String(e)));
            },
            selftest: async () => {
              if (!gCfg.enabled || !isReady || !gs?.runtimeAvailable || this.state.guardianTesting) return;
              this.setState({ guardianTesting: true, guardianSelftest: null });
              try {
                const res = await actions.guardianSelftest();
                this.setState({
                  guardianTesting: false,
                  guardianSelftest: res.passed + '/' + res.total + ' · ' + res.avgLatencyMs + ' ms'
                });
              } catch (e) {
                this.setState({ guardianTesting: false, guardianSelftest: null });
                toast(String(e));
              }
            }
          }
        };
      })(),
      // --- Projekty ---
      projects, projectCount: startup.length + ' / ' + allProjects.length, noneFound: !projects.length,
      filterProjects: input('query'), resetFilter: set({ query: '' }),
      folders, noFolders: !folders.length, hasExtra: !!s.addingFolder,
      addFolder: async () => {
        if (this.state.addingFolder) return;
        this.setState({ addingFolder: true });
        try { await actions.addFolder(); }
        catch (e) { toast(String(e)); }
        finally { this.setState({ addingFolder: false }); }
      },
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
