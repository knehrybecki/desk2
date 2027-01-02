import { useState } from "react";
import { RotateCcw, AlertTriangle, Check, X } from "lucide-react";
import { useTr } from "@/dc/useTr";
import { computer, type ComputerUndoResult, type ComputerUndoStep } from "@/lib/computer";

export interface ComputerUndoPanelProps {
  steps: ComputerUndoStep[];
  onStepsChange: (steps: ComputerUndoStep[]) => void;
  sessionId?: string;
}

function formatTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function undoableStepIds(steps: ComputerUndoStep[]): string[] {
  const out: string[] = [];
  for (const s of steps) {
    if (!s.reversible || s.state === "brake" || s.state === "locked") break;
    if (s.state === "done" || s.state === "failed") out.push(s.id);
  }
  return out;
}

export function ComputerUndoPanel({ steps, onStepsChange, sessionId }: ComputerUndoPanelProps) {
  const tr = useTr();
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: "ok" | "err" | "busy"; title: string; desc?: string } | null>(null);

  if (steps.length === 0) return null;

  const undoable = undoableStepIds(steps);

  const runUndo = async (action: () => Promise<ComputerUndoResult>) => {
    setBusy(true);
    setBanner({
      kind: "busy",
      title: tr("Cofam kroki i sprawdzam okno…"),
      desc: tr("Odczytuję stan kontrolki po przywróceniu."),
    });
    try {
      const res = await action();
      onStepsChange(res.steps);
      if (res.verified) {
        setBanner({
          kind: "ok",
          title: tr("Cofnięto i sprawdzone"),
          desc: res.message,
        });
      } else {
        setBanner({
          kind: "err",
          title: tr("Nie udało się cofnąć automatycznie — okno się zmieniło, sprawdź ręcznie"),
          desc: res.message,
        });
      }
    } catch (err) {
      setBanner({
        kind: "err",
        title: tr("Nie udało się cofnąć automatycznie — okno się zmieniło, sprawdź ręcznie"),
        desc: String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      aria-label={tr("Kroki na komputerze")}
      style={{
        marginTop: 12,
        paddingTop: 12,
        borderTop: "1px solid var(--hairline)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div className="between" style={{ gap: 8 }}>
        <div className="row" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13 }}>{tr("Kroki na komputerze")}</strong>
          <span
            style={{
              fontSize: 11,
              fontVariantNumeric: "tabular-nums",
              padding: "2px 6px",
              borderRadius: 4,
              background: "var(--elevated-2)",
              color: "var(--fg-muted)",
            }}
          >
            {steps.length}
          </span>
        </div>
        <span className="caption muted" style={{ fontSize: 11 }}>
          {undoable.length > 0
            ? `${undoable.length} ${tr("do cofnięcia")}`
            : tr("Zatrzymano na granicy hamulca")}
        </span>
      </div>

      <div className="row wrap" style={{ gap: 8 }}>
        <button
          type="button"
          className="btn-primary btn-sm"
          disabled={busy || undoable.length === 0}
          data-busy={busy ? "true" : undefined}
          onClick={() => undoable[0] && void runUndo(() => computer.undoStep(undoable[0], sessionId))}
        >
          <RotateCcw size={12} aria-hidden="true" />
          <span>{tr("Cofnij ostatni")}</span>
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm"
          disabled={busy || undoable.length === 0}
          onClick={() => void runUndo(() => computer.undoAll(sessionId))}
        >
          <span>{tr("Cofnij całe zadanie")}</span>
        </button>
      </div>

      {banner && (
        <div
          role={banner.kind === "err" ? "alert" : "status"}
          style={{
            padding: "8px 12px",
            borderRadius: 12,
            border: `1px solid color-mix(in oklab, var(--${banner.kind === "ok" ? "emerald" : banner.kind === "err" ? "rose" : "accent"}) 32%, transparent)`,
            background: `color-mix(in oklab, var(--${banner.kind === "ok" ? "emerald" : banner.kind === "err" ? "rose" : "accent"}) 10%, var(--elevated))`,
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 8,
            fontSize: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, color: "var(--fg)" }}>{banner.title}</div>
            {banner.desc && <div style={{ color: "var(--fg-muted)", marginTop: 2 }}>{banner.desc}</div>}
          </div>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 20, height: 20, flexShrink: 0 }}
            aria-label={tr("Zamknij")}
            onClick={() => setBanner(null)}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}

      <div style={{ maxHeight: 220, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
        {steps.map((step) => {
          const isFirstUndoable = undoable[0] === step.id;
          const canUndo = undoable.includes(step.id);
          const isBrake = step.state === "brake" || !step.reversible;
          const isLocked = step.state === "locked";
          const isUndone = step.state === "undone";
          const isFailed = step.state === "failed";

          return (
            <div key={step.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {isBrake && (
                <div
                  style={{
                    fontSize: 11,
                    color: "var(--amber)",
                    textAlign: "center",
                    padding: "2px 0",
                    borderTop: "1px solid color-mix(in oklab, var(--amber) 35%, transparent)",
                  }}
                >
                  {tr("Granica cofania — dalej nie cofniesz automatycznie")}
                </div>
              )}
              <div
                style={{
                  padding: "8px 10px",
                  borderRadius: 8,
                  border: isBrake
                    ? "1px solid color-mix(in oklab, var(--amber) 35%, transparent)"
                    : isFailed
                      ? "1px solid color-mix(in oklab, var(--rose) 35%, transparent)"
                      : "1px solid var(--hairline)",
                  background: isBrake
                    ? "color-mix(in oklab, var(--amber) 9%, var(--elevated))"
                    : isFailed
                      ? "color-mix(in oklab, var(--rose) 9%, var(--elevated))"
                      : "var(--canvas)",
                  opacity: isUndone || isLocked ? 0.62 : 1,
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <div className="between" style={{ gap: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--fg)" }}>{step.title}</span>
                  <span style={{ fontSize: 11, color: "var(--fg-subtle)", fontVariantNumeric: "tabular-nums" }}>
                    {formatTime(step.timestampMs)}
                  </span>
                </div>

                {(step.oldPreview || step.newPreview) && (
                  <div style={{ fontSize: 11, color: "var(--fg-muted)" }}>
                    {step.oldPreview && <span style={{ textDecoration: "line-through", marginRight: 4 }}>{step.oldPreview}</span>}
                    {step.oldPreview && step.newPreview && "→ "}
                    {step.newPreview && <span style={{ color: "var(--fg)" }}>{step.newPreview}</span>}
                  </div>
                )}

                <div className="between" style={{ gap: 8, marginTop: 2 }}>
                  <span style={{ fontSize: 11, color: "var(--fg-subtle)" }}>{step.appLabel}</span>
                  {isUndone ? (
                    <span style={{ fontSize: 11, color: "var(--emerald)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <Check size={12} aria-hidden="true" />
                      {tr("Cofnięto i sprawdzone")}
                    </span>
                  ) : isFailed ? (
                    <span style={{ fontSize: 11, color: "var(--rose)" }}>
                      {tr("Sprawdź ręcznie")}
                    </span>
                  ) : isBrake ? (
                    <span style={{ fontSize: 11, color: "var(--amber)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <AlertTriangle size={12} aria-hidden="true" />
                      {tr("Nie da się cofnąć — wymagało zgody hamulca")}
                    </span>
                  ) : isLocked ? (
                    <span style={{ fontSize: 11, color: "var(--fg-subtle)" }}>{tr("Za granicą hamulca")}</span>
                  ) : canUndo ? (
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void runUndo(() =>
                          isFirstUndoable
                            ? computer.undoStep(step.id, sessionId)
                            : computer.undoTo(step.id, sessionId),
                        )
                      }
                    >
                      {tr(isFirstUndoable ? "Cofnij" : "Cofnij do tego kroku")}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
