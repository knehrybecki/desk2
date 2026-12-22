import type { FlowRun, FlowView } from "@desk2/protocol";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, GitBranch, MessageSquare, Pause, Play, Plus, Square, Workflow } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { FlowBus, type BusTarget } from "./FlowBus";
import { FlowDiagram, StatusText } from "./FlowDiagram";
import { FlowPanel } from "./FlowPanel";
import { FlowRules, FlowWarnings } from "./FlowRules";
import { FlowStart } from "./FlowStart";
import { useCommand, useFlows, useNow, useOpenSession } from "./flowData";
import { allFlows, clock, fill, flowKey, isOver, itemStatus, roleToShow, roundItems, RUN_LOOK, rules, runOf, runTitle, type Tone } from "./flowModel";

const TRACK: Record<Tone, string> = { done: "var(--emerald)", work: "var(--accent)", wait: "var(--amber)", idle: "var(--hairline-strong)" };

/** Opens a session in a project, where the owner describes the workflow in their own words. */
function useDescribe(): (project: string) => Promise<void> {
  const { openProjectSession } = useDesk();
  const navigate = useNavigate();
  return async (project) => {
    // An empty slug: the owner closed the question about the account.
    if (await openProjectSession(project)) void navigate({ to: SCREEN_ROUTE.sesje });
  };
}

function Empty() {
  const tr = useTr();
  const { projects, sessions, activeSlug } = useDesk();
  const roots = projects.filter((p) => !p.worktreeOf);
  const current = sessions.find((s) => s.slug === activeSlug)?.path;
  const [picked, setPicked] = useState("");
  const project = picked || roots.find((p) => p.path === current)?.path || roots[0]?.path || "";
  const describe = useDescribe();
  const { busy, run } = useCommand();
  return (
    <main className="fl-main">
      <div className="fl-empty">
        <Workflow size={26} aria-hidden="true" />
        <h1 className="heading">{tr("Nie ma jeszcze żadnego workflow")}</h1>
        <p className="muted">
          {tr("Opisz w sesji projektu własnymi słowami, jak agenci mają pracować i co sobie przekazywać. Sesja ułoży z tego schemat, a Ty go uruchomisz.")}
        </p>
        <div className="row wrap">
          <label className="row caption muted">
            {tr("Projekt")}
            <select className="field" value={project} onChange={(e) => setPicked(e.target.value)}>
              {roots.map((p) => (
                <option key={p.path} value={p.path}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn-primary" disabled={!project || busy} onClick={() => void run(() => describe(project))}>
            <MessageSquare size={14} aria-hidden="true" />
            {tr("Otwórz sesję i opisz")}
          </button>
        </div>
      </div>
    </main>
  );
}

function Title({ view, flows, runs, onPick }: { view: FlowView; flows: FlowView[]; runs: FlowRun[]; onPick: (f: FlowView) => void }) {
  const tr = useTr();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const describe = useDescribe();
  const { run } = useCommand();
  const nameOf = (f: FlowView) => f.def?.name ?? runOf(f, runs)?.name ?? f.id;
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", close);
    };
  }, [open]);
  return (
    <div className="fl-pick" ref={box}>
      <h1>
        <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>{nameOf(view)}</span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      </h1>
      {open && (
        <div className="menu" role="menu">
          {flows.map((f) => {
            const last = runOf(f, runs);
            return (
              <button
                key={flowKey(f)}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onPick(f);
                }}
              >
                <span className="row">
                  <span className={`dot ${last ? RUN_LOOK[last.state][1] : ""}`} aria-hidden="true" />
                  {nameOf(f)}
                </span>
                <span className="muted caption">{[f.projectName, last && !isOver(last) ? runTitle(last, tr) : ""].filter(Boolean).join(" · ")}</span>
              </button>
            );
          })}
          <div className="sep" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void run(() => describe(view.project));
            }}
          >
            {tr("Opisz nowy w sesji")}
            <Plus size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

