// Chat card and Save Wizard for "Powtórki z pracy agenta" (docs/badania/powtorki-z-pracy-agenta.md).
// Shown ONLY on a succeeded agent turn with mutating Desk browser steps, and saves ONLY after explicit user confirmation.
import { useEffect, useState, type FormEvent } from "react";
import {
  formatStepCount,
  isStepRisky,
  makeReplayId,
  replayApi,
  REPLAY_VERSION,
  stepTitle,
  type AgentReplayDraft,
  type CleanedTraceItem,
  type DraftStepMeta,
  type Replay,
  type ReplayStep,
  type Tr,
} from "@/lib/replay";
import { IconAsk, IconDone, IconGlobe, IconLock, IconLost, IconRepeat, IconShield } from "./ReplayIcons";

export type AgentSaveClient = Pick<typeof replayApi, "agentDraft" | "list" | "save">;

function cleanedItemCopy(item: CleanedTraceItem, tr: Tr): string {
  const what = item.detail || item.action;
  switch (item.reason) {
    case "failed":
      return tr("Pominięto nieudaną próbę: {what}").replace("{what}", what);
    case "replaced_navigation":
      return tr("Pominięto wcześniejsze przejście na: {what}").replace("{what}", what);
    case "backtrack":
      return tr("Pominięto cofnięcie po drodze: {what}").replace("{what}", what);
    case "redundant_reload":
      return tr("Pominięto zbędne odświeżenie strony");
    case "typo_correction":
      return tr("Scalono poprawkę tekstu w polu „{what}”").replace("{what}", what);
    case "selection_changed":
      return tr("Scalono zmianę wyboru na liście „{what}”").replace("{what}", what);
    case "reverted_toggle":
      return tr("Pominięto cofnięte kliknięcie „{what}”").replace("{what}", what);
    default:
      return tr("Pominięto krok: {what}").replace("{what}", what);
  }
}

function variableReasonLabel(reason: string | undefined, tr: Tr): string | null {
  switch (reason) {
    case "date":
      return tr("Wykryta data");
    case "select":
      return tr("Lista wyboru");
    case "search":
      return tr("Wyszukiwanie");
    case "amount":
      return tr("Kwota lub ilość");
    case "reference":
      return tr("Zmienna wartość");
    default:
      return null;
  }
}

