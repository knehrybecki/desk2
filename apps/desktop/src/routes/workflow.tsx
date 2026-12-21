import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  ExternalLink,
  Folder,
  GitMerge,
  Loader2,
  Pause,
  PauseCircle,
  Play,
  Plus,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import type { GateReport, WorkflowListItem, WorkflowStatusEvent } from "@desk2/protocol";
import { api, type GateChangedFile } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { AgentAvatar } from "@/components/AgentAvatar";
import { applyStatus, mergeList } from "./workflowModel";
import { normalizeProjectPath, rootPathOf } from "./sessionsModel";
import {
  extractPlan,
  managerWorkflow,
  managerWorkflowPath,
  managerWorkflowSafe,
  parseManagerPlan,
  plannerWorkflow,
  readManagerPlan,
  type ManagerPlan,
} from "./managerModel";
import "@/styles/manager.css";

const LIST = ["workflows"] as const;

const EXAMPLES_PL = [
  "Dodaj testy jednostkowe dla głównych modułów i napraw wykryte błędy",
  "Przeprowadź audyt kodu, usuń martwe pliki i popraw najpilniejsze błędy",
  "Uporządkuj obsługę błędów API i dodaj czytelne komunikaty w UI",
];

const EXAMPLES_EN = [
  "Add unit tests for the core modules and fix any bugs found",
  "Audit the codebase, remove dead code and fix the top issues",
  "Improve API error handling and add clear UI error states",
];

function copyText(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return Promise.resolve();
}

function planProgress(wf: WorkflowListItem, plan: ManagerPlan): { done: number; total: number } {
  let done = 0;
  for (const task of plan.tasks) {
    const worker = wf.nodes.find((n) => n.id === `task-${task.id}`);
    if (worker?.status === "completed") done += 1;
  }
  return { done, total: plan.tasks.length };
}

function StatusGlyph({ status }: { status: string }) {
  switch (status) {
    case "completed":
    case "done":
      return <CheckCircle2 size={15} className="kt-st-ok" aria-hidden="true" />;
    case "running":
      return <Loader2 size={15} className="kt-st-run kt-spin" aria-hidden="true" />;
    case "paused":
    case "waiting":
      return <PauseCircle size={15} className="kt-st-warn" aria-hidden="true" />;
    case "failed":
    case "rejected":
    case "stopped":
      return <AlertCircle size={15} className="kt-st-err" aria-hidden="true" />;
    default:
      return <Circle size={15} className="kt-st-idle" aria-hidden="true" />;
  }
}

function AutoAgentBadge({ agent, routeReason }: { agent: string; routeReason?: string }) {
  const lower = (routeReason ?? "").toLowerCase();
  const resolved =
    agent === "claude" || agent === "codex"
      ? agent
      : lower.includes("claude")
        ? "claude"
        : lower.includes("codex")
          ? "codex"
          : "auto";
  const label = resolved === "claude" ? "Claude" : resolved === "codex" ? "Codex" : "Auto";
  return (
    <span className="kt-agent-tag" title={routeReason || "Desk automatycznie dobiera model i konto"}>
      {resolved === "claude" || resolved === "codex" ? (
        <AgentAvatar id={resolved} size={14} className="kt-agent-av" />
      ) : (
        <Sparkles size={12} className="kt-auto-ic" aria-hidden="true" />
      )}
      <span>{label}</span>
    </span>
  );
}

/**
 * Zero-config Autopilot "Zadania" screen:
 * Type 1 goal -> Desk automatically splits it, picks models/accounts (Auto),
 * executes in isolated worktrees, cross-reviews, and lets you merge with 1 click.
 */
