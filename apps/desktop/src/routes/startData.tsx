import { useEffect } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { AUTOMATIONS_RUN_EVENT, type BotRun } from "@desk2/protocol";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { useOnboardingStatus } from "@/state/onboarding";
import { onboardingCoreAgents } from "@/lib/onboarding";
import { startGreeting } from "@/lib/greeting";
import { useT, usePrefs } from "@/state/prefs";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import type { MessageKey } from "@/i18n";
import { AgentAvatar } from "@/components/AgentAvatar";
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

function projectTone(state: string | null) {
  if (state === "waiting") return { color: "var(--amber)", dot: "dot live-dot" };
  if (state === "working") return { color: "var(--emerald)", dot: "dot live-dot" };
  return { color: "var(--fg-muted)", dot: "dot" };
}

function quotaTone(value: number, agent: string): string {
  if (value >= 90) return "var(--rose)";
  if (value >= 70) return "var(--amber)";
  if (agent === "codex") return "var(--accent)";
  if (agent === "grok") return "var(--agent-grok)";
  return "var(--emerald)";
}

function runTone(status?: string | null) {
  if (status === "running") return { color: "var(--accent)", badge: "badge--accent", dot: "live-dot" };
  if (status === "ok" || status === "completed") return { color: "var(--emerald)", badge: "badge--emerald", dot: "" };
  if (status === "failed") return { color: "var(--rose)", badge: "badge--rose", dot: "" };
  return { color: "var(--fg-subtle)", badge: "", dot: "" };
}

