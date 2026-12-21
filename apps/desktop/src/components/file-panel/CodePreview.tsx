import { useMemo } from "react";
import { highlight } from "./model";

export function CodePreview({ text, diff = false }: { text: string; diff?: boolean }) {
  const tokens = useMemo(() => diff ? [] : highlight(text), [text, diff]);
  return <pre className="fp-code" tabIndex={0}><code>{diff
    ? text.split("\n").map((line, i) => <span className={line.startsWith("+") ? "fp-add" : line.startsWith("-") ? "fp-del" : ""} key={i}>{line}{"\n"}</span>)
    : tokens.map((token, i) => <span className={"fp-token-" + token.kind} key={i}>{token.text}</span>)}</code></pre>;
}
