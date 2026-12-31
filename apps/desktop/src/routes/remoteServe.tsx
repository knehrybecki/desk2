import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button, Check, Input, Label } from "@desk2/ui";
import { CircleAlert, CircleCheck } from "lucide-react";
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
  /** Which action runs; empty: none. Its own button shows the circle. */
  const [doing, setDoing] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const busy = doing !== "";
  const [sessions, setSessions] = useState<Record<string, ServeSession[]>>({}), [name, setName] = useState("");
  /** Asked before a server goes; its sessions stay unless the owner says otherwise. */
  const [removing, setRemoving] = useState<{ alias: string; kill: boolean } | null>(null);
  const hosts = useQuery({ queryKey: ["serve-hosts"], queryFn: serveApi.hosts });
  const run = async (action: () => Promise<unknown>, what = "other") => {
    if (busy) return;
    setDoing(what); setError(""); setNotice("");
    try { await action(); await qc.invalidateQueries({ queryKey: ["serve-hosts"] }); } catch (e) { setError(String(e)); } finally { setDoing(""); }
  };
  const load = async (alias: string) => { const list = await serveApi.sessions(alias); setSessions(s => ({ ...s, [alias]: list })); };
  const open = (alias: string, id: string) => run(async () => {
    const command = await serveApi.attachCommand(alias, id);
    const b = await api.bootstrap();
    await desk.openProjectSession(b.home, "shell", { input: command });
    void navigate({ to: SCREEN_ROUTE.sesje });
  }, `open:${alias}:${id}`);
  /** A button of the page: the one that was clicked turns, the others wait. */
  const act = (what: string) => ({ size: "sm" as const, busy: doing === what, disabled: busy });
  const shown = error || (hosts.error ? String(hosts.error) : "");
  return <section className="stack" aria-labelledby="remote-serve-title">
    <h2 className="section" id="remote-serve-title">{tr("Serwery Desk")}</h2>
    <p className="muted">{tr("Mały serwer sesji instaluje się przez Twoje SSH, w Twoim katalogu domowym, bez sudo. Sesje działają dalej po zerwaniu połączenia, a Mac, telefon i karta przeglądarki widzą tę samą sesję na żywo.")}</p>
    {shown && <div role="alert" className="remote-note" data-tone="bad" data-strong={serveErrorKind(shown) === "hostKey" || undefined}><CircleAlert size={16} aria-hidden="true" /><span>{shown}</span></div>}
    {notice && <p role="status" className="remote-note" data-tone="ok"><CircleCheck size={16} aria-hidden="true" /><span>{notice}</span></p>}
    {hosts.data?.length === 0 && <p className="muted">{tr("Nie ma serwerów Desk.")}</p>}
    {!!hosts.data?.length && <div className="list">{hosts.data.map(h => <div className="remote-unit" key={h.alias}>
      <div className="row wrap remote-row"><div className="grow"><strong className="ui-strong">{targetLabel(h)}</strong>
        <div className="mono-caption muted">{h.fingerprint}</div><span className="caption muted">{h.version ?? tr("wersja nieznana")}</span></div>
        <Button {...act(`list:${h.alias}`)} onClick={() => void run(() => load(h.alias), `list:${h.alias}`)}>{tr("Sesje")}</Button>
        <Button {...act(`web:${h.alias}`)} onClick={() => void run(() => serveApi.openWeb(h.alias), `web:${h.alias}`)}>{tr("Otwórz w przeglądarce")}</Button>
        <Button {...act(`update:${h.alias}`)} onClick={() => void run(async () => { await serveApi.update(h.alias); setNotice(tr("Serwer zaktualizowany. Sesje działają dalej.")); }, `update:${h.alias}`)}>{tr("Aktualizuj")}</Button>
        <Button {...act(`remove:${h.alias}`)} variant="destructive" onClick={() => setRemoving({ alias: h.alias, kill: false })}>{tr("Usuń")}</Button></div>
      {removing?.alias === h.alias && <AskFirst label={tr("Usuń serwer")} yes={tr("Tak, usuń")} busy={busy} onNo={() => setRemoving(null)}
        question={tr("Usunąć serwer Desk z tego hosta? Folder zostanie skasowany. Sesje zostają, chyba że zgodzisz się je zakończyć.")}
        onYes={() => { setRemoving(null); void run(() => serveApi.remove(h.alias, removing.kill), `remove:${h.alias}`); }}>
        <Check checked={removing.kill} onChange={e => setRemoving({ alias: h.alias, kill: e.target.checked })}>
          {tr("Zakończ też wszystkie sesje na tym serwerze")}</Check>
      </AskFirst>}
      {sessions[h.alias] && (sessions[h.alias].length === 0 ? <p className="muted">{tr("Brak sesji na tym serwerze.")}</p>
        : sessions[h.alias].map(s => <div className="row wrap" key={s.id}><span className="mono">{s.id}</span>
          <span className="caption muted grow remote-long">{s.cwd} · {tr("podłączeni")}: <span className="remote-num">{s.attached}</span></span>
          <Button {...act(`open:${h.alias}:${s.id}`)} onClick={() => void open(h.alias, s.id)}>{tr("Otwórz")}</Button></div>))}
      <form className="row remote-line" onSubmit={e => { e.preventDefault(); void run(async () => { await serveApi.newSession(h.alias, name.trim()); setName(""); await load(h.alias); }, `new:${h.alias}`); }}>
        <Input aria-label={tr("Nazwa nowej sesji")} placeholder={tr("Nazwa nowej sesji")} value={name} onChange={e => setName(e.target.value)} />
        <Button type="submit" busy={doing === `new:${h.alias}`} disabled={busy || !name.trim()}>{tr("Nowa sesja")}</Button>
      </form>
    </div>)}</div>}
    {probe ? <div className="stack" role="group" aria-label={tr("Potwierdź klucz serwera")}>
      <p>{tr("Pierwsze połączenie z")} <strong>{targetLabel(probe)}</strong>. {tr("Porównaj odcisk klucza serwera z tym, który zna jego administrator. Desk przypnie go i zablokuje połączenie, jeśli kiedyś się zmieni.")}</p>
      <code className="mono remote-long">{probe.fingerprint}</code>
      <div className="row wrap">
        <Button variant="primary" busy={doing === "add"} disabled={busy} onClick={() => void run(async () => { await serveApi.add(target, probe.fingerprint); setProbe(null); setTarget(""); setNotice(tr("Serwer dodany i uruchomiony.")); }, "add")}>{tr("Zaufaj i zainstaluj")}</Button>
        <Button variant="quiet" disabled={busy} onClick={() => setProbe(null)}>{tr("Anuluj")}</Button>
      </div></div>
      : <form className="row remote-line" onSubmit={e => { e.preventDefault(); void run(async () => setProbe(await serveApi.probe(target.trim())), "probe"); }}>
        <Label>{tr("Serwer (użytkownik@host lub użytkownik@host:port)")}<Input required value={target} onChange={e => setTarget(e.target.value)} placeholder="user@host" /></Label>
        <Button type="submit" variant="primary" busy={doing === "probe"} disabled={busy || !target.trim()}>{tr("Dodaj serwer")}</Button>
      </form>}
  </section>;
}
