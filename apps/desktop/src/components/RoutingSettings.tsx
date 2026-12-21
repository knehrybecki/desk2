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
  return <section className="surface card stack" style={{ gap: 12 }} aria-label={tr("Dobór modelu Auto")}>
    <h2 className="section">{tr("Dobór modelu Auto")}</h2>
    <p className="muted">{tr("Pierwsza pasująca reguła wybiera dostępnego agenta i konto. Auto nie zmienia uprawnień. Puste pole modelu oznacza domyślny model CLI.")}</p>
    <label className="lbl">{tr("Reguły Auto (JSON)")}<textarea className="field mono" rows={10} value={text} onChange={e => setText(e.target.value)} style={{ resize: "vertical" }} /></label>
    <p className="caption muted">{tr("kind: code, review, research, writing, quick; minSize/maxSize: small, medium, large; needsTools/needsVision; agent, accountId, model, effort. Kolejność jest priorytetem.")}</p>
    <div className="row wrap" style={{ gap: 12 }}>
      <button className="btn-primary btn-sm" disabled={busy || !query.data} onClick={() => void save()}>{tr("Zapisz reguły Auto")}</button>
      <span className="caption muted mono">{tr("Szacowane oszczędności względem najdroższego modelu")}: {query.data?.savings.saved ?? 0} / {query.data?.savings.tokens ?? 0} {tr("tokenów ekwiwalentnych (nie koszt w zł)")}</span>
    </div>
    {(error || query.error) && <p className="t-rose caption" role="alert">{error || String(query.error)}</p>}
    <details><summary className="caption muted" style={{ cursor: "pointer" }}>{tr("Ostatnie decyzje Auto")}</summary>{query.data?.log.slice(-20).reverse().map((entry, i) => <p key={`${entry.atMs}-${i}`} className="caption muted mono" style={{ margin: "4px 0 0" }}>{entry.who}: {entry.decision.agent}/{entry.decision.model || "default"} · {entry.decision.reason}</p>)}</details>
  </section>;
}
