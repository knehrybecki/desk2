import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { AgentAvatar, Button, Card, Check, Input, Label, Textarea } from "@desk2/ui";
import { ChevronDown } from "lucide-react";
import { api, isTauriRuntime } from "@/lib/api";
import { apiBotCommand, apiBotsSnapshot } from "./apiBotsApi";
import { buildProfile, budgetAlerts, DEFAULT_BUDGET, type ApiProfile, type ApiProvider } from "./apiBotsModel";
import "./apiBots.css";

const providers: ApiProvider[] = ["openai", "anthropic", "gemini", "grok"];
/** The agent whose face stands by a profile of this provider. */
const FACE: Record<ApiProvider, string> = { openai: "codex", anthropic: "claude", gemini: "gemini", grok: "grok" };
const Fold = ({ title }: { title: string }) => <summary>{title}<ChevronDown size={14} aria-hidden="true" /></summary>;
const blank = { name: "", provider: "anthropic" as ApiProvider, credentialId: "", model: "", budgetUsd: DEFAULT_BUDGET, inputRate: 0, outputRate: 0 };

/** Deliberately separate from CLI accounts: choosing API always discloses paid external processing. */
export function ApiBotsPanel() {
  const qc = useQueryClient();
  const native = isTauriRuntime();
  const { data, error: loadError } = useQuery({ queryKey: ["api-bots"], queryFn: apiBotsSnapshot, refetchInterval: native ? 10_000 : false });
  const { data: accounts = [] } = useQuery({ queryKey: ["accounts"], queryFn: () => api.accountsList() });
  const [draft, setDraft] = useState(blank);
  const [editing, setEditing] = useState<ApiProfile | null>(null);
  const [consent, setConsent] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [key, setKey] = useState("");
  const [fallbackFrom, setFallbackFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [webConsent, setWebConsent] = useState(false);
  const [limit, setLimit] = useState(10);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [fallback, setFallback] = useState({ profileId: "", project: "", resume: "", prompt: "", confirm: false });
  const paidProfile = data?.profiles.find(p => p.enabled && p.provider === "anthropic" && p.fallbackFrom && p.id === fallback.profileId);
  const changeFallback = (patch: Partial<Omit<typeof fallback, "confirm">>) => setFallback(old => ({ ...old, ...patch, confirm: false }));
  const change = (patch: Partial<typeof blank>) => setDraft(old => ({ ...old, ...patch }));
  async function action(run: () => Promise<unknown>) {
    setBusy(true); setNotice("");
    try { await run(); await qc.invalidateQueries({ queryKey: ["api-bots"] }); }
    catch (error) { setNotice(String(error)); }
    finally { setBusy(false); }
  }
  const month = new Date().toISOString().slice(0, 7);
  const used = (credential: string) => (data?.costs ?? []).filter(c => c.credentialId === credential && c.month === month)
    .reduce((sum, c) => sum + (c.status === "pending" || c.status === "uncertain" ? Math.max(c.reservedMicro, c.chargedMicro) : c.chargedMicro), 0) / 1e6;
  return <section className="api-bots" aria-label="Boty przez API i czaty w przeglądarce">
    <h2>Boty przez API</h2>
    <p>Profile API są płatne i niezależne od subskrypcji CLI. Klucz zostaje w systemowym pęku kluczy. Bot wysyła polecenie, swoją pamięć i przekazania workflow do wybranego dostawcy. Nie dostaje narzędzi ani dostępu do plików.</p>
    {!native && <p>Podgląd: konfiguracja i wysyłka są wyłączone.</p>}
    {(notice || loadError) && <p role="status" className="api-bots-notice">{notice || String(loadError)}</p>}
    <fieldset disabled={busy || !native}>
      <legend>{editing ? "Edytuj profil API" : "Nowy profil API"}</legend>
      <div className="api-bots-fields">
        <Label>Nazwa<Input value={draft.name} onChange={e => change({ name: e.target.value })} /></Label>
        <Label>Dostawca<select className="field" value={draft.provider} onChange={e => change({ provider: e.target.value as ApiProvider, credentialId: "" })}>{providers.map(p => <option key={p}>{p}</option>)}</select></Label>
        <Label>Konto API<select className="field" value={draft.credentialId} onChange={e => change({ credentialId: e.target.value })}><option value="">Wybierz klucz</option>{data?.credentials.filter(c => c.provider === draft.provider).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Label>
        <Label>Dokładny identyfikator modelu<Input value={draft.model} onChange={e => change({ model: e.target.value })} autoComplete="off" /></Label>
        <Label>Miesięczny budżet USD<Input type="number" min="0.01" step="0.01" value={draft.budgetUsd} onChange={e => change({ budgetUsd: +e.target.value })} /></Label>
        <Label>Wejście USD / mln tokenów<Input type="number" min="0.001" step="0.001" value={draft.inputRate} onChange={e => change({ inputRate: +e.target.value })} /></Label>
        <Label>Wyjście USD / mln tokenów<Input type="number" min="0.001" step="0.001" value={draft.outputRate} onChange={e => change({ outputRate: +e.target.value })} /></Label>
        {draft.provider === "anthropic" && <Label>Zapas dla konta Claude (opcjonalnie)<select className="field" value={fallbackFrom} onChange={e => setFallbackFrom(e.target.value)}><option value="">Wyłączony</option>{accounts.filter(a => a.agent === "claude").map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Label>}
      </div>
      <p>Wpisz aktualne stawki dostawcy. To lokalny szacunek, nie faktura ani twardy limit rozliczeń dostawcy. Historia obejmuje wyłącznie żądania tego Desku; rezerwacja przy niepewnym wyniku pozostaje do sprawdzenia.</p>
      <Check className="api-bots-check" checked={consent} onChange={e => setConsent(e.target.checked)}>Zgadzam się na płatne wysyłanie danych bota/workflow do wybranego API. Zapas wymaga dodatkowego potwierdzenia każdej rozmowy.</Check>
      <div className="row wrap"><Button variant="primary" disabled={!consent} onClick={() => void action(async () => {
        await apiBotCommand("api_bots_save", { profile: { ...buildProfile(draft), id: editing?.id ?? "", enabled: editing?.enabled ?? true, fallbackFrom: draft.provider === "anthropic" ? fallbackFrom || null : null }, consent });
        setDraft(blank); setEditing(null); setConsent(false); setFallbackFrom("");
      })}>Zapisz profil</Button>
      {editing && <Button variant="quiet" onClick={() => { setEditing(null); setDraft(blank); setConsent(false); setFallbackFrom(""); }}>Anuluj edycję</Button>}</div>
      <details><Fold title="Dodaj klucz do pęku kluczy" />
        <Label>Nazwa konta<Input value={keyName} onChange={e => setKeyName(e.target.value)} /></Label>
        <Label>Klucz {draft.provider}<Input type="password" autoComplete="new-password" value={key} onChange={e => setKey(e.target.value)} /></Label>
        <Button disabled={!key.trim() || !keyName.trim()} onClick={() => void action(async () => {
          const saved = await apiBotCommand<{ id: string }>("api_bots_add_key", { provider: draft.provider, name: keyName, secret: key });
          setKey(""); setKeyName(""); change({ credentialId: saved.id });
        })}>Zapisz klucz</Button>
      </details>
    </fieldset>
    {data?.profiles.map(p => <Card key={p.id} role="article" className="api-bots-card">
      <div className="row"><AgentAvatar id={FACE[p.provider]} size="sm" state={p.enabled ? "idle" : "asleep"} /><strong>{p.name} · {p.provider} / {p.model}</strong></div>
      <p>{p.enabled ? "Włączony" : "Wyłączony"} · {used(p.credentialId).toFixed(2)} / {p.budgetUsd.toFixed(2)} USD (UTC, {month})</p>
      {budgetAlerts(used(p.credentialId), p.budgetUsd).map(n => <p role="status" key={n}>Budżet API: osiągnięto {n}%.</p>)}
      <div className="row wrap">
        <Button disabled={busy} onClick={() => { setDraft(p); setEditing(p); setFallbackFrom(p.fallbackFrom ?? ""); setConsent(false); }}>Edytuj</Button>
        <Button disabled={busy} onClick={() => void action(() => apiBotCommand("api_bots_save", { profile: { ...p, enabled: !p.enabled }, consent: true }))}>{p.enabled ? "Wyłącz" : "Włącz"}</Button>
      </div>
    </Card>)}
    <details><Fold title="Historia kosztów i rezerwacji" />
      {(data?.costs ?? []).slice(-50).reverse().map(c => <p key={c.id}>{new Date(c.startedMs).toLocaleString("pl-PL")} · {c.profileId} · {c.status} · {(c.chargedMicro / 1e6).toFixed(5)} USD · rezerwacja {(c.reservedMicro / 1e6).toFixed(5)} USD</p>)}
    </details>
    <details><Fold title="Claude: płatne wznowienie kopii rozmowy" />
      <p>Wybierz profil z zapasem i dokładną rozmowę. Desk kopiuje tylko jej transkrypt do odizolowanego konta API. Nie przerywa oryginalnej sesji ani nie przenosi jej kluczy. Zapas odpowiada tekstem, bez narzędzi. Gdy Claude w czacie potwierdzi wyczerpanie limitu subskrypcji, czat sam przechodzi na profil z zapasem dla tego konta i wraca na subskrypcję po resecie limitu.</p>
      <fieldset disabled={busy || !native}>
        <Label>Profil<select className="field" value={fallback.profileId} onChange={e => changeFallback({ profileId: e.target.value })}><option value="">Wybierz</option>{data?.profiles.filter(p => p.enabled && p.fallbackFrom).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Label>
        <Label>Folder projektu<Input value={fallback.project} onChange={e => changeFallback({ project: e.target.value })} /></Label>
        <Label>ID rozmowy UUID<Input value={fallback.resume} onChange={e => changeFallback({ resume: e.target.value })} /></Label>
        <Label>Polecenie<Textarea value={fallback.prompt} onChange={e => changeFallback({ prompt: e.target.value })} /></Label>
        <Check className="api-bots-check" checked={fallback.confirm} onChange={e => setFallback({ ...fallback, confirm: e.target.checked })}>Zgadzam się wysłać transkrypt tej rozmowy do Anthropic API, płatnie, do 5 USD na próbę.</Check>
        <Button disabled={!fallback.confirm || !paidProfile} onClick={() => {
          if (!paidProfile?.fallbackFrom || !fallback.confirm) return;
          const request = { ...fallback, sourceAccount: paidProfile.fallbackFrom };
          setFallback(old => ({ ...old, confirm: false }));
          void action(async () => setNotice(await apiBotCommand<string>("api_bots_fallback", request)));
        }}>Wznów kopię przez API</Button>
      </fieldset>
    </details>
    <h2>Czaty w przeglądarce</h2>
    <p>Domyślnie wyłączone. Zgłoszenie MCP czeka na Ciebie. Otwierasz widoczny czat, samodzielnie wklejasz i wysyłasz treść, a odpowiedź przekazujesz do Desku. Nie ma ukrytych okien, logowania ani pobierania treści stron. Obowiązuje regulamin wybranego dostawcy.</p>
    <fieldset disabled={busy || !native}>
      <Check className="api-bots-check" checked={webConsent} onChange={e => setWebConsent(e.target.checked)}>Akceptuję regulamin dostawcy i ręczne zatwierdzanie każdej wiadomości.</Check>
      <Label>Limit dzienny<Input type="number" min="1" max="500" value={limit} onChange={e => setLimit(+e.target.value)} /></Label>
      <Button disabled={!webConsent && !data?.web.enabled} onClick={() => void action(() => apiBotCommand("api_bots_web_settings", { settings: { enabled: !data?.web.enabled, dailyLimit: limit }, consent: webConsent }))}>{data?.web.enabled ? "Wyłącz czaty" : "Włącz czaty"}</Button>
    </fieldset>
    {data?.tickets.filter(t => t.status === "pending" || t.status === "opened").map(t => <Card key={t.id} role="article" className="api-bots-card">
      <strong>{t.provider} · zgłoszenie {t.id}</strong><pre>{t.prompt}</pre>
      <div className="row wrap">
        <Button disabled={busy} onClick={() => void action(async () => { const url = await apiBotCommand<string>("api_bots_web_open", { id: t.id }); await api.openExternal(url); })}>Otwórz widoczny czat</Button>
        <Button disabled={busy} onClick={() => void action(() => writeText(t.prompt))}>Kopiuj polecenie</Button>
      </div>
      <Label>Odpowiedź do tej sesji MCP<Textarea value={answers[t.id] ?? ""} onChange={e => setAnswers(a => ({ ...a, [t.id]: e.target.value }))} /></Label>
      <div className="row wrap">
        <Button disabled={busy || !answers[t.id]?.trim()} onClick={() => void action(() => apiBotCommand("api_bots_web_complete", { id: t.id, response: answers[t.id], cancel: false }))}>Przekaż odpowiedź</Button>
        <Button variant="quiet" disabled={busy} onClick={() => void action(() => apiBotCommand("api_bots_web_complete", { id: t.id, response: "", cancel: true }))}>Anuluj</Button>
      </div>
    </Card>)}
  </section>;
}
