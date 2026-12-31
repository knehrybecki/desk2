import { useState, type ReactNode } from "react";
import { AgentAvatar } from "../AgentAvatar";
import { D, Icon } from "./icons";
import { EverySecond } from "../EverySecond";
import { identity, type Translate } from "../translate";
import { runClock } from "../composerLight";
import { useArrived } from "./bits";

export interface Helper {
  id: string;
  /** Whose colour and face it has: "claude", "codex", "antigravity"… */
  avatar: string;
  name: string;
  task: string;
  /** What it does right now, or what it gave back. */
  note?: string;
  status: "running" | "done" | "failed";
  /** When it began and ended, where that is known. */
  from?: number;
  to?: number;
  /** Its work, right under its row. */
  detail?: ReactNode;
}

const STATE = { running: "run", done: "done", failed: "bad" } as const;
const WORD = { running: "pracuje", done: "gotowe", failed: "błąd" } as const;
/** Seen from the start; more of them are behind a button. */
export const HELPERS_SHOWN = 4;

function Took({ status, from, to }: Helper) {
  if (from === undefined) return null;
  if (status === "running") return <span className="kw-num"><EverySecond>{() => runClock(Date.now() - from)}</EverySecond></span>;
  return to !== undefined && to - from >= 1000 ? <span className="kw-num">{runClock(to - from)}</span> : null;
}

/** Everyone an agent has called to help at one moment: each on a branch of the thread, in the colour of its agent. Stands inside a `WorkTrail`. */
export function HelperBranch({ tr = identity, helpers, animate, onOpen }: { tr?: Translate;
  helpers: Helper[];
  /** Whether a helper that comes now may move. */
  animate?: boolean;
  /** Shows the work of one of them. */
  onOpen?: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const arrived = useArrived(helpers.map((h) => h.id), animate);
  // Who works or has failed is seen before who is done.
  const first = new Set([...helpers.filter((h) => h.status !== "done"), ...helpers.filter((h) => h.status === "done")].slice(0, HELPERS_SHOWN));
  const shown = all || helpers.some((h) => h.detail) ? helpers : helpers.filter((h) => first.has(h));
  const rest = helpers.length - shown.length;
  return (
    <ul className="kw-branch" aria-label={tr("Pomocnicy")}>
      {shown.map((h) => {
        const run = h.status === "running";
        return (
          <li key={h.id} data-new={arrived(h.id)} data-state={STATE[h.status]} data-agent={h.avatar}>
            <button type="button" className="kw-row" onClick={() => onOpen?.(h.id)}>
              <span className="kw-knot">{run ? <AgentAvatar id={h.avatar} size="xs" state="working" /> : <Icon d={h.status === "failed" ? D.close : D.done} size={13} width={2.6} />}</span>
              <span className="kw-two">
                <span className="kw-line" title={h.task}><b>{h.name}</b> {run && h.task.length < 80 ? <span className="kw-now" data-text={h.task}>{h.task}</span> : h.task}</span>
                {h.note && !(h.detail && !run) && <span className="kw-line" title={h.note}>{h.note}</span>}
              </span>
              {h.status === "failed" ? <span className="kw-bad">{tr("błąd")}</span> : <span className="sr-only">{tr(WORD[h.status])}</span>}
              <Took {...h} />
            </button>
            {h.detail && <div className="kw-detail">{h.detail}</div>}
          </li>
        );
      })}
      {rest > 0 && <li className="kw-others"><button type="button" className="kw-chip kw-more" onClick={() => setAll(true)}>{tr("Jeszcze {n}").replace("{n}", String(rest))}</button></li>}
    </ul>
  );
}
