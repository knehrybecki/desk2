import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { AgentBusMessage, Layout, Workflow, WorkflowBusEvent, WorkflowListItem, WorkflowStatusEvent } from "@desk2/protocol";
import { api } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useChats } from "@/state/chats";
import { apiBotsSnapshot, profileAgents } from "./apiBotsApi";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { addStep, applyStatus, fromTemplate, mergeList, patchNode, removeStep, TEMPLATES, type StepKind } from "./workflowModel";
import { normalizeProjectPath, pickRoleNodeId, rootPathOf } from "./sessionsModel";
import { Component } from "./dc/workflow.logic";
import { ManagerPanel } from "./manager";
import template from "./dc/workflow.tpl.html?raw";

const LIST = ["workflows"] as const;

/** Workflow and Agent Bus (Workflow.dc.html) on workflow_* and the `workflow://status` / `workflow://bus` events. */
export function WorkflowView() {
  const qc = useQueryClient();
  const { data: apiProfiles } = useQuery({ queryKey: ["api-bots"], queryFn: apiBotsSnapshot });
  const toast = useToast();
  const tr = useTr();
  const navigate = useNavigate();
  const { projects, sessions, activeSlug, workflowFocus, setWorkflowFocus, layout, updateLayout } = useDesk();
  const { threads } = useChats();
  const [roleHint] = useState(workflowFocus);
  useEffect(() => {
    if (workflowFocus) setWorkflowFocus(null);
  }, [workflowFocus, setWorkflowFocus]);
  const roots = useMemo(() => projects.filter((p) => !p.worktreeOf), [projects]);
  const project = useMemo(() => {
    const active = sessions.find((s) => s.slug === activeSlug);
    const rootPath = active ? normalizeProjectPath(rootPathOf(active.path, projects)) : "";
    return roots.find((p) => normalizeProjectPath(p.path) === rootPath) ?? roots[0];
  }, [roots, sessions, projects, activeSlug]);
  const [planId, setPlanId] = useState("");
  const [manager, setManager] = useState(false);

  const seenStatus = useRef(new Map<string, number>());
  const { data: all, isSuccess, error: loadError } = useQuery({
    queryKey: LIST,
    retry: false,
    queryFn: async () => mergeList(await api.workflowList(), qc.getQueryData<WorkflowListItem[]>(LIST), seenStatus.current),
  });
  const { data: accounts = [] } = useQuery({ queryKey: ["accounts"], queryFn: () => api.accountsList() });
  const mine = useMemo(() => {
    const target = project ? normalizeProjectPath(project.path) : "";
    return target ? (all ?? []).filter((w) => normalizeProjectPath(w.projectPath) === target) : [];
  }, [all, project]);
  const workflow = mine.find((w) => w.id === planId) ?? mine[0];
  const { data: bus = [] } = useQuery({
    queryKey: ["workflow-bus", workflow?.id],
    queryFn: () => api.workflowBusMessages(workflow!.id),
    enabled: !!workflow,
  });

  // First visit of a project: its workflows are the templates of the title picker.
  const seeded = useRef(new Set<string>());
  useEffect(() => {
    if (loadError) {
      toast(String(loadError));
      return;
    }
    if (!isSuccess || !project || !layout || mine.length || seeded.current.has(project.path)) return;
    seeded.current.add(project.path);
    // allSettled: one failed template must not become an unhandled rejection or skip the refresh.
    void Promise.allSettled(TEMPLATES.map((t) => api.workflowSave(fromTemplate(t, project.path, project.name, layout.leaderAgent)))).then((results) => {
      const failed = results.find((r) => r.status === "rejected");
      if (failed) toast(String((failed as PromiseRejectedResult).reason));
      return qc.invalidateQueries({ queryKey: LIST });
    });
  }, [isSuccess, loadError, project, mine.length, layout, qc, toast]);

  useEffect(() => {
    let dead = false;
    const offs: (() => void)[] = [];
    void api.onWorkflowStatus((e: WorkflowStatusEvent) =>
      qc.setQueryData<WorkflowListItem[]>(LIST, (cur) => applyStatus(cur, e, seenStatus.current)),
    ).then((f) => (dead ? f() : offs.push(f)));
    void api.onWorkflowBus((e: WorkflowBusEvent) => {
      const { workflowId, ...message } = e;
      qc.setQueryData<AgentBusMessage[]>(["workflow-bus", workflowId], (cur) => (cur?.some((m) => m.id === message.id) ? cur : [...(cur ?? []), message]));
    }).then((f) => (dead ? f() : offs.push(f)));
    return () => {
      dead = true;
      offs.forEach((f) => f());
    };
  }, [qc]);

  const fail = (e: unknown) => toast(String(e));
  const save = async (next: Workflow) => {
    // Never optimistically replace the task underneath a live decision.
    if (workflow?.runState === "running" || workflow?.runState === "paused") return;
    try {
      await api.workflowSave(next);
    } catch (e) {
      fail(e);
    }
    await qc.invalidateQueries({ queryKey: LIST });
  };
  const call = (f: () => Promise<void>) => void f().catch(fail);

  const actions = {
    pick: (id: string) => setPlanId(id),
    run: () => workflow && call(() => api.workflowRun(workflow.id)),
    pause: () => workflow && call(() => api.workflowPause(workflow.id)),
    stop: () => workflow && call(() => api.workflowStop(workflow.id)),
    approve: (node: string, decisionId: string, ok: boolean) => workflow && call(() => api.workflowApprove(workflow.id, node, decisionId, ok)),
    busSend: (text: string) => workflow && call(() => api.workflowBusSend(workflow.id, text)),
    patch: (node: string, p: Parameters<typeof patchNode>[2]) => workflow && void save(patchNode(workflow, node, p)),
    budget: (tokenBudget: number) => workflow && void save({ ...workflow, tokenBudget }),
    addStep: async (kind: StepKind) => {
      if (!workflow) return undefined;
      const { wf, index } = addStep(workflow, kind);
      await save(wf);
      return wf.nodes[index].id;
    },
    removeStep: (node: string) => workflow && void save(removeStep(workflow, node)),
    patchLayout: (patch: Partial<Layout>) => updateLayout(patch),
  };
  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });

  const initialNodeId = workflow && roleHint ? (pickRoleNodeId(workflow.nodes, roleHint) ?? "") : "";

  return (
    <div className="workflow-screen">
    <nav className="workflow-modes" aria-label={tr("Tryb widoku")}>
      <button aria-pressed={!manager} onClick={() => setManager(false)}>Workflow</button>
      <button aria-pressed={manager} onClick={() => setManager(true)}>{tr("Tryb kierownika")}</button>
    </nav>
    {manager ? <ManagerPanel projectPath={project?.path ?? ""} workflows={mine} accounts={accounts} selectedId={planId} select={setPlanId} graph={() => setManager(false)} toast={toast} /> : <DcView
      template={template}
      logic={Component}
      props={{
        apiAgents: profileAgents(apiProfiles),
        workflow,
        initialNodeId,
        runState: workflow?.runState ?? "idle",
        plans: mine,
        bus,
        accounts,
        threads,
        layout,
        projectName: project?.name ?? "",
        projectPath: project?.path ?? "",
        actions,
        go,
        toast: (t: string) => toast(t),
        tr,
      }}
      tr={tr}
    />}
    </div>
  );
}
