import type { FlowDef, FlowRun, FlowView } from "@desk2/protocol";
import { useNavigate } from "@tanstack/react-router";
import { Eye, Play, Workflow } from "lucide-react";
import { useState, type ReactNode } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { agentName } from "@/lib/projectView";
import type { FlowDraft } from "./drafts";
import { FlowDiagram } from "./FlowDiagram";
import { FlowRules, FlowWarnings } from "./FlowRules";
import { FlowStart } from "./FlowStart";
import { useCommand, useFlows } from "./flowData";
import { fill, flowKey, isOver, relayNames, RUN_LOOK, runOf, runTitle } from "./flowModel";

/** The whole task of every session: this is what they will be told. */
function Tasks({ def }: { def: FlowDef }) {
  const tr = useTr();
  return (
    <details className="fl-tasks">
      <summary className="caption muted">{fill(tr("Zadania sesji ({n})"), def.roles.length)}</summary>
      <ul>
        {def.roles.map((r) => (
          <li key={r.id}>
            <span className="row wrap">
              <AgentAvatar id={r.agent} size="xs" />
              <span className="section">{r.name}</span>
              <span className="caption muted">{[agentName(r.agent), r.model, r.account, r.access === "czyta" ? tr("tylko czyta") : tr("zmienia pliki"), r.relay?.length && fill(tr("przy limicie: {n}"), relayNames(r))].filter(Boolean).join(", ")}</span>
            </span>
            <p>{r.task}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Proposal({ view, def, run }: { view: FlowView; def: FlowDef; run?: FlowRun }) {
  const tr = useTr();
  const navigate = useNavigate();
  const [refused, setRefused] = useState("");
  const { busy, run: perform } = useCommand(setRefused);
  const act = (work: () => Promise<unknown>) => {
    setRefused("");
    void perform(work);
  };
  const active = Boolean(run && !isOver(run));
  // The card is about the version it shows; a run of another one says nothing about it.
  const own = run?.hash === view.hash ? run : undefined;
  const [badge, dot] = own ? RUN_LOOK[own.state] : ["", ""];
  return (
    <>
      <header className="between">
        <span className="row fl-card-name">
          <Workflow size={16} aria-hidden="true" />
          <span className="section">{def.name}</span>
          <span className="caption muted">{view.projectName}</span>
        </span>
        <span className={`badge ${badge}`} role="status">
          {own && <span className={`dot ${dot}`} aria-hidden="true" />}
          {own ? runTitle(own, tr) : tr("Propozycja")}
        </span>
      </header>
      <div className="fl-card-stage dot-grid">
        <FlowDiagram def={def} run={own} />
      </div>
      <div className="fl-card-body">
        <FlowRules def={def} git={active ? run!.git : view.git} />
        {def.assumptions.length > 0 && (
          <div className="fl-assumed">
            <span className="caption muted">{tr("Przyjęte bez pytania")}</span>
            {def.assumptions.map((a) => (
              <p key={a}>{a}</p>
            ))}
          </div>
        )}
        <Tasks def={def} />
        <FlowWarnings list={view.warnings} />
        {refused && (
          <p className="fl-error" role="alert">
            {refused}
          </p>
        )}
        <div className="row wrap">
          {active && !own && (
            <button type="button" className="btn-primary" disabled={busy} onClick={() => act(() => api.flowApply(run!.id, view.hash))}>
              {tr("Zastosuj od następnego kroku")}
            </button>
          )}
          {!active && (
            <button type="button" className="btn-primary" disabled={busy} onClick={() => act(() => api.flowRun(view.project, view.id, view.hash))}>
              <Play size={14} aria-hidden="true" />
              {own ? tr("Uruchom jeszcze raz") : tr("Uruchom teraz")}
            </button>
          )}
          <FlowStart view={view} def={def} active={active} busy={busy} act={act} />
          {run && (
            <button
              type="button"
              className={active && own ? "btn-primary" : "btn-ghost"}
              onClick={() => void navigate({ to: SCREEN_ROUTE.workflow, search: { flow: view.id, project: view.project } })}
            >
              <Eye size={14} aria-hidden="true" />
              {active ? tr("Zobacz na żywo") : tr("Zobacz przebieg")}
            </button>
          )}
          <span className="caption muted">{tr("Coś inaczej? Napisz to niżej.")}</span>
        </div>
      </div>
    </>
  );
}

/** A workflow put together in this conversation: what it will do, and the button that starts it. */
export function FlowCard({ project, id }: FlowDraft) {
  const tr = useTr();
  const { flows, runs, ready, error } = useFlows();
  const view = flows.find((f) => f.id === id && f.project === project);
  const note = (text: ReactNode) => (
    <p className="fl-card-note muted">
      <Workflow size={16} aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
  return (
    <section className="fl-card surface" aria-label={view?.def?.name ?? "Workflow"} aria-busy={!ready && !error} data-flow={flowKey({ project, id })}>
      {error
        ? note(`${tr("Nie udało się wczytać workflow:")} ${error}`)
        : !ready
          ? note(tr("Wczytuję workflow…"))
          : !view
            ? note(tr("Tego workflow nie ma już w projekcie."))
            : !view.def
              ? note(`${tr("Nie da się odczytać tego workflow:")} ${view.error ?? ""}`)
              : <Proposal view={view} def={view.def} run={runOf(view, runs)} />}
    </section>
  );
}
