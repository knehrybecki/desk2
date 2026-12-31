import { useRef } from "react";
import { D, Icon } from "./icons";

export type MarkState = "run" | "done" | "wait" | "bad" | "todo";

/** The state of one row. Work and waiting are the signs of `styles/motion.css`; whoever draws a mark puts the word next to it. */
export function Mark({ is }: { is: MarkState }) {
  return (
    <span className="kw-mark" data-is={is} aria-hidden="true">
      {is === "done" ? <Icon d={D.done} size={12} width={2.5} />
        : is === "todo" ? null
        : <i className={is === "run" ? "dot dot--emerald is-work" : is === "wait" ? "dot dot--amber is-ask" : "dot dot--rose is-bad"} />}
    </span>
  );
}

export type SignState = "work" | "think" | "wait" | "done" | "bad";

/** The sign of a whole piece of work: nine dots. Light runs round their edge at work and across them in thought; waiting for the owner they stand. */
export function Sign({ is }: { is: SignState }) {
  return (
    <span className="kw-sign" data-is={is} aria-hidden="true">
      {is === "done" || is === "bad" ? <Icon d={is === "done" ? D.done : D.close} size={16} width={2.4} /> : Array.from({ length: 9 }, (_, i) => <i key={i} />)}
    </span>
  );
}

/** Which rows came after the first look, while things may move (`animate`). Only those come in with a motion: history is simply there. */
export function useArrived(keys: string[], animate = true): (key: string) => true | undefined {
  const known = useRef<{ first: Set<string>; later: Set<string> } | null>(null);
  known.current ??= { first: new Set(keys), later: new Set() };
  for (const key of keys) if (!known.current.first.has(key) && !known.current.later.has(key)) known.current[animate ? "later" : "first"].add(key);
  return (key) => known.current!.later.has(key) || undefined;
}
