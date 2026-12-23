import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AskFirst } from "@/components/AskFirst";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useTr } from "@/dc/useTr";
import { serveApi, serveErrorKind, targetLabel, type ServeProbe, type ServeSession } from "./serveApi";

/** "Dodaj serwer": a Desk session server on user@host, installed over the owner's own SSH. */
export function ServeHosts() {
  const tr = useTr(), desk = useDesk(), qc = useQueryClient(), navigate = useNavigate();
  const [target, setTarget] = useState(""), [probe, setProbe] = useState<ServeProbe | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [sessions, setSessions] = useState<Record<string, ServeSession[]>>({}), [name, setName] = useState("");
  /** Asked before a server goes; its sessions stay unless the owner says otherwise. */
  const [removing, setRemoving] = useState<{ alias: string; kill: boolean } | null>(null);
  const hosts = useQuery({ queryKey: ["serve-hosts"], queryFn: serveApi.hosts });
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await action(); await qc.invalidateQueries({ queryKey: ["serve-hosts"] }); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const load = (alias: string) => run(async () => { const list = await serveApi.sessions(alias); setSessions(s => ({ ...s, [alias]: list })); });
  const open = (alias: string, id: string) => run(async () => {
    const command = await serveApi.attachCommand(alias, id);
    const b = await api.bootstrap();
    await desk.openProjectSession(b.home, "shell", { input: command });
    void navigate({ to: SCREEN_ROUTE.sesje });
  });
  return <section className="surface card stack">
    <h2 className="subheading">{tr("Serwery Desk")}</h2>
    <p className="muted">{tr("Mały serwer sesji instaluje się przez Twoje SSH, w Twoim katalogu domowym, bez sudo. Sesje działają dalej po zerwaniu połączenia, a Mac, telefon i karta przeglądarki widzą tę samą sesję na żywo.")}</p>
    {error && <div role="alert" className={serveErrorKind(error) === "hostKey" ? "t-rose" : "muted"} style={serveErrorKind(error) === "hostKey" ? { fontWeight: 600 } : undefined}>{error}</div>}
    {notice && <p role="status">{notice}</p>}
    {!hosts.data?.length && <p>{tr("Nie ma serwerów Desk.")}</p>}
    {hosts.data?.map(h => <div className="remote-unit stack" key={h.alias}>
      <div className="row wrap"><div className="grow"><strong>{targetLabel(h)}</strong>
        <div className="caption mono">{h.fingerprint}</div><span className="caption">{h.version ?? tr("wersja nieznana")}</span></div>
        <button className="btn-ghost btn-sm" disabled={busy} onClick={() => void load(h.alias)}>{tr("Sesje")}</button>
        <button className="btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => serveApi.openWeb(h.alias))}>{tr("Otwórz w przeglądarce")}</button>
        <button className="btn-ghost btn-sm" disabled={busy} onClick={() => void run(async () => { await serveApi.update(h.alias); setNotice(tr("Serwer zaktualizowany. Sesje działają dalej.")); })}>{tr("Aktualizuj")}</button>
        <button className="btn-ghost btn-sm" disabled={busy} onClick={() => setRemoving({ alias: h.alias, kill: false })}>{tr("Usuń")}</button></div>
      {removing?.alias === h.alias && <AskFirst label={tr("Usuń serwer")} yes={tr("Tak, usuń")} busy={busy} onNo={() => setRemoving(null)}
        question={tr("Usunąć serwer Desk z tego hosta? Folder zostanie skasowany. Sesje zostają, chyba że zgodzisz się je zakończyć.")}
        onYes={() => { setRemoving(null); void run(() => serveApi.remove(h.alias, removing.kill)); }}>
        <label className="check"><input type="checkbox" checked={removing.kill} onChange={e => setRemoving({ alias: h.alias, kill: e.target.checked })} />
          {tr("Zakończ też wszystkie sesje na tym serwerze")}</label>
      </AskFirst>}
      {sessions[h.alias] && (sessions[h.alias].length === 0 ? <p className="muted">{tr("Brak sesji na tym serwerze.")}</p>
        : sessions[h.alias].map(s => <div className="row wrap" key={s.id}><span className="mono">{s.id}</span>
          <span className="caption">{s.cwd} · {tr("podłączeni")}: {s.attached}</span>
          <button className="btn-primary btn-sm" disabled={busy} onClick={() => void open(h.alias, s.id)}>{tr("Otwórz")}</button></div>))}
      <form className="row wrap" onSubmit={e => { e.preventDefault(); void run(async () => { await serveApi.newSession(h.alias, name.trim()); setName(""); await load(h.alias); }); }}>
        <input className="field" placeholder={tr("Nazwa nowej sesji")} value={name} onChange={e => setName(e.target.value)} />
        <button className="btn-ghost btn-sm" disabled={busy || !name.trim()}>{tr("Nowa sesja")}</button>
      </form>
    </div>)}
    {probe ? <div className="stack" role="group" aria-label={tr("Potwierdź klucz serwera")}>
      <p>{tr("Pierwsze połączenie z")} <strong>{targetLabel(probe)}</strong>. {tr("Porównaj odcisk klucza serwera z tym, który zna jego administrator. Desk przypnie go i zablokuje połączenie, jeśli kiedyś się zmieni.")}</p>
      <code className="mono">{probe.fingerprint}</code>
      <div className="row wrap">
        <button className="btn-primary" disabled={busy} onClick={() => void run(async () => { await serveApi.add(target, probe.fingerprint); setProbe(null); setTarget(""); setNotice(tr("Serwer dodany i uruchomiony.")); })}>{tr("Zaufaj i zainstaluj")}</button>
        <button className="btn-ghost" disabled={busy} onClick={() => setProbe(null)}>{tr("Anuluj")}</button>
      </div></div>
      : <form className="row wrap" onSubmit={e => { e.preventDefault(); void run(async () => setProbe(await serveApi.probe(target.trim()))); }}>
        <label className="lbl">{tr("Serwer (użytkownik@host lub użytkownik@host:port)")}<input className="field" required value={target} onChange={e => setTarget(e.target.value)} placeholder="user@host" /></label>
        <button className="btn-primary" disabled={busy || !target.trim()}>{tr("Dodaj serwer")}</button>
      </form>}
  </section>;
}
