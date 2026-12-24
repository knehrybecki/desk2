import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Account, AccountUsage, GateReport, WorkflowListItem } from "@desk2/protocol";
import { api, type GateChangedFile } from "@/lib/api";
import { usePrefs } from "@/state/prefs";
import { managerPl, managerEn } from "@/i18n/manager";
import { assignManagerTask, DESK_PLAN, extractPlan, managerEditable, managerUsage, managerWorkflow, managerWorkflowPath, managerWorkflowSafe, moveManagerTask, nightlyDeskAudit, parseManagerPlan, plannerWorkflow, readManagerPlan, type ManagerPlan } from "./managerModel";
import "@/styles/manager.css";

interface Props {
  projectPath: string;
  workflows: WorkflowListItem[];
  accounts: Account[];
  selectedId: string;
  select: (id: string) => void;
  graph: () => void;
  toast: (text: string) => void;
}

/** Reads the existing orchestrator state. Mutations only originate in explicit owner actions. */
export function ManagerPanel({ projectPath, workflows, accounts, selectedId, select, graph, toast }: Props) {
  const { lang } = usePrefs();
  const t = lang === "en" ? managerEn : managerPl;
  const qc = useQueryClient();
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [usage, setUsage] = useState<AccountUsage[]>([]);
  const [usageAt, setUsageAt] = useState("");
  const [goal, setGoal] = useState("");
  const [plannerId, setPlannerId] = useState("");
  const [gate, setGate] = useState<GateReport | null>(null);
  const [changed, setChanged] = useState<GateChangedFile[] | null>(null);
  const [armed, setArmed] = useState(false);
  const plans = useMemo(() => workflows.filter(w => readManagerPlan(w)), [workflows]);
  const active = plans.find(w => w.id === selectedId) ?? plans[0];
  const plan = active ? readManagerPlan(active) : null;
  const editable = Boolean(active && managerEditable(active) && managerWorkflowSafe(active));
  const safe = Boolean(active && managerWorkflowSafe(active));
  const statusLabels: Record<string, string> = {
    pending: t.pending, running: t.running, completed: t.completed, waiting: t.wait,
    paused: t.paused, failed: t.failed, stopped: t.stopped, rejected: t.rejected,
  };
  const status = (value: string) => statusLabels[value] ?? value;
  const perform = (work: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    void work().catch(e => toast(e instanceof Error ? e.message : t.requestFailed)).finally(() => {
      pending.current = false; setBusy(false);
    });
  };
  const refresh = () => qc.invalidateQueries({ queryKey: ["workflows"] });
  const saveNew = () => perform(async () => {
    if (!projectPath) throw new Error(t.noProject);
    const parsed = parseManagerPlan(source);
    const wf = managerWorkflow(parsed, `manager-${crypto.randomUUID()}`, projectPath);
    await api.workflowSave(wf);
    await refresh(); select(wf.id); setSource(""); toast(t.saved);
  });
  const changePlan = (update: (plan: ManagerPlan) => ManagerPlan) => perform(async () => {
    if (!active || !plan || !editable) return;
    await api.workflowSave(managerWorkflow(update(plan), active.id, projectPath));
    await refresh();
  });
  // Before the first run the plan itself changes; during a run the engine moves the step.
  const setExecutor = (taskId: string, agent: string, accountId: string) => {
    if (editable) return changePlan(p => assignManagerTask(p, taskId, agent, accountId));
    perform(async () => {
      if (!active) return;
      try { await api.workflowReassign(active.id, `task-${taskId}`, agent, agent === "auto" ? "" : accountId); }
      catch (e) { throw new Error(`${t.reassignFailed}: ${e instanceof Error ? e.message : String(e)}`); }
      await refresh();
    });
  };
  const startPlanner = () => perform(async () => {
    if (!projectPath) throw new Error(t.noProject);
    const wf = plannerWorkflow(goal, `manager-goal-${crypto.randomUUID()}`, projectPath);
    await api.workflowSave(wf); await refresh();
    await api.workflowRun(wf.id); setPlannerId(wf.id); toast(t.planning);
  });
  // The planner is a one-step workflow: when it ends, its answer becomes the plan text to review.
  useEffect(() => {
    const wf = workflows.find(w => w.id === plannerId);
    if (!plannerId || !wf || !["done", "failed", "stopped"].includes(wf.runState)) return;
    setPlannerId("");
    void (async () => {
      try {
        if (wf.runState !== "done") throw new Error(wf.nodes[0]?.summary || t.noOutput);
        const out = await api.workflowNodeOutput(wf.id, "planner");
        if (!out) throw new Error(t.noOutput);
        const text = extractPlan(out); parseManagerPlan(text);
        setSource(text); toast(t.planReady);
      } catch (e) { toast(`${t.plannerFailed}: ${e instanceof Error ? e.message : String(e)}`); }
      await api.workflowDelete(wf.id).catch(() => []);
      await refresh();
    })();
  }, [workflows, plannerId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!active) { setGate(null); return; }
    let dead = false;
    const poll = () => api.managerGateStatus(active.id).then(r => { if (!dead) setGate(r); }).catch(() => {});
    void poll();
    const timer = setInterval(poll, 2000);
    return () => { dead = true; clearInterval(timer); };
  }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const gateReady = Boolean(active && ["done", "failed", "stopped"].includes(active.runState) && (!gate || gate.finished));
  useEffect(() => {
    setArmed(false);
    if (!active || !gateReady) { setChanged(null); return; }
    let dead = false;
    setChanged(null);
    api.managerGatePreview(active.id).then(r => { if (!dead) setChanged(r); }).catch(() => { if (!dead) setChanged(null); });
    return () => { dead = true; };
  }, [active?.id, gateReady, gate?.finished]); // eslint-disable-line react-hooks/exhaustive-deps
  const gateStart = () => perform(async () => {
    if (!active || changed === null) return;
    // Build files changed by the agents run code: the owner confirms twice, after seeing the diff.
    if (changed.length > 0 && !armed) { setArmed(true); return; }
    if (gate?.finished) await api.managerGateReset(active.id);
    await api.managerGateStart(active.id, changed.length > 0);
    setGate(await api.managerGateStatus(active.id));
  });
  const run = () => perform(async () => {
    if (!active || !safe || !["idle", "paused"].includes(active.runState)) return;
    select(active.id); await api.workflowRun(active.id); await refresh();
  });
  const pause = () => perform(async () => {
    if (!active || active.runState !== "running") return;
    await api.workflowPause(active.id); await refresh();
  });
  const stop = () => perform(async () => {
    if (!active || !["running", "paused"].includes(active.runState)) return;
    await api.workflowStop(active.id); await refresh();
  });
  const readUsage = () => perform(async () => {
    // An error invalidates the displayed snapshot; it never looks like unused quota.
    setUsage([]); setUsageAt("");
    setUsage(await api.accountsUsage(["claude", "codex"]));
    setUsageAt(new Date().toLocaleTimeString(lang));
  });
  // Limits that are on the screen stay fresh. A failed question keeps them, with the time they come from.
  const usageShown = Boolean(usageAt);
  useEffect(() => {
    if (!usageShown) return;
    let dead = false;
    const timer = setInterval(() => void api.accountsUsage(["claude", "codex"]).then((read) => {
      if (dead) return;
      setUsage(read); setUsageAt(new Date().toLocaleTimeString(lang));
    }).catch(() => {}), 60_000);
    return () => { dead = true; clearInterval(timer); };
  }, [usageShown, lang]);
  const audit = () => perform(async () => {
    if (!projectPath) throw new Error(t.noProject);
    const spec = nightlyDeskAudit(projectPath);
    const existing = (await api.automationsList()).find(b => b.projectPath === projectPath && b.name === spec.name);
    if (existing) { toast(t.auditExists); return; }
    await api.automationsCreate(spec);
    toast(t.auditSaved);
  });
  const stepLabels = { pending: t.stepPending, running: t.stepRunning, passed: t.stepPassed, failed: t.stepFailed, skipped: t.stepSkipped };
  const verdictLabels = { works: t.verdictWorks, partial: t.verdictPartial, none: t.verdictNone };
  const hasReviewed = Boolean(active?.nodes.some(n => n.reviews && n.status === "completed"));
  const canGate = Boolean(active && ["done", "failed", "stopped"].includes(active.runState) && hasReviewed && (!gate || gate.finished));

  return <section className="manager wf" aria-label={t.title}>
    <header className="manager-header">
      <h2>{t.title}</h2>
      <p className="mono manager-path">{projectPath || t.noProject}</p>
      <p>{t.boundary}</p>
      <p className="muted">{t.limited}</p>
      <div className="row wrap">
        <label className="lbl">{t.plans}
          <select className="field" value={active?.id ?? ""} onChange={e => select(e.target.value)} disabled={busy || !plans.length}>
            {!plans.length && <option value="">{t.empty}</option>}
            {plans.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
        <button className="btn-ghost" onClick={() => { if (active) select(active.id); graph(); }}>{t.graph}</button>
        <button className="btn-ghost" disabled={busy} onClick={readUsage}>{t.usage}</button>
        {usageAt && <span className="muted">{t.usageSnapshot}: {usageAt}</span>}
      </div>
    </header>

    <section className="manager-section"><h3>{t.goal}</h3>
      <p className="muted">{t.goalHint}</p>
      <label className="lbl">{t.goal}<textarea className="field manager-goal" value={goal} onChange={e => setGoal(e.target.value)} maxLength={4000} /></label>
      <div className="row wrap">
        <button className="btn-primary" disabled={busy || !projectPath || !goal.trim() || Boolean(plannerId)} onClick={startPlanner}>{plannerId ? t.planning : t.split}</button>
      </div>
    </section>

    <details className="manager-section" open={!active}>
      <summary>{t.create}</summary>
      <label className="lbl">{t.source}<textarea className="field manager-source" value={source} onChange={e => setSource(e.target.value)} maxLength={65_536} /></label>
      <p className="muted">{t.format}</p>
      <div className="row wrap">
        <button className="btn-ghost" disabled={busy} onClick={() => setSource(DESK_PLAN)}>{t.template}</button>
        <button className="btn-primary" disabled={busy || !projectPath || !source.trim()} onClick={saveNew}>{t.save}</button>
      </div>
    </details>

    {active && plan && <div className="manager-section">
      {!safe && <p role="alert">{t.safety}</p>}
      <div className="row wrap">
        <button className="btn-primary" disabled={busy || !safe || !["idle", "paused"].includes(active.runState)} onClick={run}>{active.runState === "paused" ? t.resume : t.run}</button>
        <button className="btn-ghost" disabled={busy || active.runState !== "running"} onClick={pause}>{t.pause}</button>
        <button className="btn-ghost" disabled={busy || !["running", "paused"].includes(active.runState)} onClick={stop}>{t.stop}</button>
      </div>
      <p className="muted">{t.handoffInfo}</p>
      <ol className="manager-tree">
        {plan.tasks.map((task, index) => {
          const worker = active.nodes.find(n => n.id === `task-${task.id}`);
          const reviewer = active.nodes.find(n => n.id === `review-${task.id}`);
          const agent = worker?.agent ?? task.agent, accountId = worker?.accountId ?? task.accountId;
          const account = accountId ? accounts.find(a => a.id === accountId && a.agent === agent) : accounts.find(a => a.agent === agent && a.isDefault);
          const used = agent === "auto" ? null : managerUsage(account?.id ?? "", usage);
          const live = ["running", "paused"].includes(active.runState) && ["pending", "waiting", "running", "paused"].includes(worker?.status ?? "");
          const canSwitch = !busy && safe && (editable || live);
          return <li key={task.id} className="manager-task surface">
            <div className="between wrap"><h3>{index + 1}. {task.title}</h3><span role="status">{status(worker?.status ?? "pending")}</span></div>
            {task.description && <p>{task.description}</p>}
            {task.dependsOn.length > 0 && <p className="muted">{t.dependencies}: {task.dependsOn.join(", ")}</p>}
            <strong>{t.criteria}</strong><ul>{task.doneWhen.map((criterion, i) => <li key={i}>{criterion}</li>)}</ul>
            <div className="row wrap">
              <label className="lbl">{t.worker}<select className="field" value={agent} disabled={!canSwitch} onChange={e => setExecutor(task.id, e.target.value, "")}>
                <option value="auto">{t.autoLabel}</option><option value="claude">Claude</option><option value="codex">Codex</option>
              </select></label>
              {agent !== "auto" && <label className="lbl">{t.account}<select className="field" value={accountId} disabled={!canSwitch} onChange={e => setExecutor(task.id, agent, e.target.value)}>
                <option value="">{t.default}</option>
                {accountId && !accounts.some(a => a.id === accountId) && <option value={accountId}>{accountId}</option>}
                {accounts.filter(a => a.agent === agent).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select></label>}
              <span className="muted">{used === null ? t.usageUnknown : `${t.usageUsed}: ${used}%`}</span>
              <button className="btn-ghost" disabled={busy || !editable || index === 0} onClick={() => changePlan(p => moveManagerTask(p, task.id, -1))}>{t.up}</button>
              <button className="btn-ghost" disabled={busy || !editable || index === plan.tasks.length - 1} onClick={() => changePlan(p => moveManagerTask(p, task.id, 1))}>{t.down}</button>
            </div>
            {worker?.routeReason && <p className="muted">{t.executor}: {worker.routeReason}</p>}
            {live && <p className="muted">{t.reassignNote}</p>}
            <p className="mono manager-path">{t.worktree}: {managerWorkflowPath(active, task.id)}</p>
            <details><summary>{t.summary}</summary><pre>{worker?.summary || t.noSummary}</pre></details>
            <details><summary>{t.review}: {reviewer?.routeReason || (reviewer?.agent === "auto" ? t.autoLabel : reviewer?.agent) || ""} · {status(reviewer?.status ?? "pending")}</summary><pre>{reviewer?.summary || t.noSummary}</pre></details>
          </li>;
        })}
      </ol>
      <p className="muted">{t.summaryLimit}</p>
    </div>}

    <section className="manager-section"><h3>{t.audit}</h3><p>{t.auditInfo}</p>
      <button className="btn-ghost" disabled={busy || !projectPath} onClick={audit}>{t.prepareAudit}</button>
    </section>
    <section className="manager-section"><h3>{t.gate}</h3><p>{t.gateInfo}</p>
      <div className="row wrap">
        <button className="btn-primary" disabled={busy || !canGate || changed === null} onClick={gateStart}>{armed ? t.gateConfirm : gate?.finished ? t.gateAgain : t.gateRun}</button>
        {gate && !gate.finished && <span role="status">{t.gateRunning}</span>}
      </div>
      {canGate && !gate && <p role="status">{t.gateReady}</p>}
      {canGate && changed !== null && changed.length > 0 && <div role="alert" className="manager-gate">
        <p>{t.gateBuildFiles}</p>
        {changed.map(f => <details key={`${f.branch}:${f.path}`} open><summary>{f.branch}: {f.path}</summary><pre>{f.diff}</pre></details>)}
      </div>}
      {!gate && <p className="muted">{t.gateNone}</p>}
      {gate && <div className="manager-gate">
        {gate.verdict && <p role="status" className={`manager-verdict manager-verdict-${gate.verdict}`}>{verdictLabels[gate.verdict]}</p>}
        {gate.note && <p className="muted">{gate.note}</p>}
        {gate.merged.length > 0 && <p>{t.gateMerged}: {gate.merged.join(", ")}</p>}
        {gate.conflicts.length > 0 && <p role="alert">{t.gateConflicts}: {gate.conflicts.join("; ")}</p>}
        <ul>{gate.steps.map(step => <li key={step.name}><strong>{step.name}</strong>: {stepLabels[step.state]}
          {step.output && step.state === "failed" && <pre>{step.output}</pre>}</li>)}</ul>
      </div>}
    </section>
  </section>;
}