/** The cases of the round, how far they are and where the changes wait. */
function Cases({ run }: { run: FlowRun }) {
  const tr = useTr();
  const { round, items } = roundItems(run);
  const before = run.items.filter((i) => i.round !== round && i.state === "done").length;
  const saved = Object.values(run.copies).filter((c) => c.branch && c.commits > 0);
  return (
    <section className="stack fl-cases" aria-label={tr("Sprawy rundy")}>
      <div className="between">
        <h2 className="section">{items.length ? fill(tr("Sprawy z rundy {n}"), round) : tr("Sprawy")}</h2>
        <span className="caption muted">
          {fill(tr("Start o {n}"), clock(run.startedMs))}
          {before > 0 && `, ${fill(tr("wcześniej zrobione: {n}"), before)}`}
        </span>
      </div>
      {items.length > 0 ? (
        <ul>
          {items.map((i) => {
            const s = itemStatus(run, i);
            return (
              <li key={i.id} className="surface" data-tone={s.tone} title={i.detail || i.title}>
                <span>{i.title}</span>
                <StatusText tone={s.tone} text={tr(s.text)} />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted caption">{tr("Pojawią się tu, gdy sesja odda listę.")}</p>
      )}
      {saved.length > 0 && (
        <p className="row caption muted fl-saved">
          <GitBranch size={13} aria-hidden="true" />
          {tr("Zmiany czekają na scalenie przez Ciebie:")}
          {saved.map((c) => (
            <span key={c.branch} className="mono">
              {c.branch} ({c.commits})
            </span>
          ))}
        </p>
      )}
    </section>
  );
}

/** Above the diagram: how far the round is, and when all this ends. */
function Progress({ run }: { run: FlowRun }) {
  const tr = useTr();
  const { round, items } = roundItems(run);
  const end = rules(run.def, tr).find((r) => r.key === "koniec")!;
  return (
    <div className="between fl-progress caption muted">
      {items.length > 0 ? (
        <div className="stack">
          <span className="between">
            {fill(tr("Runda {n}, zrobione"), round)}
            <span className="mono">
              {items.filter((i) => i.state === "done").length} / {items.length}
            </span>
          </span>
          <span className="row" aria-hidden="true">
            {items.map((i) => (
              <i key={i.id} style={{ background: TRACK[itemStatus(run, i).tone] }} />
            ))}
          </span>
        </div>
      ) : (
        <span />
      )}
      <span className="fl-end">{run.reason || `${end.label}: ${end.text[0].toLowerCase()}${end.text.slice(1)}`}</span>
    </div>
  );
}

function Flow({ view, run, flows, runs, onPick }: { view: FlowView; run?: FlowRun; flows: FlowView[]; runs: FlowRun[]; onPick: (f: FlowView) => void }) {
  const tr = useTr();
  const now = useNow();
  const openSession = useOpenSession();
  const { busy, run: perform } = useCommand();
  const [picked, setPicked] = useState("");
  const [target, setTarget] = useState<BusTarget>({ kind: "all" });
  // The newer version being looked at. It stays as it was opened: only what was shown can be applied.
  const [opened, setOpened] = useState<{ view: FlowView; run: string } | null>(null);
  const active = Boolean(run && !isOver(run));
  // Applied elsewhere, or another run has started since: back to what goes on.
  const next = active && opened?.run === run!.id && opened.view.hash !== run!.hash ? opened.view : null;
  // A run goes by the version it was started with until a newer one is applied.
  const def = next?.def ?? (active ? run!.def : (view.def ?? run?.def));
  const shown = next ? undefined : run;
  const git = active ? run!.git : view.git;
  const role = def?.roles.some((r) => r.id === picked) ? picked : def ? roleToShow(shown, def) : "";
  const outdated = active && view.def && view.hash !== run!.hash;
  const [badge, dot] = run ? RUN_LOOK[run.state] : ["", ""];
  const edit = async () => {
    const slug = await api.flowEdit(view.project, view.id);
    // A new session was told about the workflow in its terminal.
    await openSession(slug, slug === view.author ? undefined : "term");
  };

  return (
    <>
      <main className="fl-main">
        <header className="fl-header">
          <div className="row overline">
            <Workflow size={14} aria-hidden="true" />
            Workflow · {view.projectName}
          </div>
          <div className="between wrap">
            <div className="row wrap fl-name">
              <Title view={view} flows={flows} runs={runs} onPick={onPick} />
              <span className={`badge ${badge}`} role="status">
                <span className={`dot ${dot}`} aria-hidden="true" />
                {run ? runTitle(run, tr) : tr("Jeszcze nie uruchomiony")}
              </span>
            </div>
            <div className="row wrap">
              {active && run!.state === "paused" && (
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => void perform(() => api.flowResume(run!.id))}>
                  <Play size={14} aria-hidden="true" />
                  {tr("Wznów")}
                </button>
              )}
              {active && run!.state !== "paused" && (
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => void perform(() => api.flowPause(run!.id))}>
                  <Pause size={14} aria-hidden="true" />
                  {tr("Wstrzymaj")}
                </button>
              )}
              {active && (
                <button type="button" className="btn-ghost fl-stop" disabled={busy} onClick={() => void perform(() => api.flowStop(run!.id))}>
                  <Square size={12} aria-hidden="true" />
                  {tr("Zatrzymaj")}
                </button>
              )}
              <button type="button" className={active ? "btn-primary" : "btn-ghost"} disabled={busy} onClick={() => void perform(edit)}>
                <MessageSquare size={14} aria-hidden="true" />
                {tr("Zmień słowami")}
              </button>
              {!active && view.def && (
                <button type="button" className="btn-primary" disabled={busy} onClick={() => void perform(() => api.flowRun(view.project, view.id, view.hash))}>
                  <Play size={14} aria-hidden="true" />
                  {run ? tr("Uruchom jeszcze raz") : tr("Uruchom teraz")}
                </button>
              )}
              {view.def && <FlowStart view={view} def={view.def} active={active} busy={busy} act={(work) => void perform(work)} />}
            </div>
          </div>
          {next ? (
            <div className="row wrap fl-note">
              <span>{tr("Oglądasz nową wersję. Sesje pracują jeszcze według poprzedniej.")}</span>
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void perform(() => api.flowApply(run!.id, next.hash)).then(() => setOpened(null))}>
                {tr("Zastosuj od następnego kroku")}
              </button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setOpened(null)}>
                {tr("Wróć do przebiegu")}
              </button>
            </div>
          ) : (
            outdated && (
              <div className="row wrap fl-note">
                <span className="muted">{tr("Ten workflow ma nowszą wersję.")}</span>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setOpened({ view, run: run!.id })}>
                  {tr("Zobacz nową wersję")}
                </button>
              </div>
            )
          )}
          {(next || !active) && <FlowWarnings list={(next ?? view).warnings} />}
          {view.error && (
            <p className="fl-error" role="alert">
              {tr("Nie da się odczytać tego workflow:")} {view.error}
            </p>
          )}
        </header>
        {def && (
          <>
            <section className="fl-stage dot-grid" aria-label={tr("Schemat workflow")}>
              {shown && <Progress run={shown} />}
              <FlowDiagram def={def} run={shown} selected={role} onPick={setPicked} now={now} />
            </section>
            <FlowPanel def={def} run={shown} role={role} git={git} now={now} onWrite={() => setTarget({ kind: "role", id: role })} onOpen={(slug) => void perform(() => openSession(slug))} />
            {shown && <Cases run={shown} />}
            {/* What the owner agrees to with the button above. */}
            {(next || !active) && <FlowRules def={def} git={git} />}
          </>
        )}
      </main>
      {run && <FlowBus run={run} target={target} setTarget={setTarget} onOpen={(slug) => void perform(() => openSession(slug))} />}
    </>
  );
}

