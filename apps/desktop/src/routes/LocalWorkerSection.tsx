import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { useToast } from "@/components/ui/toast";

/**
 * Local worker (Opcje): any OpenAI-compatible endpoint (LM Studio, Ollama, omlx, a server on the LAN).
 * There is no default address: nothing leaves this machine until the owner sets one.
 */
export function LocalWorkerSection() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["local-worker"], queryFn: () => api.localWorkerGet(), refetchInterval: 5000 });
  const [url, setUrl] = useState("");
  const [model, setModel] = useState("");
  useEffect(() => {
    if (data) { setUrl(data.url); setModel(data.model); }
  }, [data?.url, data?.model]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => api.localWorkerSet(url, model),
    onSuccess: (info) => { qc.setQueryData(["local-worker"], info); toast(info.configured ? tr("Zapisano lokalnego workera.") : tr("Lokalny worker wyłączony.")); },
    onError: (e) => toast(String(e)),
  });
  const test = useMutation({
    mutationFn: () => api.localWorkerTest(),
    onSuccess: (answer) => toast(`${tr("Lokalny model odpowiada")}: ${answer.slice(0, 80)}`),
    onError: (e) => toast(String(e)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["local-worker"] }),
  });
  return (
    <section className="surface card stack" style={{ gap: 12 }} aria-label={tr("Lokalny worker")}>
      <h2 className="section">{tr("Lokalny worker")}</h2>
      <span className="opt-hint">{tr("Agent prowadzący może zlecać rutynowe podzadania (szkice, streszczenia, klasyfikację, przegląd) lokalnemu modelowi. Odpowiedzi są traktowane jak niezaufane sugestie. Podaj adres serwera zgodnego z OpenAI, np. LM Studio, Ollama albo serwer w sieci lokalnej. Puste pola wyłączają workera.")}</span>
      <div className="opt-fields">
        <label className="lbl">{tr("Adres serwera")}
          <input className="field mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://host:port/v1" spellCheck={false} />
        </label>
        <label className="lbl">{tr("Model")}
          <input className="field mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder={tr("nazwa modelu na serwerze")} spellCheck={false} />
        </label>
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn-primary btn-sm" disabled={save.isPending} onClick={() => save.mutate()}>{tr("Zapisz")}</button>
        <button type="button" className="btn-ghost btn-sm" disabled={!data?.configured || test.isPending} onClick={() => test.mutate()}>{tr("Sprawdź połączenie")}</button>
        <span className="muted mono caption">{tr("Zapytania do workera w tej sesji Desk")}: {data?.calls ?? 0}</span>
      </div>
    </section>
  );
}
