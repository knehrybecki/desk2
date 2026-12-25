/** The whole report of a run, to read in the place of the conversation. */
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, List, MessageSquare } from "lucide-react";
import type { BotRun } from "@desk2/protocol";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { useTr } from "@/dc/useTr";
import { runHeader } from "@/lib/botMemory";
import { fmtDuration, fmtRunTime, TRIGGER_LABELS } from "@/routes/automationsModel";
import { CaseGroup, CopyIcon, GROUP_NAMES, type Group } from "./reportParts";
import { RunCard } from "./RunCard";
import { readRun, runNotes, runTitle } from "./runView";

const GROUPS: Group[] = ["urgent", "important", "info"];

export function RunReader({ run, now, section, busy, fullAccess, onRun, onEdit, onClose, onDiscuss, onDiscussRun }: {
  run: BotRun;
  now: number;
  /** The section or group of cases to open at. */
  section?: string;
  busy: boolean;
  fullAccess: boolean;
  onRun: () => void;
  onEdit: () => void;
  onClose: () => void;
  onDiscuss: (what: string) => void;
  onDiscussRun: () => void;
}) {
  const tr = useTr();
  const view = readRun(run);
  const { report, text } = view;
  const title = runTitle(run, view, now, tr);
  const page = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState("");
  const close = useRef(onClose);
  close.current = onClose;

  const goTo = (id: string) => {
    setCurrent(id);
    const target = page.current?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  };

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close.current();
    };
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("keydown", escape);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (section) goTo(section);
    // Without a report there is no heading, and the conversation behind cannot take the focus.
    else (heading.current ?? scroller.current)?.focus({ preventScroll: true });
    // Only when another report or another place in it is asked for.
  }, [run.id, section]);

  const contents = [
    ...GROUPS.filter((g) => report[g].length).map((g) => ({ id: g as string, name: tr(GROUP_NAMES[g]), count: report[g].length })),
    ...report.sections.filter((s) => s.id).map((s) => ({ id: s.id, name: s.name, count: 0 })),
  ];
  const toc = (
    <ol>
      {contents.map((c, i) => (
        <li key={c.id}>
          <button type="button" aria-current={(current ? current === c.id : i === 0) || undefined} onClick={() => goTo(c.id)}>
            <span>{c.name}</span>
            {c.count > 0 && <span className="br-count">{c.count}</span>}
          </button>
        </li>
      ))}
    </ol>
  );
  const time = fmtRunTime(run.startedMs, now, tr);
  // Without a finished report there is nothing to lay out: the card says what happened and what to do.
  const noReport = ["running", "skipped", "denied", "failed"].includes(view.state);

  return (
    <div className="br-reader" role="region" aria-label={`${tr("Cały raport")}: ${title}`}>
      <header className="br-reader-head">
        <button type="button" className="br-btn br-quiet" aria-label={tr("Rozmowa")} aria-keyshortcuts="Escape" onClick={onClose}>
          <ArrowLeft size={14} aria-hidden="true" />
          <span>{tr("Rozmowa")}</span>
        </button>
        <span className="br-reader-meta">{time}{!noReport && ` · ${tr("około {n} min czytania").replace("{n}", String(report.minutes))}`}</span>
        <span className="br-gap" />
        <button type="button" className="br-btn br-quiet" aria-label={tr("Omów w czacie")} onClick={onDiscussRun}>
          <MessageSquare size={14} aria-hidden="true" />
          <span>{tr("Omów w czacie")}</span>
        </button>
        <CopyIcon text={text.answer} label="Kopiuj raport" />
      </header>
      <div className="br-reader-scroll" tabIndex={0} ref={scroller}>
        {noReport ? (
          <div className="br-reader-grid br-reader-bare">
            <RunCard run={run} now={now} busy={busy} fullAccess={fullAccess} onRun={onRun} onEdit={onEdit} onRead={() => {}} onDiscuss={onDiscuss} full />
          </div>
        ) : (
        <div className={contents.length ? "br-reader-grid" : "br-reader-grid br-reader-bare"}>
          {contents.length > 0 && (
            <>
              <nav className="br-toc" aria-label={tr("Spis treści")}>
                <p>{tr("W raporcie")}</p>
                {toc}
              </nav>
              <details className="br-toc-fold">
                <summary>
                  <List size={14} aria-hidden="true" />
                  {tr("Spis treści")}
                  <ChevronDown size={14} className="br-chevron" aria-hidden="true" />
                </summary>
                {toc}
              </details>
            </>
          )}
          <div className="br-page" ref={page}>
            <h2 ref={heading} tabIndex={-1}>{title}</h2>
            <p className="br-meta">
              {tr(TRIGGER_LABELS[run.trigger] ?? run.trigger)}
              {report.title && report.title !== title && ` · ${report.title}`}
            </p>
            {runNotes(run, view, now, tr).map((note) => <p key={note} className="br-note">{note}</p>)}
            {report.lead && <div className="br-body"><RichMarkdown text={report.lead} short /></div>}
            {GROUPS.map((g) => <CaseGroup key={g} group={g} items={report[g]} onDiscuss={onDiscuss} anchor />)}
            {report.sections.map((s, i) => (
              <section key={s.id || `loose-${i}`} className="br-body br-section" data-section={s.id || undefined} tabIndex={s.id ? -1 : undefined}>
                <RichMarkdown text={s.markdown} short />
              </section>
            ))}
            <details className="br-tech">
              <summary>{tr("Szczegóły przebiegu")}<ChevronDown size={14} className="br-chevron" aria-hidden="true" /></summary>
              <p className="br-run-facts">{runHeader(run.summary, run.status)}</p>
              {run.endedMs && <p>{tr("Trwało")} {fmtDuration(run.endedMs - run.startedMs)}</p>}
            </details>
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
