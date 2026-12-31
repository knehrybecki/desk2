import { D, Icon } from "./icons";
import { identity, type Translate } from "../translate";
import { restOutOfView } from "../restOutOfView";
import { Sign } from "./bits";

const STATE = { done: "done", running: "run", pending: "todo" } as const;
const WORD = { done: "zrobione", running: "w toku", pending: "czeka" } as const;

/** The plan of an agent, on the same thread as its steps: numbers, and a check mark on what is done. `live`: the agent works on it now. */
export function PlanRail({ tr = identity, steps, live = false, agent }: { tr?: Translate; steps: { text: string; status: keyof typeof STATE }[]; live?: boolean; agent?: string }) {
  const done = steps.filter((s) => s.status === "done").length;
  return (
    <section className="kw-trail kw-plan" aria-label={tr("Plan")} data-live={live || undefined} data-agent={agent} ref={live ? restOutOfView : undefined}>
      <header className="kw-trail-head">
        <Sign is={live ? "work" : done === steps.length ? "done" : "wait"} />
        <span className="kw-title">{tr("Plan")}</span>
        <span className="kw-num">{tr("{done} z {all}").replace("{done}", String(done)).replace("{all}", String(steps.length))}</span>
      </header>
      <ol className="kw-steps">
        {steps.map((step, i) => (
          <li key={i} data-state={STATE[step.status]} data-kind={step.status === "done" ? "edit" : "read"} aria-current={step.status === "running" ? "step" : undefined}>
            <span className="kw-knot">{step.status === "done" ? <Icon d={D.done} size={13} width={2.6} /> : <span aria-hidden="true">{i + 1}</span>}</span>
            <div className="kw-step"><span className="kw-said">
              {step.status === "running" && step.text.length < 80 ? <span className="kw-now" data-text={step.text}>{step.text}</span> : step.text}
              <span className="sr-only"> · {tr(WORD[step.status])}</span>
            </span></div>
          </li>
        ))}
      </ol>
    </section>
  );
}
