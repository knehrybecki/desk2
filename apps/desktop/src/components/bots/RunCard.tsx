import { ChevronDown, MessageSquare, RotateCw } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { BotRun } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { useTr } from "@/dc/useTr";
import { plural } from "@/lib/answerParts";
import { runHeader } from "@/lib/botMemory";
import { fmtDuration, fmtRunTime, TRIGGER_LABELS } from "@/routes/automationsModel";
import { CaseGroup, CopyIcon, StateIcon } from "./reportParts";
import { readRun, runNotes, runTitle, runTrouble } from "./runView";
import { wokeBy } from "./wakeWords";

const GROUPS = ["urgent", "important", "info"] as const;

/** Which tools were refused in a run without a person, and how to allow them. */
export function RunDenied({ tools, fullAccess }: { tools: string; fullAccess: boolean }) {
  const tr = useTr();
  return (
    <p style={{ margin: "4px 0 0", overflowWrap: "anywhere" }}>
      {tr("Zabrakło uprawnień: {tools}.").replace("{tools}", () => tools)}{" "}
      {fullAccess
        ? tr("Ten bot ma już pełny dostęp, więc uruchom go ponownie. Jeśli to się powtórzy, odmawiają zabezpieczenia programu agenta.")
        : tr("Bot pracuje sam i nikt nie mógł się zgodzić. Aby to zmienić, wybierz: Edytuj bota → Uprawnienia → Pełny dostęp.")}
    </p>
  );
}

/** The whole report, in the same order as the report view used to have. */
function Report({ view, onDiscuss }: { view: ReturnType<typeof readRun>; onDiscuss: (what: string) => void }) {
  const { report } = view;
  return (
    <>
      {report.lead && <div className="br-body"><RichMarkdown text={report.lead} short /></div>}
      {GROUPS.map((group) => <CaseGroup key={group} group={group} items={report[group]} onDiscuss={onDiscuss} />)}
      {report.sections.map((section, i) => (
        <section key={section.id || `loose-${i}`} className="br-body br-section">
          <RichMarkdown text={section.markdown} short />
        </section>
      ))}
    </>
  );
}

export interface RunCardProps {
  run: BotRun;
  botAvatar?: string;
  now: number;
  busy: boolean;
  fullAccess: boolean;
  onRun: () => void;
  onEdit: () => void;
  onDiscuss: (what: string) => void;
  onDiscussRun: () => void;
  /** Scroll this card into view after the conversation has rendered it (increment to refocus). */
  focus?: number;
}

