// @ts-nocheck -- logic ported from Zdalnie.dc.html (mockup runtime contract); data and actions come from props (routes/remote.tsx, remoteModel.ts).
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DCLogic } from "@/dc/logic";
import { ago, previewDevice, qrFor } from "../remoteModel";

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const deviceIdsKey = list => (list || []).map(d => d.id).sort().join('\0');

const NET_ROUTES = [
  {id: 'iroh', name: 'Wbudowane połączenie P2P', rec: true, note: 'Darmowe, w aplikacji, bez kont i bez przekierowania portów. Szyfrowane end-to-end. Najpierw próbuje bezpośrednio, a gdy się nie da, idzie przez przekaźnik.'},
  {id: 'cloudflare', name: 'Tunel Cloudflare', note: 'Darmowy. Potrzebna domena w Cloudflare. Dostęp chroni Cloudflare Access: tylko Twoje konto.'},
  {id: 'tailscale', name: 'Tailscale', note: 'Darmowy plan osobisty. Wymaga konta Tailscale na komputerze i telefonie.'}
];
const NET_STEPS = {
  iroh: ['Przekaźnik osiągalny','Połączenie bezpośrednie przez internet','Szyfrowanie end-to-end'],
  cloudflare: ['Tunel Cloudflare działa','Cloudflare Access: tylko Twoje konto','Telefon łączy się przez desk.example.com'],
  tailscale: ['Tailscale połączony','Telefon widzi Maka w sieci Tailscale','Szyfrowanie WireGuard']
};
const REMOTE_TABS = [
  ['start','Start','M3 10 12 3l9 7v9a2 2 0 0 1-2 2h-5v-7h-4v7H5a2 2 0 0 1-2-2z'],
  ['chat','Czat','M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-5 3V6a2 2 0 0 1 2-2z'],
  ['bus','Bus','M2 12h5l3-9 4 18 3-9h5'],
  ['tui','TUI','m5 5 7 7-7 7m8 0h7']
];
const REMOTE_KEYS = [
  ['Esc','^['], ['Ctrl+C','^C'], ['Tab','⇥'], ['↑','^[[A','W górę'], ['↓','^[[B','W dół']
];
const REMOTE_ICONS = {
  ios: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 5h2m-3 14h4',
  android: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 5h.01',
  ipad: 'M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 19h.01',
  local: 'M4 5h16v12H4zM2 19h20',
  server: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h.01M6 17h.01',
  ssh: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM7 9l3 3-3 3m6 0h4',
  cloud: 'M6 19a5 5 0 0 1-1-9 7 7 0 0 1 13.5-.8A5 5 0 0 1 18 19Z',
  mail: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 7l9 6 9-6'
};

