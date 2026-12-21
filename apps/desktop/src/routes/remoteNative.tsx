import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useTr } from "@/dc/useTr";
import { qrFor } from "./remoteModel";
import { ServeHosts } from "./remoteServe";
import { deliveryLabel, minuteInput, minuteValue, remoteNative, type PushEvent } from "./remoteNativeApi";

const EVENTS: [PushEvent, string][] = [["approval", "Agent czeka na zgodę"], ["finished", "Agent skończył pracę"], ["botReply", "Raport bota"], ["call", "Agent dzwoni"]];
const MAIL_CHANNEL = "mail";

export function NativeRemoteView() {
  const tr = useTr(), desk = useDesk(), qc = useQueryClient(), navigate = useNavigate();
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [error, setError] = useState("");
  const [server, setServer] = useState(""), [token, setToken] = useState(""), [pushConsent, setPushConsent] = useState(false);
  const [relay, setRelay] = useState<string | null>(null), [tunnelName, setTunnelName] = useState<string | null>(null);
  const [host, setHost] = useState(""), [user, setUser] = useState(""), [port, setPort] = useState("22"), [identity, setIdentity] = useState("");
  const [endpoint, setEndpoint] = useState(""), [channelToken, setChannelToken] = useState(""), [channelConsent, setChannelConsent] = useState(false);
  const [tailscaleText, setTailscaleText] = useState("Nie sprawdzono"), [hostStatus, setHostStatus] = useState<Record<string, string>>({});
  const info = useQuery({ queryKey: ["remote-info"], queryFn: api.remoteStatus, refetchInterval: 5000 });
  const devices = useQuery({ queryKey: ["remote-devices"], queryFn: api.remoteDevices, refetchInterval: 5000 });
  const settings = useQuery({ queryKey: ["remote-settings"], queryFn: api.remoteSettings });
  const push = useQuery({ queryKey: ["remote-push"], queryFn: remoteNative.push, refetchInterval: 5000 });
  const servers = useQuery({ queryKey: ["servers-inventory"], queryFn: api.serversLoad });
  const tunnel = useQuery({ queryKey: ["cloudflared"], queryFn: api.cloudflaredStatus, refetchInterval: 5000 });
  const [pairing, setPairing] = useState<{ payload: string; expiresAt: number } | null>(null);
  const qr = pairing ? qrFor(pairing.payload) : null;
  const refresh = () => Promise.all(["remote-info","remote-devices","remote-settings","remote-push","servers-inventory","cloudflared"].map(key => qc.invalidateQueries({queryKey:[key]})));
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await action(); await refresh(); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const savePreference = (patch: Partial<NonNullable<typeof push.data>["preferences"]>) => run(async () => {
    if (!push.data) return;
    await remoteNative.savePush({server:push.data.server,token:null,preferences:{...push.data.preferences,...patch}});
  });
  const loadError = info.error || devices.error || settings.error || push.error || servers.error || tunnel.error;
  return <div className="scr stage-bg desk-remote" style={{overflow:"auto"}}>
    <div className="page">
      <header className="page-head"><h1 className="hero-title">{tr("Zdalnie i telefon")}</h1>
        <span className="muted">{info.data?.running ? tr("P2P działa") : tr("P2P wyłączone")}</span></header>
      {(error || loadError) && <div role="alert" className="t-rose">{error || String(loadError)}</div>}
      {notice && <p role="status">{notice}</p>}
      <fieldset disabled={busy || desk.locked} style={{border:0,padding:0,margin:0,minWidth:0}}>
      <div className="remote-grid">
        <section className="surface card stack">
          <h2 className="subheading">{tr("Sparowane urządzenia")}</h2>
          <p className="muted">{tr("Kod działa raz, przez 5 minut. Uprawnienie do terminala włącz osobno dla konkretnego telefonu.")}</p>
          <div className="row wrap">
            <button className="btn-primary" onClick={()=>void run(async()=>setPairing(await api.remotePairing()))}>{tr("Nowy kod parowania")}</button>
            {info.data?.running && <button className="btn-ghost" onClick={()=>void run(async()=>{await api.remoteStop();setPairing(null);})}>{tr("Wyłącz dostęp zdalny")}</button>}
          </div>
          {qr && <><svg width="145" height="145" viewBox={qr.view} role="img" aria-label={tr("Kod QR do parowania telefonu")}><rect width="100%" height="100%" fill="white"/><path d={qr.path} fill="black"/></svg><p className="caption">{tr("Ważny do")} {new Date(pairing!.expiresAt*1000).toLocaleTimeString()}</p></>}
          {!devices.data?.length && <p className="muted">{tr("Nie ma sparowanych urządzeń.")}</p>}
          {devices.data?.map(d=><div className="remote-unit stack" key={d.nodeId}>
            <strong>{d.name}</strong><span className="caption mono">{d.nodeId.slice(0,8)} · {d.route ? d.route.kind : tr("offline")}</span>
            <label className="row"><input type="checkbox" checked={!!d.terminalAccess} onChange={e=>void run(()=>remoteNative.terminal(d.nodeId,e.target.checked))}/>{tr("Terminal i zgody na tym telefonie")}</label>
            <label className="row"><input type="checkbox" checked={!!push.data?.devices[d.nodeId]} disabled={!push.data?.server} onChange={e=>void run(()=>remoteNative.device(d.nodeId,e.target.checked))}/>{tr("Powiadomienia ntfy na tym telefonie")}</label>
            <button className="btn-ghost btn-sm" onClick={()=>void run(async()=>{if(window.confirm(tr("Odłączyć urządzenie? Straci dostęp i przyszłe powiadomienia."))) await api.remoteRevoke(d.nodeId);})}>{tr("Odłącz")}</button>
          </div>)}
        </section>
        <section className="surface card stack">
          <h2 className="subheading">{tr("Powiadomienia na telefon")}</h2>
          <p className="muted">{tr("Tylko ogólne komunikaty, bez treści rozmów, poleceń i ścieżek. Zgody zatwierdzasz dopiero w aplikacji.")}</p>
          <p>{tr("Na iPhonie bez konta Developer powiadomienia w tle odbiera aplikacja ntfy. Desk odbiera je, gdy jest aktywny. Na telefonie otwórz Ustawienia → ntfy.")}</p>
          <form className="stack" onSubmit={e=>{e.preventDefault();void run(async()=>{
            if(!push.data || !pushConsent) return;
            await remoteNative.savePush({server:server.trim() || push.data.server,token:token || null,preferences:push.data.preferences});
            setToken("");setPushConsent(false);setNotice(tr("Zapisano. Włącz powiadomienia przy wybranym urządzeniu."));
          });}}>
            <label className="lbl">{tr("Serwer ntfy (HTTPS)")}<input className="field" placeholder="https://notify.example.com" value={server} onChange={e=>setServer(e.target.value)}/></label>
            <span className="caption">{push.data?.server || tr("Nie ustawiono serwera")}</span>
            <label className="lbl">{tr("Token publikowania (opcjonalny)")}<input className="field" type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} placeholder={push.data?.hasToken ? tr("Zapisany. Puste pole zachowuje sekret.") : ""}/></label>
            <label className="row"><input type="checkbox" checked={pushConsent} onChange={e=>setPushConsent(e.target.checked)}/>{tr("Zezwalam na wysyłanie ogólnych powiadomień do tego serwera.")}</label>
            <button className="btn-primary" disabled={!push.data || !pushConsent}>{tr("Zapisz ntfy")}</button>
          </form>
          {EVENTS.map(([id,label])=><label className="row" key={id}><input type="checkbox" checked={!!push.data?.preferences.events.includes(id)} onChange={e=>void savePreference({events:e.target.checked ? [...(push.data?.preferences.events||[]),id] : (push.data?.preferences.events||[]).filter(v=>v!==id)})}/>{tr(label)}</label>)}
          <label className="row"><input type="checkbox" checked={!!push.data?.preferences.quiet} onChange={e=>void savePreference({quiet:e.target.checked})}/>{tr("Cisza nocna (czas komputera)")}</label>
          {push.data && <div className="row wrap"><label>{tr("Od")}<input className="field" type="time" value={minuteInput(push.data.preferences.quietStart)} onChange={e=>{if(e.target.value)void savePreference({quietStart:minuteValue(e.target.value)});}}/></label><label>{tr("Do")}<input className="field" type="time" value={minuteInput(push.data.preferences.quietEnd)} onChange={e=>{if(e.target.value)void savePreference({quietEnd:minuteValue(e.target.value)});}}/></label></div>}
          <span className="caption muted">{tr("Połączenia od agentów omijają ciszę. Wyłączony rodzaj zdarzenia nie wysyła niczego.")}</span>
          <button className="btn-ghost" onClick={()=>void run(async()=>setNotice(deliveryLabel(await remoteNative.testPush())))}>{tr("Wyślij próbne (zdarzenie: zakończenie)")}</button>
          {push.data?.lastDelivery && <p role="status">{deliveryLabel(push.data.lastDelivery)}</p>}
        </section>
      </div>
      <div className="remote-net">
        <section className="surface card stack">
          <h2 className="subheading">{tr("Połączenie spoza domu")}</h2>
          <p className="muted">{tr("Transport telefonu to iroh P2P. Poniższe sprawdzenia nie potwierdzają połączenia telefonu z internetu.")}</p>
          <form className="stack" onSubmit={e=>{e.preventDefault();void run(async()=>{await api.setRemoteSettings({relayUrl:relay === null ? settings.data?.relayUrl ?? null : relay.trim() || null,cloudflareTunnel:tunnelName === null ? settings.data?.cloudflareTunnel ?? null : tunnelName.trim() || null});setNotice(tr("Zapisano ustawienia połączenia."));});}}>
            <label className="lbl">{tr("Własny przekaźnik iroh (puste: publiczny)")}<input className="field" value={relay ?? settings.data?.relayUrl ?? ""} onChange={e=>setRelay(e.target.value)} placeholder={settings.data?.relayUrl || "https://"}/></label>
            <label className="lbl">{tr("Nazwa skonfigurowanego tunelu Cloudflare")}<input className="field" value={tunnelName ?? settings.data?.cloudflareTunnel ?? ""} onChange={e=>setTunnelName(e.target.value)} placeholder={settings.data?.cloudflareTunnel || ""}/></label>
            <button className="btn-ghost">{tr("Zapisz połączenie")}</button>
          </form>
          <p>{tr("Cloudflare:")} {tunnel.data?.state || tr("Nie sprawdzono")}</p>
          <div className="row wrap"><button className="btn-ghost" onClick={()=>void run(api.cloudflaredStart)}>{tr("Uruchom zapisany tunel")}</button><button className="btn-ghost" onClick={()=>void run(api.cloudflaredStop)}>{tr("Zatrzymaj tunel")}</button></div>
          <button className="btn-ghost" onClick={()=>void run(async()=>{const s=await remoteNative.tailscale();setTailscaleText([s.state,s.name,...s.addresses].filter(Boolean).join(" · "));})}>{tr("Sprawdź lokalny Tailscale")}</button>
          <span role="status">{tailscaleText}</span>
        </section>
        <section className="surface card stack">
          <h2 className="subheading">{tr("Inne kanały")}</h2><p className="muted">{tr("Ogólne powiadomienia o oczekiwaniu na zgodę. Bez zdalnego zatwierdzania i bez treści prośby.")}</p>
          {push.data?.channels.filter(c=>c.kind===MAIL_CHANNEL).map(c=><label className="row" key={c.kind}><input type="checkbox" disabled={!c.configured} checked={c.enabled} onChange={e=>void run(()=>remoteNative.channel({kind:c.kind,enabled:e.target.checked}))}/>{tr("E-mail (bramka HTTP)")} · {c.configured ? tr("skonfigurowany") : tr("brak konfiguracji")}</label>)}
          {!push.data?.channels.some(c=>c.kind===MAIL_CHANNEL && c.configured) && <p className="muted">{tr("Nie ustawiono bramki e-mail.")}</p>}
          <form className="stack" onSubmit={e=>{e.preventDefault();void run(async()=>{if(!channelConsent)return;await remoteNative.channel({kind:MAIL_CHANNEL,enabled:true,endpoint,token:channelToken});setEndpoint("");setChannelToken("");setChannelConsent(false);});}}>
            <label className="lbl">{tr("Adres HTTPS bramki e-mail")}<input className="field" type="password" autoComplete="off" value={endpoint} onChange={e=>setEndpoint(e.target.value)}/></label>
            <label className="lbl">{tr("Token Bearer (opcjonalny)")}<input className="field" type="password" autoComplete="off" value={channelToken} onChange={e=>setChannelToken(e.target.value)}/></label>
            <p className="caption muted">{tr("E-mail wymaga Twojej bramki HTTPS przyjmującej JSON {text}. Desk nie konfiguruje SMTP.")}</p>
            <label className="row"><input type="checkbox" checked={channelConsent} onChange={e=>setChannelConsent(e.target.checked)}/>{tr("Zezwalam na ogólne powiadomienia do tego kanału.")}</label>
            <button className="btn-primary" disabled={!channelConsent || !endpoint.trim()}>{tr("Zapisz i włącz kanał")}</button>
          </form>
        </section>
      </div>
      <section className="surface card stack">
        <h2 className="subheading">{tr("Maszyny SSH")}</h2><p className="muted">{tr("Ta sama lista jest w Serwerach. Klucze pozostają w OpenSSH. Test nie zmienia hosta ani znanych kluczy.")}</p>
        {!servers.data?.hosts.length && <p>{tr("Nie ma zapisanych hostów.")}</p>}
        {servers.data?.hosts.map(h=><div className="remote-unit row wrap" key={h.alias}><div className="grow"><strong>{h.alias}</strong><div className="caption mono">{h.user ? h.user+"@" : ""}{h.hostName||h.alias}:{h.port}</div><span role="status">{hostStatus[h.alias]}</span></div>
          <button className="btn-ghost btn-sm" onClick={()=>void run(async()=>{const r=await remoteNative.testHost(h.alias);setHostStatus(s=>({...s,[h.alias]:r.code}));})}>{tr("Sprawdź SSH")}</button>
          <button className="btn-ghost btn-sm" onClick={()=>void run(async()=>{const command=await remoteNative.sshCommand(h.alias);const b=await api.bootstrap();await desk.openProjectSession(b.home,"shell",{input:command});void navigate({to:SCREEN_ROUTE.sesje});})}>{tr("Otwórz sesję SSH")}</button>
          <button className="btn-ghost btn-sm" onClick={()=>void run(async()=>{if(window.confirm(tr("Usunąć host z listy? Pliki OpenSSH i działające sesje zostają."))) await remoteNative.removeHost(h.alias);})}>{tr("Usuń z listy")}</button>
        </div>)}
        <form className="row wrap" onSubmit={e=>{e.preventDefault();void run(async()=>{await remoteNative.addHost({alias:host.trim(),hostName:host.trim(),user:user.trim()||null,port:Number(port),identityFile:identity.trim()||null,proxyJump:null,tags:[],services:[]});setHost("");setUser("");setIdentity("");});}}>
          <label className="lbl">{tr("Host")}<input className="field" required value={host} onChange={e=>setHost(e.target.value)}/></label>
          <label className="lbl">{tr("Użytkownik")}<input className="field" value={user} onChange={e=>setUser(e.target.value)}/></label>
          <label className="lbl">{tr("Port")}<input className="field" type="number" min="1" max="65535" value={port} onChange={e=>setPort(e.target.value)}/></label>
          <label className="lbl">{tr("Ścieżka klucza (opcjonalna)")}<input className="field" value={identity} onChange={e=>setIdentity(e.target.value)}/></label>
          <button className="btn-primary">{tr("Dodaj host")}</button>
        </form>
      </section>
      <ServeHosts />
      </fieldset>
    </div>
  </div>;
}
