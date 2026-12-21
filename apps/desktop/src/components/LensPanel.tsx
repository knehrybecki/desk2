import { useState } from "react";
import type { LensTreeItem, LensView } from "@/lib/lenses";
import { useT } from "@/state/prefs";

function Tree({ items }: { items: LensTreeItem[] }) {
  return (
    <ul className="lens-tree">
      {items.map((item, i) => (
        <li key={`${item.label}-${i}`} data-tone={item.tone}>
          <span className="lens-tree-label">{item.label}</span>
          {item.detail ? <span className="lens-tree-detail">{item.detail}</span> : null}
          {item.children.length > 0 ? <Tree items={item.children} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** Overlay of a native command view. Raw text is one click away; the PTY is untouched. */
export function LensPanel({ view, onDismiss }: { view: LensView; onDismiss: () => void }) {
  const t = useT();
  const [raw, setRaw] = useState(false);
  return (
    <div className="lens-panel" role="region" aria-label={view.title}>
      <div className="lens-bar">
        <strong>{view.title}</strong>
        <div className="lens-badges">
          {view.badges.map((b) => (
            <span key={b.text} className="lens-badge" data-tone={b.tone}>
              {b.text}
            </span>
          ))}
        </div>
        <button type="button" className="lens-raw" onClick={() => setRaw((v) => !v)}>
          {raw ? t("lens.view") : t("lens.raw")}
        </button>
        <button type="button" className="lens-close" aria-label={t("lens.close")} onClick={onDismiss}>
          ×
        </button>
      </div>
      {raw ? (
        <pre className="lens-raw-text">{view.raw}</pre>
      ) : view.kind === "table" ? (
        <div className="lens-table-wrap">
          <table className="lens-table">
            <thead>
              <tr>
                {view.columns.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : view.kind === "tree" ? (
        <Tree items={view.tree} />
      ) : (
        <div className="lens-badges lens-badges-only">
          {view.badges.map((b) => (
            <span key={b.text} className="lens-badge" data-tone={b.tone}>
              {b.text}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