/** A run of the bot in its conversation: the whole report, or why there is none and what to do about it. */
export function RunCard({ run, botAvatar, now, onRun, busy, fullAccess, onEdit, onDiscuss, onDiscussRun, focus }: RunCardProps) {
  const tr = useTr();
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    card.current?.scrollIntoView({ block: "start" });
    card.current?.focus({ preventScroll: true });
  }, [focus, run.id]);
  const view = readRun(run);
  const isolated = run.woke?.by.some((h) => h.what === "pull" || h.what === "issue" || h.what === "testResult")
    || ["git-pr", "git-issue", "test-result"].includes(run.trigger);
  const { state, report, text } = view;
  const title = runTitle(run, view, now, tr);
  const others = state === "urgent" ? report.count - report.urgent.length : 0;
  const trouble = state === "failed" ? runTrouble(view, tr) : null;
  const written = state === "urgent" || state === "important" || state === "calm" || state === "report" || state === "quiet";
  const runAgain = (label: string, primary: boolean) => (
    <button type="button" className={primary ? "br-btn br-primary" : "br-btn"} disabled={busy} onClick={onRun}>{tr(label)}</button>
  );
  // What a run that did not end well had done: cut off by the time, or without a permission.
  const done = state === "denied" ? text.answer : view.outOfTime?.done;
  const partial = done ? (
    <section className="br-partial">
      <h4>{tr("Co bot zdążył zrobić")}</h4>
      <div className="br-body">{isolated ? done : <RichMarkdown text={done} short />}</div>
    </section>
  ) : null;

  return (
    <article ref={card} tabIndex={focus ? -1 : undefined} className="br" data-run={run.id} data-state={state} aria-label={`${tr("Uruchomienie bota")}: ${title}`}>
      <header className="br-head">
        {state === "failed" ? (
          <AgentAvatar id={botAvatar || "bot-blob-yellow"} size={52} state="error" />
        ) : (
          <span className="br-sign" data-state={state}><StateIcon state={state} size={20} /></span>
        )}
        <div className="br-heading">
          <h3>{title}</h3>
          <p className="br-meta">
            {wokeBy(run, tr) ?? tr(TRIGGER_LABELS[run.trigger] ?? run.trigger)}
            {others > 0 && ` · ${tr("poza tym {n} {w}").replace("{n}", String(others)).replace("{w}", plural(others, tr("inna"), tr("inne"), tr("innych")))}`}
          </p>
        </div>
        <span className="br-time">{fmtRunTime(run.startedMs, now, tr)}</span>
        {written && (
          <span className="br-actions">
            <CopyIcon text={text.answer} label="Kopiuj raport" />
            <button type="button" className="br-ik" disabled={busy} aria-label={tr("Uruchom ponownie")} title={tr("Uruchom ponownie")} onClick={onRun}>
              <RotateCw size={14} aria-hidden="true" />
            </button>
          </span>
        )}
      </header>
      {runNotes(run, view, now, tr).map((note) => <p key={note} className="br-note">{note}</p>)}

      {isolated && <p className="br-note">{tr("Dane z GitHuba. Bot czyta bez narzędzi. Tylko Ty decydujesz, co zrobić dalej.")}</p>}
      {written && (isolated
        ? <div className="br-body" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{text.answer}</div>
        : <Report view={view} onDiscuss={onDiscuss} />)}

      {state === "running" && (
        <div className="br-body">
          {text.answer ? (isolated ? text.answer : <RichMarkdown text={text.answer} short />) : <p>{tr("Raport pojawi się w tym miejscu, gdy bot skończy.")}</p>}
        </div>
      )}

      {state === "skipped" && (
        <>
          <div className="br-body">
            <p>{tr("Bot nie pracował.")}{run.summary === "daily run limit reached" && ` ${tr("Ręczne uruchomienie działa mimo limitu.")}`}</p>
          </div>
          <div className="br-foot">
            {runAgain("Uruchom teraz", false)}
            {run.summary === "daily run limit reached" && <button type="button" className="br-btn br-quiet" onClick={onEdit}>{tr("Zmień limit")}</button>}
          </div>
        </>
      )}

      {trouble && (
        <>
          <div className="br-body">
            <p>{trouble.what}</p>
            <p><strong>{tr("Co możesz zrobić:")}</strong> {trouble.advice}</p>
          </div>
          <div className="br-foot">
            {runAgain("Uruchom ponownie", true)}
            {view.error!.kind !== "closed" && <button type="button" className="br-btn" onClick={onEdit}>{tr("Zmień model")}</button>}
          </div>
          {partial}
          {text.answer && (
            <details className="br-tech">
              <summary>{tr("Szczegóły techniczne")}<ChevronDown size={14} className="br-chevron" aria-hidden="true" /></summary>
              <div className="br-cmd">
                <code>{text.answer}</code>
                <CopyIcon text={text.answer} label="Kopiuj błąd" />
              </div>
            </details>
          )}
        </>
      )}

      {state === "denied" && (
        <>
          <div className="br-body"><RunDenied tools={text.denied} fullAccess={fullAccess} /></div>
          <div className="br-foot">
            {!fullAccess && <button type="button" className="br-btn br-primary" onClick={onEdit}>{tr("Zmień uprawnienia")}</button>}
            {runAgain("Uruchom ponownie", fullAccess)}
          </div>
          {partial}
        </>
      )}

      {written && (
        <details className="br-tech">
          <summary>{tr("Szczegóły przebiegu")}<ChevronDown size={14} className="br-chevron" aria-hidden="true" /></summary>
          {runHeader(run.summary, run.status) && <p className="br-run-facts">{runHeader(run.summary, run.status)}</p>}
          {run.endedMs && <p>{tr("Trwało")} {fmtDuration(run.endedMs - run.startedMs)}</p>}
        </details>
      )}

      {!isolated && text.answer && state !== "skipped" && (
        <footer className="br-foot">
          <button type="button" className="br-btn br-quiet" onClick={onDiscussRun}>
            <MessageSquare size={14} aria-hidden="true" />
            {tr("Omów w czacie")}
          </button>
          {!written && <CopyIcon text={text.answer} label="Kopiuj raport" />}
        </footer>
      )}
    </article>
  );
}
