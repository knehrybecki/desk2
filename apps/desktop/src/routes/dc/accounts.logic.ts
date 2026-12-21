// @ts-nocheck -- logic ported from Konta.dc.html (mockup runtime contract); data and actions come from props (see routes/accounts.tsx).
import { nativePl } from "@/i18n/native";
import { DCLogic } from "@/dc/logic";
import { accountWeek, fmtReset, quotaColor, switchAdvice } from "../accountsModel";

// API credentials are stored by the native backend, never by the view.
const sources = [
  { name: 'Claude', avatar: 'claude', agent: 'claude', plan: 'Claude Code', path: 'CLAUDE_CONFIG_DIR', period: 'Okno 5 h' },
  { name: 'Codex', avatar: 'codex', agent: 'codex', plan: 'ChatGPT', path: 'CODEX_HOME', period: 'Okno 5 h' },
  { name: 'Gemini', avatar: 'gemini', agent: 'gemini', plan: 'Google', path: 'GEMINI_CLI_HOME', period: 'Dzisiaj' },
  { name: 'Grok API', avatar: 'grok', agent: 'opencode', provider: 'grok', plan: 'API · OpenCode', period: 'Brak danych limitu API', api: true },
  { name: 'OpenAI API', avatar: 'codex', agent: 'codex', provider: 'openai', plan: 'API · Codex', period: 'Brak danych limitu API', api: true },
  { name: 'Anthropic API', avatar: 'claude', agent: 'claude', provider: 'anthropic', plan: 'API · Claude', period: 'Brak danych limitu API', api: true }
];
const sourceIndex = (agent, provider) => Math.max(0, sources.findIndex((x) => provider ? x.provider === provider : x.agent === agent && !x.api));
function blankLogin() {
  return { source: 0, name: '', secret: '', model: '', connected: false, error: '', busy: false };
}
export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.state = { menu: null, suggest: true, dismissed: false, dialog: false, search: '', autoSwitchLocal: undefined, ...blankLogin() };
  }
  renderVals() {
    const toast = this.props.toast || (() => {});
    const actions = this.props.actions;
    const s = this.state;
    const allRows = this.props.rows || [];
    const q = (s.search || '').trim().toLowerCase();
    const rows = q
      ? allRows.filter(a => {
          const src = sources[sourceIndex(a.agent, a.apiProvider)];
          return (a.name + ' ' + a.agent + ' ' + src.name + ' ' + src.plan).toLowerCase().includes(q);
        })
      : allRows;
    const autoSwitch = s.autoSwitchLocal !== undefined ? s.autoSwitchLocal : !!this.props.autoSwitch;
    const nowSec = Math.floor(Date.now() / 1000);
    const active = allRows.find(a => a.isDefault && a.agent === 'claude') || allRows.find(a => a.isDefault);
    const advice = switchAdvice(allRows);
    const showAdvice = s.suggest && !s.dismissed && !!advice;
    const select = async (a) => {
      this.setState({ menu: null, dismissed: false });
      try { await actions.setDefault(a.id); toast(this.tr('Nowe sesje będą korzystać z konta {name}', { name: a.name })); }
      catch (e) { toast(String(e)); }
    };
    const wideCount = [0,4,2][rows.length % 3];
    const accounts = rows.map((a,i) => {
      const source = sources[sourceIndex(a.agent, a.apiProvider)];
      const current = a.isDefault;
      const wide = i < wideCount;
      const resetAt = a.windows.length ? Math.min(...a.windows.map(w => w.resetsAt)) : 0;
      const reset = resetAt ? fmtReset(resetAt, nowSec) : '—';
      const windows = a.windows.length ? a.windows.map((w) => ({
        label: w.label === '5h' ? source.period : this.tr('7 dni'), value: w.percent + '%',
        percent: w.percent, width: w.percent + '%', color: quotaColor(w.percent)
      })) : [{ label: source.period, value: '—', percent: 0, width: '0%', color: quotaColor(0) }];
      return {
        ...a, hasFolder: !a.apiProvider, active: current, inactive: !current, avatar: source.avatar, plan: source.plan, reset,
        classes: (wide ? 'double ' : '') + (current ? 'cyan-glow' : ''),
        menu: s.menu === a.id, menuLabel: this.tr('Opcje konta {name}', { name: a.name }),
        resetHint: this.tr('Reset · {period} · {reset}', { period: source.period, reset }),
        windows,
        toggleMenu: e => { e.stopPropagation(); this.setState({ menu: s.menu === a.id ? null : a.id }); },
        activate: () => select(a),
        folder: () => { this.setState({ menu: null }); actions.reveal(a.dir); toast(a.dir); },
        logout: async () => {
          this.setState({ menu: null });
          try { await actions.remove(a.id); toast(this.tr('Wylogowano z konta {name}', { name: a.name })); }
          catch (e) { toast(String(e)); }
        }
      };
    });
    const source = sources[s.source];
    const closeDialog = () => this.setState({ dialog: false, ...blankLogin() });
    const inUse = name => rows.some(a => a.name.toLowerCase() === name.toLowerCase());
    let number = 1;
    while (inUse(source.name + ' #' + number)) number++;
    const exampleName = source.name + ' #' + number;
    const chartRow = active;
    const chartWindow = chartRow?.windows.find(w => w.label === '5h');
    const chartReset = chartWindow ? fmtReset(chartWindow.resetsAt, nowSec) : '';
    const week = accountWeek(this.props.history || [], active?.id, new Date());
    return {
      autoSwitch,
      toggleAutoSwitch: async () => {
        const next = !autoSwitch;
        this.setState({ autoSwitchLocal: next });
        try {
          await actions.setAutoSwitch?.(next);
          this.setState({ autoSwitchLocal: undefined });
          toast(this.tr(next ? 'Automatyczne przełączanie kont włączone.' : 'Automatyczne przełączanie kont wyłączone.'));
        } catch (e) {
          this.setState({ autoSwitchLocal: undefined });
          toast(String(e));
        }
      },
      search: s.search || '',
      typeSearch: e => this.setState({ search: e.target.value }),
      refreshAccounts: async () => {
        try { await actions.refresh?.(); toast(this.tr('Odświeżono konta i limity.')); }
        catch (e) { toast(String(e)); }
      },
      usageUnavailable:!!this.props.historyError || !week.some(d => d.value !== null), usageNote:this.tr(this.props.historyError ? 'Nie udało się odczytać historii zużycia.' : 'Brak zapisanych odczytów. Historia uzupełni się po odczycie limitów.'), accounts, count: accounts.length, empty: !accounts.length,
      chartPercent: chartWindow ? chartWindow.percent + '%' : this.tr(nativePl["native.unknown"]), chartName: chartRow ? chartRow.name : '—', chartAvatar: chartRow ? sources[sourceIndex(chartRow.agent, chartRow.apiProvider)].avatar : 'claude',
      days: week.map(({label,day,value},i) => {
        const readout = value === null ? this.tr('brak') : value + '%';
        return { label, readout, hint: day + ' · ' + (value === null ? this.tr('Brak danych') : this.tr('{readout} limitu', { readout })),
          labelClass: 'muted', height: (value || 0) + '%', delay: 50*i + 'ms',
          color: value === null ? 'var(--fg-subtle)' : quotaColor(value) };
      }),
      chartLabel: chartRow ? this.tr('limitu w oknie 5 h') : this.tr('Ostatni odczyt'),
      chartNote: chartReset ? this.tr('Reset za {t}', { t: chartReset }) : this.tr('Brak odczytu limitów'),
      suggest: s.suggest, showAdvice, hideAdvice: !showAdvice, adviceClass: showAdvice ? 'amber-glow' : '',
      adviceText: advice ? this.tr('{from} przekroczy limit niedługo. Przełączyć nowe sesje na {to}?', { from: advice.from.name, to: advice.to.name }) : '',
      adviceState: !s.suggest ? this.tr('Sugestie są wyłączone.') : s.dismissed && advice ? this.tr('Konto {name} pozostaje aktywne.', { name: advice.from.name }) :
        active ? this.tr('Nowe sesje korzystają z konta {name}.', { name: active.name }) : this.tr('Wybierz konto do nowych sesji.'),
      adviceColor: s.suggest && active ? 'var(--emerald)' : 'var(--fg-subtle)',
      toggleSuggestions: () => this.setState({ suggest: !s.suggest, dismissed: false }),
      accept: () => { if (showAdvice) select(advice.to); },
      decline: () => this.setState({ dismissed: true }),
      closeMenu: () => { if (s.menu !== null) this.setState({ menu: null }); },
      dialog: s.dialog, closeDialog, openDialog: () => this.setState({ ...blankLogin(), dialog: true, menu: null }),
      stop: e => e.stopPropagation(),
      onKey: e => {
        if (e.key === 'Escape') {
          if (s.dialog) closeDialog();
          else this.setState({ menu: null });
        }
      },
      providers: sources.map((provider,i) => ({
        name: provider.name, selected: s.source === i,
        pick: () => { if (i !== s.source) this.setState({ source: i, secret: '', model: '', connected: false, error: '' }); }
      })),
      providerName: source.name, providerAvatar: source.avatar, exampleName,
      name: s.name, secret: s.secret, model: s.model, needsModel: source.provider === 'grok', busy:s.busy, error: s.error, hasError: !!s.error, connected: s.connected,
      browserLogin: !source.api && !s.connected, apiLogin: !!source.api,
      typeName: e => this.setState({ name: e.target.value, error: '' }),
      typeKey: e => this.setState({ secret: e.target.value, error: '' }),
      typeModel: e => this.setState({ model: e.target.value, error: '' }),
      // Creates the account and opens a terminal tile running the returned login command.
      login: async () => {
        const name = s.name.trim() || exampleName;
        if (inUse(name)) return this.setState({ error: this.tr('Wybierz inną nazwę. Takie konto już istnieje.') });
        this.setState({ busy: true, error: '' });
        try {
          await actions.startLogin(source.agent, name);
          this.setState({ connected: true, busy: false, name });
        } catch (e) { this.setState({ busy: false, error: String(e) }); }
      },
      addAccount: async () => {
        if (s.busy) return;
        const name = s.name.trim() || exampleName;
        if (source.api) {
          if (!s.secret.trim()) return this.setState({ error: this.tr('Wpisz klucz API.') });
          if (source.provider === 'grok' && !/^xai\/[a-zA-Z0-9._:-]+$/.test(s.model.trim())) return this.setState({ error: this.tr('Wpisz model w formacie xai/nazwa-modelu.') });
          const secret = s.secret;
          this.setState({ secret: '', busy: true, error: '' });
          try {
            await actions.addApi(source.provider, name, secret, source.provider === 'grok' ? s.model.trim() : null);
            closeDialog();
            toast(this.tr('Dodano konto {name}', { name }));
          } catch { this.setState({ busy: false, error: this.tr('Nie udało się zapisać konta w pęku kluczy. Sprawdź dostęp do pęku kluczy i spróbuj ponownie.') }); }
          return;
        }
        if (!s.connected) return this.setState({ error: this.tr('Najpierw zaloguj się w przeglądarce.') });
        closeDialog();
        toast(this.tr('Dodano konto {name}', { name }));
      }
    };
  }
}
