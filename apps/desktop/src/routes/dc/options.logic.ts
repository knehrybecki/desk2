// @ts-nocheck -- logic ported from Opcje.dc.html (mockup runtime contract); "Ogólne" lives in routes/settings.tsx. Data and actions come from props (routes/settings.tsx).
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { DCLogic } from "@/dc/logic";
import { effortLabel } from "@/lib/chatChoices";
import { chatSettings, hasTileChat, launchMode, normalizeChatContrast } from "@/lib/chatUi";
import { comboSignature, defaultCombo, OPTION_KEYS, parseCombo } from "@/lib/keys";
import { fmtKey, isAltGrChord, isMac } from "@/lib/platform";
import { api } from "@/lib/api";
import { formatMcpTodayUsage, lazyMcpServerRows } from "../mcpModel";
import { agentBadge } from "@/lib/agentCatalog";
import { updateProgressView } from "@/lib/updateProgress";
import { loadAutoCleanupPrefs, saveAutoCleanupPrefs } from "@/lib/sessionCleanup";

export { OPTION_KEYS };
const AGENT_ART = { claude: 'claude', codex: 'codex', gemini: 'gemini', grok: 'grok', opencode: 'opencode', aider: 'aider', cursor: 'cursor', 'mistral-vibe': 'mistral-vibe' };
const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'opencode', shell: 'shell', aider: 'aider', cursor: 'Cursor' };
const PERM_DEFAULTS = [
  { id: 'ask', name: 'Pytaj o zgodę', hint: 'Agent pyta przed każdą zmianą pliku i poleceniem.' },
  { id: 'edits', name: 'Edytuj bez pytania', hint: 'Zmienia pliki sam, o polecenia w terminalu pyta.' },
  { id: 'auto', name: 'Auto', hint: 'Agent sam zatwierdza bezpieczne akcje, o ryzykowne pyta. Agenci bez trybu Auto pytają jak zwykle.' },
  { id: 'yolo', name: 'Pełny dostęp (YOLO)', hint: 'Agent pracuje bez pytania. Claude pyta tylko przed wysłaniem na obcy adres, płatnością, publikacją i trwałym usunięciem; inni agenci są w terminalu bez hamulca.' }
];
const CLI_UPDATE_MODES = [
  { id: 'off', name: 'Wył.', hint: 'Nie sprawdzaj aktualizacji CLI agentów.' },
  { id: 'remind', name: 'Przypomnienie', hint: 'Pokazuj przypomnienia o aktualizacjach CLI.' },
  { id: 'auto', name: 'Auto-aktualizacja', hint: 'Aktualizuj dostępne CLI agentów automatycznie.' }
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
  const altGr = isAltGrChord(e);
  const ctrl = e.ctrlKey || altGr, alt = e.altKey || altGr;
  let key = special[e.key] || e.key;
  // Option can produce a composed symbol instead of the letter on the key.
  if ((alt || key === 'Dead') && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  if (e.code === 'Backquote') key = '`';
  if (e.code === 'Space') key = 'Spacja';
  if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  if (key.length === 1) key = key.toUpperCase();
  return (e.metaKey ? '⌘' : '') + (ctrl ? 'Ctrl+' : '') + (alt ? '⌥' : '') + (e.shiftKey ? '⇧' : '') + key;
}

const worksEverywhere = id => id === 'freefall' || id === 'dropdown';

/** Nobody could type such a key any more. The function keys are there for this. */
function isOneKey(combo) {
  const { meta, ctrl, alt, key } = parseCombo(combo);
  return !meta && !ctrl && !alt && !/^f\d+$/.test(key);
}

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.state = {
      permDefault: 'ask', agentPerms: {}, agentCliUpdates: 'remind', promptCacheTimer: false, perAgentOpen: false,
      orchSkill: false, nestLimit: 4, autoClose: false, coordApprove: false,
      speedRaw: undefined, mcpLimitRaw: undefined, editing: -1, invalid: -1, keyError: '', leader: 'claude', addingFolder: false,
      query: '', preview: true, update: 'idle', found: null, updateProgress: null, confirmSessionList: null, unavailableReason: '', releasesUrl: RELEASES_URL
    };
    // Stable, so that it runs once when the question appears: focus also scrolls it into view.
    this.confirmRef = el => { if (el) el.focus(); };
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
    else if (combo && worksEverywhere(id) && isOneKey(combo)) error = this.tr('Ten skrót działa w każdej aplikacji: dodaj klawisz ⌘, Ctrl lub Alt (⌥).');
    else if (combo && id === 'polish' && isOneKey(combo)) error = this.tr('Ten skrót działa podczas pisania: dodaj klawisz ⌘, Ctrl lub Alt (⌥).');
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
  onMount() {
    api.mcpLazyOverview().then(lazyMcp => this.setState({ lazyMcp })).catch(() => {});
  }
  installOrchSkill() {
    if (!isBrowserPreview()) { this.unavailable(); return; }
    this.setState({ orchSkill: true });
    (this.props.toast || (() => {}))(this.tr('Zainstalowano skill orkiestracji. Agenci widzą go po ponownym starcie sesji.'));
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
    const agentPerms = preview ? (s.agentPerms || {}) : (layout.agentPerms || {});
    const cliUpdates = preview ? (s.agentCliUpdates || 'remind') : (layout.agentCliUpdates || 'remind');
    const promptCacheTimer = preview ? !!s.promptCacheTimer : !!layout.promptCacheTimer;
    const availableAgents = (p.agents || []).filter(a => a.installed);
    const availableNonShell = availableAgents.filter(a => a.id !== 'shell');
    const rawLeader = preview ? s.leader : (layout.leaderAgent || 'claude');
    const leader = availableAgents.some(a => a.id === rawLeader)
      ? rawLeader
      : (availableNonShell[0]?.id || availableAgents[0]?.id || 'claude');
    const nestLimit = preview ? s.nestLimit : (layout.nestLimit || 4);
    const delegatedEffort = (preview ? s.delegatedEffort : layout.delegatedEffort) ?? 'low';
    const autoClose = preview ? s.autoClose : !!layout.autoCloseWorkers;
    const managerYolo = (preview ? s.managerYolo : layout.managerYolo) !== false;
    const coordApprove = false;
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
    ['general','dropdown','shortcuts','agents','chat','orchestration','projects','updates','privacy'].forEach(id => { is[id] = tab === id; });
    const read = combo => fmtKey(combo).replace('Spacja', this.tr('Spacja'));
    const bindings = OPTION_KEYS.map(([id, name], i) => {
      const initial = defaultCombo(id);
      const editing = i === s.editing, combo = this.comboOf(id, initial), changed = combo !== initial;
      const label = this.tr(name);
      const shown = combo ? read(combo) : this.tr('brak');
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
        disabled: !changed && !editing, resetLabel: this.tr('Przywróć {name} · {combo}', { name: label, combo: initial ? read(initial) : this.tr('brak') }),
        reset: () => this.changeKey(i, initial)
      };
    });
    const setLeader = (agentId) => {
      const target = availableAgents.find(a => a.id === agentId);
      const title = target ? (AGENT_NAME[target.id] || target.name || target.id) : agentId;
      if (preview) { this.setState({ leader: agentId }); toast(this.tr('Domyślny agent: {name}', { name: title })); return; }
      return Promise.resolve(actions.patchLayout({ leaderAgent: agentId }))
        .then(() => toast(this.tr('Domyślny agent: {name}', { name: title })))
        .catch(e => toast(String(e)));
    };
    const setPermDefault = async (mode) => {
      const meta = PERM_DEFAULTS.find(d => d.id === mode) || PERM_DEFAULTS[0];
      try {
        if (preview) this.setState({ permDefault: meta.id });
        else await actions.patchLayout({ permDefault: meta.id });
        toast(this.tr('Domyślny tryb zgód: {name}', { name: this.tr(meta.name) }));
      } catch (e) { toast(String(e)); }
    };
    const setAgentPerm = async (agentId, mode) => {
      const next = { ...agentPerms };
      if (!mode) delete next[agentId];
      else next[agentId] = mode;
      try {
        if (preview) this.setState({ agentPerms: next });
        else await actions.patchLayout({ agentPerms: next });
      } catch (e) { toast(String(e)); }
    };
    const agentRows = availableAgents.map(a => {
      const title = AGENT_NAME[a.id] || a.name || a.id;
      return {
        id: a.id,
        name: title, command: a.command || '$SHELL', art: AGENT_ART[a.id] || 'shell', color: `hsl(${agentBadge(a.id, title).hue} 55% 55%)`,
        acp: !!a.acp,
        perm: agentPerms[a.id] || '',
        permLabel: this.tr('Uprawnienia · {name}', { name: title }),
        yoloName: this.tr(a.brake === 'everywhere' || a.id === 'shell' ? 'Pełny dostęp (YOLO)' : 'Pełny dostęp (YOLO), bez hamulca'),
        pickPerm: e => setAgentPerm(a.id, e.target.value),
        leader: leader === a.id, leaderLabel: this.tr('Lider · {name}', { name: title }),
        pick: () => setLeader(a.id),
        ready: true, unavailable: false,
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
    const chatAgents = availableAgents.map((agent, index) => {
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
    const progress = updateProgressView(s.updateProgress);
    const downloadLabel = this.tr('Pobieram…') + (s.updateProgress && progress.percent !== undefined ? ' ' + progress.percent + '%' : '');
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
      this.setState({ update: 'installing', updateProgress: null, confirmSessionList: null });
      try { await actions.installUpdate(target.version, updateProgress => this.setState({ updateProgress })); }
      catch (e) { this.setState({ update: 'available', updateProgress: null }); toast(String(e)); }
    };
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
        toggleCards: () => saveChat({ chatCards: !chat.cards }),
        togglePictures: () => saveChat({ pictures: !chat.pictures }),
        toggleMatch: () => saveChat({ chatMatchTerminal: !chat.matchTerminal }),
        contrastChange: e => {
          const value = normalizeChatContrast(Number(e.currentTarget.value));
          this.setState({ chatContrastDraft: value });
          return saveChat({ chatContrast: value });
        },
      },
      picturesPerChat: numberField('picturesPerChat', 1, 50, false, layout.picturesPerChat ?? 5, n => saveChat({ picturesPerChat: n })),
      // --- Dropdown ---
      wayland: Boolean(p.wayland),
      s: { ...s, dropOn, height, hide: layout.dropdownAutohide !== false, autoClose, coordApprove, perAgentOpen: !!s.perAgentOpen, query: s.query },
      previewOnly:isBrowserPreview(), nativeOnly:!isBrowserPreview(), nativeUnavailable:this.tr(nativePl["native.unavailable"]), previewTerminal:isBrowserPreview() ? 'acme-crm $' : this.tr('Podgląd układu'), previewTerminal2:isBrowserPreview() ? 'desk_2.0 $' : '', speed, toggleDrop: () => { actions.toggleDropdown(!dropOn); this.setState({ preview: !dropOn }); },
      toggleHide: () => actions.patchLayout({ dropdownAutohide: layout.dropdownAutohide === false }),
      previewDrop: toggle('preview'), previewAction: s.preview ? this.tr('Schowaj podgląd') : this.tr('Pokaż podgląd'),
      changeHeight: e => actions.patchLayout({ dropdownHeight: Number(e.target.value) }),
      offset: s.preview ? 0 : -101,
      // --- Skróty ---
      bindings, fixed: [{ name: this.tr('Sesja w projekcie'), combo: fmtKey('⌘1–9') }, { name: this.tr('Kopiuj'), combo: isMac() ? '⌘C' : 'Ctrl+C' }, { name: this.tr('Wklej'), combo: isMac() ? '⌘V' : 'Ctrl+V' }],
      // --- Agenci ---
      availableCount: availableNonShell.length,
      hasAvailableAgents: agentRows.length > 0,
      noAvailableAgents: agentRows.length === 0,
      viewMode: {
        isChat: chat.on,
        isTerm: !chat.on,
        pickChat: () => saveChat({ chatUi: true }),
        pickTerm: () => saveChat({ chatUi: false }),
      },
      togglePerAgent: toggle('perAgentOpen'),
      leader,
      leaderArt: AGENT_ART[leader] || 'shell',
      leaderOptions: agentRows.map(a => ({ id: a.id, name: a.name })),
      pickLeaderSelect: e => setLeader(e.target.value),
      permDefault,
      pickPermSelect: e => setPermDefault(e.target.value),
      permDefaults: PERM_DEFAULTS.map(d => ({
        ...d,
        name: this.tr(d.name),
        selected: permDefault === d.id,
        pick: () => setPermDefault(d.id),
      })),
      permDefaultHint: this.tr((PERM_DEFAULTS.find(d => d.id === permDefault) || PERM_DEFAULTS[0]).hint),
      agents: agentRows,
      cliUpdateModes: CLI_UPDATE_MODES.map(m => ({
        id: m.id,
        name: this.tr(m.name),
        selected: cliUpdates === m.id,
        pick: async () => {
          try {
            if (preview) this.setState({ agentCliUpdates: m.id });
            else await actions.patchLayout({ agentCliUpdates: m.id });
            toast(this.tr('Aktualizacje CLI agentów: {name}', { name: this.tr(m.name) }));
          } catch (e) { toast(String(e)); }
        },
      })),
      cliUpdatesHint: this.tr((CLI_UPDATE_MODES.find(m => m.id === cliUpdates) || CLI_UPDATE_MODES[1]).hint),
      promptCacheTimer,
      togglePromptCacheTimer: async () => {
        const next = !promptCacheTimer;
        try {
          if (preview) this.setState({ promptCacheTimer: next });
          else await actions.patchLayout({ promptCacheTimer: next });
          toast(this.tr(next ? 'Licznik cache promptów włączony.' : 'Licznik cache promptów wyłączony.'));
        } catch (e) { toast(String(e)); }
      },
      // --- Orkiestracja (serwer MCP „desk”) ---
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
      mcpUsageText: formatMcpTodayUsage(p.mcpStatus, layout.mcpDailyLimit === undefined ? 50 : layout.mcpDailyLimit, this.tr('Kierownik')),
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
      lazyMcpEnabled: (s.lazyMcp ? s.lazyMcp.enabled : true),
      hasLazyMcpServers: !!(s.lazyMcp && s.lazyMcp.servers && s.lazyMcp.servers.length),
      toggleLazyMcp: async () => {
        const cur = s.lazyMcp ? s.lazyMcp.enabled : true;
        const next = !cur;
        try {
          const updated = await api.mcpLazySetEnabled(next);
          this.setState({ lazyMcp: { enabled: next, servers: updated.servers.length ? updated.servers : (s.lazyMcp?.servers || []) } });
          toast(this.tr(next ? 'Leniwy start serwerów MCP włączony.' : 'Leniwy start serwerów MCP wyłączony.'));
        } catch (e) { toast(String(e)); }
      },
      lazyMcpServers: lazyMcpServerRows(s.lazyMcp, t => this.tr(t)).map(row => ({
        ...row,
        eagerDisabled: !(s.lazyMcp ? s.lazyMcp.enabled : true),
        busy: !!(s.lazyMcpBusy && s.lazyMcpBusy[row.id]),
        toggleEager: async () => {
          try {
            const updated = await api.mcpLazySetEager(row.name, !row.eager);
            this.setState({ lazyMcp: updated });
            toast(this.tr(!row.eager ? 'Serwer będzie uruchamiany z każdą sesją.' : 'Serwer będzie uruchamiany dopiero przy pierwszym użyciu.'));
          } catch (e) { toast(String(e)); }
        },
        refresh: async () => {
          this.setState({ lazyMcpBusy: { ...(s.lazyMcpBusy || {}), [row.id]: true } });
          try {
            const refreshed = await api.mcpLazyRefresh(row.id);
            const cur = s.lazyMcp || { enabled: true, servers: [] };
            this.setState({
              lazyMcp: { ...cur, servers: cur.servers.map(x => x.id === refreshed.id ? refreshed : x) },
              lazyMcpBusy: { ...(s.lazyMcpBusy || {}), [row.id]: false },
            });
            toast(this.tr('Odświeżono listę narzędzi.'));
          } catch (e) {
            this.setState({ lazyMcpBusy: { ...(s.lazyMcpBusy || {}), [row.id]: false } });
            toast(String(e));
          }
        },
      })),
      orchAgents: availableNonShell.map(a => {
        const auto = ['claude', 'codex', 'gemini'].includes(a.id);
        const on = layout.mcpEnabled !== false;
        return {
          name: AGENT_NAME[a.id] || a.name || a.id,
          art: AGENT_ART[a.id] || 'shell',
          state: !auto ? this.tr('dostępny') : on ? this.tr('MCP') : this.tr('wył.'),
          cls: (!auto || on) ? 'caption t-emerald' : 'caption subtle'
        };
      }),
      nest: numberField('nestLimit', 1, 8, false, nestLimit, n => {
        if (preview) this.setState({ nestLimit: n });
        else return Promise.resolve(actions.patchLayout({ nestLimit: n })).catch(e => toast(String(e)));
      }),
      delegatedEffort,
      delegatedEfforts: [...new Set(['low', 'medium', 'high', delegatedEffort, ''])]
        .map(id => ({ id, name: this.tr(id ? effortLabel(id) : 'Domyślny agenta') })),
      pickDelegatedEffort: e => {
        const delegatedEffort = e.target.value;
        if (preview) this.setState({ delegatedEffort });
        else return Promise.resolve(actions.patchLayout({ delegatedEffort })).catch(e => toast(String(e)));
      },
      toggleAutoClose: () => {
        const next = !autoClose;
        if (preview) this.setState({ autoClose: next });
        else return Promise.resolve(actions.patchLayout({ autoCloseWorkers: next })).catch(e => toast(String(e)));
      },
      autoCleanupOn: loadAutoCleanupPrefs().enabled,
      autoCleanup30: loadAutoCleanupPrefs().idleMinutes === 30,
      autoCleanup120: loadAutoCleanupPrefs().idleMinutes === 120,
      autoCleanup360: loadAutoCleanupPrefs().idleMinutes === 360,
      autoCleanupKeepLast: loadAutoCleanupPrefs().keepLastPerProject,
      toggleAutoCleanup: () => {
        const cur = loadAutoCleanupPrefs();
        saveAutoCleanupPrefs({ ...cur, enabled: !cur.enabled });
        this.setState({ _autoCleanupTick: (s._autoCleanupTick || 0) + 1 });
      },
      setAutoCleanup30: () => {
        const cur = loadAutoCleanupPrefs();
        saveAutoCleanupPrefs({ ...cur, idleMinutes: 30 });
        this.setState({ _autoCleanupTick: (s._autoCleanupTick || 0) + 1 });
      },
      setAutoCleanup120: () => {
        const cur = loadAutoCleanupPrefs();
        saveAutoCleanupPrefs({ ...cur, idleMinutes: 120 });
        this.setState({ _autoCleanupTick: (s._autoCleanupTick || 0) + 1 });
      },
      setAutoCleanup360: () => {
        const cur = loadAutoCleanupPrefs();
        saveAutoCleanupPrefs({ ...cur, idleMinutes: 360 });
        this.setState({ _autoCleanupTick: (s._autoCleanupTick || 0) + 1 });
      },
      toggleAutoCleanupKeepLast: () => {
        const cur = loadAutoCleanupPrefs();
        saveAutoCleanupPrefs({ ...cur, keepLastPerProject: !cur.keepLastPerProject });
        this.setState({ _autoCleanupTick: (s._autoCleanupTick || 0) + 1 });
      },
      managerYolo,
      toggleManagerYolo: () => {
        const next = !managerYolo;
        if (preview) this.setState({ managerYolo: next });
        else return Promise.resolve(actions.patchLayout({ managerYolo: next })).catch(e => toast(String(e)));
      },
      // The agents Desk can give work to without knowing who pays for it.
      freeAgents: availableAgents.filter(a => a.id === 'opencode' || a.acpModes).map(a => {
        const free = (preview ? s.freeAgents : layout.freeAgents) || [];
        const on = free.includes(a.id);
        return {
          on,
          title: this.tr('Praca agenta {name} jest za darmo', { name: AGENT_NAME[a.id] || a.name || a.id }),
          toggle: () => {
            const next = on ? free.filter(id => id !== a.id) : [...free, a.id];
            if (preview) this.setState({ freeAgents: next });
            else return Promise.resolve(actions.patchLayout({ freeAgents: next })).catch(e => toast(String(e)));
          }
        };
      }),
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
      // --- Aktualizacje ---
      appName, version, supportDir, tmuxCommand, showTmux: p.persistentSessions === true,
      checking, installing, confirming, available, updateFound: available, upToDate, unavailable,
      canCheck: !installing && !confirming,
      canInstall, needsManualDownload,
      // While Desk asks about the sessions, the question has the buttons.
      showInstall: canInstall && !confirming,
      confirmRef: this.confirmRef,
      updWidth: progress.width, updPercent: progress.percent, updSize: progress.size,
      checkLabel: checking ? this.tr('sprawdzam…') : this.tr('Sprawdź teraz'),
      installLabel: installing ? (progress.finished ? this.tr('Instaluję…') : downloadLabel) : this.tr('Pobierz i uruchom ponownie'),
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
