import { useEffect, type ReactNode } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { AUTOMATIONS_RUN_EVENT, type BotRun } from "@desk2/protocol";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { useOnboardingStatus } from "@/state/onboarding";
import { startGreeting } from "@/lib/greeting";
import { useT, usePrefs } from "@/state/prefs";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import type { MessageKey } from "@/i18n";
import * as I from "@/components/icons";
import { buildStartSnapshot, emptyStartInput, type StartSnapshot } from "./startModel";

export function NativeStartView() {
  const desk = useDesk();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const bots = useQuery({ queryKey: ["automations"], queryFn: api.automationsList, refetchInterval: 30_000 });
  const approvals = useQuery({ queryKey: ["mcp-pending"], queryFn: api.mcpPendingApprovals, refetchInterval: 5_000 });
  const tasks = useQuery({ queryKey: ["mcp-plan"], queryFn: () => api.mcpPlan(), refetchInterval: 15_000 });
  const accountAgents = [...new Set(desk.accounts.map(a => a.agent))].sort();
  const usage = useQuery({ queryKey: ["accounts-usage", accountAgents], queryFn: () => api.accountsUsage(accountAgents), enabled: accountAgents.length > 0, refetchInterval: 60_000 });
  const runs = useQueries({ queries: (bots.data ?? []).map(b => ({ queryKey: ["automation-runs", b.id], queryFn: () => api.automationsRuns(b.id) })) });
  const recentProjects = [...desk.projects].sort((a, b) => b.lastActiveMs - a.lastActiveMs).slice(0, 10);
  const recent = useQueries({ queries: recentProjects.map(p => ({
    queryKey: ["recent-conversations", p.path], queryFn: () => api.recentConversations(p.path), refetchInterval: 30_000,
  })) });
  useEffect(() => {
    const listeners = [
      api.onMcpApproval(list => qc.setQueryData(["mcp-pending"], list)),
      api.onMcpActionLog(() => { void qc.invalidateQueries({ queryKey: ["mcp-plan"] }); }),
      listen<BotRun>(AUTOMATIONS_RUN_EVENT, ({ payload }) => { void qc.invalidateQueries({ queryKey: ["automation-runs", payload.botId] }); }),
      listen("automations://changed", () => { void qc.invalidateQueries({ queryKey: ["automations"] }); }),
    ];
    return () => listeners.forEach(p => void p.then(off => off()).catch(() => {}));
  }, [qc]);
  const queries = [bots, approvals, tasks, usage, ...runs, ...recent];
  const snapshot = buildStartSnapshot({
    projects: desk.projects, sessions: [...desk.sessions, ...desk.hiddenSessions], states: desk.states,
    agents: desk.agents, accounts: desk.accounts, branches: desk.branches,
    bots: bots.data ?? [], approvals: approvals.data ?? [], tasks: tasks.data ?? [], usage: usage.data ?? [],
    runs: runs.flatMap(q => q.data ?? []),
    conversations: recent.flatMap((q, i) => (q.data ?? []).map(c => ({ ...c, path: recentProjects[i].path, project: recentProjects[i].name }))),
  });
  const ownerName = useOnboardingStatus().data?.state.ownerName?.trim() || desk.ownerFirstName;
  return <NativeStartContent ownerName={ownerName} onNewProject={() => desk.setNewProjectOpen(true)} snapshot={snapshot}
    loading={queries.some(q => q.isLoading)} failed={queries.some(q => q.isError)}
    refresh={() => { queries.forEach(q => void q.refetch()); }}
    openProject={path => {
      const session = [...desk.sessions, ...desk.hiddenSessions].find(s => s.path === path);
      if (session) {
        desk.setActiveSlug(session.slug);
        void desk.restoreSessionTiles([session.slug]);
      }
      void navigate({ to: SCREEN_ROUTE.sesje });
    }}
  />;
}

