import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { routingApi, validateRoutingRules } from "@/lib/routing";
import { useTr } from "@/dc/useTr";

export function RoutingSettings() {
  const tr = useTr();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["routing-settings"], queryFn: routingApi.get });
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (query.data) setText(JSON.stringify(query.data.rules, null, 2)); }, [query.data]);
  async function save() {
    setBusy(true); setError("");
    try { await routingApi.save(validateRoutingRules(text)); await qc.invalidateQueries({ queryKey: ["routing-settings"] }); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <section className="surface card stack" aria-label={tr("Dobór modelu Auto")}>
    <h2 className="section">{tr("Dobór modelu Auto")}</h2>
    <p className="muted">{tr("Pierwsza pasująca reguła wybiera dostępnego agenta i konto. Auto nie zmienia uprawnień. Puste pole modelu oznacza domyślny model CLI.")}</p>
    <label className="lbl">{tr("Reguły Auto (JSON)")}<textarea className="field mono" rows={12} value={text} onChange={e => setText(e.target.value)} /></label>
    <p className="caption muted">{tr("kind: code, review, research, writing, quick; minSize/maxSize: small, medium, large; needsTools/needsVision; agent, accountId, model, effort. Kolejność jest priorytetem.")}</p>
    <button className="btn btn-primary" disabled={busy || !query.data} onClick={() => void save()}>{tr("Zapisz reguły Auto")}</button>
    {(error || query.error) && <p role="alert">{error || String(query.error)}</p>}
    <p>{tr("Szacowane oszczędności względem najdroższego modelu")}: {query.data?.savings.saved ?? 0} / {query.data?.savings.tokens ?? 0} {tr("tokenów ekwiwalentnych (nie koszt w zł)")}</p>
    <details><summary>{tr("Ostatnie decyzje Auto")}</summary>{query.data?.log.slice(-20).reverse().map((entry, i) => <p key={`${entry.atMs}-${i}`} className="caption">{entry.who}: {entry.decision.agent}/{entry.decision.model || "default"} · {entry.decision.reason}</p>)}</details>
  </section>;
}