export class Component extends DCLogic {
  constructor(props) {
    super(props);
    // Browser-preview state; native Tauri uses remoteNative.tsx with real remote_* commands.
    this.alive = false;
    this.flagsGen = 0;
    this.unlistenRemote = null;
    this.state = {
      now: Math.floor(Date.now() / 1000), terminalFlags: {},
      tab: 'start', decision: '', chat: false, gitStatus: false, output: [], strokes: 0,
      machines: [],
      channels: [
        {kind: 'mail',name: 'E-mail',detail: '',on: false}
      ],
      dialog: '', host: '', user: '', identity: '', hostError: '', notice: '',
      route: 'iroh', testStep: -1, pushOn: {ios: false, android: false},
      pushEvents: [['Agent czeka na zgodę',false],['Agent skończył pracę',false],['CI na czerwono',false],['Agent dzwoni',false],['Raport bota',false]],
      quiet: false, banner: false, delivery: ''
    };
  }
  componentDidMount() {
    this.alive = true;
    this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.startCountdown();
    this.loadTerminalFlags();
    if (isTauri()) {
      listen('remote://status', ev => {
        if (!this.alive || !Array.isArray(ev.payload)) return;
        this.flagsGen++;
        this.applyRemoteDevices(ev.payload);
      }).then(off => {
        if (this.alive) this.unlistenRemote = off;
        else off();
      }).catch(() => {});
    }
  }
  componentDidUpdate(prevProps) {
    if (deviceIdsKey(prevProps && prevProps.devices) !== deviceIdsKey(this.props.devices)) {
      this.loadTerminalFlags();
    }
  }
  componentWillUnmount() {
    this.alive = false;
    if (this.unlistenRemote) { this.unlistenRemote(); this.unlistenRemote = null; }
    clearInterval(this.routeTimer); clearTimeout(this.bannerTimer); clearTimeout(this.deliveryTimer);
    clearInterval(this.interval);
    clearTimeout(this.toastTimer);
  }
  applyRemoteDevices(list) {
    const terminalFlags = {};
    for (const d of list) {
      if (d && d.nodeId) terminalFlags[d.nodeId] = d.terminalAccess === true;
    }
    this.setState({terminalFlags});
  }
  loadTerminalFlags() {
    if (!isTauri()) return;
    const gen = ++this.flagsGen;
    invoke('remote_devices')
      .then(list => {
        if (!this.alive || gen !== this.flagsGen || !Array.isArray(list)) return;
        this.applyRemoteDevices(list);
      })
      .catch(e => {
        if (this.alive) this.notify(String(e), this.props.toast || (() => {}));
      });
  }
  startCountdown() {
    clearInterval(this.interval);
    if (this.reduced) return;
    this.interval = setInterval(() => this.setState({now: Math.floor(Date.now() / 1000)}),1000);
  }
  regenerate() {
    this.props.actions.newPairing();
  }
  notify(text,toast) {
    if (this.props.toast) { toast(text); return; }
    clearTimeout(this.toastTimer);
    this.setState({notice: text});
    if (!this.reduced) this.toastTimer = setTimeout(() => this.setState({notice: ''}),3600);
  }
  async switchDevice(id,field,current) {
    const toast = this.props.toast || (() => {});
    if (field !== 'terminal') {
      this.notify(this.tr(nativePl["native.unavailable"]),toast);
      return;
    }
    const next = !current;
    if (!isTauri()) {
      this.setState(s => ({terminalFlags: {...s.terminalFlags,[id]: next}}));
      return;
    }
    const gen = ++this.flagsGen;
    try {
      const updated = await invoke('remote_set_terminal_access',{nodeId: id,enabled: next});
      if (!this.alive || gen !== this.flagsGen) return;
      if (!updated) {
        this.notify(this.tr('Nie znaleziono urządzenia.'),toast);
        return;
      }
      this.setState(s => ({terminalFlags: {...s.terminalFlags,[id]: next}}));
    } catch (e) {
      if (this.alive) this.notify(String(e),toast);
    }
  }
  addHost() {
    if (!isBrowserPreview()) { this.notify(this.tr(nativePl["native.unavailable"]), this.props.toast || (() => {})); return; }
    const host = this.state.host.trim(), user = this.state.user.trim();
    if (!host || !user || /\s/.test(host + user)) {
      this.setState({hostError: 'Podaj host i użytkownika bez spacji.'});
      return;
    }
    if (this.state.machines.some(m => m.host && m.host.toLowerCase() === host.toLowerCase())) {
      this.setState({hostError: 'Ten host jest już na liście.'});
      return;
    }
    this.setState(s => ({
      machines: [...s.machines,{kind: 'ssh',name: host,host,detail: user + '@' + host + ' · ' + s.identity,connected: false}],
      dialog: '',hostError: '',host: '',user: ''
    }));
  }
  renderVals() {
    const go = this.props.go || (() => {});
    const toast = this.props.toast || (() => {});
    const s = this.state;
    const set = patch => () => this.setState(patch);
    const field = name => e => this.setState({[name]: e.target.value,hostError: ''});
    const notify = text => this.notify(text,toast);
    const realDevices = this.props.devices || [];
    const nowSec = s.now;
    const unavailable = this.tr(nativePl["native.unavailable"]);
    const soon = () => notify(unavailable);
    const terminalOf = d => (s.terminalFlags[d.id] !== undefined ? !!s.terminalFlags[d.id] : !!d.terminalAccess);
    const online = realDevices.filter(d => d.route).length;
    const devices = realDevices.map(d => {
      const push = false, terminal = terminalOf(d);
      return {
        ...d, icon: REMOTE_ICONS[d.kind], push, terminal,
        pushDisabled: true, pushTitle: unavailable,
        dot: d.route ? 'dot dot--emerald' : 'dot',
        state: (d.route ? this.tr('online · {route}',{route: d.route}) : this.tr('ostatnio {ago}',{ago: ago(d.lastSeen,nowSec,this.props.lang)})) + ' · ' + d.fingerprint,
        ask: set({dialog: d.id,notice: ''}),
        togglePush: soon,
        toggleTerminal: () => this.switchDevice(d.id,'terminal',terminal)
      };
    });
    const phone = kind => {
      // A demo of "a phone of this kind": never bound to one real device unless it is the only one.
      const device = previewDevice(devices,kind);
      return {
        paired: !!device, unpaired: !device, push: false, muted: !!device,
        pushDisabled: true, pushTitle: unavailable,
        terminal: !!device && device.terminal, noTerminal: !!device && !device.terminal,
        // Inert on purpose: a grant is changed only from a device's own row, by its node id.
        allowTerminal: () => notify(this.tr('Terminal włączysz przy konkretnym urządzeniu, w jego wierszu.')),
        allowPush: soon,
        repair: () => {
          this.regenerate();
          this.setState({tab: kind === 'ios' ? 'start' : s.tab});
          notify(this.tr('Zeskanuj nowy kod telefonem.'));
        }
      };
    };
    const screen = {};
    const phoneTabs = REMOTE_TABS.map(([id,name,icon]) => {
      screen[id] = s.tab === id;
      return {id,name:this.tr(name),icon,selected: screen[id],pick: set({tab: id})};
    });
    const waiting = !s.decision, approved = s.decision === 'yes';
    const result = this.tr(approved ? 'Zatwierdzono z iPhone’a' : 'Odrzucono z iPhone’a');
    const decide = yes => {
      if (!isBrowserPreview()) { soon(); return; }
      if (this.state.decision) return;
      this.setState({decision: yes ? 'yes' : 'no'});
      notify(this.tr(yes ? 'Zatwierdzono z iPhone’a' : 'Odrzucono z iPhone’a'));
    };
    const keys = REMOTE_KEYS.map(([key,echo,label]) => ({
      key,label: label || key,
      tap: () => this.setState(prev => ({
        strokes: prev.strokes + 1,
        output: [...prev.output,{key,echo,index: String(prev.strokes + 1).padStart(2,'0')}].slice(-5)
      }))
    }));
    const toggleItem = (list,index,field) => () => this.setState(prev => ({
      [list]: prev[list].map((item,i) => i === index ? {...item,[field]: !item[field]} : item)
    }));
    const target = devices.find(d => d.id === s.dialog);
    const cancel = set({dialog: '',hostError: ''});
    const pairing = this.props.pairing;
    const seconds = pairing ? Math.max(0, pairing.expiresAt - nowSec) : 0;
    const valid = seconds > 0;
    const qr = pairing ? qrFor(pairing.payload) : {path: '', view: '0 0 29 29'};
    const settings = this.props.settings || {relayUrl: null, cloudflareTunnel: null};
    const info = this.props.info || {running: false, nodeId: null, relayUrl: null};
    const fastest = realDevices.filter(d => d.latencyMs != null).sort((a,b) => a.latencyMs - b.latencyMs)[0];
    const tunnel = this.props.tunnel || {state: 'notInstalled'};
    const tunnelText = tunnel.state === 'running' ? this.tr('działa') : tunnel.state === 'notInstalled' ? this.tr('cloudflared nie jest zainstalowany') : tunnel.state === 'exited' ? this.tr('zakończył działanie') : this.tr('zatrzymany');
    const addrOf = id => id === 'iroh'
      ? this.tr('węzeł {node} · przekaźnik {relay}',{node: info.nodeId ? info.nodeId.slice(0,4) + '…' + info.nodeId.slice(-4) : '—', relay: settings.relayUrl || this.tr('publiczny')})
      : id === 'cloudflare'
        ? (settings.cloudflareTunnel || this.tr('nie ustawiono nazwy tunelu')) + ' · ' + tunnelText
        : this.tr(nativePl["native.unknown"]);
    const msOf = id => (id === 'iroh' && fastest ? fastest.latencyMs : null);
    const route = {...NET_ROUTES.find(r => r.id === s.route), addr: addrOf(s.route), ms: msOf(s.route)};
    const reduced = this.reduced;
    const testRoute = () => {
      if (!isBrowserPreview()) { soon(); return; }
      clearInterval(this.routeTimer);
      if (reduced) { this.setState({testStep: 3}); return; }
      this.setState({testStep: 0});
      this.routeTimer = setInterval(() => {
        const n = this.state.testStep + 1;
        this.setState({testStep: n});
        if (n >= 3) { clearInterval(this.routeTimer); notify(route.ms != null ? this.tr('Telefon połączy się spoza domu: {route}, {ms} ms',{route: this.tr(route.name), ms: route.ms}) : this.tr('Telefon połączy się spoza domu: {route}',{route: this.tr(route.name)})); }
      }, 700);
    };
    const anyPush = s.pushOn.ios || s.pushOn.android;
    const sendTest = () => {
      if (!isBrowserPreview()) { soon(); return; }
      if (!anyPush) { notify('Włącz powiadomienia przynajmniej na jednym telefonie'); return; }
      clearTimeout(this.bannerTimer); clearTimeout(this.deliveryTimer);
      this.setState({banner: true, delivery: ''});
      const names = [s.pushOn.ios ? 'iPhone 17 Pro (APNs) w 0,7 s' : '', s.pushOn.android ? 'Pixel 10 (FCM) w 0,9 s' : ''].filter(Boolean).join(' i ');
      const done = () => this.setState({delivery: 'Dostarczono na ' + names});
      if (reduced) done(); else this.deliveryTimer = setTimeout(done, 800);
      if (!reduced) this.bannerTimer = setTimeout(() => this.setState({banner: false}), 6000);
    };
    return {
      previewOnly:isBrowserPreview(), nativeOnly:!isBrowserPreview(), nativeRemote:this.tr(nativePl["native.remote"]),
      routeNow: fastest ? this.tr('W domu: {route}, {ms} ms',{route: fastest.route, ms: fastest.latencyMs}) : this.tr('Brak połączonych telefonów'), routes: NET_ROUTES.map(r => ({...r, name:this.tr(r.name), note:this.tr(r.note), rec: !!r.rec, addr: addrOf(r.id), on: s.route === r.id, pick: () => { clearInterval(this.routeTimer); this.setState({route: r.id, testStep: -1}); }})),
      routeIroh: s.route === 'iroh', ownRelay: !!settings.relayUrl, toggleRelay: () => this.props.actions.toggleRelay(),
      testRoute, testing: s.testStep >= 0 && s.testStep < 3, showSteps: s.testStep >= 0, routeLatency: s.testStep >= 3 && route.ms != null ? this.tr('z internetu: {ms} ms',{ms: route.ms}) : '',
      steps: NET_STEPS[s.route].map((label, i) => ({label:this.tr(label), run: s.testStep === i, still: s.testStep !== i, state: s.testStep > i ? 'ok' : s.testStep === i ? 'run' : 'wait'})),
      pushDevices: (isBrowserPreview() ? [
        {id: 'ios', name: 'iPhone 17 Pro', detail: unavailable},
        {id: 'android', name: 'Pixel 10', detail: unavailable}
      ] : realDevices.map(d => ({id:d.id,name:d.name,detail:unavailable}))).map(d => ({...d, on: false, disabled: true, title: unavailable, toggle: soon})),
      pushEvents: s.pushEvents.map(([name]) => ({name:this.tr(name), on: false, disabled: true, title: unavailable, toggle: soon})),
      quiet: false, quietDisabled: true, quietTitle: unavailable, toggleQuiet: soon,
      sendTest, banner: s.banner, closeBanner: () => this.setState({banner: false}),
      bannerApprove: () => { this.setState({banner: false}); notify('Zatwierdzono z powiadomienia. Claude uruchamia migrację.'); },
      bannerOpen: () => { this.setState({banner: false}); go('sesje'); },
      delivery: s.delivery, hasDelivery: !!s.delivery,
      online,total: devices.length,devices,empty: !devices.length,
      networkDot: online ? 'dot dot--emerald' : 'dot',
      wayBadge: info.running ? 'badge badge--emerald' : 'badge', wayDot: info.running ? 'dot dot--emerald' : 'dot',
      qrPath: qr.path, qrView: qr.view, valid,expired: !valid,
      codeLabel: this.tr(valid ? 'Kod ważny' : 'Wygeneruj nowy kod'),
      countdown: valid ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0') : '',
      newCode: () => this.regenerate(),
      ios: phone('ios'), android: phone('android'), screen, phoneTabs,
      phoneTitle: screen.start ? 'Desk' : phoneTabs.find(tab => tab.selected).name,
      waiting, decided: !waiting, result, desktopStatus: waiting ? this.tr('Czeka na Twoją zgodę') : result,
      resultClass: waiting ? 't-amber' : approved ? 't-emerald' : 't-rose',
      outcome: this.tr(approved ? 'Testy logowania uruchomione.' : 'Polecenie nie zostało uruchomione.'),
      requestClass: waiting ? 'remote-box is-waiting' : 'remote-box surface',
      requestDot: waiting ? 'dot dot--amber is-ask' : approved ? 'dot dot--emerald' : 'dot dot--rose',
      approve: () => decide(true), reject: () => decide(false), resetRequest: set({decision: '',tab: 'start',notice: ''}),
      chatSent: s.chat, chatReady: !s.chat, sendChat: isBrowserPreview() ? set({chat: true}) : soon,
      gitStatus: s.gitStatus, gitAction: this.tr(s.gitStatus ? 'Wyczyść terminal' : 'Uruchom git status'),
      toggleGit: isBrowserPreview() ? set({gitStatus: !s.gitStatus}) : soon,
      busMessage: s.strokes ? this.tr('Ostatni klawisz z Pixela: {key}', {key:s.output[s.output.length-1].key}) : this.tr('Testy OAuth przeszły. Sprawdzam diff.'),
      output: s.output, keys,
      machinesEmpty: !s.machines.length,
      machines: s.machines.map((m,i) => ({
        ...m, icon: REMOTE_ICONS[m.kind], toggle: toggleItem('machines',i,'connected'),
        style: m.connected ? 'row caption t-emerald' : 'row caption muted',
        dot: m.connected ? 'dot dot--emerald' : 'dot',
        status: this.tr(m.connected ? 'Połączono' : 'Rozłączono'), action: this.tr(m.connected ? 'Rozłącz' : 'Połącz')
      })),
      channels: s.channels.map(channel => ({
        ...channel, on: false, disabled: true, title: unavailable, icon: REMOTE_ICONS[channel.kind], toggle: soon
      })),
      modal: !!s.dialog,confirming: !!target,addingSSH: s.dialog === 'ssh',
      dialogTone: target ? 'bad' : 'plain', dialogSmall: !!target,
      dialogTitle: target ? 'Odłączyć ' + target.name + '?' : 'Dodaj host SSH',
      cancel,
      dialogKey: e => {
        if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        if (e.key === 'Enter' && s.dialog === 'ssh' && e.target.tagName === 'INPUT') {
          e.preventDefault();
          this.addHost();
        }
      },
      disconnect: async () => {
        if (!target) return;
        this.setState({dialog: ''});
        try { await this.props.actions.revoke(target.id); notify(this.tr('Odłączono {name}.',{name: target.name})); }
        catch (e) { notify(String(e)); }
      },
      openSSH: set({dialog: 'ssh',host: '',user: '',identity: '',hostError: '',notice: ''}),
      host: s.host,user: s.user,identity: s.identity,identities: [],
      typeHost: field('host'),typeUser: field('user'),chooseIdentity: field('identity'),
      hostError: s.hostError,addHost: () => this.addHost(),
      localToast: s.notice, dismiss: set({notice: ''})
    };
  }
}
