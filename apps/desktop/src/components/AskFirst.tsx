import { useId, type ReactNode } from "react";
import { useTr } from "@/dc/useTr";

/**
 * A question on the page before something that cannot be taken back. Not `window.confirm`: in Tauri it gives
 * a promise, so `if (!window.confirm(..))` never stops anything.
 */
export function AskFirst({ label, question, yes, onYes, onNo, busy, children }: {
  label: string; question: ReactNode; yes: string; onYes: () => void; onNo: () => void; busy?: boolean; /** Choices that belong to the answer. */ children?: ReactNode;
}) {
  const tr = useTr(), asked = useId();
  return (
    <div
      role="alertdialog"
      aria-label={label}
      aria-describedby={asked}
      className="stack"
      style={{ gap: 8 }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Only this question, not the window around it.
        e.preventDefault();
        e.stopPropagation();
        onNo();
      }}
    >
      <div id={asked} className="caption">{question}</div>
      {children}
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={onYes}>
          {yes}
        </button>
        <button type="button" className="btn-ghost btn-sm" autoFocus onClick={onNo}>
          {tr("Anuluj")}
        </button>
      </div>
    </div>
  );
}
