import { useMemo, useState } from "react";
import { JSON_SCHEMA, loadAll } from "js-yaml";
import { useT } from "@/state/prefs";
import { CodePreview } from "./CodePreview";

type OutlineNode =
  | { kind: "value"; key: string; text: string }
  | { kind: "branch"; key: string; children: OutlineNode[]; size: number }
  | { kind: "limit"; key: string };

export function parseOutline(path: string, text: string): OutlineNode {
  const data = /\.json$/i.test(path) ? JSON.parse(text) as unknown : loadAll(text, null, { schema: JSON_SCHEMA });
  const stack = new Set<object>();
  let remaining = 2000;
  function visit(key: string, value: unknown, depth: number): OutlineNode {
    if (remaining-- <= 0 || depth > 24) return { kind: "limit", key };
    if (value === null || typeof value !== "object") {
      const text = JSON.stringify(value) ?? String(value);
      return { kind: "value", key, text };
    }
    if (stack.has(value)) return { kind: "limit", key };
    stack.add(value);
    const keys = Object.keys(value);
    const children: OutlineNode[] = [];
    for (const childKey of keys) {
      if (remaining <= 0) break;
      children.push(visit(childKey, (value as Record<string, unknown>)[childKey], depth + 1));
    }
    if (children.length < keys.length) children.push({ kind: "limit", key: "" });
    stack.delete(value);
    return { kind: "branch", key, children, size: keys.length };
  }
  const value = !/\.json$/i.test(path) && Array.isArray(data) && data.length === 1 ? data[0] : data;
  return visit("", value, 0);
}

function Node({ node, depth = 0 }: { node: OutlineNode; depth?: number }) {
  const t = useT();
  const label = node.key && <strong>{node.key}</strong>;
  if (node.kind === "limit") return <div>{label} <em>{t("fp.outlineTruncated")}</em></div>;
  if (node.kind === "value") return <div>{label} <span>{node.text}</span></div>;
  return <details open={depth < 2}>
    <summary>{label} <span className="fp-outline-count">{node.size}</span></summary>
    <ul>{node.children.map((child, i) => <li key={i}><Node node={child} depth={depth + 1} /></li>)}</ul>
  </details>;
}

export function DataOutline({ path, text }: { path: string; text: string }) {
  const t = useT();
  const [showSource, setShowSource] = useState(false);
  const outline = useMemo(() => {
    try { return parseOutline(path, text); } catch { return null; }
  }, [path, text]);
  return <>
    <div className="fp-tabs" role="group" aria-label={t("fp.outline")}>
      <button className={!showSource ? "active" : ""} aria-pressed={!showSource} onClick={() => setShowSource(false)}>{t("fp.outline")}</button>
      <button className={showSource ? "active" : ""} aria-pressed={showSource} onClick={() => setShowSource(true)}>{t("fp.source")}</button>
    </div>
    {showSource ? <CodePreview text={text} /> : outline
      ? <div className="fp-outline"><Node node={outline} /></div>
      : <p className="fp-error" role="status">{t("fp.outlineError")}</p>}
  </>;
}