const emptySnapshot = buildStartSnapshot(emptyStartInput());
export function NativeStartContent({ onNewProject, ownerName, snapshot = emptySnapshot, loading = false, failed = false, refresh, openProject }: {
  onNewProject: () => void; ownerName?: string; snapshot?: StartSnapshot; loading?: boolean; failed?: boolean; refresh?: () => void; openProject?: (path: string) => void;
}) {
  const t = useT();
  const { lang } = usePrefs();
  const navigate = useNavigate();
  const go = (screen: Screen) => void navigate({ to: SCREEN_ROUTE[screen] });
  const date = (ms: number) => new Date(ms).toLocaleString(lang === "pl" ? "pl-PL" : "en-GB", { dateStyle: "short", timeStyle: "short" });
  const status = (value: string | null) => {
    const keys: Record<string, MessageKey> = { waiting: "start.st.waiting", working: "start.st.working", idle: "start.st.idle",
      exited: "data.noState", todo: "data.status.todo", running: "data.status.running", ok: "data.status.ok",
      completed: "data.status.ok", failed: "data.status.failed", skipped: "data.status.skipped" };
    return value ? (keys[value] ? t(keys[value]) : value) : t("data.noState");
  };
  const card = (heading: MessageKey, empty: MessageKey, screen: Screen, size: string, count: number, children: ReactNode) =>
    <section className={size + " surface card panel stack"}>
      <div className="between"><h2 className="subheading">{t(heading)}{count > 0 && <span className="badge">{count}</span>}</h2><button type="button" className="jump" onClick={() => go(screen)}>{t("common.show")} →</button></div>
      {count ? children : <p className="body muted">{t(empty)}</p>}
    </section>;
  return <div className="scr stage-bg desk-start"><div className="page">
    <header className="page-head">
      <div><h1 className="display hero-title">{startGreeting(t, ownerName)}</h1><p className="body muted">{snapshot.projects.length || snapshot.totalSessions ? t("data.summary", { projects: snapshot.projects.length, sessions: snapshot.totalSessions }) : t("native.summary")}</p></div>
      <div className="row wrap">
        <button type="button" className="btn-ghost" onClick={onNewProject}><I.IconPlus width={15} height={15} />{t("start.newProject")}</button>
        <button type="button" className="btn-ghost" onClick={() => go("rozmowa")}><I.IconChat width={15} height={15} />{t("start.chat")}</button>
        <button type="button" className="btn-ghost" onClick={() => go("workflow")}><I.IconWorkflowSmall width={15} height={15} />{t("start.runWorkflow")}</button>
      </div>
    </header>
    {loading && <p role="status" className="body muted">{t("data.loading")}</p>}
    {failed && <div role="alert" className="row wrap"><p>{t("data.failed")}</p><button className="btn-ghost" onClick={refresh}>{t("data.retry")}</button></div>}
    <div className="home-grid stagger">
      {card("start.waitingLabel", "native.approval", "automaty", "approval", snapshot.approvals.length,
        <div className="stack">{snapshot.approvals.slice(0, 5).map(a => <div key={a.id} className="between"><div><strong>{a.title}</strong><p className="body muted">{a.agent} · {a.sessionSlug}</p><p>{a.summary}</p></div><button className="jump" onClick={() => go("automaty")}>{t("common.show")} →</button></div>)}</div>)}
      {card("start.live", "native.projects", "sesje", "wide", snapshot.projects.length,
        <div className="stack">{snapshot.projects.slice(0, 8).map(p => <button key={p.path} type="button" className="btn-ghost between" onClick={() => openProject ? openProject(p.path) : go("sesje")}><div className="stack"><strong>{p.name}</strong><span className="caption muted">{p.branch} · {t("data.sessions", { n: p.sessions })}</span>{p.detail && <span className="caption truncate">{p.detail}</span>}</div><span className="badge">{status(p.state)}</span></button>)}</div>)}
      {card("start.limits", "native.quotas", "konta", "narrow", snapshot.quotas.length,
        <div className="stack">{snapshot.quotas.map(q => <div key={q.id}><div className="between"><strong>{q.name} · {q.label}</strong><span>{q.value}%</span></div><progress max={100} value={Math.max(0, Math.min(100, q.value))} aria-label={q.name + " " + q.label} /><p className="caption muted">{t("data.reset", { date: date(q.resetsAt * 1000) })}</p></div>)}</div>)}
      {card("start.tasks", "native.tasks", "sesje", "wide", snapshot.tasks.length,
        <div className="stack">{snapshot.tasks.slice(0, 8).map(task => <button type="button" key={task.id} className="btn-ghost between" onClick={() => openProject?.(task.projectPath)}><span>{task.title}</span><span className="badge">{status(task.status)}</span></button>)}</div>)}
      {card("start.automations", "native.automations", "automaty", "narrow", snapshot.bots.length,
        <div className="stack">{snapshot.bots.slice(0, 8).map(bot => {
          const run = snapshot.runs.find(r => r.botId === bot.id);
          return <div key={bot.id}><div className="between"><strong>{bot.name}</strong><span className="caption">{t(bot.paused ? "data.paused" : "data.enabled")}</span></div><p className="caption muted">{run ? date(run.startedMs) + " · " + status(run.status) : t("data.noRuns")}</p>{run?.summary && <p className="caption truncate">{run.summary}</p>}</div>;
        })}</div>)}
      {card("start.fleet", "native.fleet", "opcje", "wide", snapshot.fleet.length,
        <div className="stack">{snapshot.fleet.map(agent => <div key={agent.id} className="between"><strong>{agent.id}</strong><span>{t(agent.installed ? "data.installed" : "data.notInstalled")} · {t("data.sessions", { n: agent.sessions })}</span></div>)}</div>)}
      {card("start.threads", "native.threads", "rozmowa", "narrow", snapshot.conversations.length,
        <div className="stack">{snapshot.conversations.slice(0, 6).map(c => <button key={c.path + c.id} className="btn-ghost stack" onClick={() => openProject ? openProject(c.path) : go("sesje")}><strong className="truncate">{c.title || c.prompt}</strong><span className="caption muted">{c.project} · {date(c.modifiedMs)}</span></button>)}</div>)}
    </div>
  </div></div>;
}
