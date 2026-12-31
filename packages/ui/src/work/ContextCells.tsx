import { useState, type ReactNode } from "react";

const CELLS = 120;

/** Cells of each part, together never more than there are. The smallest part still has one, taken from the largest. */
function cellsOf(shares: number[]): number[] {
  const cells = shares.map((s) => (s > 0 ? Math.max(1, Math.round((s / 100) * CELLS)) : 0));
  const over = cells.reduce((a, b) => a + b, 0) - CELLS;
  if (over > 0) cells[cells.indexOf(Math.max(...cells))] -= over;
  return cells;
}

/** What fills the context, as a field of cells. Pointing at a row leaves only its cells lit. */
export function ContextCells({ title, view, children }: { title: string; view: { head: string; rows: { name: string; tokens: string; pct: string; width: string; color: string }[] }; children?: ReactNode }) {
  const [pointed, setLit] = useState<string | null>(null);
  // The parts can change under the pointer.
  const lit = view.rows.some((r) => r.name === pointed) ? pointed : null;
  const cells = cellsOf(view.rows.map((r) => parseFloat(r.width) || 0));
  return (
    <div className="kw-context">
      <header className="kw-head"><b>{title}</b><span className="kw-num kw-end">{view.head}</span></header>
      <div className="kw-cells" aria-hidden="true">
        {view.rows.map((row, i) => (
          <span key={row.name} data-off={(lit !== null && lit !== row.name) || undefined}>
            {Array.from({ length: cells[i] }, (_, n) => <i key={n} style={{ background: row.color }} />)}
          </span>
        ))}
      </div>
      <dl onPointerLeave={() => setLit(null)}>
        {view.rows.map((row) => (
          <div key={row.name} onPointerEnter={() => setLit(row.name)}>
            <i style={{ background: row.color }} aria-hidden="true" /><dt>{row.name}</dt><dd>{row.tokens}</dd><dd className="kw-soft">{row.pct}</dd>
          </div>
        ))}
      </dl>
      {children && <footer>{children}</footer>}
    </div>
  );
}
