import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AutomationChannels, AutomationChannelsStatus } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { Button, Check } from "@desk2/ui";
import { ChevronDown } from "lucide-react";

export const EMPTY_CHANNELS: AutomationChannels = { smtp: null, grokModel: "" };
const SMTP = { host: "", port: 465, username: "", from: "", tls: "implicit" as const };

export function channelsInput(settings: AutomationChannels, password: string, key: string) {
  return { settings, ...(password ? { smtpPassword: password } : {}), ...(key ? { grokKey: key } : {}) };
}

/** Secrets are write-only and cleared after saving; no credential localStorage. */
export function AutomationChannelsForm({ initial, save, sendTest, tr }: {
  initial: AutomationChannelsStatus;
  save(input: ReturnType<typeof channelsInput>): Promise<AutomationChannelsStatus>;
  sendTest(to: string): Promise<void>;
  tr(text: string): string;
}) {
  const [settings, setSettings] = useState(initial.settings);
  const [password, setPassword] = useState("");
  const [key, setKey] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(initial);
  const patch = (change: Partial<NonNullable<AutomationChannels["smtp"]>>) =>
    setSettings((s) => ({ ...s, smtp: { ...SMTP, ...s.smtp, ...change } }));
  const submit = async () => {
    if (busy) return;
    setBusy(true); setMessage("");
    try {
      const result = await save(channelsInput(settings, password, key));
      setSaved(result); setPassword(""); setKey(""); setError(false);
      setMessage(tr("Zapisano kanały automatyzacji."));
    } catch (e) { setError(true); setMessage(String(e)); }
    finally { setBusy(false); }
  };
  const test = async () => {
    if (busy || !to.trim()) return;
    setBusy(true); setMessage("");
    try { await sendTest(to.trim()); setError(false); setMessage(tr("Wysłano wiadomość testową.")); }
    catch (e) { setError(true); setMessage(String(e)); }
    finally { setBusy(false); }
  };
  const dirty = JSON.stringify(settings) !== JSON.stringify(saved.settings) || !!password || !!key;
  return <section className="stack automation-channels">
    <p className="caption muted">{tr("Hasło SMTP i klucz xAI trafiają wyłącznie do systemowego pęku kluczy. Zapis nie wysyła wiadomości.")}</p>
    <fieldset disabled={busy} className="stack">
      <legend>{tr("E-mail")}</legend>
      <Check checked={!!settings.smtp} onChange={(e) => setSettings((s) => ({ ...s, smtp: e.target.checked ? { ...SMTP } : null }))}>{tr("Włącz kanał e-mail")}</Check>
      {settings.smtp && <>
        <div className="pair">
          <label className="lbl">{tr("Serwer SMTP")}<input className="field" value={settings.smtp.host} maxLength={253} onChange={(e) => patch({ host: e.target.value })} /></label>
          <label className="lbl">{tr("Port")}<input className="field" type="number" min={1} max={65535} value={settings.smtp.port} onChange={(e) => patch({ port: Number(e.target.value) })} /></label>
        </div>
        <label className="lbl">{tr("Szyfrowanie")}<select className="field" value={settings.smtp.tls} onChange={(e) => patch({ tls: e.target.value as "implicit" | "startTls", port: e.target.value === "implicit" ? 465 : 587 })}>
          <option value="implicit">TLS (465)</option><option value="startTls">STARTTLS (587)</option>
        </select></label>
        <label className="lbl">{tr("Adres nadawcy")}<input className="field" type="email" autoComplete="off" value={settings.smtp.from} onChange={(e) => patch({ from: e.target.value })} /></label>
        <label className="lbl">{tr("Login SMTP")}<input className="field" autoComplete="off" value={settings.smtp.username} onChange={(e) => patch({ username: e.target.value })} /></label>
        <label className="lbl">{tr("Hasło SMTP")}<input className="field" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={saved.smtpReady ? tr("Zapisane w pęku kluczy") : ""} /></label>
      </>}
    </fieldset>
    <fieldset disabled={busy} className="stack">
      <legend>{tr("Sprawdzenie przez Grok")}</legend>
      <p className="caption muted">{tr("Opcjonalnie. Po włączeniu duetu dla bota wysyłamy jego polecenie i wynik Claude do xAI. Grok nie ma narzędzi. Opłaty nalicza dostawca API.")}</p>
      <label className="lbl">{tr("Identyfikator modelu Grok")}<input className="field" value={settings.grokModel} maxLength={128} onChange={(e) => setSettings((s) => ({ ...s, grokModel: e.target.value }))} /></label>
      <label className="lbl">{tr("Klucz xAI")}<input className="field" type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={saved.grokReady ? tr("Zapisane w pęku kluczy") : ""} /></label>
      <p className="caption muted">{tr("Puste pole modelu wyłącza recenzję i usuwa zapisany klucz.")}</p>
    </fieldset>
    <Button onClick={() => void submit()} disabled={busy} variant="primary">{tr("Zapisz kanały")}</Button>
    <fieldset disabled={busy || dirty || !saved.smtpReady} className="stack">
      <legend>{tr("Test e-maila")}</legend>
      <label className="lbl">{tr("Odbiorca wiadomości testowej")}<input className="field" type="email" autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <p className="caption muted">{tr("Kliknięcie wyśle jedną wiadomość testową na powyższy adres z zapisanych ustawień SMTP.")}</p>
      <Button onClick={() => void test()} disabled={!to.trim()}>{tr("Wyślij wiadomość testową")}</Button>
    </fieldset>
    {message && <p role={error ? "alert" : "status"} className={error ? "t-rose" : "caption"}>{message}</p>}
  </section>;
}
export function AutomationChannelsPanel() {
  const tr = useTr();
  const native = isTauriRuntime();
  const qc = useQueryClient();
  const { data, isError } = useQuery({ queryKey: ["automation-channels"], queryFn: api.automationsChannels });
  return <details className="surface card automation-channels-box">
    <summary>{tr("Kanały automatyzacji")}<ChevronDown size={14} className="arrow" aria-hidden="true" /></summary>
    {isError ? <p role="alert">{tr("Nie można odczytać ustawień kanałów automatyzacji.")}</p> : !native
      ? <p className="caption muted">{tr("Kanały można skonfigurować w aplikacji Desk. Podgląd przeglądarkowy niczego nie wysyła.")}</p>
      : data && <AutomationChannelsForm initial={data} tr={tr} sendTest={api.automationsTestEmail} save={async (input) => {
        const result = await api.automationsChannelsSave(input);
        qc.setQueryData(["automation-channels"], result);
        return result;
      }} />}
  </details>;
}
