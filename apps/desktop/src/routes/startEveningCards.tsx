import { Lock, TriangleAlert } from "lucide-react";
import type { Account } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { nameOf } from "@/lib/notices";
import { agentName } from "@/lib/projectView";
import { ALLOW, DENY, LATER, MOVE, type Card } from "./startQuestions";
import { clock, fill, renewsAt, withoutMove, type Tr } from "./startText";

interface Choice { id: string; text: string; rec?: boolean }

function choicesOf(c: Card, until: number, accounts: readonly Account[], tr: Tr): Choice[] {
  const later = { id: LATER, text: tr("Poczekaj do rana") };
  if (c.kind === "approval") return [...(c.whole ? [{ id: ALLOW, text: tr("Zezwól") }] : []), { id: DENY, text: tr("Odrzuć") }, later];
  if (c.kind === "question") return [...c.options.map((o, i) => ({ id: String(i), text: o.name, rec: o.rec && !c.consent })), ...(c.consent ? [later] : [])];
  return [{ id: MOVE, text: accountText(c.to.id, accounts), rec: true }, c.out.renews < until ? { id: LATER, text: fill(tr("Poczekaj do {time}"), { time: clock(c.out.renews) }) } : later];
}

export const accountText = (id: string, accounts: readonly Account[]) => {
  const a = accounts.find((x) => x.id === id);
  if (!a) return id;
  const agent = agentName(a.agent);
  return a.name.startsWith(agent) ? a.name : `${agent} · ${a.name}`;
};

/** What the agent says about its answers: of the recommended one, or of each when there is none or it asks for a consent. */
function Details({ c }: { c: Extract<Card, { kind: "question" }> }) {
  const rec = c.consent ? undefined : c.options.find((o) => o.rec);
  if (rec) return rec.detail ? <p className="st-dim">{rec.detail}</p> : null;
  return <>{c.options.filter((o) => o.detail).map((o) => <p key={o.text} className="st-dim">{o.name}: {o.detail}</p>)}</>;
}

/** One question of the window "Done for today". Nothing is chosen at first, and a second press takes a choice back. */
export function EveningCard({ card: c, pick, failed, busy, now, until, accounts, onPick }: {
  card: Card; pick?: string; failed?: string; busy: boolean; now: number; until: number; accounts: readonly Account[]; onPick: (choice: string | null) => void;
}) {
  const tr = useTr();
  const consent = c.kind === "approval" || (c.kind === "question" && c.consent);
  const toName = c.kind === "limit" ? accounts.find((a) => a.id === c.to.id)?.name ?? c.to.id : "";
  return (
    <fieldset className={`kd-ask${consent ? " s-lit" : ""}`} data-card={c.id} disabled={busy}>
      {consent && <i className="s-lamp" aria-hidden="true" />}
      <legend>
        <span className="kd-who">
          {consent && <span className="kd-sort"><Lock size={13} aria-hidden="true" />{tr("Zgoda")}</span>}
          {c.kind === "limit" ? <><span className="kd-sort"><TriangleAlert size={13} aria-hidden="true" />{tr("Limit")}</span>{accountText(c.from, accounts)}</> : nameOf(c.n, tr)}
        </span>
        {c.kind === "limit" ? fill(tr("Limit skończy się około {time}, a odnowi {when}. Na czym pracować dalej?"), { time: clock(c.out.at), when: renewsAt(c.out.renews, now, tr) }) : c.text}
      </legend>
      {c.kind === "question" && <Details c={c} />}
      {c.kind === "approval" && c.command && c.command !== c.text && <pre className="st-cmd" tabIndex={0} aria-label={tr("Treść prośby")}>{c.command}</pre>}
      {c.kind === "approval" && !c.whole && <p className="st-dim">{tr("Nie widać całej treści: jest za długa albo ukryto w niej klucz.")} {tr("Zgodzić się możesz na Starcie.")}</p>}
      {c.kind === "limit" && (
        <p className="st-dim">
          {withoutMove(c.slugs.length, c.out.renews < until ? c.out.renews - c.out.at : null, tr)} {fill(tr("Na koncie {name} zostało {n}%."), { name: toName, n: c.to.left })} {tr("Zgoda dotyczy tylko tej nocy.")}
        </p>
      )}
      <div className="st-acts" role="group">
        {choicesOf(c, until, accounts, tr).map((x) => (
          <button key={x.id} type="button" className="chip kd-pick" data-rec={x.rec ? "true" : undefined} aria-pressed={pick === x.id} onClick={() => onPick(pick === x.id ? null : x.id)}>
            {x.text}{x.rec && <em> {tr("zalecane")}</em>}
          </button>
        ))}
      </div>
      {failed && <p className="kd-failed" role="alert">{failed}</p>}
    </fieldset>
  );
}

import { PREFLIGHT_SKIP, type PreflightQuestion } from "@/lib/eveningPreflight";

/** One anticipated question gathered ahead of leaving. Brake-blocked questions NEVER have a default or pre-approval button. */
export function PreflightCard({ question: q, pick, busy, onPick }: {
  question: PreflightQuestion; pick?: string; busy: boolean; onPick: (choice: string | null) => void;
}) {
  const tr = useTr();
  const deliveryLabel = q.delivery === "during" ? tr("trafi w trakcie tury") : tr("trafi po bieżącym kroku");
  if (q.brakeBlocked || q.defaultIndex < 0) {
    return (
      <fieldset className="kd-ask s-lit" data-card={q.id} data-preflight="brake" disabled={busy}>
        <i className="s-lamp" aria-hidden="true" />
        <legend>
          <span className="kd-who">
            <span className="kd-sort"><Lock size={13} aria-hidden="true" />{tr("Zgoda hamulca")}</span>
            <span>{q.sessionName}</span>
            {q.project && <span>· {q.project}</span>}
          </span>
          {q.question}
        </legend>
        <p className="st-dim">{tr("Ta sprawa wymaga osobnej zgody — hamulec zatrzyma sesję w momencie wykonania i nigdy nie wybierze opcji domyślnej.")}</p>
      </fieldset>
    );
  }
  const active = pick ?? PREFLIGHT_SKIP;
  return (
    <fieldset className="kd-ask" data-card={q.id} data-preflight="ordinary" disabled={busy}>
      <legend>
        <span className="kd-who">
          <span>{q.sessionName}</span>
          {q.project && <span>· {q.project}</span>}
          <span className="kd-tag">{deliveryLabel}</span>
        </span>
        {q.question}
      </legend>
      {q.reversibilityNote && <p className="st-dim">{q.reversibilityNote}</p>}
      <div className="st-acts" role="group">
        {q.options.map((opt, idx) => {
          const isDefault = idx === q.defaultIndex;
          return (
            <button key={opt.id} type="button" className="chip kd-pick" data-rec={isDefault ? "true" : undefined} aria-pressed={active === opt.id} onClick={() => onPick(active === opt.id ? PREFLIGHT_SKIP : opt.id)}>
              {opt.label}{isDefault && <em> {tr("domyślna · odwracalna")}</em>}
            </button>
          );
        })}
        <button type="button" className="chip kd-pick is-skip" aria-pressed={active === PREFLIGHT_SKIP} onClick={() => onPick(PREFLIGHT_SKIP)}>
          {tr("Pomiń (użyj domyślnej)")}
        </button>
      </div>
    </fieldset>
  );
}
