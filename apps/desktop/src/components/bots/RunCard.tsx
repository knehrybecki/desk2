import { useState } from "react";
import type { BotRun } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { runReport } from "@/lib/botMemory";
import { fmtRunTime, SKIPS, TRIGGER_LABELS } from "@/routes/automationsModel";

/** What a run cut short by a quit says of itself (automations.rs). */
const INTERRUPTED = "interrupted: the app closed during the run";

/** A run of the bot in its conversation: what came of it, or why nothing did, and then a button to run it again. */
export function RunCard({ run, now, onRun, busy }: { run: BotRun; now: number; onRun: () => void; busy: boolean }) {
  const tr = useTr();
  const [open, setOpen] = useState(false);
  const bad = run.status === "failed" || run.status === "skipped";
  const state = run.status === "running" ? tr("W trakcie") : run.status === "failed" ? tr("Błąd") : run.status === "skipped" ? tr("Pominięto") : "OK";
  const report = run.status === "skipped" ? tr(SKIPS[run.summary] ?? run.summary)
    : run.summary === INTERRUPTED ? tr("Desk został zamknięty w trakcie.")
    : runReport(run.summary);
  const late = run.late && (run.late.asleep ? tr("Miało ruszyć: {time}. Mac wtedy spał.") : tr("Miało ruszyć: {time}. Desk był wtedy wyłączony."))
    .replace("{time}", fmtRunTime(run.late.dueMs, now, tr));
  const long = report.length > 400 || report.split("\n").length > 6;
  return (
    <section className="bots-insp-card bots-run-card" data-run={run.id} aria-label={tr("Uruchomienie bota")}>
      <div className="row" style={{ gap: 8 }}>
        <span className="bots-run-pill" data-status={run.status === "skipped" ? "failed" : run.status}>{state}</span>
        <span className="muted clip grow" style={{ fontSize: 11 }}>{tr(TRIGGER_LABELS[run.trigger] ?? run.trigger)} · {fmtRunTime(run.startedMs, now, tr)}</span>
      </div>
      {late && <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>{late}</p>}
      {report && (long && !open
        ? <p className="bots-run-summary" style={{ marginTop: 4, WebkitLineClamp: 6 }}>{report}</p>
        : <p style={{ marginTop: 4, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{report}</p>)}
      {(long || bad) && (
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          {bad && <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={onRun}>{tr("Uruchom teraz")}</button>}
          {long && <button type="button" className="btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? tr("Zwiń") : tr("Pokaż całość")}</button>}
        </div>
      )}
    </section>
  );
}
