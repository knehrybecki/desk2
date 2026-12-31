import { D, Icon } from "./icons";
import { identity, type Translate } from "../translate";

/** A conversation was condensed: how much of it is left, seen against what it was. */
export function CondensedBar({ tr = identity, formatCount = String, block: { state, before, after }, reason }: { tr?: Translate;
  block: { state: "running" | "done" | "failed"; before?: number; after?: number };
  formatCount?: (count: number) => string;
  /** Why it did not succeed. */
  reason?: string;
}) {
  const known = state === "done" && !!before && after !== undefined;
  const left = known ? Math.min(1, after / before) : 1;
  const freed = known ? before - after : 0;
  const text = state === "running" ? tr("Kondensuję rozmowę…") : state === "failed" ? reason || tr("Nie udało się skondensować rozmowy.") : tr("Rozmowa skondensowana");
  return (
    <div className="kw-trail kw-condensed" role="status" data-live={state === "running" || undefined}>
      <ol className="kw-steps">
        <li data-kind="think" data-state={state === "running" ? "run" : state === "failed" ? "bad" : "done"}>
          <span className="kw-knot"><Icon d={state === "failed" ? D.close : D.condense} size={14} width={2} /></span>
          <div className="kw-step">
            <span className="kw-said">{state === "running" ? <span className="kw-now" data-text={text}>{text}</span> : text}</span>
            {(known || state === "running") && <div className="kw-bar" aria-hidden="true"><i style={{ transform: `translateX(${(left - 1) * 100}%)` }} /></div>}
            {freed > 0 && <span className="kw-soft">{tr("Zwolniło się {n} tokenów").replace("{n}", formatCount(freed))}</span>}
          </div>
          {known && <span className="kw-num kw-took">{formatCount(before)} → {formatCount(after)}</span>}
        </li>
      </ol>
    </div>
  );
}
