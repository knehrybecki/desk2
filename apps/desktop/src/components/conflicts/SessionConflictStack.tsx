import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, EyeOff, RotateCcw, TriangleAlert, X } from "lucide-react";
import { useOpenSession } from "@/routes/flow/flowData";
import { ConflictBadge } from "./ConflictBadge";
import { ConflictCard } from "./ConflictCard";
import {
  conflictStore,
  formatConflictPath,
  ignoreAllConflictsInTurn,
  ignoreConflictInTurn,
  startConflictListener,
  useSessionConflictCount,
  useSessionConflicts,
  type ConflictStore,
} from "./conflictStore";

export interface SessionConflictStackProps {
  sessionId: string;
  projectRoot?: string;
  store?: ConflictStore;
  onOpenOtherSession?: (otherSessionId: string) => void;
}

/**
 * Compact, height-bounded file-conflict notice strip rendered above the composer.
 * - Single active warning: compact card with diff collapsed by default.
 * - Multiple active warnings: single collapsed summary row with "Pokaż szczegóły" and "Ignoruj wszystkie".
 * - Ignored warnings: collapsed into at most ONE ~28px single-line bar ("Zignorowano: N [Przywróć] [Zamknij]").
 */
export function SessionConflictStack({
  sessionId,
  projectRoot,
  store = conflictStore,
  onOpenOtherSession,
}: SessionConflictStackProps) {
  const entries = useSessionConflicts(sessionId, store);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    startConflictListener();
  }, []);

  if (entries.length === 0) return null;

  const active = entries.filter((e) => !e.ignored);
  const ignored = entries.filter((e) => e.ignored);
  const openOther = onOpenOtherSession ?? (() => {});

  const ignoredTitle = ignored
    .map((e) => formatConflictPath(e.notice.filePath, projectRoot).relative)
    .join(", ");

  return (
    <div className="cf-stack">
      {active.length === 1 && (
        <ConflictCard
          notice={active[0].notice}
          projectRoot={projectRoot}
          onOpenOtherSession={openOther}
          onIgnoreInTurn={(n) => void ignoreConflictInTurn(n, store)}
        />
      )}

      {active.length > 1 && (
        <section className="cf-summary" aria-label="Zbiorcze ostrzeżenie o konfliktach plików">
          <div className="cf-card-lamp" aria-hidden />
          <div className="cf-summary-row">
            <span className="cf-icon" aria-hidden>
              <TriangleAlert size={14} strokeWidth={1.8} />
            </span>
            <div className="cf-summary-text">
              <span className="cf-title">Konflikt plików w innych sesjach</span>
              <span className="cf-mode-badge cf-count">{active.length}</span>
              <span
                className="cf-summary-files"
                title={active
                  .map((e) => formatConflictPath(e.notice.filePath, projectRoot).relative)
                  .join(", ")}
              >
                {active
                  .map((e) => {
                    const rel = formatConflictPath(e.notice.filePath, projectRoot).relative;
                    return rel.split("/").pop() || rel;
                  })
                  .join(", ")}
              </span>
            </div>
            <div className="cf-actions">
              <button
                type="button"
                className="btn-quiet btn-sm"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
              >
                {expanded ? (
                  <ChevronDown size={13} strokeWidth={1.8} aria-hidden />
                ) : (
                  <ChevronRight size={13} strokeWidth={1.8} aria-hidden />
                )}
                <span>{expanded ? "Zwiń" : "Pokaż szczegóły"}</span>
              </button>
              <button
                type="button"
                className="btn-quiet btn-sm"
                onClick={() => void ignoreAllConflictsInTurn(sessionId, store)}
              >
                <EyeOff size={13} strokeWidth={1.8} aria-hidden />
                <span>Ignoruj wszystkie</span>
              </button>
            </div>
          </div>

          {expanded && (
            <div className="cf-list">
              {active.map((entry) => (
                <ConflictCard
                  key={`${entry.notice.filePath}:${entry.notice.otherSessionId}`}
                  notice={entry.notice}
                  projectRoot={projectRoot}
                  onOpenOtherSession={openOther}
                  onIgnoreInTurn={(n) => void ignoreConflictInTurn(n, store)}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {ignored.length > 0 && (
        <div className="cf-ignored-bar" role="status" title={ignoredTitle}>
          <span className="cf-ignored-label">
            Zignorowano: <strong className="cf-count">{ignored.length}</strong>
          </span>
          <div className="cf-ignored-actions">
            <button
              type="button"
              className="btn-quiet btn-sm"
              onClick={() => store.restoreAllForSession(sessionId)}
            >
              <RotateCcw size={13} strokeWidth={1.8} aria-hidden />
              <span>Przywróć</span>
            </button>
            <button
              type="button"
              className="icon-btn cf-dismiss-btn"
              title="Zamknij"
              aria-label="Zamknij"
              onClick={() => store.dismissIgnoredForSession(sessionId)}
            >
              <X size={13} strokeWidth={1.8} aria-hidden />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Connected wrapper used inside ChatPane that wires navigation to the other session. */
export function ConnectedSessionConflictStack({
  sessionId,
  projectRoot,
}: {
  sessionId: string;
  projectRoot?: string;
}) {
  const openSession = useOpenSession();
  return (
    <SessionConflictStack
      sessionId={sessionId}
      projectRoot={projectRoot}
      onOpenOtherSession={(otherId) => openSession(otherId)}
    />
  );
}

/** Reactive session-tree conflict badge (re-renders only itself when conflict count changes). */
export function SessionConflictBadge({ sessionId }: { sessionId: string }) {
  const count = useSessionConflictCount(sessionId);

  useEffect(() => {
    startConflictListener();
  }, []);

  return <ConflictBadge count={count} />;
}
