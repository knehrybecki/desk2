import { useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronRight, EyeOff, ShieldAlert, TriangleAlert } from "lucide-react";
import type { ConflictNotice } from "@desk2/protocol";
import { formatConflictPath } from "./conflictStore";
import "./conflicts.css";

export interface ConflictCardProps {
  notice: ConflictNotice;
  projectRoot?: string;
  ignored?: boolean;
  onOpenOtherSession: (otherSessionId: string) => void;
  onIgnoreInTurn: (notice: ConflictNotice) => void;
  onRestore?: (notice: ConflictNotice) => void;
}

/**
 * Non-blocking, compact file conflict warning card rendered inside a session.
 * Diff preview is collapsed by default and strictly renders foreign lines as plain text (never HTML/Markdown).
 * Ignored notices disappear (aggregated into a single compact chip by SessionConflictStack).
 */
export function ConflictCard({
  notice,
  projectRoot,
  ignored = false,
  onOpenOtherSession,
  onIgnoreInTurn,
}: ConflictCardProps) {
  const [diffOpen, setDiffOpen] = useState(false);

  if (ignored) {
    return null;
  }

  const isBeforeEdit = notice.mode === "before_edit";
  const title = isBeforeEdit
    ? "Nakładająca się zmiana w innej sesji"
    : "Ten plik zmienia też inna otwarta sesja";
  const modeBadge = isBeforeEdit ? "Przed edycją" : "Po wykryciu";
  const { relative, short } = formatConflictPath(notice.filePath, projectRoot);
  const fullLocation = `${relative}:${notice.linesLabel}`;
  const shortLocation = `${short}:${notice.linesLabel}`;
  const hasDiff = notice.diffLines.length > 0 || Boolean(notice.diffOmittedReason);

  return (
    <section className="cf-card" aria-label="Ostrzeżenie o konflikcie pliku">
      <div className="cf-card-lamp" aria-hidden />
      <div className="cf-head">
        <div className="cf-head-left">
          <span className="cf-icon" aria-hidden>
            <TriangleAlert size={14} strokeWidth={1.8} />
          </span>
          <div className="cf-title-wrap">
            <div className="cf-title-row">
              <span className="cf-title">{title}</span>
              <span className="cf-mode-badge">{modeBadge}</span>
            </div>
            <div className="cf-meta">
              <span className="cf-session-ref">
                <strong>{notice.otherSessionName}</strong> ({notice.otherAgent})
              </span>
              <span aria-hidden>·</span>
              <span className="cf-file" title={fullLocation}>
                {shortLocation}
              </span>
            </div>
          </div>
        </div>
        <div className="cf-actions">
          {hasDiff && (
            <button
              type="button"
              className="btn-quiet btn-sm"
              aria-expanded={diffOpen}
              onClick={() => setDiffOpen((v) => !v)}
            >
              {diffOpen ? (
                <ChevronDown size={13} strokeWidth={1.8} aria-hidden />
              ) : (
                <ChevronRight size={13} strokeWidth={1.8} aria-hidden />
              )}
              <span>{diffOpen ? "Ukryj linie" : "Pokaż linie"}</span>
            </button>
          )}
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onOpenOtherSession(notice.otherSessionId)}
          >
            <ArrowUpRight size={13} strokeWidth={1.8} aria-hidden />
            <span>Otwórz drugą sesję</span>
          </button>
          <button
            type="button"
            className="btn-quiet btn-sm"
            onClick={() => onIgnoreInTurn(notice)}
          >
            <EyeOff size={13} strokeWidth={1.8} aria-hidden />
            <span>Ignoruj w tej turze</span>
          </button>
        </div>
      </div>

      {hasDiff && diffOpen && (
        <div className="cf-diff-wrap">
          <div className="cf-data-bar">
            <span className="cf-data-label">
              <ShieldAlert size={13} strokeWidth={1.8} aria-hidden />
              <span>Dane z innej sesji — tylko podgląd</span>
            </span>
            <span className="cf-mono">{notice.otherSessionName}</span>
          </div>
          {notice.diffOmittedReason ? (
            <div className="cf-omitted">{notice.diffOmittedReason}</div>
          ) : (
            <div className="cf-diff" role="region" aria-label="Podgląd zderzających się linii">
              {notice.diffLines.map((line, i) => {
                const sign = line.startsWith("+") ? "+" : line.startsWith("-") ? "-" : " ";
                const cls = sign === "+" ? " is-add" : sign === "-" ? " is-del" : "";
                return (
                  <div key={i} className={`cf-line${cls}`}>
                    <span className="cf-code">{line}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
