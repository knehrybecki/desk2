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
  const running = Boolean(info.data?.running);

  return <div className="scr stage-bg desk-remote">
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="display hero-title">{tr("Zdalnie i telefon")}</h1>
          <p className="body muted">{tr("Połączenie P2P przez iroh, powiadomienia na telefon i dostęp do zdalnych maszyn SSH.")}</p>
        </div>
        <span className={running ? "badge badge--emerald" : "badge"}>
          <span className={running ? "dot dot--emerald live-dot" : "dot"} aria-hidden="true" />
          {running ? tr("P2P działa") : tr("P2P wyłączone")}
        </span>
      </header>
      {(error || loadError) && <div role="alert" className="surface card t-rose" style={{padding:"12px 16px"}}>{error || String(loadError)}</div>}
      {notice && <p role="status" className="surface card t-emerald" style={{padding:"12px 16px"}}>{notice}</p>}
      <fieldset disabled={busy || desk.locked} style={{border:0,padding:0,margin:0,minWidth:0}} className="stack">
      <div className="remote-net">
        <section className="surface card stack">
          <div className="between">
            <h2 className="subheading">{tr("Sparowane urządzenia")}</h2>
            {devices.data?.length ? <span className="badge">{devices.data.length}</span> : null}
          </div>
          <p className="body muted">{tr("Kod działa raz, przez 5 minut. Uprawnienie do terminala włącz osobno dla konkretnego telefonu.")}</p>
          <div className="row wrap">
            <button type="button" className="btn-primary" onClick={()=>void run(async()=>setPairing(await api.remotePairing()))}>{tr("Nowy kod parowania")}</button>
            {running && <button type="button" className="btn-ghost" onClick={()=>void run(async()=>{await api.remoteStop();setPairing(null);})}>{tr("Wyłącz dostęp zdalny")}</button>}
          </div>
          {qr && <div className="remote-pair">
            <div className="qr"><svg width="145" height="145" viewBox={qr.view} role="img" aria-label={tr("Kod QR do parowania telefonu")}><rect width="100%" height="100%" fill="white"/><path d={qr.path} fill="black"/></svg></div>
            <div className="stack" style={{gap:6}}>
              <span className="badge badge--accent">{tr("Kod aktywny")}</span>
              <p className="mono-caption muted">{tr("Ważny do")} {new Date(pairing!.expiresAt*1000).toLocaleTimeString()}</p>
            </div>
          </div>}
          {!devices.data?.length && <p className="body muted">{tr("Nie ma sparowanych urządzeń.")}</p>}
          <div className="list">
            {devices.data?.map(d=><div className="remote-unit" key={d.nodeId}>
              <div className="between">
                <div>
                  <strong>{d.name}</strong>
                  <div className="mono-caption muted">{d.nodeId.slice(0,8)} · {d.route ? d.route.kind : tr("offline")}</div>
                </div>
                <button type="button" className="btn-ghost btn-sm remote-disconnect" onClick={()=>void run(async()=>{if(window.confirm(tr("Odłączyć urządzenie? Straci dostęp i przyszłe powiadomienia."))) await api.remoteRevoke(d.nodeId);})}>{tr("Odłącz")}</button>
              </div>
              <label className="check"><input type="checkbox" checked={!!d.terminalAccess} onChange={e=>void run(()=>remoteNative.terminal(d.nodeId,e.target.checked))}/>{tr("Terminal i zgody na tym telefonie")}</label>
              <label className="check"><input type="checkbox" checked={!!push.data?.devices[d.nodeId]} disabled={!push.data?.server} onChange={e=>void run(()=>remoteNative.device(d.nodeId,e.target.checked))}/>{tr("Powiadomienia ntfy na tym telefonie")}</label>
            </div>)}
          </div>
        </section>

        <section className="surface card stack">
          <div className="between">
            <h2 className="subheading">{tr("Powiadomienia na telefon")}</h2>
            <span className={push.data?.server ? "badge badge--emerald" : "badge"}>{push.data?.server ? "ntfy" : tr("Nie ustawiono serwera")}</span>
          </div>
          <p className="body muted">{tr("Tylko ogólne komunikaty, bez treści rozmów, poleceń i ścieżek. Zgody zatwierdzasz dopiero w aplikacji.")}</p>
          <p className="caption muted">{tr("Na iPhonie bez konta Developer powiadomienia w tle odbiera aplikacja ntfy. Desk odbiera je, gdy jest aktywny. Na telefonie otwórz Ustawienia → ntfy.")}</p>
          <form className="stack" onSubmit={e=>{e.preventDefault();void run(async()=>{
            if(!push.data || !pushConsent) return;
            await remoteNative.savePush({server:server.trim() || push.data.server,token:token || null,preferences:push.data.preferences});
            setToken("");setPushConsent(false);setNotice(tr("Zapisano. Włącz powiadomienia przy wybranym urządzeniu."));
          });}}>
            <label className="lbl">{tr("Serwer ntfy (HTTPS)")}<input className="field" placeholder="https://notify.example.com" value={server} onChange={e=>setServer(e.target.value)}/></label>
            {push.data?.server && <span className="mono-caption muted">{push.data.server}</span>}
            <label className="lbl">{tr("Token publikowania (opcjonalny)")}<input className="field" type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} placeholder={push.data?.hasToken ? tr("Zapisany. Puste pole zachowuje sekret.") : ""}/></label>
            <label className="check"><input type="checkbox" checked={pushConsent} onChange={e=>setPushConsent(e.target.checked)}/>{tr("Zezwalam na wysyłanie ogólnych powiadomień do tego serwera.")}</label>
            <div className="row wrap">
              <button type="submit" className="btn-primary" disabled={!push.data || !pushConsent}>{tr("Zapisz ntfy")}</button>
              <button type="button" className="btn-ghost" onClick={()=>void run(async()=>setNotice(deliveryLabel(await remoteNative.testPush())))}>{tr("Wyślij próbne (zdarzenie: zakończenie)")}</button>
            </div>
          </form>
          <hr className="hr" />
          <div className="stack" style={{gap:8}}>
            {EVENTS.map(([id,label])=><label className="check" key={id}><input type="checkbox" checked={!!push.data?.preferences.events.includes(id)} onChange={e=>void savePreference({events:e.target.checked ? [...(push.data?.preferences.events||[]),id] : (push.data?.preferences.events||[]).filter(v=>v!==id)})}/>{tr(label)}</label>)}
            <label className="check"><input type="checkbox" checked={!!push.data?.preferences.quiet} onChange={e=>void savePreference({quiet:e.target.checked})}/>{tr("Cisza nocna (czas komputera)")}</label>
            {push.data && <div className="row wrap"><label className="lbl">{tr("Od")}<input className="field" type="time" value={minuteInput(push.data.preferences.quietStart)} onChange={e=>{if(e.target.value)void savePreference({quietStart:minuteValue(e.target.value)});}}/></label><label className="lbl">{tr("Do")}<input className="field" type="time" value={minuteInput(push.data.preferences.quietEnd)} onChange={e=>{if(e.target.value)void savePreference({quietEnd:minuteValue(e.target.value)});}}/></label></div>}
            <span className="caption muted">{tr("Połączenia od agentów omijają ciszę. Wyłączony rodzaj zdarzenia nie wysyła niczego.")}</span>
          </div>
          {push.data?.lastDelivery && <p role="status" className="mono-caption muted">{deliveryLabel(push.data.lastDelivery)}</p>}
        </section>
      </div>

      <div className="remote-net">
        <section className="surface card stack">
          <div className="between">
            <h2 className="subheading">{tr("Połączenie spoza domu")}</h2>
            <span className="badge">{tunnel.data?.state || tr("Nie sprawdzono")}</span>
          </div>
          <p className="body muted">{tr("Transport telefonu to iroh P2P. Poniższe sprawdzenia nie potwierdzają połączenia telefonu z internetu.")}</p>
          <form className="stack" onSubmit={e=>{e.preventDefault();void run(async()=>{await api.setRemoteSettings({relayUrl:relay === null ? settings.data?.relayUrl ?? null : relay.trim() || null,cloudflareTunnel:tunnelName === null ? settings.data?.cloudflareTunnel ?? null : tunnelName.trim() || null});setNotice(tr("Zapisano ustawienia połączenia."));});}}>
            <label className="lbl">{tr("Własny przekaźnik iroh (puste: publiczny)")}<input className="field" value={relay ?? settings.data?.relayUrl ?? ""} onChange={e=>setRelay(e.target.value)} placeholder={settings.data?.relayUrl || "https://"}/></label>
            <label className="lbl">{tr("Nazwa skonfigurowanego tunelu Cloudflare")}<input className="field" value={tunnelName ?? settings.data?.cloudflareTunnel ?? ""} onChange={e=>setTunnelName(e.target.value)} placeholder={settings.data?.cloudflareTunnel || ""}/></label>
            <div className="row wrap">
              <button type="submit" className="btn-primary">{tr("Zapisz połączenie")}</button>
              <button type="button" className="btn-ghost" onClick={()=>void run(api.cloudflaredStart)}>{tr("Uruchom zapisany tunel")}</button>
              <button type="button" className="btn-ghost" onClick={()=>void run(api.cloudflaredStop)}>{tr("Zatrzymaj tunel")}</button>
            </div>
          </form>
          <hr className="hr" />
          <div className="between wrap">
            <div><div className="ui-strong">Tailscale</div><span role="status" className="mono-caption muted">{tailscaleText}</span></div>
            <button type="button" className="btn-ghost btn-sm" onClick={()=>void run(async()=>{const s=await remoteNative.tailscale();setTailscaleText([s.state,s.name,...s.addresses].filter(Boolean).join(" · "));})}>{tr("Sprawdź lokalny Tailscale")}</button>
          </div>
        </section>

        <section className="surface card stack">
          <h2 className="subheading">{tr("Inne kanały")}</h2>
          <p className="body muted">{tr("Ogólne powiadomienia o oczekiwaniu na zgodę. Bez zdalnego zatwierdzania i bez treści prośby.")}</p>
          {push.data?.channels.filter(c=>c.kind===MAIL_CHANNEL).map(c=><label className="check" key={c.kind}><input type="checkbox" disabled={!c.configured} checked={c.enabled} onChange={e=>void run(()=>remoteNative.channel({kind:c.kind,enabled:e.target.checked}))}/>{tr("E-mail (bramka HTTP)")} · <span className="muted">{c.configured ? tr("skonfigurowany") : tr("brak konfiguracji")}</span></label>)}
          {!push.data?.channels.some(c=>c.kind===MAIL_CHANNEL && c.configured) && <p className="caption muted">{tr("Nie ustawiono bramki e-mail.")}</p>}
          <form className="stack" onSubmit={e=>{e.preventDefault();void run(async()=>{if(!channelConsent)return;await remoteNative.channel({kind:MAIL_CHANNEL,enabled:true,endpoint,token:channelToken});setEndpoint("");setChannelToken("");setChannelConsent(false);});}}>
            <label className="lbl">{tr("Adres HTTPS bramki e-mail")}<input className="field" type="password" autoComplete="off" value={endpoint} onChange={e=>setEndpoint(e.target.value)}/></label>
            <label className="lbl">{tr("Token Bearer (opcjonalny)")}<input className="field" type="password" autoComplete="off" value={channelToken} onChange={e=>setChannelToken(e.target.value)}/></label>
            <p className="caption muted">{tr("E-mail wymaga Twojej bramki HTTPS przyjmującej JSON {text}. Desk nie konfiguruje SMTP.")}</p>
            <label className="check"><input type="checkbox" checked={channelConsent} onChange={e=>setChannelConsent(e.target.checked)}/>{tr("Zezwalam na ogólne powiadomienia do tego kanału.")}</label>
            <div><button type="submit" className="btn-primary" disabled={!channelConsent || !endpoint.trim()}>{tr("Zapisz i włącz kanał")}</button></div>
          </form>
        </section>
      </div>

      <section className="surface card stack">
        <div className="between">
          <h2 className="subheading">{tr("Maszyny SSH")}</h2>
          {servers.data?.hosts.length ? <span className="badge">{servers.data.hosts.length}</span> : null}
        </div>
        <p className="body muted">{tr("Ta sama lista jest w Serwerach. Klucze pozostają w OpenSSH. Test nie zmienia hosta ani znanych kluczy.")}</p>
        {!servers.data?.hosts.length && <p className="body muted">{tr("Nie ma zapisanych hostów.")}</p>}
        <div className="list">
          {servers.data?.hosts.map(h=><div className="remote-row row wrap" key={h.alias}><div className="grow"><strong>{h.alias}</strong><div className="mono-caption muted">{h.user ? h.user+"@" : ""}{h.hostName||h.alias}:{h.port}</div>{hostStatus[h.alias] && <span role="status" className="badge">{hostStatus[h.alias]}</span>}</div>
            <button type="button" className="btn-ghost btn-sm" onClick={()=>void run(async()=>{const r=await remoteNative.testHost(h.alias);setHostStatus(s=>({...s,[h.alias]:r.code}));})}>{tr("Sprawdź SSH")}</button>
            <button type="button" className="btn-ghost btn-sm" onClick={()=>void run(async()=>{const command=await remoteNative.sshCommand(h.alias);const b=await api.bootstrap();await desk.openProjectSession(b.home,"shell",{input:command});void navigate({to:SCREEN_ROUTE.sesje});})}>{tr("Otwórz sesję SSH")}</button>
            <button type="button" className="btn-ghost btn-sm remote-disconnect" onClick={()=>void run(async()=>{if(window.confirm(tr("Usunąć host z listy? Pliki OpenSSH i działające sesje zostają."))) await remoteNative.removeHost(h.alias);})}>{tr("Usuń z listy")}</button>
          </div>)}
        </div>
        <form className="remote-form-grid" onSubmit={e=>{e.preventDefault();void run(async()=>{await remoteNative.addHost({alias:host.trim(),hostName:host.trim(),user:user.trim()||null,port:Number(port),identityFile:identity.trim()||null,proxyJump:null,tags:[],services:[]});setHost("");setUser("");setIdentity("");});}}>
          <label className="lbl">{tr("Host")}<input className="field" required value={host} onChange={e=>setHost(e.target.value)}/></label>
          <label className="lbl">{tr("Użytkownik")}<input className="field" value={user} onChange={e=>setUser(e.target.value)}/></label>
          <label className="lbl">{tr("Port")}<input className="field" type="number" min="1" max="65535" value={port} onChange={e=>setPort(e.target.value)}/></label>
          <label className="lbl">{tr("Ścieżka klucza (opcjonalna)")}<input className="field" value={identity} onChange={e=>setIdentity(e.target.value)}/></label>
          <button type="submit" className="btn-primary">{tr("Dodaj host")}</button>
        </form>
      </section>
      <ServeHosts />
      </fieldset>
    </div>
  </div>;
}
