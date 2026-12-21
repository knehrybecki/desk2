import { useEffect, useState } from "react";
import type { PersistentStatus } from "@desk2/protocol";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { useToast } from "@/components/ui/toast";
import { useChats } from "@/state/chats";
import { budgetReason, budgetUsed, reasonText, startRequest, statusLine, type StartForm } from "@/lib/persistentMode";
import "./persistent.css";

const EMPTY: StartForm = { objective: "", rounds: "", minutes: "", errors: "", agents: "", verify: "" };

/**
 * "Tryb wytrwały" of one chat: cross-model add-on that sends continuation rounds until the agent
 * finishes with evidence, stops for a decision, is paused, or exhausts its budget.
 * Renders cleanly above the composer only when opened or actively running/paused/finished.
 */
export function PersistentBar({
  threadId,
  open: controlledOpen,
  onOpenChange,
}: {
  threadId: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const trText = useTr();
  const tr = (text: string, vars?: Record<string, string | number>) => {
    const out = trText(text);
    return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m)) : out;
  };
  const toast = useToast();
  const { store, threads } = useChats();
  const thread = threads.find((t) => t.meta.id === threadId);
  const status: PersistentStatus = thread?.chat.persistent ?? { status: "idle" };
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : localOpen;
  const setOpen = (next: boolean) => {
    setLocalOpen(next);
    onOpenChange?.(next);
  };
  const [form, setForm] = useState<StartForm>(EMPTY);
  const [bad, setBad] = useState<keyof StartForm | null>(null);
  const [more, setMore] = useState({ rounds: "", minutes: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.persistentGet(threadId).then((s) => live && store.handleEvent({ chatId: threadId, type: "persistent", status: s })).catch(() => {});
    return () => { live = false; };
  }, [threadId, store]);

  const active = status.status === "active";
  useEffect(() => {
    if (!active) return;
    // Esc and the Pause key stop the run at once, also while it waits for an external job.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Pause") void api.persistentPause(threadId).catch((err) => toast(String(err)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, threadId, toast]);

  if (!thread || thread.meta.mirror) return null;
  const readOnly = thread.meta.perm === "read";

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    try { await job(); } catch (e) { toast(String(e)); } finally { setBusy(false); }
  };
  const apply = (s: PersistentStatus) => store.handleEvent({ chatId: threadId, type: "persistent", status: s });

  const start = () => {
    const req = startRequest(form);
    if ("error" in req) { setBad(req.error); return; }
    setBad(null);
    void run(async () => {
      const res = await api.persistentStart(threadId, req, thread.meta.cwd);
      apply(res.run);
      setOpen(false);
      setForm(EMPTY);
      // The chat is not open yet: the objective is the first message, and it becomes round one.
      if (!res.kicked) await store.send(threadId, req.objective);
    });
  };

  const resume = () => {
    const rounds = Number(more.rounds) || undefined;
    const minutes = Number(more.minutes) || undefined;
    void run(async () => {
      const res = await api.persistentResume(threadId, rounds, minutes);
      apply(res.run);
      if (!res.kicked) await store.send(threadId, tr("Kontynuuj"));
      setMore({ rounds: "", minutes: "" });
    });
  };

  if (status.status === "idle") {
    if (!open) return null;
    return (
      <div className="pm-bar pm-composer-drawer" data-testid="persistent-bar">
        <div className="pm-row">
          <strong>↻ {tr("Tryb wytrwały")}</strong>
          <span className="muted pm-grow">
            {readOnly
              ? tr("Wymaga trybu uprawnień z narzędziami (nie „Tylko odczyt”).")
              : tr("Dodatek dla każdego modelu — Desk sam wysyła kolejne rundy do realizacji celu.")}
          </span>
          <button type="button" className="icon-btn" aria-label={tr("Zamknij")} onClick={() => setOpen(false)}>×</button>
        </div>
        <div className="pm-form">
          <label className="wide">{tr("Cel")}
            <textarea className="field" rows={2} aria-invalid={bad === "objective"} value={form.objective} onChange={(e) => setForm({ ...form, objective: e.target.value })} placeholder={tr("Konkretny stan końcowy i dowód, że jest osiągnięty")} />
          </label>
          <label>{tr("Maks. rund")}<input className="field" inputMode="numeric" aria-invalid={bad === "rounds"} placeholder="50" value={form.rounds} onChange={(e) => setForm({ ...form, rounds: e.target.value })} /></label>
          <label>{tr("Termin (min)")}<input className="field" inputMode="numeric" aria-invalid={bad === "minutes"} placeholder="120" value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} /></label>
          <label>{tr("Błędy z rzędu")}<input className="field" inputMode="numeric" aria-invalid={bad === "errors"} placeholder="3" value={form.errors} onChange={(e) => setForm({ ...form, errors: e.target.value })} /></label>
          <label>{tr("Pomocnicy (próby)")}<input className="field" inputMode="numeric" aria-invalid={bad === "agents"} placeholder="0" value={form.agents} onChange={(e) => setForm({ ...form, agents: e.target.value })} /></label>
          <label className="wide">{tr("Polecenie weryfikujące (opcjonalnie, np. pnpm test)")}
            <input className="field mono" value={form.verify} onChange={(e) => setForm({ ...form, verify: e.target.value })} placeholder="pnpm test" />
          </label>
          <div className="pm-row wide">
            <span className="muted pm-note">{tr("Polecenie musi zwrócić 0. Desk wykrywa zmiany w plikach weryfikacji i prosi o potwierdzenie.")}</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setOpen(false)}>{tr("Anuluj")}</button>
            <button type="button" className="btn-primary btn-sm" disabled={busy || readOnly} onClick={start}>{tr("Uruchom")}</button>
          </div>
        </div>
      </div>
    );
  }

  const last = status.lastVerification;
  const review = active ? status.verificationReview : undefined;
  const confirm = () => void run(async () => apply(await api.persistentConfirmFinish(threadId, review?.id)));
  const budget = budgetReason(status.reason);
  return (
    <div className="pm-bar pm-composer-drawer" data-testid="persistent-bar" data-state={status.status}>
      <div className="pm-row">
        <strong>↻ {tr("Tryb wytrwały")}</strong>
        <span className="muted">{tr(({ active: "działa", paused: "wstrzymany", done: "zakończony", stopped: "zatrzymany", idle: "" } as const)[status.status])}</span>
        <span className="pm-grow mono" title={status.objective}>{statusLine(status, tr)}</span>
        {active && <button type="button" className="btn-ghost btn-sm" onClick={() => void run(() => api.persistentPause(threadId))}>{tr("Pauza")} (Esc)</button>}
        {active && status.awaitingConfirm && !review && <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={confirm}>{tr("Potwierdź zakończenie")}</button>}
        {status.status === "paused" && <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={resume}>{tr("Wznów")}</button>}
        {(active || status.status === "paused") && <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void run(async () => apply(await api.persistentStop(threadId)))}>{tr("Zatrzymaj")}</button>}
        {(status.status === "done" || status.status === "stopped") && <button type="button" className="btn-ghost btn-sm" onClick={() => void run(async () => apply(await api.persistentReset(threadId)))}>{tr("Zamknij")}</button>}
      </div>
      {active && <div className="pm-track" aria-hidden="true"><i style={{ width: `${Math.round(budgetUsed(status) * 100)}%` }} /></div>}
      {status.status !== "active" && status.reason && <div className="muted">{reasonText(status.reason, tr)}</div>}
      {status.status === "paused" && budget && (
        <div className="pm-row">
          <label className="pm-row">{budget === "rounds" ? tr("Nowy limit rund") : tr("Nowy limit minut")}
            <input className="field" style={{ width: 90 }} inputMode="numeric" value={budget === "rounds" ? more.rounds : more.minutes} onChange={(e) => setMore(budget === "rounds" ? { ...more, rounds: e.target.value } : { ...more, minutes: e.target.value })} />
          </label>
        </div>
      )}
      {last && !last.passed && <div className="pm-out" role="status">{tr("Weryfikacja nie przeszła (kod {code})", { code: last.exitCode })}{last.error ? `: ${last.error}` : ""}{last.output ? `\n${last.output}` : ""}</div>}
      {review && <VerificationReview review={review} busy={busy} tr={tr} onConfirm={confirm} />}
    </div>
  );
}

export function VerificationReview({ review, busy, tr, onConfirm }: {
  review: NonNullable<PersistentStatus["verificationReview"]>;
  busy: boolean;
  tr: (text: string) => string;
  onConfirm: () => void;
}) {
  return (
    <section className="pm-review" aria-label={tr("Przegląd weryfikacji")}>
      <strong role="status">{review.baselineMissing
        ? tr("Weryfikacja przeszła, ale brakuje zapisu plików z początku pracy.")
        : tr("Zweryfikowano, ale zmienił się sam test weryfikujący.")}</strong>
      {!review.baselineMissing && <pre className="pm-out">{review.diff}</pre>}
      <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={onConfirm}>{tr("Zaakceptuj wynik i zakończ")}</button>
    </section>
  );
}