export function WorkflowView() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { lang } = usePrefs();
  const en = lang === "en";
  const { projects, sessions, activeSlug, workflowFocus, setWorkflowFocus } = useDesk();

  useEffect(() => {
    if (workflowFocus) setWorkflowFocus(null);
  }, [workflowFocus, setWorkflowFocus]);

  const roots = useMemo(() => projects.filter((p) => !p.worktreeOf), [projects]);
  const defaultProject = useMemo(() => {
    const active = sessions.find((s) => s.slug === activeSlug);
    const rootPath = active ? normalizeProjectPath(rootPathOf(active.path, projects)) : "";
    return roots.find((p) => normalizeProjectPath(p.path) === rootPath) ?? roots[0];
  }, [roots, sessions, projects, activeSlug]);

  const [pickedProjectPath, setPickedProjectPath] = useState("");
  const project = useMemo(() => {
    if (pickedProjectPath) {
      const hit = roots.find((p) => normalizeProjectPath(p.path) === normalizeProjectPath(pickedProjectPath));
      if (hit) return hit;
    }
    return defaultProject;
  }, [pickedProjectPath, roots, defaultProject]);

  const projectPath = project?.path ?? "";

  const seenStatus = useRef(new Map<string, number>());
  const { data: all = [], error: loadError } = useQuery({
    queryKey: LIST,
    retry: false,
    queryFn: async () => mergeList(await api.workflowList(), qc.getQueryData<WorkflowListItem[]>(LIST), seenStatus.current),
  });

  useEffect(() => {
    if (loadError) toast(String(loadError));
  }, [loadError, toast]);

  useEffect(() => {
    let dead = false;
    let off: (() => void) | null = null;
    void api
      .onWorkflowStatus((e: WorkflowStatusEvent) =>
        qc.setQueryData<WorkflowListItem[]>(LIST, (cur) => applyStatus(cur, e, seenStatus.current)),
      )
      .then((fn) => {
        if (dead) fn();
        else off = fn;
      });
    return () => {
      dead = true;
      off?.();
    };
  }, [qc]);

  const plans = useMemo(() => {
    const target = projectPath ? normalizeProjectPath(projectPath) : "";
    const filtered = all.filter((w) => {
      if (!readManagerPlan(w)) return false;
      if (!target) return true;
      return normalizeProjectPath(w.projectPath) === target;
    });
    return [...filtered].sort((a, b) => {
      const rank = (s: string) => (s === "running" ? 0 : s === "paused" ? 1 : s === "idle" ? 2 : 3);
      return rank(a.runState) - rank(b.runState);
    });
  }, [all, projectPath]);

  const [selectedId, setSelectedId] = useState("");
  const [creating, setCreating] = useState(false);
  const [goal, setGoal] = useState("");
  const [plannerId, setPlannerId] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  const [gate, setGate] = useState<GateReport | null>(null);
  const [changed, setChanged] = useState<GateChangedFile[] | null>(null);
  const [armed, setArmed] = useState(false);

  const active = creating ? undefined : plans.find((w) => w.id === selectedId) ?? plans[0];
  const activePlan = active ? readManagerPlan(active) : null;
  const safe = Boolean(active && managerWorkflowSafe(active));

  useEffect(() => {
    setExpandedTaskId(null);
  }, [active?.id]);

  const refresh = () => qc.invalidateQueries({ queryKey: LIST });

  const perform = (work: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    void work()
      .catch((e) => toast(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        pending.current = false;
        setBusy(false);
      });
  };

  // 1-click autopilot: split goal -> save -> start automatically!
  const startAutopilot = () =>
    perform(async () => {
      if (!projectPath) throw new Error(en ? "Select a project first." : "Najpierw wybierz projekt.");
      const wf = plannerWorkflow(goal, `manager-goal-${crypto.randomUUID()}`, projectPath);
      await api.workflowSave(wf);
      await refresh();
      await api.workflowRun(wf.id);
      setPlannerId(wf.id);
    });

  const cancelPlanner = () =>
    perform(async () => {
      if (!plannerId) return;
      const id = plannerId;
      setPlannerId("");
      await api.workflowStop(id).catch(() => {});
      await api.workflowDelete(id).catch(() => []);
      await refresh();
    });

  // When planner finishes, immediately create the plan AND launch all agents automatically
  useEffect(() => {
    const wf = all.find((w) => w.id === plannerId);
    if (!plannerId || !wf || !["done", "failed", "stopped"].includes(wf.runState)) return;
    setPlannerId("");
    void (async () => {
      try {
        if (wf.runState !== "done") throw new Error(wf.nodes[0]?.summary || (en ? "Planner did not finish." : "Nie udało się zaplanować zadania."));
        const out = await api.workflowNodeOutput(wf.id, "planner");
        if (!out) throw new Error(en ? "Planner returned an empty plan." : "Kierownik zwrócił pusty plan.");
        const text = extractPlan(out);
        const parsed = parseManagerPlan(text);
        const saved = managerWorkflow(parsed, `manager-${crypto.randomUUID()}`, wf.projectPath);
        await api.workflowSave(saved);
        await api.workflowDelete(wf.id).catch(() => []);
        await api.workflowRun(saved.id);
        await refresh();
        setGoal("");
        setCreating(false);
        setSelectedId(saved.id);
        toast(en ? `Started ${parsed.tasks.length} tasks automatically.` : `Uruchomiono automatycznie ${parsed.tasks.length} zadań.`);
      } catch (e) {
        toast(`${en ? "Could not start task" : "Nie udało się uruchomić zadania"}: ${e instanceof Error ? e.message : String(e)}`);
        await api.workflowDelete(wf.id).catch(() => []);
        await refresh();
      }
    })();
  }, [all, plannerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const deletePlan = (wf: WorkflowListItem) =>
    perform(async () => {
      if (wf.runState === "running" || wf.runState === "paused") {
        await api.workflowStop(wf.id).catch(() => {});
      }
      await api.workflowDelete(wf.id);
      await refresh();
      if (selectedId === wf.id) setSelectedId("");
      toast(en ? "Task deleted." : "Usunięto zadanie.");
    });

  const runPlan = () =>
    perform(async () => {
      if (!active || !safe || !["idle", "paused"].includes(active.runState)) return;
      await api.workflowRun(active.id);
      await refresh();
    });

  const pausePlan = () =>
    perform(async () => {
      if (!active || active.runState !== "running") return;
      await api.workflowPause(active.id);
      await refresh();
    });

  const stopPlan = () =>
    perform(async () => {
      if (!active || !["running", "paused"].includes(active.runState)) return;
      await api.workflowStop(active.id);
      await refresh();
    });

  useEffect(() => {
    if (!active) {
      setGate(null);
      return;
    }
    let dead = false;
    const poll = () =>
      api
        .managerGateStatus(active.id)
        .then((r) => {
          if (!dead) setGate(r);
        })
        .catch(() => {});
    void poll();
    const timer = setInterval(poll, 2500);
    return () => {
      dead = true;
      clearInterval(timer);
    };
  }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const hasReviewed = Boolean(active?.nodes.some((n) => n.reviews && n.status === "completed"));
  const gateReady = Boolean(active && ["done", "failed", "stopped"].includes(active.runState) && hasReviewed && (!gate || gate.finished));

  useEffect(() => {
    setArmed(false);
    if (!active || !gateReady) {
      setChanged(null);
      return;
    }
    let dead = false;
    setChanged(null);
    api
      .managerGatePreview(active.id)
      .then((r) => {
        if (!dead) setChanged(r);
      })
      .catch(() => {
        if (!dead) setChanged(null);
      });
    return () => {
      dead = true;
    };
  }, [active?.id, gateReady, gate?.finished]); // eslint-disable-line react-hooks/exhaustive-deps

  const startGate = () =>
    perform(async () => {
      if (!active || changed === null) return;
      if (changed.length > 0 && !armed) {
        setArmed(true);
        return;
      }
      if (gate?.finished) await api.managerGateReset(active.id);
      await api.managerGateStart(active.id, changed.length > 0);
      setGate(await api.managerGateStatus(active.id));
    });

  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });

  const statusText = (st: string) => {
    const map: Record<string, string> = en
      ? {
          idle: "Ready",
          pending: "Queued",
          running: "Working",
          completed: "Done",
          done: "Done",
          waiting: "Queued",
          paused: "Paused",
          failed: "Failed",
          stopped: "Stopped",
          rejected: "Rejected",
        }
      : {
          idle: "Gotowe",
          pending: "W kolejce",
          running: "Pracuje",
          completed: "Gotowe",
          done: "Gotowe",
          waiting: "W kolejce",
          paused: "Wstrzymane",
          failed: "Błąd",
          stopped: "Zatrzymane",
          rejected: "Odrzucone",
        };
    return map[st] ?? st;
  };

  const progress = active && activePlan ? planProgress(active, activePlan) : null;
  const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  const verdictLabel = (v: string) =>
    v === "works"
      ? en
        ? "Everything works"
        : "Wszystko działa"
      : v === "partial"
        ? en
          ? "Partially complete"
          : "Częściowo gotowe"
        : en
          ? "Needs fixes"
          : "Wymaga poprawek";

  const stepStateLabel = (s: string) =>
    (en
      ? { pending: "waiting", running: "running", passed: "passed", failed: "failed", skipped: "skipped" }
      : { pending: "czeka", running: "trwa", passed: "ok", failed: "błąd", skipped: "pominięty" })[s] ?? s;

  return (
    <div className="kt-shell">
      <aside className="kt-side" aria-label={en ? "Tasks" : "Lista zadań"}>
        <div className="kt-side-head">
          <span className="kt-side-title">{en ? "Tasks" : "Zadania"}</span>
          <button
            type="button"
            className="kt-new-btn"
            onClick={() => setCreating(true)}
            title={en ? "New task" : "Nowe zadanie"}
          >
            <Plus size={14} aria-hidden="true" />
            <span>{en ? "New" : "Nowe"}</span>
          </button>
        </div>

        {roots.length > 0 && (
          <div className="kt-proj-wrap">
            <Folder size={13} className="kt-proj-ic" aria-hidden="true" />
            {roots.length > 1 ? (
              <select
                className="kt-proj-select"
                aria-label={en ? "Project" : "Projekt"}
                value={project?.path ?? ""}
                onChange={(e) => {
                  setPickedProjectPath(e.target.value);
                  setSelectedId("");
                }}
              >
                {roots.map((r) => (
                  <option key={r.path} value={r.path}>
                    {r.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="kt-proj-name clip">{project?.name}</span>
            )}
          </div>
        )}

        <div className="kt-side-list" role="list">
          {plannerId && (
            <div className="kt-plan-row is-planning">
              <Loader2 size={14} className="kt-st-run kt-spin" aria-hidden="true" />
              <span className="kt-plan-name clip">{en ? "Planning & starting…" : "Planuję i uruchamiam…"}</span>
            </div>
          )}

          {plans.map((wf) => {
            const p = readManagerPlan(wf);
            if (!p) return null;
            const prog = planProgress(wf, p);
            const isActive = !creating && active?.id === wf.id;
            return (
              <div
                key={wf.id}
                role="listitem"
                className={`kt-plan-row${isActive ? " is-active" : ""}`}
                onClick={() => {
                  setCreating(false);
                  setSelectedId(wf.id);
                }}
              >
                <StatusGlyph status={wf.runState} />
                <span className="kt-plan-name clip" title={wf.name}>
                  {wf.name}
                </span>
                <span className="kt-plan-count mono">
                  {prog.done}/{prog.total}
                </span>
                <button
                  type="button"
                  className="kt-plan-del"
                  aria-label={en ? `Delete ${wf.name}` : `Usuń ${wf.name}`}
                  title={en ? "Delete" : "Usuń"}
                  onClick={(e) => {
                    e.stopPropagation();
                    deletePlan(wf);
                  }}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              </div>
            );
          })}

          {plans.length === 0 && !plannerId && (
            <p className="kt-side-empty">
              {en ? "No tasks for this project yet." : "Brak jeszcze zadań dla tego projektu."}
            </p>
          )}
        </div>
      </aside>

      <main className="kt-main">
        {!active || !activePlan ? (
          <div className="kt-hero">
            <div className="kt-hero-head">
              <div className="kt-hero-badge">
                <Sparkles size={13} aria-hidden="true" />
                <span>{en ? "Auto" : "Autopilot"}</span>
              </div>
              <h1 className="kt-hero-title">
                {en ? "Tell Desk what to build" : "Powiedz Desk, co ma zrobić"}
              </h1>
              <p className="kt-hero-sub">
                {en
                  ? "Desk splits your goal into tasks, picks the best available agents automatically, and runs everything in the background."
                  : "Wpisz cel jednym zdaniem. Desk sam rozbije go na kroki, dobierze dostępne modele i wykona wszystko w tle."}
              </p>
            </div>

            {!projectPath ? (
              <div className="kt-no-proj">
                <p>{en ? "Add a project first so Desk knows which repository to work in." : "Najpierw dodaj projekt, żeby Desk wiedział, w którym repozytorium pracować."}</p>
                <button type="button" className="btn-primary" onClick={() => go("sesje")}>
                  {en ? "Open Sessions" : "Przejdź do Sesji"}
                </button>
              </div>
            ) : (
              <>
                <div className="kt-composer">
                  <textarea
                    className="kt-composer-input"
                    rows={4}
                    maxLength={4000}
                    disabled={Boolean(plannerId)}
                    placeholder={
                      en
                        ? "e.g. Add Google OAuth login, protect API routes, and write unit tests…"
                        : "Np. Dodaj logowanie OAuth, zabezpiecz endpointy i dopisz testy jednostkowe…"
                    }
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && goal.trim() && !busy && !plannerId) {
                        e.preventDefault();
                        startAutopilot();
                      }
                    }}
                  />
                  <div className="kt-composer-bar">
                    <span className="kt-composer-proj">
                      <Folder size={13} aria-hidden="true" />
                      <span>{project?.name}</span>
                    </span>
                    <div className="kt-composer-actions">
                      {plannerId ? (
                        <>
                          <button type="button" className="btn-ghost btn-sm" onClick={cancelPlanner}>
                            {en ? "Cancel" : "Anuluj"}
                          </button>
                          <button type="button" className="btn-primary btn-sm" disabled>
                            <Loader2 size={13} className="kt-spin" aria-hidden="true" />
                            <span>{en ? "Starting…" : "Planuję i odpalam…"}</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          disabled={busy || !goal.trim()}
                          onClick={startAutopilot}
                        >
                          <Sparkles size={13} aria-hidden="true" />
                          <span>{en ? "Run automatically" : "Wykonaj"}</span>
                          <kbd className="kt-kbd">⌘↵</kbd>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="kt-examples" aria-label={en ? "Examples" : "Przykłady"}>
                  {(en ? EXAMPLES_EN : EXAMPLES_PL).map((ex) => (
                    <button
                      key={ex}
                      type="button"
                      className="kt-example-chip"
                      disabled={Boolean(plannerId)}
                      onClick={() => setGoal(ex)}
                    >
                      {ex}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="kt-plan">
            <header className="kt-plan-head">
              <div className="kt-plan-head-left">
                <h1 className="kt-plan-title">{activePlan.title}</h1>
                <div className="kt-plan-meta">
                  <span className={`kt-badge kt-badge--${active.runState}`}>
                    <StatusGlyph status={active.runState} />
                    <span>{statusText(active.runState)}</span>
                    {progress && progress.total > 0 && (
                      <span className="mono">
                        · {progress.done}/{progress.total}
                      </span>
                    )}
                  </span>
                  <span className="kt-plan-meta-sep">·</span>
                  <span className="kt-plan-meta-proj">
                    <Folder size={12} aria-hidden="true" />
                    <span>{project?.name}</span>
                  </span>
                </div>
              </div>

              <div className="kt-plan-actions">
                {active.runState === "idle" && (
                  <button type="button" className="btn-primary btn-sm" disabled={busy || !safe} onClick={runPlan}>
                    <Play size={13} aria-hidden="true" />
                    <span>{en ? "Start" : "Uruchom"}</span>
                  </button>
                )}

                {active.runState === "running" && (
                  <>
                    <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={pausePlan}>
                      <Pause size={13} aria-hidden="true" />
                      <span>{en ? "Pause" : "Pauza"}</span>
                    </button>
                    <button type="button" className="btn-ghost btn-sm kt-btn-danger" disabled={busy} onClick={stopPlan}>
                      <Square size={12} aria-hidden="true" />
                      <span>{en ? "Stop" : "Zatrzymaj"}</span>
                    </button>
                  </>
                )}

                {active.runState === "paused" && (
                  <>
                    <button type="button" className="btn-primary btn-sm" disabled={busy || !safe} onClick={runPlan}>
                      <Play size={13} aria-hidden="true" />
                      <span>{en ? "Resume" : "Wznów"}</span>
                    </button>
                    <button type="button" className="btn-ghost btn-sm kt-btn-danger" disabled={busy} onClick={stopPlan}>
                      <Square size={12} aria-hidden="true" />
                      <span>{en ? "Stop" : "Zatrzymaj"}</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  className="btn-ghost btn-sm kt-icon-only"
                  disabled={busy}
                  title={en ? "Delete task" : "Usuń zadanie"}
                  aria-label={en ? "Delete task" : "Usuń zadanie"}
                  onClick={() => deletePlan(active)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </div>
            </header>

            <div className="kt-progress-track" aria-hidden="true">
              <div
                className={`kt-progress-fill kt-progress-fill--${active.runState}`}
                style={{ width: `${Math.max(pct, active.runState === "running" ? 8 : 0)}%` }}
              />
            </div>

            {!safe && (
              <div className="kt-alert" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>
                  {en
                    ? "This task was modified externally and cannot be started here for safety."
                    : "To zadanie zostało zmienione zewnętrznie i ze względów bezpieczeństwa nie można go tu uruchomić."}
                </span>
              </div>
            )}

            <section className="kt-list" aria-label={en ? "Steps" : "Lista kroków"}>
              {activePlan.tasks.map((task, idx) => {
                const worker = active.nodes.find((n) => n.id === `task-${task.id}`);
                const reviewer = active.nodes.find((n) => n.id === `review-${task.id}`);
                const workerStatus = worker?.status ?? "pending";
                const isExpanded = expandedTaskId === task.id;
                const worktreePath = managerWorkflowPath(active, task.id);

                const subtitle = (() => {
                  if (workerStatus === "running") {
                    return worker?.routeReason || (en ? "Working automatically in background…" : "Pracuje automatycznie w tle…");
                  }
                  if (reviewer && reviewer.status !== "pending") {
                    return `${en ? "Review" : "Recenzja"}: ${statusText(reviewer.status)}`;
                  }
                  return task.description || statusText(workerStatus);
                })();

                return (
                  <div key={task.id} className={`kt-item${isExpanded ? " is-open" : ""}`}>
                    <div
                      className="kt-row"
                      role="button"
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedTaskId(isExpanded ? null : task.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpandedTaskId(isExpanded ? null : task.id);
                        }
                      }}
                    >
                      <span className="kt-row-status">
                        <StatusGlyph status={workerStatus} />
                      </span>
                      <span className="kt-row-num mono">{idx + 1}</span>
                      <div className="kt-row-body">
                        <div className="kt-row-title clip">{task.title}</div>
                        <div className="kt-row-sub clip">{subtitle}</div>
                      </div>

                      <div className="kt-row-controls">
                        <AutoAgentBadge agent={worker?.agent ?? task.agent} routeReason={worker?.routeReason} />
                        <span className="kt-chev" aria-hidden="true">
                          {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </span>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="kt-drawer">
                        <div className="kt-detail">
                          {task.description && <p className="kt-detail-desc">{task.description}</p>}

                          <div className="kt-detail-block">
                            <span className="kt-detail-lbl">{en ? "Done when" : "Kryteria odbioru"}</span>
                            <ul className="kt-criteria">
                              {task.doneWhen.map((c, i) => (
                                <li key={i}>{c}</li>
                              ))}
                            </ul>
                          </div>

                          <div className="kt-detail-path-row">
                            <span className="mono kt-detail-path clip" title={worktreePath}>
                              {worktreePath}
                            </span>
                            <button
                              type="button"
                              className="btn-ghost btn-sm"
                              onClick={() => {
                                void copyText(worktreePath).then(() => toast(en ? "Copied path." : "Skopiowano ścieżkę."));
                              }}
                            >
                              <Copy size={12} aria-hidden="true" />
                              <span>{en ? "Copy" : "Kopiuj"}</span>
                            </button>
                            <button type="button" className="btn-ghost btn-sm" onClick={() => go("sesje")}>
                              <ExternalLink size={12} aria-hidden="true" />
                              <span>{en ? "Sessions" : "Sesje"}</span>
                            </button>
                          </div>

                          {worker?.summary && (
                            <div className="kt-detail-block">
                              <span className="kt-detail-lbl">{en ? "Agent report" : "Raport agenta"}</span>
                              <pre className="kt-pre">{worker.summary}</pre>
                            </div>
                          )}

                          {reviewer?.summary && (
                            <div className="kt-detail-block">
                              <span className="kt-detail-lbl">
                                {en ? "Auto-review" : "Automatyczna recenzja"} · {statusText(reviewer.status)}
                              </span>
                              <pre className="kt-pre">{reviewer.summary}</pre>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </section>

            {(gateReady || gate) && (
              <section className="kt-gate" aria-label={en ? "Verify and merge" : "Weryfikacja i scalenie"}>
                <div className="kt-gate-head">
                  <div className="kt-gate-title-wrap">
                    <GitMerge size={16} aria-hidden="true" />
                    <div>
                      <h2 className="kt-gate-title">
                        {en ? "Verify & merge changes" : "Sprawdź i scal zmiany"}
                      </h2>
                      <p className="kt-gate-sub">
                        {en
                          ? "Runs build and tests before merging into your workspace."
                          : "Uruchamia testy i build na gałęzi tymczasowej — Twoja główna gałąź pozostaje bezpieczna."}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={busy || !gateReady || changed === null}
                    onClick={startGate}
                  >
                    {gate && !gate.finished ? (
                      <>
                        <Loader2 size={13} className="kt-spin" aria-hidden="true" />
                        <span>{en ? "Checking…" : "Sprawdzam…"}</span>
                      </>
                    ) : armed ? (
                      <span>{en ? "Confirm build changes" : "Potwierdź pliki budowania"}</span>
                    ) : gate?.finished ? (
                      <span>{en ? "Re-verify" : "Sprawdź ponownie"}</span>
                    ) : (
                      <span>{en ? "Verify & merge" : "Zweryfikuj i scal"}</span>
                    )}
                  </button>
                </div>

                {gateReady && changed !== null && changed.length > 0 && (
                  <div className="kt-gate-warn" role="alert">
                    <p>
                      {en
                        ? "Agents modified build/config files. Review the diff below before confirming:"
                        : "Agenci zmienili pliki budowania/konfiguracji. Przejrzyj diff poniżej przed potwierdzeniem:"}
                    </p>
                    {changed.map((f) => (
                      <details key={`${f.branch}:${f.path}`} open>
                        <summary className="mono">
                          {f.branch}: {f.path}
                        </summary>
                        <pre className="kt-pre">{f.diff}</pre>
                      </details>
                    ))}
                  </div>
                )}

                {gate && (
                  <div className="kt-gate-body">
                    {gate.verdict && (
                      <div className={`kt-verdict kt-verdict--${gate.verdict}`} role="status">
                        {verdictLabel(gate.verdict)}
                      </div>
                    )}
                    {gate.note && <p className="kt-gate-note">{gate.note}</p>}
                    {gate.merged.length > 0 && (
                      <p className="kt-gate-meta">
                        <strong>{en ? "Merged:" : "Scalone gałęzie:"}</strong> {gate.merged.join(", ")}
                      </p>
                    )}
                    {gate.conflicts.length > 0 && (
                      <p className="kt-gate-conflict" role="alert">
                        <strong>{en ? "Conflicts:" : "Konflikty:"}</strong> {gate.conflicts.join("; ")}
                      </p>
                    )}
                    {gate.steps.length > 0 && (
                      <ul className="kt-gate-steps">
                        {gate.steps.map((s) => (
                          <li key={s.name}>
                            <div className="kt-gate-step-row">
                              <span className="mono">{s.name}</span>
                              <span className={`kt-step-st kt-step-st--${s.state}`}>{stepStateLabel(s.state)}</span>
                            </div>
                            {s.output && s.state === "failed" && <pre className="kt-pre">{s.output}</pre>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
