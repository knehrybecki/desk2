import { useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronRight, EyeOff, RotateCcw, ShieldAlert, TriangleAlert } from "lucide-react";
import type { ConflictNotice } from "@desk2/protocol";
import "./conflicts.css";

export interface ConflictCardProps {
  notice: ConflictNotice;
  ignored?: boolean;
  onOpenOtherSession: (otherSessionId: string) => void;
  onIgnoreInTurn: (notice: ConflictNotice) => void;
  onRestore?: (notice: ConflictNotice) => void;
}

/**
 * Non-blocking file conflict warning card rendered inside a session.
 * Strictly renders foreign diff lines as plain text (never HTML/Markdown).
 */
export function ConflictCard({
  notice,
  ignored = false,
  onOpenOtherSession,
  onIgnoreInTurn,
  onRestore,
}: ConflictCardProps) {
  const [diffOpen, setDiffOpen] = useState(true);

  if (ignored) {
    return (
      <div className="cf-ignored" role="status">
        <span>
          Zignorowano ostrzeżenie w tej turze · <span className="cf-mono">{notice.filePath}</span>
        </span>
        {onRestore && (
          <button type="button" className="btn-quiet" onClick={() => onRestore(notice)}>
            <RotateCcw size={14} strokeWidth={1.8} aria-hidden />
            <span>Przywróć</span>
          </button>
        )}
      </div>
    );
  }

  const isBeforeEdit = notice.mode === "before_edit";
  const title = isBeforeEdit
    ? "Nakładająca się zmiana w innej sesji"
    : "Ten plik zmienia też inna otwarta sesja";
  const modeBadge = isBeforeEdit ? "Przed edycją" : "Po wykryciu";
  const hint = isBeforeEdit
    ? "Agent dostał ten podgląd wyłącznie jako dane. Może ominąć konflikt, uwzględnić go albo ponowić edycję."
    : "Ten agent nie ma hooka przed edycją — ostrzeżenie dla Ciebie, bez blokowania pracy.";

  const hasDiff = notice.diffLines.length > 0 || Boolean(notice.diffOmittedReason);

  return (
    <section className="cf-card" aria-label="Ostrzeżenie o konflikcie pliku">
      <div className="cf-card-lamp" aria-hidden />
      <div className="cf-head">
        <div className="cf-head-left">
          <span className="cf-icon" aria-hidden>
            <TriangleAlert size={15} strokeWidth={1.8} />
          </span>
          <div className="cf-title-wrap">
            <div className="cf-title-row">
              <span className="cf-title">{title}</span>
              <span className="cf-mode-badge">{modeBadge}</span>
            </div>
            <div className="cf-meta">
              <span>
                Inna sesja: <strong>{notice.otherSessionName}</strong> ({notice.otherAgent})
              </span>
              <span aria-hidden>·</span>
              <span className="cf-file">
                {notice.filePath}:{notice.linesLabel}
              </span>
            </div>
          </div>
        </div>
        {hasDiff && (
          <button
            type="button"
            className="btn-quiet"
            aria-expanded={diffOpen}
            onClick={() => setDiffOpen(v => !v)}
          >
            {diffOpen ? (
              <ChevronDown size={14} strokeWidth={1.8} aria-hidden />
            ) : (
              <ChevronRight size={14} strokeWidth={1.8} aria-hidden />
            )}
            <span>{diffOpen ? "Ukryj linie" : "Pokaż linie"}</span>
          </button>
        )}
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

      <div className="cf-foot">
        <span className="cf-hint">{hint}</span>
        <div className="cf-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => onOpenOtherSession(notice.otherSessionId)}
          >
            <ArrowUpRight size={14} strokeWidth={1.8} aria-hidden />
            <span>Otwórz drugą sesję</span>
          </button>
          <button
            type="button"
            className="btn-quiet"
            onClick={() => onIgnoreInTurn(notice)}
          >
            <EyeOff size={14} strokeWidth={1.8} aria-hidden />
            <span>Ignoruj w tej turze</span>
          </button>
        </div>
      </div>
    </section>
  );
}