/** The Workflow screen: one custom workflow, live. */
export function FlowScreen({ flow, project }: { flow?: string; project?: string }) {
  const tr = useTr();
  const { flows, runs, ready, error } = useFlows();
  const navigate = useNavigate();
  const order = useMemo(() => allFlows(flows, runs, tr), [flows, runs, tr]);
  const asked = flow ? order.find((f) => f.id === flow && (!project || f.project === project)) : undefined;
  // Once shown it stays, also when another workflow becomes the first of the list.
  const shown = useRef("");
  const view = asked ?? order.find((f) => flowKey(f) === shown.current) ?? order[0];
  shown.current = view ? flowKey(view) : "";
  return (
    <div className="scr stage-bg fl" data-flow={shown.current}>
      {error ? (
        <main className="fl-main">
          <p className="fl-error" role="alert">
            {tr("Nie udało się wczytać workflow:")} {error}
          </p>
        </main>
      ) : !ready ? (
        <main className="fl-main" aria-busy="true" />
      ) : view ? (
        <Flow key={flowKey(view)} view={view} run={runOf(view, runs)} flows={order} runs={runs} onPick={(f) => void navigate({ to: SCREEN_ROUTE.workflow, search: { flow: f.id, project: f.project } })} />
      ) : (
        <Empty />
      )}
    </div>
  );
}
