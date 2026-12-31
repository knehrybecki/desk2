// @ts-nocheck -- logic ported from Konta.dc.html (mockup runtime contract); data and actions come from props (see routes/accounts.tsx).
import { createElement } from "react";
import { nativePl } from "@/i18n/native";
import { DCLogic } from "@/dc/logic";
import { listMotion } from "@/lib/listMotion";
import { WeeklyLimits } from "../WeeklyLimits";
import {
  accountWeek,
  clockHHMM,
  dayClock,
  decidingOf,
  fmtPace,
  hasKnownReset,
  isAccountUsable,
  isWindowExpired,
  quotaColor,
  resetsIn,
  switchAdvice,
  windowElapsed,
  windowForecast,
} from "../accountsModel";

// API credentials are stored by the native backend, never by the view.
const sources = [
  { name: 'Claude', avatar: 'claude', agent: 'claude', plan: 'Claude Code', path: 'CLAUDE_CONFIG_DIR', period: 'Okno 5 h' },
  { name: 'Codex', avatar: 'codex', agent: 'codex', plan: 'ChatGPT', path: 'CODEX_HOME', period: 'Okno 5 h' },
  { name: 'Gemini', avatar: 'gemini', agent: 'gemini', plan: 'Google', path: 'GEMINI_CLI_HOME', period: 'Dzisiaj', fixed: true },
  { name: 'Grok API', avatar: 'grok', agent: 'opencode', provider: 'grok', plan: 'API · OpenCode', period: 'Brak danych limitu API', api: true },
  { name: 'OpenAI API', avatar: 'codex', agent: 'codex', provider: 'openai', plan: 'API · Codex', period: 'Brak danych limitu API', api: true },
  { name: 'Anthropic API', avatar: 'claude', agent: 'claude', provider: 'anthropic', plan: 'API · Claude', period: 'Brak danych limitu API', api: true },
  // The CLI keeps one sign-in of its own: no account is added for it.
  { name: 'Antigravity', avatar: 'antigravity', agent: 'agy', plan: 'Google', period: 'Okno 5 h', fixed: true }
];
/** An account that was added or signed out moves its neighbours; a search does not. */
const accountsMotion = listMotion(".account");
/** From this age on a card says when its numbers are from. */
const OLD_SECONDS = 15 * 60;
const sourceIndex = (agent, provider) => Math.max(0, sources.findIndex((x) => provider ? x.provider === provider : x.agent === agent && !x.api));
/** "14:05" today, else "23.12 14:05". */
function when(seconds, now) {
  const at = new Date(seconds * 1000);
  const time = at.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  return at.toDateString() === new Date(now * 1000).toDateString() ? time : at.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' }) + ' ' + time;
}
function blankLogin() {
  return { source: 0, name: '', secret: '', model: '', connected: false, error: '', busy: '' };
}
export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.state = { menu: null, suggest: true, dismissed: false, dialog: false, search: '', refreshing: false, autoSwitchLocal: undefined, ...blankLogin() };
  }
  renderVals() {
    const toast = this.props.toast || (() => {});
    const actions = this.props.actions;
    const s = this.state;
    const allRows = (this.props.rows || []).filter(a => !(a.agent === 'gemini' && !a.apiProvider));
    const q = (s.search || '').trim().toLowerCase();
    const rows = q
      ? allRows.filter(a => {
          const src = sources[sourceIndex(a.agent, a.apiProvider)];
          return (a.name + ' ' + a.agent + ' ' + src.name + ' ' + src.plan).toLowerCase().includes(q);
        })
      : allRows;
    const autoSwitch = s.autoSwitchLocal !== undefined ? s.autoSwitchLocal : !!this.props.autoSwitch;
    const nowSec = Math.floor(Date.now() / 1000);
    const active = allRows.find(a => a.isDefault && isAccountUsable(a) && a.agent === 'claude') || allRows.find(a => a.isDefault && isAccountUsable(a));
    const advice = switchAdvice(allRows, nowSec);
    const showAdvice = s.suggest && !s.dismissed && !!advice;
    const shortDays = [this.tr('nd.'), this.tr('pn.'), this.tr('wt.'), this.tr('śr.'), this.tr('czw.'), this.tr('pt.'), this.tr('sob.')];
    const around = (atSec) => {
      const time = clockHHMM(atSec);
      const d = new Date(atSec * 1000);
      if (d.toDateString() === new Date(nowSec * 1000).toDateString()) return this.tr('dziś ok. {time}', { time });
      return this.tr('{day} ok. {time}', { day: shortDays[d.getDay()], time });
    };
    const select = async (a) => {
      this.setState({ menu: null, dismissed: false });
      try { await actions.setDefault(a.id); toast(this.tr('Nowe sesje będą korzystać z konta {name}', { name: a.name })); }
      catch (e) { toast(String(e)); }
    };
    const wideCount = [0,4,2][rows.length % 3];
    const why = (a) => {
      switch (a.problem) {
        case 'signedOut': return this.tr('Konto nie jest zalogowane.');
        case 'expired': return this.tr('Logowanie wygasło, Desk nie odczyta limitu.');
        case 'unavailable': return this.tr('Nie udało się teraz odczytać limitu. Jeśli tak zostaje, zaloguj ponownie.');
        case 'noReading': return this.tr('Brak odczytu. Pojawi się po pierwszej pracy w sesji; jeśli konto jest wylogowane, zaloguj.');
        case 'notShared': return this.tr('Gemini CLI nie podaje limitu poza rozmową. Sprawdź /stats w sesji Gemini.');
        case 'noCli': return this.tr('Nie znaleziono programu tego agenta na komputerze.');
        case 'oldCli': return this.tr('Zaktualizuj agy: ta wersja nie podaje limitu.');
        default: return '';
      }
    };
    const groupName = (group) => group === 'Claude and GPT' ? this.tr('Claude i GPT') : group;
    const readNote = (a) => a.windows.length && a.checkedAt && nowSec - a.checkedAt > OLD_SECONDS ? this.tr('Stan z {when}.', { when: when(a.checkedAt, nowSec) }) : '';
    const accounts = rows.map((a,i) => {
      const source = sources[sourceIndex(a.agent, a.apiProvider)];
      const usable = isAccountUsable(a);
      const current = a.isDefault && usable;
      const canActivate = !a.isDefault && usable;
      const wide = i < wideCount;
      const windows = a.windows.length ? a.windows.map((w) => {
        const period = w.label === '5h' ? this.tr(source.period) : this.tr('7 dni');
        const label = w.group ? groupName(w.group) + ' · ' + period : period;
        if (isWindowExpired(w, nowSec)) {
          const ended = this.tr('Okno minęło · brak nowego odczytu');
          return {
            label, value: '—', title: ended, percent: 0, width: '0%', color: 'var(--fg-muted)',
            hasTick: false, tickLeft: '0%', hasMeta: true, resetText: ended,
            hasElapsed: false, elapsedText: '', hasForecast: false, forecastText: '', forecastClass: '',
            hasBudget: false, budgetText: '',
          };
        }
        if (!hasKnownReset(w, nowSec)) {
          const unknown = this.tr('Nieznany czas odnowienia');
          return {
            label, value: w.percent + '%', title: unknown, percent: w.percent, width: w.percent + '%', color: quotaColor(w.percent),
            hasTick: false, tickLeft: '0%', hasMeta: true, resetText: unknown,
            hasElapsed: false, elapsedText: '', hasForecast: false, forecastText: '', forecastClass: '',
            hasBudget: false, budgetText: '',
          };
        }
        const gone = windowElapsed(w.resetsAt, w.label, nowSec);
        const resetText = this.tr('reset {when} · za {left}', { when: dayClock(w.resetsAt, nowSec, shortDays), left: resetsIn(w.resetsAt, nowSec) });
        const elapsedText = gone !== null ? this.tr('▲ minęło {n}% okna', { n: Math.round(gone * 100) }) : '';
        const f = windowForecast(w.percent, w.resetsAt, w.label, nowSec);
        let forecastText = '';
        let forecastClass = '';
        let budgetText = '';
        if (f) {
          if (f.endsAt !== null) {
            forecastText = this.tr('tempo {pace}%/h → 100% {when}, {left} przed resetem', {
              pace: fmtPace(f.pacePerHour), when: around(f.endsAt), left: resetsIn(nowSec + f.beforeReset, nowSec),
            });
            forecastClass = f.beforeReset > 86_400 ? 'high' : 'warn';
          } else {
            forecastText = this.tr('tempo {pace}%/h → na koniec okna ok. {end}%', {
              pace: fmtPace(f.pacePerHour), end: Math.round(f.endPercent),
            });
          }
          if (f.dailyBudget !== null) {
            budgetText = this.tr('żeby dociągnąć do resetu: najwyżej {n}% dziennie', { n: f.dailyBudget.toFixed(1) });
          }
        }
        return {
          label, value: w.percent + '%',
          title: [resetText, elapsedText, forecastText, budgetText].filter(Boolean).join(' · '),
          percent: w.percent, width: w.percent + '%', color: quotaColor(w.percent),
          hasTick: gone !== null, tickLeft: gone !== null ? (gone * 100).toFixed(1) + '%' : '0%',
          hasMeta: true, resetText,
          hasElapsed: !!elapsedText, elapsedText,
          hasForecast: !!forecastText, forecastText, forecastClass,
          hasBudget: !!budgetText, budgetText,
        };
      }) : [{
        label: this.tr(source.period), value: a.apiProvider ? '—' : this.tr('brak odczytu'), title: '', percent: 0, width: '0%', color: quotaColor(0),
        hasTick: false, tickLeft: '0%', hasMeta: false, resetText: '', hasElapsed: false, elapsedText: '',
        hasForecast: false, forecastText: '', forecastClass: '', hasBudget: false, budgetText: '',
      }];
      const note = [why(a), readNote(a)].filter(Boolean).join(' ');
      const needsInstall = !a.apiProvider && a.cliInstalled === false;
      const canLogin = Boolean(a.loginCommand || (needsInstall && a.installable));
      return {
        ...a, hasFolder: !a.apiProvider, active: current, inactive: canActivate, avatar: source.avatar, plan: source.plan,
        classes: (wide ? 'double ' : '') + (current ? 'cyan-glow' : ''),
        menu: s.menu === a.id, menuLabel: this.tr('Opcje konta {name}', { name: a.name }),
        windows, note, hasNote: !!note, canLogin,
        loginLabel: needsInstall ? this.tr('Zainstaluj i zaloguj') : this.tr('Zaloguj'),
        login: async () => {
          try {
            if (actions.loginAccount) await actions.loginAccount(a);
            else await actions.login(a.loginCommand);
          }
          catch (e) { toast(String(e)); }
        },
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
    const limits = createElement(WeeklyLimits, {
      rows: rows.map((a) => ({ ...a, avatar: sources[sourceIndex(a.agent, a.apiProvider)].avatar, from: readNote(a) })),
      activeId: active?.id, samples: this.props.history || [], now: nowSec, tr: (text) => this.tr(text)
    });
    const source = sources[s.source];
    const closeDialog = () => this.setState({ dialog: false, ...blankLogin() });
    const inUse = name => rows.some(a => a.name.toLowerCase() === name.toLowerCase());
    let number = 1;
    while (inUse(source.name + ' #' + number)) number++;
    const exampleName = source.name + ' #' + number;
    const chartRow = active;
    const chartWindow = chartRow && decidingOf(chartRow, nowSec).find(w => w.label === '5h');
    const chartReset = chartWindow && hasKnownReset(chartWindow, nowSec) ? resetsIn(chartWindow.resetsAt, nowSec) : '';
    const week = accountWeek(this.props.history || [], active?.id, new Date(), chartWindow?.percent);
    const readAt = Math.max(0, ...allRows.map(a => a.checkedAt || 0));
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
      hasReadAt: readAt > 0, readAt: readAt ? this.tr('Odczyt {when}', { when: when(readAt, nowSec) }) : '',
      typeSearch: e => this.setState({ search: e.target.value }),
      refreshAccounts: async () => {
        if (this.state.refreshing) return;
        this.setState({ refreshing: true });
        try { await actions.refresh?.(); toast(this.tr('Odświeżono konta i limity.')); }
        catch (e) { toast(String(e)); }
        finally { this.setState({ refreshing: false }); }
      },
      refreshing: s.refreshing, refreshIcon: s.refreshing ? 'is-loading-icon' : '',
      noneText: this.tr('Brak') + ': ' + (s.search || '').trim(), clearSearch: () => this.setState({ search: '' }), accountsMotion,
      usageUnavailable:!!this.props.historyError || !week.some(d => d.value !== null), usageNote:this.tr(this.props.historyError ? 'Nie udało się odczytać historii zużycia.' : 'Brak zapisanych odczytów. Historia uzupełni się po odczycie limitów.'), limits, accounts, count: accounts.length, empty: !allRows.length, noResults: allRows.length > 0 && !accounts.length,
      chartColor: chartWindow ? quotaColor(chartWindow.percent) : 'var(--fg-muted)',
      chartPercent: chartWindow ? chartWindow.percent + '%' : this.tr(nativePl["native.unknown"]), chartName: chartRow ? chartRow.name : '—', chartAvatar: chartRow ? sources[sourceIndex(chartRow.agent, chartRow.apiProvider)].avatar : 'claude',
      days: week.map(({label,day,value}) => {
        const readout = value === null ? this.tr('brak') : value + '%';
        return { label: this.tr(label), readout, hint: this.tr(day) + ' · ' + (value === null ? this.tr('Brak danych') : this.tr('{readout} limitu', { readout })),
          labelClass: 'muted', height: (value || 0) + '%',
          color: value === null ? 'var(--fg-subtle)' : quotaColor(value) };
      }),
      chartLabel: chartRow ? this.tr('limitu w oknie 5 h') : this.tr('Ostatni odczyt'),
      chartNote: chartReset ? this.tr('Reset za {t}', { t: chartReset }) : chartWindow ? this.tr('Nieznany czas odnowienia') : this.tr('Brak odczytu limitów'),
      suggest: s.suggest, showAdvice, hideAdvice: !showAdvice, adviceClass: showAdvice ? 'amber-glow' : '',
      adviceAvatar: advice ? sources[sourceIndex(advice.to.agent, advice.to.apiProvider)].avatar : 'claude',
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
        name: provider.name, selected: s.source === i, fixed: provider.fixed,
        pick: () => { if (i !== s.source) this.setState({ source: i, secret: '', model: '', connected: false, error: '' }); }
      })).filter((provider) => !provider.fixed),
      providerName: source.name, providerAvatar: source.avatar, exampleName,
      name: s.name, secret: s.secret, model: s.model, needsModel: source.provider === 'grok', busy: !!s.busy, loginBusy: s.busy === 'login', addBusy: s.busy === 'add', error: s.error, hasError: !!s.error, connected: s.connected,
      browserLogin: !source.api && !s.connected, apiLogin: !!source.api,
      typeName: e => this.setState({ name: e.target.value, error: '' }),
      typeKey: e => this.setState({ secret: e.target.value, error: '' }),
      typeModel: e => this.setState({ model: e.target.value, error: '' }),
      // Creates the account and opens a terminal tile running the returned login command.
      login: async () => {
        const name = s.name.trim() || exampleName;
        if (inUse(name)) return this.setState({ error: this.tr('Wybierz inną nazwę. Takie konto już istnieje.') });
        this.setState({ busy: 'login', error: '' });
        try {
          const started = await actions.startLogin(source.agent, name);
          if (started === false) { this.setState({ busy: '' }); return; }
          this.setState({ connected: true, busy: '', name });
        } catch (e) { this.setState({ busy: '', error: String(e) }); }
      },
      addAccount: async () => {
        if (s.busy) return;
        const name = s.name.trim() || exampleName;
        if (source.api) {
          if (!s.secret.trim()) return this.setState({ error: this.tr('Wpisz klucz API.') });
          if (source.provider === 'grok' && !/^xai\/[a-zA-Z0-9._:-]+$/.test(s.model.trim())) return this.setState({ error: this.tr('Wpisz model w formacie xai/nazwa-modelu.') });
          const secret = s.secret;
          this.setState({ secret: '', busy: 'add', error: '' });
          try {
            await actions.addApi(source.provider, name, secret, source.provider === 'grok' ? s.model.trim() : null);
            closeDialog();
            toast(this.tr('Dodano konto {name}', { name }));
          } catch (e) {
            // Never reflect arbitrary errors from a command that receives the secret.
            const hint = [
              'Brakuje programu secret-tool. Zainstaluj pakiet libsecret-tools.',
              'Uruchom usługę Secret Service i odblokuj systemowy pęk kluczy.',
              'Klucz jest za długi dla Menedżera poświadczeń Windows (maks. 2560 bajtów).',
            ].find(text => e === text || e === this.tr(text));
            this.setState({ busy: '', error: this.tr(hint || 'Nie udało się zapisać konta w pęku kluczy. Sprawdź dostęp do pęku kluczy i spróbuj ponownie.') });
          }
          return;
        }
        if (!s.connected) return this.setState({ error: this.tr('Najpierw zaloguj się w przeglądarce.') });
        closeDialog();
        toast(this.tr('Dodano konto {name}', { name }));
      }
    };
  }
}
