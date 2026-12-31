import { WaitingCard } from "../WaitingCard";
import { useState } from "react";
import { AgentAvatar } from "../AgentAvatar";
import { identity, type Translate } from "../translate";
import { listMotion } from "../listMotion";
import { Mark } from "./bits";

export interface WaitingRow {
  id: string;
  avatar: string;
  name: string;
  /** Its project. */
  place: string;
  /** What it needs: the question or the title of the consent. */
  asks: string;
  /** "4 min", written out by the caller. */
  since: string;
}

const SHOWN = 4;

/** Every session that stands until the owner answers, from all projects, the one that waits longest first. */
export function WaitingList({ tr = identity, rows, onOpen }: { tr?: Translate; rows: WaitingRow[]; onOpen: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const [motion] = useState(() => listMotion("[data-row]"));
  const rest = rows.length - SHOWN;
  if (!rows.length) return null;
  return (
    <section className="kw-waiting" aria-label={tr("Czeka na Ciebie")}>
      <header><Mark is="wait" /><b>{tr("Czeka na Ciebie")}</b><span className="kw-num kw-end">{rows.length}</span></header>
      <ul ref={motion}>
        {(all ? rows : rows.slice(0, SHOWN)).map((row) => (
          <li key={row.id} data-row={row.id}>
            <WaitingCard variant="list" name={row.name} context={row.place} since={row.since}
              face={<AgentAvatar id={row.avatar} size="sm" waitingForApproval />}
              question={row.asks} onOpen={() => onOpen(row.id)} />
          </li>
        ))}
      </ul>
      {rest > 0 && <button type="button" className="kw-rest" aria-expanded={all} onClick={() => setAll(!all)}>{all ? tr("Pokaż mniej") : tr("Jeszcze {n}").replace("{n}", String(rest))}</button>}
    </section>
  );
}
