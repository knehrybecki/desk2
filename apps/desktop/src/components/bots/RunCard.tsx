import { useState } from "react";
import type { BotRun } from "@desk2/protocol";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { useTr } from "@/dc/useTr";
import { runDenied, runReport } from "@/lib/botMemory";
import { fmtRunTime, SKIPS, TRIGGER_LABELS } from "@/routes/automationsModel";

/** What a run cut short by a quit says of itself (automations.rs). */
const INTERRUPTED = "interrupted: the app closed during the run";

/** Which tools were refused in a run without a person, and how to allow them. */
export function RunDenied({ tools, fullAccess }: { tools: string; fullAccess: boolean }) {
  const tr = useTr();
  return (
    <p style={{ margin: "4px 0 0", fontSize: 12, overflowWrap: "anywhere" }}>
      {tr("Zabrakło uprawnień: {tools}.").replace("{tools}", () => tools)}{" "}
      {fullAccess
        ? tr("Ten bot ma już pełny dostęp, więc uruchom go ponownie. Jeśli to się powtórzy, odmawiają zabezpieczenia programu agenta.")
        : tr("Bot pracuje sam i nikt nie mógł się zgodzić. Aby to zmienić, wybierz: Edytuj bota → Uprawnienia → Pełny dostęp.")}
    </p>
  );
}

/** A run of the bot in its conversation: what came of it, or why nothing did, and then a button to run it again. */
export function RunCard({ run, now, onRun, busy, fullAccess, onEdit }: { run: BotRun; now: number; onRun: () => void; busy: boolean; fullAccess: boolean; onEdit: () => void }) {
  const tr = useTr();
  const [open, setOpen] = useState(false);
  const denied = runDenied(run);
  const bad = run.status === "failed" || run.status === "skipped";
  const state = run.status === "running" ? tr("W trakcie") : denied ? tr("Brak uprawnień") : run.status === "failed" ? tr("Błąd") : run.status === "skipped" ? tr("Pominięto") : "OK";
  const report = run.status === "skipped" ? tr(SKIPS[run.summary] ?? run.summary)
    : run.summary === INTERRUPTED ? tr("Desk został zamknięty w trakcie.")
    : denied ? denied.report
    : runReport(run.summary);
  // The words of the bot, as in its conversation; an error or a reason of Desk is plain text.
  const words = run.status === "ok" || denied;
  const late = run.late && (run.late.asleep ? tr("Miało ruszyć: {time}. Mac wtedy spał.") : tr("Miało ruszyć: {time}. Desk był wtedy wyłączony."))
    .replace("{time}", fmtRunTime(run.late.dueMs, now, tr));
  const long = report.length > 400 || report.split("\n").length > 6;
  const folded = long && !open;
  return (
    <section className="bots-insp-card bots-run-card" data-run={run.id} aria-label={tr("Uruchomienie bota")}>
      <div className="row" style={{ gap: 8 }}>
        <span className="bots-run-pill" data-status={run.status === "skipped" ? "failed" : run.status}>{state}</span>
        <span className="muted clip grow" style={{ fontSize: 11 }}>{tr(TRIGGER_LABELS[run.trigger] ?? run.trigger)} · {fmtRunTime(run.startedMs, now, tr)}</span>
      </div>
      {late && <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>{late}</p>}
      {denied && <RunDenied tools={denied.tools} fullAccess={fullAccess} />}
      {report && (
        <div className={folded ? "bots-run-summary" : undefined} style={folded ? { marginTop: 4, WebkitLineClamp: 6 } : { marginTop: 4, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {words ? <RichMarkdown text={report} /> : report}
        </div>
      )}
      {(long || bad) && (
        <div className="row" style={{ gap: 8, marginTop: 8 }}>
          {bad && <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={onRun}>{tr("Uruchom teraz")}</button>}
          {denied && !fullAccess && <button type="button" className="btn-ghost btn-sm" onClick={onEdit}>{tr("Edytuj bota")}</button>}
          {long && <button type="button" className="btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? tr("Zwiń") : tr("Pokaż całość")}</button>}
        </div>
      )}
    </section>
  );
}