export function AgentSaveReplayDialog({
  draft,
  busy,
  error,
  tr,
  onSave,
  onClose,
}: {
  draft: AgentReplayDraft;
  busy: boolean;
  error: string;
  tr: Tr;
  onSave: (name: string, steps: ReplayStep[]) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(draft.suggestedName);
  const [steps, setSteps] = useState<ReplayStep[]>(() => draft.steps.map((s) => structuredClone(s)));
  const [keepVerify, setKeepVerify] = useState(true);
  const [cleanedOpen, setCleanedOpen] = useState(false);
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const metaByIndex = new Map<number, DraftStepMeta>(draft.stepMeta.map((m) => [m.stepIndex, m]));

  const toggleAsk = (index: number) => {
    setSteps((prev) =>
      prev.map((step, i) => {
        if (i !== index) return step;
        if (step.do === "type") return { ...step, ask: !step.ask };
        if (step.do === "select") return { ...step, ask: !step.ask };
        return step;
      }),
    );
  };

  const toggleReuseTab = (index: number) => {
    setSteps((prev) =>
      prev.map((step, i) =>
        i === index && step.do === "navigate" ? { ...step, reuseTab: !step.reuseTab } : step,
      ),
    );
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setLocalError(tr("Nadaj nazwę powtórce."));
      return;
    }
    const finalSteps = keepVerify ? steps : steps.filter((s) => s.do !== "verify");
    if (finalSteps.length === 0) {
      setLocalError(tr("Powtórka musi mieć co najmniej jeden krok."));
      return;
    }
    setLocalError("");
    onSave(trimmed, finalSteps);
  };

  const cleanedCount = draft.cleaned.length;
  const visibleStepCount = keepVerify ? steps.length : steps.filter((s) => s.do !== "verify").length;

  return (
    <div className="scrim" onClick={() => !busy && onClose()}>
      <form
        className="dialog pw-wiz-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Zapisz jako powtórkę")}
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
      >
        <div className="dlg-head">
          <div className="dlg-head-copy">
            <h2 className="dlg-title">{tr("Zapisz jako powtórkę")}</h2>
            <p className="dlg-sub">
              {tr("Następnym razem uruchomi się bez modelu, w tym samym silniku i z hamulcem bezpieczeństwa.")}
            </p>
          </div>
          <span className="badge badge--accent">
            <IconGlobe size={12} />
            {draft.agent
              ? tr("Z agenta · {agent}").replace("{agent}", draft.agent)
              : tr("Z agenta")}
          </span>
        </div>

        <div className="pw-wiz-body">
          <label className="pw-ask">
            <span className="pw-lab-row">
              <span className="pw-lab">{tr("Nazwa powtórki")}</span>
              {draft.site && <span className="muted">{draft.site}</span>}
            </span>
            <input
              className="field"
              autoFocus
              value={name}
              onChange={(e) => {
                setLocalError("");
                setName(e.target.value);
              }}
              placeholder={tr("np. Nowe zlecenie kuriera")}
            />
          </label>

          {(cleanedCount > 0 || draft.skippedReads > 0) && (
            <div className="pw-cleaned">
              <button
                type="button"
                className="pw-cleaned-btn"
                aria-expanded={cleanedOpen}
                onClick={() => setCleanedOpen((open) => !open)}
              >
                <span>
                  <b>{tr("Automatycznie oczyszczono ślad:")}</b>{" "}
                  {tr("pominięto {mistakes} pomyłek i {reads} podglądów strony")
                    .replace("{mistakes}", String(cleanedCount))
                    .replace("{reads}", String(draft.skippedReads))}
                </span>
                <span className="muted">{cleanedOpen ? tr("Ukryj") : tr("Pokaż")}</span>
              </button>
              {cleanedOpen && (
                <ul className="pw-cleaned-list">
                  {draft.cleaned.map((item, i) => (
                    <li key={i}>{cleanedItemCopy(item, tr)}</li>
                  ))}
                  {draft.skippedReads > 0 && (
                    <li>
                      {tr("Usunięto {n} kroków tylko do odczytu — powtórka sama przewija do celu.").replace(
                        "{n}",
                        String(draft.skippedReads),
                      )}
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}

          <div className="pw-wiz-list-head">
            <span className="pw-lab">
              {tr("Kroki do zapisania ({n})").replace("{n}", String(visibleStepCount))}
            </span>
            <span className="muted">{tr("Zapis tylko lokalnie · bez ulotnych numerów strony")}</span>
          </div>

          <ol className="pw-wiz-steps">
            {steps.map((step, i) => {
              const meta = metaByIndex.get(i);
              const risky = isStepRisky(step);
              const varLabel = variableReasonLabel(meta?.variableReason, tr);
              const isVerify = step.do === "verify";
              const hiddenByVerify = isVerify && !keepVerify;
              return (
                <li key={i} className="pw-wiz-step" data-muted={hiddenByVerify ? "true" : undefined}>
                  <div className="pw-wiz-step-left">
                    <span className="pw-wiz-num" data-verify={isVerify ? "true" : undefined}>
                      {i + 1}
                    </span>
                    <div className="pw-wiz-copy">
                      <b>{stepTitle(step, tr)}</b>
                      <div className="pw-wiz-badges">
                        {meta?.redacted && (
                          <span className="badge badge--amber">
                            <IconLock size={12} />
                            {tr("Dane klienta ukryte — wartość wyczyszczona")}
                          </span>
                        )}
                        {step.do === "yourself" && (
                          <span className="badge badge--amber">
                            <IconLock size={12} />
                            {tr("Hasło / kod — wpisujesz Ty (niezapisane)")}
                          </span>
                        )}
                        {varLabel && !meta?.redacted && (
                          <span className="badge badge--accent">
                            <IconAsk size={12} />
                            {varLabel}
                          </span>
                        )}
                        {risky && (
                          <span className="badge badge--amber">
                            <IconShield size={12} />
                            {tr("Zawsze pyta o zgodę")}
                          </span>
                        )}
                        {isVerify && (
                          <span className="badge badge--emerald">
                            <IconDone size={12} />
                            {tr("Brak potwierdzenia zatrzymuje bez ponawiania")}
                          </span>
                        )}
                        {step.do === "navigate" && (
                          <label className="check pw-wiz-check">
                            <input
                              type="checkbox"
                              checked={Boolean(step.reuseTab)}
                              onChange={() => toggleReuseTab(i)}
                            />
                            {tr("Użyj już otwartej karty tej samej strony")}
                          </label>
                        )}
                      </div>
                    </div>
                  </div>

                  {(step.do === "type" || step.do === "select") && (
                    <div className="pw-wiz-step-right">
                      <span className="muted">{tr("Zapytaj")}</span>
                      <button
                        type="button"
                        className="switch"
                        role="switch"
                        aria-checked={Boolean(step.ask)}
                        aria-label={tr("Zapytaj przed startem: krok {n}").replace("{n}", String(i + 1))}
                        onClick={() => toggleAsk(i)}
                      />
                    </div>
                  )}

                  {isVerify && (
                    <div className="pw-wiz-step-right">
                      <span className="muted">{tr("Sprawdź")}</span>
                      <button
                        type="button"
                        className="switch"
                        role="switch"
                        aria-checked={keepVerify}
                        aria-label={tr("Weryfikuj potwierdzenie po wysłaniu")}
                        onClick={() => setKeepVerify((v) => !v)}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ol>

          {(localError || error) && (
            <p className="field-err" role="alert">
              <IconLost size={14} />
              {localError || error}
            </p>
          )}
        </div>

        <div className="dlg-foot">
          <button type="button" className="btn-quiet" disabled={busy} onClick={onClose}>
            {tr("Anuluj")}
          </button>
          <button type="submit" className="btn-primary" disabled={busy} data-busy={busy}>
            <IconRepeat size={14} />
            {tr("Zapisz powtórkę")}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Calm action card under a completed, successful agent turn that used Desk's browser. */
export function AgentBrowserSaveCard({
  chatId,
  agent,
  tr,
  toast,
  client = replayApi,
}: {
  chatId: string;
  agent?: string;
  tr: Tr;
  toast: (text: string) => void;
  client?: AgentSaveClient;
}) {
  const [draft, setDraft] = useState<AgentReplayDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedName, setSavedName] = useState<string | null>(null);
  const [error, setError] = useState("");

  const openWizard = async () => {
    setLoading(true);
    setError("");
    try {
      const next = await client.agentDraft(chatId);
      if (!next || next.steps.length === 0) {
        toast(tr("Brak śladu tej tury w pamięci (ślad znika po blokadzie albo restarcie Deska)."));
        return;
      }
      setDraft(next);
    } catch (e) {
      toast(String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (name: string, steps: ReplayStep[]) => {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      const list = await client.list();
      const id = makeReplayId(
        name,
        list.recordings.map((r) => r.id),
      );
      const recording: Replay = {
        version: REPLAY_VERSION,
        id,
        name,
        origin: {
          kind: "agent",
          agent: draft.agent || agent || undefined,
          createdAt: Date.now(),
          site: draft.site || undefined,
        },
        engine: "browser",
        steps,
      };
      await client.save(recording);
      setDraft(null);
      setSavedName(name);
      toast(
        tr("Zapisano powtórkę „{name}” ({steps}). Znajdziesz ją w Automatyzacje → Powtórki.")
          .replace("{name}", name)
          .replace("{steps}", formatStepCount(steps.length, tr)),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="pw-agent-card" role="region" aria-label={tr("Zapisz jako powtórkę")}>
        <div className="pw-agent-copy">
          <span className="pw-agent-ico" aria-hidden="true">
            <IconRepeat size={15} />
          </span>
          <div>
            <b>
              {savedName
                ? tr("Zapisano powtórkę: {name}").replace("{name}", savedName)
                : tr("Wykonano w przeglądarce Deska")}
            </b>
            <p className="muted">
              {savedName
                ? tr("Następnym razem uruchomisz ją bez modelu w Automatyzacje → Powtórki.")
                : tr("Zapisz te kroki jako powtórkę — następnym razem zadziałają bez modelu. Hasła i dane klienta zostaną ukryte.")}
            </p>
          </div>
        </div>
        <button
          type="button"
          className={savedName ? "btn-ghost" : "btn-primary"}
          disabled={loading}
          data-busy={loading}
          onClick={() => void openWizard()}
        >
          <IconRepeat size={14} />
          {savedName ? tr("Zapisz jeszcze raz") : tr("Zapisz jako powtórkę")}
        </button>
      </div>

      {draft && (
        <AgentSaveReplayDialog
          draft={draft}
          busy={saving}
          error={error}
          tr={tr}
          onSave={(name, steps) => void handleSave(name, steps)}
          onClose={() => setDraft(null)}
        />
      )}
    </>
  );
}
