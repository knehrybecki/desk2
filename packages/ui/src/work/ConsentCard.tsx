import { useState, type MouseEvent, type ReactNode } from "react";
import { D, Icon } from "./icons";
import { identity, type Translate } from "../translate";

/**
 * An agent asks for a right (mockup "Własny UI 3", "Latarnia"): the question, exactly what will happen, the answers in one row.
 * Long requests scroll inside, so the answers stay in sight, and no key says yes by itself (docs/UI.md, "Prośba o zgodę").
 */
export function ConsentCard({ tr = identity, kind = "other", who, title, place, request, change, note, raw, rawOpen = false, brake = [], always, enter, disabled, why, onAllow, onAlways, onDeny, onReview }: { tr?: Translate;
  /** What kind of thing is asked for, for the sign. What the brake stopped has its own. */
  kind?: keyof typeof D;
  /** Who asks: "Claude". */
  who?: string;
  /** `askTitle`. */
  title: string;
  /** The folder it would happen in. */
  place?: string;
  /** What is asked for, `approvalSummary`. */
  request: string;
  /** The same as lines of a file, all of them (`askedChange`). */
  change?: { path: string; rows: ReactNode } | null;
  /** What happens to the file besides, right at its name. */
  note?: ReactNode;
  /** The request as the agent sent it, when `request` is not all of it. */
  raw?: string;
  /** It is open from the start, because `request` leaves something out (`askNeedsRaw`). */
  rawOpen?: boolean;
  /** What the safety brake stopped. */
  brake?: { kind: keyof typeof D; what: string; target: string }[];
  /** What "Zawsze" would allow from now on, in words (`alwaysText`). Without it the answer is not offered. */
  always?: string;
  /** It has just come to a conversation on the screen. */
  enter?: boolean;
  /** Nobody can take the answer now. */
  disabled?: boolean;
  /** Why not, when the person can change it. */
  why?: string;
  onAllow: (e: MouseEvent) => void;
  onAlways?: (e: MouseEvent) => void;
  onDeny: (e: MouseEvent) => void;
  /** Shows the changes made so far. */
  onReview?: () => void;
}) {
  const [open, setOpen] = useState(rawOpen && !change);
  const more = raw && raw !== request;
  const stopped = brake.length > 0;
  return (
    <section className="kw-card kw-consent" aria-label={title} data-new={enter || undefined} data-brake={stopped || undefined}>
      <div className="kw-lamp" aria-hidden="true"><i /><i /><i /></div>
      <header className="kw-ask">
        <span className="kw-medal" aria-hidden="true"><Icon d={D[stopped ? brake[0].kind : kind]} size={20} /></span>
        <div className="kw-two">
          <b>{title}</b>
          {(who || place) && <span className="kw-soft kw-where">{[who, place].filter(Boolean).join(" · ")}</span>}
        </div>
        {stopped && <span className="kw-brake"><Icon d={D.denied} size={13} />{tr("Hamulec")}</span>}
      </header>
      <div className="kw-what">
        {stopped && (
          <>
            <h4>{tr("Co się stanie")}</h4>
            <ul>{brake.map((hit, i) => <li key={i}><Icon d={D[hit.kind]} size={15} /><span>{hit.what}</span><span className="kw-code">{hit.target}</span></li>)}</ul>
          </>
        )}
        {change ? (
          <div className="kw-lines" tabIndex={0} role="group" aria-label={tr("Czego dotyczy prośba")}>
            <div className="kw-file kw-code">{change.path}{note}</div>
            <div className="cx-lines">{change.rows}</div>
          </div>
        ) : <pre tabIndex={0} aria-label={tr("Czego dotyczy prośba")}>{request}</pre>}
        {!change && note}
        {more && open && <pre tabIndex={0} aria-label={tr("Pełne żądanie")}>{raw}</pre>}
        {always && onAlways && <p className="kw-soft">{always}</p>}
      </div>
      <footer className="kw-answers">
        {why && <p className="kw-soft kw-why" role="status">{why}</p>}
        <button type="button" className="btn-primary" disabled={disabled} onClick={onAllow}>{tr("Zezwól")}</button>
        {always && onAlways && <button type="button" className="btn-ghost" disabled={disabled} onClick={onAlways}>{tr("Zawsze")}</button>}
        <button type="button" className="btn-ghost" disabled={disabled} onClick={onDeny}>{tr("Odrzuć")}</button>
        {(more || onReview) && (
          <span className="kw-aside">
            {more && <button type="button" className="kw-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? tr("Ukryj pełne żądanie") : tr("Pokaż pełne żądanie")}</button>}
            {onReview && <button type="button" className="kw-quiet" onClick={onReview}>{tr("Pokaż diff")}</button>}
          </span>
        )}
      </footer>
    </section>
  );
}

/** What is left of it in the conversation: one line that says how it was answered. */
export function ConsentAnswer({ allowed, text }: { allowed: boolean; text: string }) {
  return (
    <p className="kw-answered" role="status" data-allowed={allowed}>
      <span className="kw-knot" aria-hidden="true"><Icon d={allowed ? D.done : D.close} size={14} width={2.6} className="kw-drawn" /></span>
      <span>{text}</span>
    </p>
  );
}
