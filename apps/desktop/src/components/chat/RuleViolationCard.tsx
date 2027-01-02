import { FileLock2, GitCompareArrows, OctagonX } from "lucide-react";
import type { PostTurnViolation } from "../../lib/projectRules";

interface RuleViolationCardProps {
  violation: PostTurnViolation;
  agentName: string;
  onAskFix: (files: string[], ruleName: string) => void;
  onOpenDiff: () => void;
  onAllowOnce: () => void;
}

export function RuleViolationCard({ violation, agentName, onAskFix, onOpenDiff, onAllowOnce }: RuleViolationCardProps) {
  return (
    <div
      role="alert"
      style={{
        position: "relative",
        borderRadius: 12,
        border: "1px solid color-mix(in oklab, var(--rose) 45%, var(--hairline-strong))",
        background: "var(--elevated)",
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
        <span
          style={{
            width: 28,
            height: 28,
            borderRadius: 8,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: "color-mix(in oklab, var(--rose) 16%, transparent)",
            color: "var(--rose)",
            flex: "0 0 auto",
          }}
        >
          <OctagonX size={16} aria-hidden />
        </span>
        <div>
          <div style={{ fontSize: 14, fontWeight: 600, color: "var(--fg)" }}>Wykryto naruszenie po turze — nie cofnięto samo</div>
          <div style={{ fontSize: 12, color: "var(--fg-muted)", marginTop: 2 }}>
            {agentName} nie obsługuje zatrzymywania przed krokiem. Desk sprawdził zmienione pliki po zakończeniu tury i niczego sam nie cofnął.
          </div>
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 12 }}>
        <span className="pr-pill" style={{ color: "var(--rose)", borderColor: "color-mix(in oklab, var(--rose) 35%, transparent)" }}>
          <FileLock2 size={12} aria-hidden /> Zakaz: {violation.ruleName}
        </span>
        <span className="pr-pill">Po turze · {violation.files.length}</span>
        {violation.sharedFolder && <span className="pr-pill is-amber">Wspólny folder — sprawdź, czy zmianę zrobiła ta sesja</span>}
      </div>

      <div className="pr-code">
        {violation.files.map((file) => (
          <div key={file}>{file}</div>
        ))}
      </div>

      <div className="pr-actions">
        <button className="btn btn-primary" onClick={() => onAskFix(violation.files, violation.ruleName)}>
          Poproś agenta o poprawkę
        </button>
        <button className="btn" onClick={onOpenDiff}>
          <GitCompareArrows size={14} aria-hidden /> Pokaż różnice / cofnij ręcznie
        </button>
        <button className="btn btn-quiet" onClick={onAllowOnce}>
          Zezwól jednorazowo
        </button>
      </div>
    </div>
  );
}
