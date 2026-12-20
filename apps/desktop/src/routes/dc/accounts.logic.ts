// @ts-nocheck -- logic ported from Konta.dc.html (mockup runtime contract); data and actions come from props (see routes/accounts.tsx).
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { DCLogic } from "@/dc/logic";
import { fmtReset, peak, quotaColor, switchAdvice } from "../accountsModel";

// Providers of the "Dodaj konto" dialog. API-key providers have no backend yet.
const sources = [
  { name: 'Claude', avatar: 'claude', agent: 'claude', plan: 'Claude Code', path: 'CLAUDE_CONFIG_DIR', period: 'Okno 5 h' },
  { name: 'Codex', avatar: 'codex', agent: 'codex', plan: 'ChatGPT', path: 'CODEX_HOME', period: 'Okno 5 h' },
  { name: 'Gemini', avatar: 'gemini', agent: 'gemini', plan: 'Google', path: 'GEMINI_CLI_HOME', period: 'Dzisiaj' },
  { name: 'Grok API', avatar: 'grok', plan: 'Klucz API', path: '~/.desk/grok', period: 'Miesięcznie', api: true },
  { name: 'OpenAI API', avatar: 'codex', plan: 'Klucz API', path: '~/.desk/openai', period: 'Miesięcznie', api: true }
];
// TODO(backend): daily usage history (the chart); only the current 5h/7d windows are readable today.
const week = [
  ['Pn','Poniedziałek',35], ['Wt','Wtorek',58], ['Śr','Środa',43], ['Cz','Czwartek',63],
  ['Pt','Piątek',51], ['Sb','Sobota',74], ['Nd','Niedziela',null]
];
const sourceIndex = (agent) => Math.max(0, sources.findIndex((x) => x.agent === agent));
function blankLogin() {
  return { source: 0, name: '', secret: '', connected: false, error: '', busy: false };
}
export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.state = { menu: null, suggest: true, dismissed: false, dialog: false, ...blankLogin() };
  }
  renderVals() {
    const toast = this.props.toast || (() => {});
    const actions = this.props.actions;
    const s = this.state;
    const rows = this.props.rows || [];
    const nowSec = Math.floor(Date.now() / 1000);
    const active = rows.find(a => a.isDefault && a.agent === 'claude') || rows.find(a => a.isDefault);
    const advice = switchAdvice(rows);
    const showAdvice = s.suggest && !s.dismissed && !!advice;
    const select = async (a) => {
      this.setState({ menu: null, dismissed: false });
      try { await actions.setDefault(a.id); toast(this.tr('Nowe sesje będą korzystać z konta {name}', { name: a.name })); }
      catch (e) { toast(String(e)); }
    };
    const wideCount = [0,4,2][rows.length % 3];
    const accounts = rows.map((a,i) => {
      const source = sources[sourceIndex(a.agent)];
      const current = a.isDefault;
      const wide = i < wideCount;
      const resetAt = a.windows.length ? Math.min(...a.windows.map(w => w.resetsAt)) : 0;
      const reset = resetAt ? fmtReset(resetAt, nowSec) : '—';
      const windows = a.windows.length ? a.windows.map((w) => ({
        label: w.label === '5h' ? source.period : this.tr('7 dni'), value: w.percent + '%',
        percent: w.percent, width: w.percent + '%', color: quotaColor(w.percent)
      })) : [{ label: source.period, value: '—', percent: 0, width: '0%', color: quotaColor(0) }];
      return {
        ...a, active: current, inactive: !current, avatar: source.avatar, plan: source.plan, reset,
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
    const chartPct = chartRow && chartRow.windows.length ? peak(chartRow) : 0;
    const chartReset = chartRow && chartRow.windows.length ? fmtReset(Math.min(...chartRow.windows.map(w => w.resetsAt)), nowSec) : '';
    return {
      usageUnavailable:!isBrowserPreview(), usageNote:this.tr(nativePl["native.usage"]), accounts, count: accounts.length, empty: !accounts.length,
      chartPercent: chartRow && chartRow.windows.length ? chartPct + '%' : this.tr(nativePl["native.unknown"]), chartName: chartRow ? chartRow.name : '—', chartAvatar: chartRow ? sources[sourceIndex(chartRow.agent)].avatar : 'claude',
      days: week.map(([label,day,previewValue],i) => {
        const value = isBrowserPreview() ? previewValue : null;
        const readout = value === null ? this.tr('brak') : value + '%';
        return { label, readout, hint: day + ' · ' + (value === null ? this.tr('Brak danych') : this.tr('{readout} limitu', { readout })),
          labelClass: i === 5 ? 't-amber' : 'muted', height: (value || 0) + '%', delay: 50*i + 'ms',
          color: i === 5 ? quotaColor(value) : 'color-mix(in oklab, var(--accent) 54%, var(--elevated-2))' };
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
        pick: () => { if (i !== s.source) this.setState({ source: i, secret: '', connected: false, error: '' }); }
      })),
      providerName: source.name, providerAvatar: source.avatar, exampleName,
      name: s.name, secret: s.secret, error: s.error, hasError: !!s.error, connected: s.connected,
      browserLogin: !source.api && !s.connected, apiLogin: !!source.api,
      typeName: e => this.setState({ name: e.target.value, error: '' }),
      typeKey: e => this.setState({ secret: e.target.value, error: '' }),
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
      addAccount: () => {
        const name = s.name.trim() || exampleName;
        // TODO(backend): API-key accounts (Grok API, OpenAI API) need the keychain store.
        if (source.api) return this.setState({ error: this.tr('Konta z kluczem API będą dostępne po dodaniu pęku kluczy.') });
        if (!s.connected) return this.setState({ error: this.tr('Najpierw zaloguj się w przeglądarce.') });
        closeDialog();
        toast(this.tr('Dodano konto {name}', { name }));
      }
    };
  }
}