export function NativeStartContent({ onNewProject, ownerName, snapshot = emptySnapshot, loading = false, failed = false, refresh, openProject }: {
  onNewProject: () => void; ownerName?: string; snapshot?: StartSnapshot; loading?: boolean; failed?: boolean; refresh?: () => void; openProject?: (path: string) => void;
}) {
  const t = useT();
  const { lang } = usePrefs();
  const navigate = useNavigate();
  const go = (screen: Screen) => void navigate({ to: SCREEN_ROUTE[screen] });
  const locale = lang === "pl" ? "pl-PL" : "en-GB";
  const formatTime = (ms: number) => new Date(ms).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const formatDate = (ms: number) => new Date(ms).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
  const status = (value: string | null) => {
    const keys: Record<string, MessageKey> = {
      waiting: "start.st.waiting", working: "start.st.working", idle: "start.st.idle",
      exited: "data.noState", todo: "data.status.todo", running: "data.status.running", ok: "data.status.ok",
      completed: "data.status.ok", failed: "data.status.failed", skipped: "data.status.skipped",
    };
    return value ? (keys[value] ? t(keys[value]) : value) : t("data.noState");
  };

  const { primary: coreFleet } = onboardingCoreAgents(snapshot.fleet);
  const fleetTiles = [...(coreFleet.length ? coreFleet : snapshot.fleet)]
    .filter(a => a.id !== "shell")
    .sort((a, b) => Number(b.installed) - Number(a.installed) || b.sessions - a.sessions)
    .slice(0, 4);
  const leadApproval = snapshot.approvals[0];

  return (
    <div className="scr stage-bg desk-start">
      <div className="page">
        <header className="page-head">
          <div>
            <h1 className="display hero-title">{startGreeting(t, ownerName)}</h1>
            <p className="body muted" aria-live="polite">
              {snapshot.projects.length || snapshot.totalSessions
                ? t("data.summary", { projects: snapshot.projects.length, sessions: snapshot.totalSessions })
                : t("native.summary")}
            </p>
          </div>
          <div className="row wrap">
            <button type="button" className="btn-ghost" style={{ background: "var(--elevated-2)" }} onClick={onNewProject}>
              <I.IconPlus width={15} height={15} />{t("start.newProject")}
            </button>
            <button type="button" className="btn-ghost" onClick={() => go("rozmowa")}>
              <I.IconChat width={15} height={15} />{t("start.chat")}
            </button>
            <button type="button" className="btn-ghost" onClick={() => go("workflow")}>
              <I.IconWorkflowSmall width={15} height={15} />{t("start.runWorkflow")}
            </button>
          </div>
        </header>

        {loading && <p role="status" className="body muted">{t("data.loading")}</p>}
        {failed && <div role="alert" className="row wrap"><p>{t("data.failed")}</p><button type="button" className="btn-ghost btn-sm" onClick={refresh}>{t("data.retry")}</button></div>}

        <div className="home-grid stagger">
          <section className={leadApproval ? "card approval live-border amber-glow is-amber" : "card surface panel approval approval--empty"}>
            {leadApproval ? (
              <>
                <div className="stack" style={{ gap: 14 }}>
                  <div className="row wrap" style={{ gap: 12 }}>
                    <span className="overline row" style={{ color: "var(--amber)" }}>
                      <span className="dot dot--lg live-dot" style={{ background: "var(--amber)" }} />
                      {t("start.waitingLabel")}
                    </span>
                    <span className="badge badge--amber">{snapshot.approvals.length}</span>
                  </div>
                  <div className="stack" style={{ gap: 6 }}>
                    <h2 className="heading">{leadApproval.title}</h2>
                    <p className="body">{leadApproval.summary}</p>
                    <p className="caption mono muted">{leadApproval.agent} · {leadApproval.sessionSlug}</p>
                  </div>
                  <div className="row wrap">
                    <button type="button" className="btn-primary" onClick={() => go("automaty")}>{t("common.show")} →</button>
                    <button type="button" className="btn-ghost" onClick={() => go("sesje")}>{t("start.allSessions")}</button>
                  </div>
                </div>
                <div className="handoff">
                  <div className="person lead">
                    <AgentAvatar id={leadApproval.agent || "claude"} size="lg" waitingForApproval />
                    <strong>{leadApproval.agent}</strong>
                  </div>
                </div>
              </>
            ) : (
              <div className="between">
                <div className="row" style={{ gap: 10 }}>
                  <span className="dot dot--emerald" aria-hidden="true" />
                  <h2 className="subheading">{t("start.waitingLabel")}</h2>
                  <span className="body muted">{t("native.approval")}</span>
                </div>
                <button type="button" className="jump" onClick={() => go("automaty")}>{t("common.show")} <span aria-hidden="true">→</span></button>
              </div>
            )}
          </section>

          <section className="wide surface card stack panel">
            <div className="between">
              <h2 className="subheading">{t("start.live")}{snapshot.projects.length > 0 && <span className="badge">{snapshot.projects.length}</span>}</h2>
              <button type="button" className="jump" onClick={() => go("sesje")}>{t("start.allSessions")} <span aria-hidden="true">→</span></button>
            </div>
            {snapshot.projects.length ? (
              <div className="list stagger">
                {snapshot.projects.slice(0, 6).map(p => {
                  const tone = projectTone(p.state);
                  return (
                    <button key={p.path} type="button" className="project project--real" onClick={() => openProject ? openProject(p.path) : go("sesje")} title={p.path}>
                      <span>
                        <span className="ui-strong">{p.name}</span>
                        <span className="branch-line mono-caption muted"><I.IconBranch width={12} height={12} />{p.branch || "—"}</span>
                      </span>
                      <span className="mono-caption muted fact truncate">{p.detail || t("data.sessions", { n: p.sessions })}</span>
                      <span className="state" style={{ color: tone.color }}>
                        <span className={tone.dot} style={{ background: tone.color }} />{status(p.state)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="body muted">{t("native.projects")}</p>
            )}
          </section>

          <section className="narrow surface card stack panel limits lift">
            <div className="between">
              <h2 className="subheading">{t("start.limits")}{snapshot.quotas.length > 0 && <span className="badge">{snapshot.quotas.length}</span>}</h2>
              <button type="button" className="jump" onClick={() => go("konta")}>{t("start.manageAccounts")} <span aria-hidden="true">→</span></button>
            </div>
            {snapshot.quotas.length ? (
              <div className="gauge-grid stagger">
                {snapshot.quotas.slice(0, 4).map(q => {
                  const pct = Math.max(0, Math.min(100, q.value));
                  const color = quotaTone(pct, q.agent);
                  const resetLabel = q.resetsAt > 0 ? formatDate(q.resetsAt * 1000) : q.label;
                  return (
                    <button key={q.id} type="button" className="gauge" onClick={() => go("konta")} title={`${q.name} · ${q.label}`}>
                      <span className="ring">
                        <svg viewBox="0 0 60 60" aria-hidden="true">
                          <circle className="track" cx="30" cy="30" r="24" />
                          <circle className="value" cx="30" cy="30" r="24" style={{ stroke: color, strokeDashoffset: (150.8 * (1 - pct / 100)).toFixed(2) }} />
                        </svg>
                        <span style={{ color }}>{Math.round(pct)}%</span>
                      </span>
                      <span className="stack">
                        <span className="row ui-strong"><AgentAvatar id={q.agent} size="xs" />{q.name}</span>
                        <span className="row muted mono-caption"><I.IconRefresh width={12} height={12} />{resetLabel}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="body muted">{t("native.quotas")}</p>
            )}
          </section>

          <section className="wide surface card panel stack">
            <div className="between">
              <h2 className="subheading">{t("start.tasks")}{snapshot.tasks.length > 0 && <span className="badge">{snapshot.tasks.length}</span>}</h2>
              <button type="button" className="jump" onClick={() => go("sesje")}>{t("common.show")} <span aria-hidden="true">→</span></button>
            </div>
            {snapshot.tasks.length ? (
              <div className="list stagger">
                {snapshot.tasks.slice(0, 6).map(task => (
                  <div key={task.id} className="task">
                    <span className="badge badge--square mono">{task.createdBy || "MCP"}</span>
                    <span className="truncate">{task.title}</span>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => openProject ? openProject(task.projectPath) : go("sesje")}>
                      <I.IconWorktree width={13} height={13} />{status(task.status)}
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="body muted">{t("native.tasks")}</p>
            )}
          </section>

          <section className="narrow surface card panel stack">
            <div className="between">
              <h2 className="subheading">{t("start.automations")}{snapshot.bots.length > 0 && <span className="badge">{snapshot.bots.length}</span>}</h2>
              <button type="button" className="jump" onClick={() => go("automaty")}>{t("start.allAutomations")} <span aria-hidden="true">→</span></button>
            </div>
            {snapshot.bots.length ? (
              <div className="timeline stagger">
                {snapshot.bots.slice(0, 5).map(bot => {
                  const run = snapshot.runs.find(r => r.botId === bot.id);
                  const tone = runTone(run?.status);
                  const stateText = bot.paused ? t("data.paused") : run ? status(run.status) : t("data.enabled");
                  return (
                    <div key={bot.id}>
                      <span className={`tl-dot ${tone.dot}`} aria-hidden="true" style={{ background: tone.color }} />
                      <span className="mono-caption muted">{run ? formatTime(run.startedMs) : "—"}</span>
                      <span className="grow truncate">{bot.name}</span>
                      <span className={`badge ${tone.badge}`}>{stateText}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="body muted">{t("native.automations")}</p>
            )}
          </section>

          <section className="wide surface card panel stack">
            <div className="between">
              <h2 className="subheading">{t("start.fleet")}</h2>
              <button type="button" className="jump" onClick={() => go("opcje")}>{t("common.show")} <span aria-hidden="true">→</span></button>
            </div>
            {fleetTiles.length ? (
              <div className="fleet stagger">
                {fleetTiles.map(agent => (
                  <button key={agent.id} type="button" className="member tile lift" onClick={() => go("konta")}>
                    <AgentAvatar id={agent.id} size="md" live={agent.sessions > 0} />
                    <span className="ui-strong truncate">{agent.name || agent.id}</span>
                    <span className={agent.installed ? "caption t-emerald" : "caption muted"}>
                      {agent.sessions > 0 ? t("data.sessions", { n: agent.sessions }) : t(agent.installed ? "data.installed" : "data.notInstalled")}
                    </span>
                  </button>
                ))}
                <button type="button" className="member tile lift" onClick={() => go("skille")}>
                  <span className="skill-icon"><I.IconLayers width={24} height={24} /></span>
                  <span className="ui-strong">{t("start.skills")}</span>
                  <span className="caption muted">{t("start.skillsSub")}</span>
                </button>
              </div>
            ) : (
              <p className="body muted">{t("native.fleet")}</p>
            )}
          </section>

          <section className="narrow surface card panel stack">
            <div className="between">
              <h2 className="subheading">{t("start.threads")}{snapshot.conversations.length > 0 && <span className="badge">{snapshot.conversations.length}</span>}</h2>
              <button type="button" className="jump" onClick={() => go("rozmowa")}>{t("common.show")} <span aria-hidden="true">→</span></button>
            </div>
            {snapshot.conversations.length ? (
              <div className="list stagger">
                {snapshot.conversations.slice(0, 5).map(c => (
                  <button key={c.path + c.id} type="button" className="row thread" onClick={() => openProject ? openProject(c.path) : go("rozmowa")}>
                    <AgentAvatar id="claude" size="sm" />
                    <span className="grow">
                      <span className="ui-strong truncate">{c.title || c.prompt}</span>
                      <span className="caption muted mono">{c.project}</span>
                    </span>
                    <span className="mono-caption muted">{formatTime(c.modifiedMs)}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="body muted">{t("native.threads")}</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
