import { ChevronDown, ChevronRight, FileText, Info, RotateCw } from "lucide-react";
import type { BotRun, ReportSection } from "@desk2/protocol";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { useTr } from "@/dc/useTr";
import { plural } from "@/lib/answerParts";
import { fmtRunTime, TRIGGER_LABELS } from "@/routes/automationsModel";
import { CaseGroup, Case, CopyIcon, GROUP_ICONS, StateIcon } from "./reportParts";
import { plainLine, readRun, runNotes, runTitle, runTrouble, type RunView } from "./runView";

/** How much of a report without cases the card shows: whole sections up to this many characters. */
const CARD_CHARS = 420;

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

const clamped = (markdown: string) => markdown.length > 520 || markdown.split("\n").length > 10;

/** A report without cases: its beginning in whole blocks, the rest as links into the reader. */
function Document({ view, lead, sections, onRead }: { view: RunView; lead: string; sections: ReportSection[]; onRead: (section?: string) => void }) {
  const tr = useTr();
  const shown = [lead];
  let used = lead.length;
  let next = 0;
  while (next < sections.length && used + sections[next].markdown.length <= CARD_CHARS) {
    used += sections[next].markdown.length;
    shown.push(sections[next++].markdown);
  }
  // A report that opens with a heading has no lead: then its first section, clamped.
  if (!shown.join("").trim() && sections[next]) shown.push(sections[next++].markdown);
  const rest = sections.slice(next).filter((s) => s.id);
  const text = shown.join("\n\n").trim();
  const short = clamped(text);
  return (
    <>
      {text && <div className={short ? "br-body br-clamp" : "br-body"}><RichMarkdown text={text} short /></div>}
      {(rest.length > 0 || short) && (
        <footer className="br-foot">
          <button type="button" className="br-btn" onClick={() => onRead(undefined)}>
            <FileText size={14} aria-hidden="true" />
            {tr("Czytaj cały raport")}
          </button>
          {rest.length > 0 ? (
            <span className="br-more">
              <span>{tr("Dalej:")}</span>
              {rest.map((s) => <button key={s.id} type="button" className="br-link" onClick={() => onRead(s.id)}>{s.name}</button>)}
            </span>
          ) : (
            <span className="br-meta">{tr("około {n} min czytania").replace("{n}", String(view.report.minutes))}</span>
          )}
        </footer>
      )}
    </>
  );
}

/** A report with cases: urgent ones whole, the rest a step away. */
function Cases({ view, onRead, onDiscuss }: { view: RunView; onRead: (section?: string) => void; onDiscuss: (what: string) => void }) {
  const tr = useTr();
  const { lead, urgent, important, info, sections } = view.report;
  const Important = GROUP_ICONS.important;
  return (
    <>
      {lead && <div className="br-body"><RichMarkdown text={lead} short /></div>}
      {urgent.length === 0 && <CaseGroup group="important" items={important} onDiscuss={onDiscuss} />}
      <CaseGroup group="urgent" items={urgent} onDiscuss={onDiscuss} />
      {urgent.length > 0 && important.length > 0 && (
        <section className="br-group" data-group="important">
          <h4>
            <Important size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>{tr("Ważne")}</span>
            <span className="br-count">{important.length}</span>
          </h4>
          <ul>
            {important.map((c, i) => (
              <li key={i}>
                <button type="button" className="br-row" onClick={() => onRead("important")}>
                  <span>{plainLine(c.title || c.text)}</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {info.length > 0 && (
        <details className="br-info">
          <summary>
            <Info size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>{tr("Do wiadomości")}</span>
            <span className="br-count">{info.length}</span>
            <ChevronDown size={14} className="br-chevron" aria-hidden="true" />
          </summary>
          <ul>{info.map((c, i) => <Case key={i} item={c} />)}</ul>
        </details>
      )}
      <footer className="br-foot">
        <button type="button" className="br-btn" onClick={() => onRead(undefined)}>
          <FileText size={14} aria-hidden="true" />
          {tr("Czytaj cały raport")}
        </button>
        <span className="br-more">
          {sections.filter((s) => s.id).map((s) => <button key={s.id} type="button" className="br-link" onClick={() => onRead(s.id)}>{s.name}</button>)}
        </span>
      </footer>
    </>
  );
}

export interface RunCardProps {
  run: BotRun;
  now: number;
  busy: boolean;
  fullAccess: boolean;
  onRun: () => void;
  onEdit: () => void;
  /** Opens the reader, at a section or a group when given. */
  onRead: (section?: string) => void;
  onDiscuss: (what: string) => void;
  /** In the reader: nothing is cut short. */
  full?: boolean;
}

/** A run of the bot in its conversation: its report to read, or why there is none and what to do about it. */
export function RunCard({ run, now, onRun, busy, fullAccess, onEdit, onRead, onDiscuss, full = false }: RunCardProps) {
  const tr = useTr();
  const view = readRun(run);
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
      {full
        ? <div className="br-body"><RichMarkdown text={done} short /></div>
        : <Document view={view} lead={done} sections={[]} onRead={onRead} />}
    </section>
  ) : null;

  return (
    <article className="br" data-run={run.id} data-state={state} aria-label={`${tr("Uruchomienie bota")}: ${title}`}>
      <header className="br-head">
        <span className="br-sign" data-state={state}><StateIcon state={state} size={20} /></span>
        <div className="br-heading">
          <h3>{title}</h3>
          <p className="br-meta">
            {tr(TRIGGER_LABELS[run.trigger] ?? run.trigger)}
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

      {(state === "urgent" || state === "important" || state === "calm") && <Cases view={view} onRead={onRead} onDiscuss={onDiscuss} />}
      {(state === "report" || state === "quiet") && <Document view={view} lead={report.lead} sections={report.sections} onRead={onRead} />}

      {state === "running" && (
        <div className={text.answer && !full ? "br-body br-clamp" : "br-body"}>
          {text.answer ? <RichMarkdown text={text.answer} short /> : <p>{tr("Raport pojawi się w tym miejscu, gdy bot skończy.")}</p>}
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
    </article>
  );
}
