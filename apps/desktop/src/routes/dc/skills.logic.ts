// @ts-nocheck -- logic ported from Skille.dc.html (mockup runtime contract); data comes from props (routes/skills.tsx, skillsModel.ts).
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { DCLogic } from "@/dc/logic";
import { MODES } from "../skillsModel";

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const AGENTS = [
  {id:'claude',name:'Claude'},
  {id:'codex',name:'Codex',width:8},
  {id:'gemini',name:'Gemini',width:8},
  {id:'grok',name:'Grok',width:8},
  {id:'opencode',name:'opencode',width:9}
];
const SERVER_ICON = 'M5 3h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 11h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM7 6.5h.01M7 17.5h.01';
const ICONS = [
  'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  SERVER_ICON,
  'm8 11 5 5m-8 3-3 3m12-16 4 4m-3-7-4 4 6 6 4-4M7 10l-3 3a4.25 4.25 0 1 0 6 6l3-3m2-13 2-2m4 8 2-2'
];
// Icon of a server card: the mockup picks one per server; discovered servers share the generic one.
const PLUGINS = [
  ['Motyw Nord','Wygląd','Chłodne odcienie granatu i błękitu dla paneli i terminala.',false,'accent','m2 19 7-14 5 10 3-6 5 10zM6 11l3 2 3-2'],
  ['Podgląd Mermaid','Dokumenty','Wyświetla diagramy z bloków Mermaid obok treści Markdown.',true,'accent-2','M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4m-6 4v-4h12v4'],
  ['Edytor Monaco','Pliki','Dodaje podpowiedzi typów i wyszukiwanie symboli w otwartym pliku.',true,'accent','m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16'],
  ['Panel Sentry','Diagnostyka','Pokazuje błędy aplikacji i ślad wywołań obok sesji agenta.',false,'accent-2','M2 14h5l3-10 4 16 3-9 2 3h3'],
  ['Język Rust','Języki','Włącza podświetlanie składni i diagnostykę rust-analyzer.',false,'fg-muted','M5 5C2 5 5 12 2 12c3 0 0 7 3 7m14-14c3 0 0 7 3 7-3 0 0 7-3 7M9 16V8h4a2 2 0 1 1 0 4H9m4 0 3 4']
].map(([name,kind,summary,on,color,icon]) => ({name,kind,summary,on,color:'var(--'+color+')',icon}));
const blank = () => ({name:'',command:'',agent:'codex',keys:[{id:0,name:''}]});
function accessFor(item,agents,save) {
  return agents.map((a,i) => {
    const on = item.access[i] === '1';
    const disabled = !isBrowserPreview() && !(item.writableAgents || []).includes(a.id);
    return {...a,on,disabled,color:a.api ? 'cyan' : 'emerald',label:item.name+' · '+a.name,
      hint:disabled ? 'Tylko odczyt. Ten agent nie ma obsługiwanej ścieżki zapisu.' : item.name+' · '+a.name,
      toggle:() => disabled ? undefined : save(item.access.slice(0,i)+(on?'0':'1')+item.access.slice(i+1),a.id,!on)};
  });
}
function toolCount(n) {
  if (!n) return 'Brak narzędzi';
  return n + (n === 1 ? ' narzędzie' : n%10 >= 2 && n%10 <= 4 && (n%100 < 12 || n%100 > 14) ? ' narzędzia' : ' narzędzi');
}
export class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.keyId = 0;
    this.timers = new Map();
    this.state = {tab:0,query:'',skillEdits:{},serverEdits:{},tests:{},extraServers:[],plugins:isBrowserPreview() ? PLUGINS : [],preview:'',sourceVisible:false,
      syncing:false,lastSync:'',adding:false,form:blank(),error:'',notice:''};
  }
  later(key,ms,fn) {
    clearTimeout(this.timers.get(key));
    if (reducedMotion()) { fn(); return; }
    this.timers.set(key,setTimeout(() => { this.timers.delete(key); fn(); },ms));
  }
  componentWillUnmount() { this.timers.forEach(t => clearTimeout(t)); this.timers.clear(); }
  componentDidUpdate(prev) {
    if (!isBrowserPreview() && (prev.skills !== this.props.skills || prev.servers !== this.props.servers)) {
      this.setState({skillEdits:{},serverEdits:{}});
    }
  }
  unavailable() { this.setState({notice:this.tr(nativePl["native.unavailable"])}); }
  async update(collection,key,patch,id,agent,enabled) {
    if (!isBrowserPreview()) {
      if (!this.props.onToggle || !agent) { this.unavailable(); return; }
      try { await this.props.onToggle(collection === 'skills' ? 'skill' : 'mcp',id,agent,enabled); }
      catch (e) { this.setState({notice:String(e)}); return; }
    }
    if (collection === 'plugins') {
      this.setState(s => ({plugins:s.plugins.map((x,i) => i === key ? {...x,...patch} : x)}));
      return;
    }
    const field = collection === 'skills' ? 'skillEdits' : 'serverEdits';
    this.setState(s => ({[field]:{...s[field],[key]:{...(s[field][key] || {}),...patch}}}));
  }
  async test(name,id=name) {
    if (!isBrowserPreview() && !this.props.onTest) { this.unavailable(); return; }
    const setTest = patch => this.setState(s => ({tests:{...s.tests,[id]:patch}}));
    setTest({testing:true,tested:false});
    if (!isBrowserPreview()) {
      try {
        const result = await this.props.onTest(id);
        setTest({testing:false,tested:true,connected:true,latency:result.latencyMs,count:result.tools,testError:''});
      } catch (e) { setTest({testing:false,tested:true,connected:false,testError:String(e)}); }
      return;
    }
    this.later('test-'+id,1150,() => setTest({testing:false,tested:true,connected:true,latency:11 + (name.length * 7) % 90}));
  }
  renderVals() {
    const go = this.props.go || (() => {});
    const toast = this.props.toast || (() => {});
    const notify = text => {
      if (this.props.toast) { toast(text); return; }
      this.setState({notice:text});
      if (!reducedMotion()) this.later('notice',3300,() => this.setState({notice:''}));
    };
    const base = this.state, agents = AGENTS.slice(1), query = base.query.trim().toLowerCase();
    const tests = base.tests;
    const s = {
      ...base,plugins:isBrowserPreview() ? base.plugins : (this.props.plugins || []),
      skills: (this.props.skills || []).map(x => ({...x,...(base.skillEdits[x.id] || {})})),
      servers: [...base.extraServers, ...(this.props.servers || [])].map(x => ({
        ...x,...(base.serverEdits[x.id] || {}),...(tests[x.id] || {}),
        testing:!!tests[x.id]?.testing, tested:!!tests[x.id]?.tested
      }))
    };
    const counts = [s.skills.length,s.servers.length,s.plugins.length];
    const online = s.servers.filter(x => x.connected).length;
    const metrics = [
      {value:counts[0],name:'skilli',icon:ICONS[0]},
      {value:counts[1],name:'serwerów MCP',icon:ICONS[1]},
      {value:online,name:online < 5 ? 'aktywne konektory' : 'aktywnych konektorów',icon:ICONS[2]}
    ];
    const sync = async () => {
      if (s.syncing) return;
      this.setState({syncing:true});
      try {
        let report;
        if (isBrowserPreview()) report = await this.props.onSync();
        else await this.props.onRefresh();
        this.setState({syncing:false,lastSync:this.tr('przed chwilą')});
        notify(isBrowserPreview() ? this.tr('Zsynchronizowano {skills} skilli i {mcp} serwerów MCP z ~/.claude', {skills:report.skills,mcp:report.mcpServers}) : this.tr('Odświeżono dane z konfiguracji agentów.'));
      } catch (e) {
        this.setState({syncing:false});
        notify(String(e));
      }
    };
    const rows = s.skills.map((skill) => {
      const path = skill.path;
      const access = accessFor(skill,agents,(access,agent,enabled) => this.update('skills',skill.id,{access},skill.id,agent,enabled));
      const claude = accessFor({...skill,access:skill.claudeOn ? '1' : '0'},[AGENTS[0]],(_access,agent,enabled) => this.update('skills',skill.id,{claudeOn:enabled},skill.id,agent,enabled))[0];
      return {...skill,path,access,claude,preview:'Pokaż '+skill.name+' · SKILL.md',modeLabel:'Tryb przekazania · '+skill.name,
        changeMode:e => this.update('skills',skill.id,{mode:e.target.value}),
        open:() => this.setState({preview:skill.id,sourceVisible:false})};
    });
    const filtered = rows.filter(row => row.path.toLowerCase().includes(query));
    const selected = rows.find(row => row.id === s.preview) || rows[0] || {name:'',access:[],mode:'',scripts:'',summary:'',first:'',second:'',source:'',path:''};
    const active = {...selected,enabled:[...(selected.claudeOn ? [AGENTS[0]] : []),...selected.access.filter(x => x.on)],markdown:[
      '---','name: '+selected.name,'description: '+selected.summary,'---','','# '+selected.name,'',
      '- '+selected.first,'- '+selected.second,selected.scripts ? '\nSkrypt: '+selected.scripts : ''
    ].join('\n')};
    const close = () => this.setState({preview:'',adding:false,form:blank(),error:'',sourceVisible:false});
    const editSource = async (source) => {
      try { await this.props.onEditSource(source); }
      catch (e) { notify(String(e)); }
    };
    const servers = s.servers.map((server) => {
      const access = accessFor(server,AGENTS,(access,agent,enabled) => this.update('servers',server.id,{access},server.id,agent,enabled));
      return {...server,icon:SERVER_ICON,access,accessLabel:this.tr('Dostęp do serwera {name}',{name:server.name}),
        detail:[server.projectSource?.projectPath,server.source,server.route,server.count ? toolCount(server.count) : ''].filter(Boolean).join(' · '),
        canEditSource:!!server.projectSource && !!this.props.onEditSource, editSource:() => editSource(server.projectSource),
        status:server.testing ? 'Testuję' : server.connected ? 'Połączono' : server.tested ? 'Błąd połączenia' : this.tr(nativePl["native.configured"]),
        badge:server.testing ? 'badge--accent' : server.connected ? 'badge--emerald' : '',
        dot:server.testing ? 'dot--accent live-dot' : server.connected ? 'dot--emerald' : '',
        effect:server.testing ? 'sweep' : '', idle:!server.testing && !server.tested, testOk:!!server.tested && !!server.connected, testError:server.testError || '', test:() => this.test(server.name,server.id)};
    });
    const formPatch = patch => this.setState({form:{...s.form,...patch},error:''});
    const keys = s.form.keys.map((k,i) => ({
      ...k,label:'Nazwa klucza '+(i+1),secret:'Wartość klucza '+(i+1),removeLabel:'Usuń klucz '+(i+1),
      change:e => formPatch({keys:s.form.keys.map(x => x.id === k.id ? {...x,name:e.target.value} : x)}),
      remove:() => formPatch({keys:s.form.keys.filter(x => x.id !== k.id)})
    }));
    const addServer = async () => {
      const name = s.form.name.trim(), command = s.form.command.trim();
      if (!name || !command) { this.setState({error:this.tr('Wpisz nazwę i polecenie lub URL.')}); return; }
      if (servers.some(x => x.name.toLowerCase() === name.toLowerCase())) { this.setState({error:this.tr('Serwer o tej nazwie już istnieje.')}); return; }
      const names = keys.map(k => k.name.trim()).filter(Boolean);
      if (new Set(names).size !== names.length) { this.setState({error:this.tr('Nazwy kluczy muszą być różne.')}); return; }
      if (!isBrowserPreview()) {
        if (!this.props.onAdd) { this.unavailable(); return; }
        this.setState({saving:true});
        try {
          await this.props.onAdd({name,command,envNames:names,agent:s.form.agent});
          this.setState({adding:false,error:'',form:blank(),saving:false});
          notify(this.tr('Dodano serwer MCP · {name}',{name}));
        } catch (e) { this.setState({error:String(e),saving:false}); }
        return;
      }
      const transport = /^https?:\/\//i.test(command) ? 'HTTP' : 'stdio';
      const server = {id:-1 - base.extraServers.length,name,transport,envNames:names,route:'',count:0,access:'00000',connected:false,
        latency:transport === 'HTTP' ? 57 : 11,testing:false,tested:false};
      this.setState({extraServers:[server,...base.extraServers],adding:false,error:'',form:blank()});
      notify(this.tr('Dodano serwer MCP · {name}',{name}));
    };
    const plugins = s.plugins.map((p,i) => !isBrowserPreview() ? ({...p,readonly:true,kind:p.agent,summary:[p.version,p.path].filter(Boolean).join(' · '),color:'var(--fg-muted)',icon:ICONS[0],label:p.enabled ? 'Włączona w konfiguracji agenta' : 'Wyłączona w konfiguracji agenta'}) : ({...p,readonly:false,label:p.on ? 'Zainstalowano' : 'Zainstaluj',
      action:(p.on ? 'Odinstaluj ' : 'Zainstaluj ')+p.name,
      toggle:() => { this.update('plugins',i,{on:!p.on}); notify(this.tr(p.on ? 'Odinstalowano · {name}' : 'Zainstalowano · {name}',{name:p.name})); }}));
    return {
      previewOnly:isBrowserPreview(), nativePlugins:this.tr(nativePl["native.plugins"]), pluginsEmpty:!s.plugins.length, metrics, sync, syncing:s.syncing, syncLabel:s.syncing ? this.tr('Odświeżam…') : isBrowserPreview() ? this.tr('Synchronizuj z Claude') : this.tr('Odśwież'),
      spin:s.syncing ? 'sk-spin' : '', lastSync:s.lastSync || this.tr('jeszcze nie w tej sesji'),
      lastSyncLabel:this.tr(isBrowserPreview() ? 'Ostatnia synchronizacja:' : 'Ostatni odczyt:'),
      tabs:['Skille','Serwery MCP','Wtyczki'].map((name,i) => ({name,count:counts[i],selected:s.tab === i,show:() => this.setState({tab:i})})),
      showSkills:s.tab === 0, showServers:s.tab === 1, showPlugins:s.tab === 2, agents, modes:MODES,
      rows:filtered, query:s.query, filtering:!!query, found:filtered.length+' / '+rows.length, none:!filtered.length,
      search:e => this.setState({query:e.target.value}), clear:() => this.setState({query:''}),
      drawer:!!s.preview, active, sourceVisible:s.sourceVisible, close,
      openEditor:() => {
        if (selected.projectSource && this.props.onEditSource) return editSource(selected.projectSource);
        if (this.props.go) go('pliki');
        else this.setState({sourceVisible:!s.sourceVisible});
      },
      servers, adding:s.adding, form:s.form, error:s.error, keys, addServer, saving:!!s.saving,
      openAdd:() => this.setState({adding:true,form:blank(),error:''}),
      targetAgents:AGENTS.filter(a => ['claude','codex','gemini','opencode'].includes(a.id)),typeAgent:e => formPatch({agent:e.target.value}),
      typeName:e => formPatch({name:e.target.value}), typeCommand:e => formPatch({command:e.target.value}),
      addKey:() => formPatch({keys:[...s.form.keys,{id:++this.keyId,name:''}]}),
      plugins, notice:s.notice || this.props.error || '', dismiss:() => this.setState({notice:''}),
      escape:e => { if (e.key === 'Escape') close(); }
    };
  }
}
