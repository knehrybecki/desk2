import { TriangleAlert } from "lucide-react";
import "./conflicts.css";

export interface ConflictBadgeProps {
  count: number;
}

/** Subtle, static (non-blinking) conflict indicator for a session row in the session tree. */
export function ConflictBadge({ count }: ConflictBadgeProps) {
  if (count <= 0) return null;
  const label = count === 1 ? "Konflikt · 1 plik" : `Konflikt · ${count}`;
  return (
    <span className="cf-tree-badge" title={label}>
      <TriangleAlert size={11} strokeWidth={1.8} aria-hidden />
      <span>{label}</span>
    </span>
  );
}
