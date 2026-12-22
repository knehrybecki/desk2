import { useEffect, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, ArrowRight, AudioLines, ChevronRight, Folder, Globe, MessageSquare, Plus, SlidersHorizontal, Sparkles, Terminal } from "lucide-react";
import { AUTOMATIONS_RUN_EVENT, type BotRun } from "@desk2/protocol";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { useGestures } from "@/state/gestures";
import { useOptionalCall } from "@/state/call";
import { useOnboardingStatus } from "@/state/onboarding";
import { useToast } from "@/components/ui/toast";
import { startGreeting } from "@/lib/greeting";
import { useT } from "@/state/prefs";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { displayCombo, type KeyMap } from "@/lib/keys";
import { CLICK_MODEL_OPTIONS, useVoiceDefaults, VOICE_AGENT_OPTIONS, VOICE_PRESETS } from "@/lib/voiceDefaults";
import { buildStartSnapshot, emptyStartInput, type StartSnapshot } from "./startModel";

export interface StartFeatureToggle {
  id: string;
  label: string;
  hint: string;
  on: boolean;
  toggle: () => void;
}

export function NativeStartView() {
  const desk = useDesk();
  const gestures = useGestures();
  const callCtx = useOptionalCall();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const bots = useQuery({ queryKey: ["automations"], queryFn: api.automationsList, refetchInterval: 30_000 });
  const approvals = useQuery({ queryKey: ["mcp-pending"], queryFn: api.mcpPendingApprovals, refetchInterval: 5_000 });
  const tasks = useQuery({ queryKey: ["mcp-plan"], queryFn: () => api.mcpPlan(), refetchInterval: 15_000 });
  const browserStatus = useQuery({ queryKey: ["agent-browser-status"], queryFn: () => api.agentBrowserStatus(), staleTime: 30_000, retry: false });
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
  const keys = desk.layout?.keys;
  const layout = desk.layout;
  const browserOn = Boolean(browserStatus.data?.browserUse);
  const patch = (p: Parameters<typeof desk.updateLayout>[0]) =>
    void desk.updateLayout(p).catch(e => toast(String(e)));

  const startFreefall = () => {
    void api.freefallOpen(undefined, true).catch(e => toast(String(e)));
  };

  const features: StartFeatureToggle[] = layout
    ? [
        {
          id: "freefall",
          label: "Freefall · pływający HUD",
          hint: "⌥⇧Space z dowolnej aplikacji — słucha cały czas bez klikania",
          on: true,
          toggle: () => {
            void api.freefallToggle(undefined, true).catch(e => toast(String(e)));
          },
        },
        {
          id: "mcp",
          label: "Serwer MCP Desk",
          hint: "Agenci widzą zadania i narzędzia Desk",
          on: Boolean(layout.mcpEnabled),
          toggle: () => patch({ mcpEnabled: !layout.mcpEnabled }),
        },
        {
          id: "yolo",
          label: "Auto-zgody agentów",
          hint: "Agenci działają bez ciągłego pytania",
          on: layout.permDefault === "yolo",
          toggle: () => patch({ permDefault: layout.permDefault === "yolo" ? "ask" : "yolo" }),
        },
        {
          id: "browser",
          label: "Przeglądarka agenta",
          hint: "Dostęp agentów do przeglądarki",
          on: browserOn,
          toggle: () =>
            void api
              .agentBrowserApply(browserOn ? "disable" : "enable")
              .then(next => qc.setQueryData(["agent-browser-status"], next))
              .catch(e => toast(String(e))),
        },
        {
          id: "computer",
          label: "Sterowanie komputerem",
          hint: "Klikanie i ekran (wymaga zgód macOS)",
          on: Boolean(layout.computerUse),
          toggle: () => patch({ computerUse: !layout.computerUse }),
        },
        {
          id: "gestures",
          label: "Gesty dłoni",
          hint: "Sterowanie kamerą (wymaga kamery)",
          on: gestures.enabled,
          toggle: () => gestures.setEnabled(!gestures.enabled),
        },
        {
          id: "lenses",
          label: "Soczewki terminala",
          hint: "Czytelne tabele i wyniki poleceń",
          on: Boolean(layout.lenses),
          toggle: () => patch({ lenses: !layout.lenses }),
        },
      ]
    : [];

  const enableAllFeatures = () => {
    patch({
      mcpEnabled: true,
      permDefault: "yolo",
      lenses: true,
      notifications: true,
      dropdown: true,
    });
    window.dispatchEvent(
      new CustomEvent("desk2:voice-wake-settings", {
        detail: { enabled: true, phrase: "hej desk" },
      }),
    );
    if (!browserOn) {
      void api
        .agentBrowserApply("enable")
        .then(next => qc.setQueryData(["agent-browser-status"], next))
        .catch(() => {});
    }
    toast("Włączono funkcje Desk (w tym nasłuch „Hej desk”).");
  };

  return (
    <NativeStartContent
      ownerName={ownerName}
      keys={keys}
      features={features}
      onEnableAllFeatures={enableAllFeatures}
      onStartFreefall={callCtx ? startFreefall : undefined}
      onNewProject={() => desk.setNewProjectOpen(true)}
      snapshot={snapshot}
      loading={queries.some(q => q.isLoading)}
      failed={queries.some(q => q.isError)}
      refresh={() => { queries.forEach(q => void q.refetch()); }}
      openProject={path => {
        const session = [...desk.sessions, ...desk.hiddenSessions].find(s => s.path === path);
        if (session) {
          desk.setActiveSlug(session.slug);
          void desk.restoreSessionTiles([session.slug]);
        }
        void navigate({ to: SCREEN_ROUTE.sesje });
      }}
    />
  );
}

const emptySnapshot = buildStartSnapshot(emptyStartInput());

function projectDotClass(state: string | null): string {
  if (state === "working") return "landing-dot is-working";
  if (state === "waiting") return "landing-dot is-waiting";
  return "landing-dot";
}

export function NativeStartContent({
  onNewProject,
  ownerName,
  keys,
  features = [],
  onEnableAllFeatures,
  onStartFreefall,
  snapshot = emptySnapshot,
  loading = false,
  failed = false,
  refresh,
  openProject,
}: {
  onNewProject: () => void;
  ownerName?: string;
  keys?: KeyMap;
  features?: StartFeatureToggle[];
  onEnableAllFeatures?: () => void;
  onStartFreefall?: () => void;
  snapshot?: StartSnapshot;
  loading?: boolean;
  failed?: boolean;
  refresh?: () => void;
  openProject?: (path: string) => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  const { preset, applyPreset, voiceAgent, setVoiceAgent, clickModelIdx, setClickModelIdx } = useVoiceDefaults();
  const go = (screen: Screen) => void navigate({ to: SCREEN_ROUTE[screen] });
  const leadApproval = snapshot.approvals[0];
  const hasProjects = snapshot.projects.length > 0;
  const recentProjects = snapshot.projects.slice(0, 5);
  const [allTasks, setAllTasks] = useState(false);
  const openTasks = allTasks ? snapshot.tasks : snapshot.tasks.slice(0, 4);

  const kNew = displayCombo("newProject", keys);
  const kSessions = displayCombo("second", keys);
  const kChat = displayCombo("chat", keys);
  const kPalette = displayCombo("palette", keys);

  return (
    <div className="scr desk-landing">
      <div className="landing-glow" aria-hidden="true" />
      <div className="landing-center">
        <div className="landing-brand">
          <div className="landing-logo-box" aria-hidden="true">
            <img src="/logo.png" alt="Desk" className="landing-logo-img" />
          </div>
          <h1 className="landing-title">{startGreeting(t, ownerName)}</h1>
          <p className="landing-subtitle" aria-live="polite">
            {hasProjects || snapshot.totalSessions > 0
              ? t("data.summary", { projects: snapshot.projects.length, sessions: snapshot.totalSessions })
              : t("native.summary")}
          </p>
        </div>

        <div className="landing-actions">
          <button type="button" className="landing-action-btn" onClick={onNewProject}>
            <Plus size={15} className="landing-action-icon" aria-hidden="true" />
            <span>{t("start.newProject")}</span>
            <span className="landing-action-kbd">{kNew}</span>
          </button>
          <button type="button" className="landing-action-btn" onClick={() => go("sesje")}>
            <Terminal size={14} className="landing-action-icon" aria-hidden="true" />
            <span>{t("start.allSessions")}</span>
            <span className="landing-action-kbd">{kSessions}</span>
          </button>
          <button type="button" className="landing-action-btn" onClick={() => go("rozmowa")}>
            <MessageSquare size={14} className="landing-action-icon" aria-hidden="true" />
            <span>{t("start.chat")}</span>
            <span className="landing-action-kbd">{kChat}</span>
          </button>
          <button type="button" className="landing-action-btn" onClick={() => go("przegladarka")} title="Otwórz wbudowaną przeglądarkę agenta (CDP + MCP)">
            <Globe size={14} className="landing-action-icon" aria-hidden="true" />
            <span>Przeglądarka</span>
          </button>
          {onStartFreefall && (
            <button type="button" className="landing-action-btn" onClick={onStartFreefall} title="Otwórz pływający asystent Freefall nad dowolną aplikacją (⌥⇧Space)">
              <AudioLines size={14} className="landing-action-icon" aria-hidden="true" />
              <span>Freefall (⌥⇧Space)</span>
            </button>
          )}
        </div>

        {leadApproval && (
          <div className="landing-banner amber-glow" role="status">
            <AlertTriangle size={15} className="landing-banner-icon" aria-hidden="true" />
            <div className="landing-banner-body">
              <p className="landing-banner-title">{leadApproval.title}</p>
              <p className="landing-banner-sub">{leadApproval.summary}</p>
            </div>
            <button type="button" className="btn-ghost btn-sm" onClick={() => go("automaty")}>
              {t("common.show")} <ArrowRight size={12} aria-hidden="true" />
            </button>
          </div>
        )}

        {failed && (
          <div className="landing-banner" role="alert">
            <AlertTriangle size={15} className="landing-banner-icon" aria-hidden="true" />
            <div className="landing-banner-body">
              <p className="landing-banner-title">{t("data.failed")}</p>
            </div>
            <button type="button" className="btn-ghost btn-sm" onClick={refresh}>
              {t("data.retry")}
            </button>
          </div>
        )}

        {features.length > 0 && (
          <section className="landing-card" aria-label="Funkcje Desk">
            <header className="landing-card-head">
              <span className="landing-card-title">
                <SlidersHorizontal size={14} aria-hidden="true" />
                <span>Funkcje Desk</span>
              </span>
              <div className="row" style={{ gap: 10 }}>
                {onEnableAllFeatures && features.some(f => !f.on) && (
                  <button type="button" className="landing-link landing-enable-all" onClick={onEnableAllFeatures}>
                    <Sparkles size={12} aria-hidden="true" /> Włącz wszystkie
                  </button>
                )}
                <button type="button" className="landing-link" onClick={() => go("opcje")}>
                  Opcje
                </button>
              </div>
            </header>
            <div className="landing-features-grid">
              {features.map(feat => (
                <button
                  key={feat.id}
                  type="button"
                  className="landing-feat-pill"
                  aria-pressed={feat.on}
                  title={feat.hint}
                  onClick={feat.toggle}
                >
                  <span className={`landing-feat-dot${feat.on ? " is-on" : ""}`} aria-hidden="true" />
                  <span className="landing-feat-text">
                    <span className="landing-feat-name clip">{feat.label}</span>
                    <span className="landing-feat-hint clip">{feat.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="landing-card" aria-label="Domyślne modele głosu i klikania">
          <header className="landing-card-head">
            <span className="landing-card-title">
              <AudioLines size={14} aria-hidden="true" />
              <span>Domyślny głos i klikanie</span>
            </span>
            <div className="row" style={{ gap: 10 }}>
              <button type="button" className="landing-link" onClick={() => go("opcje")}>
                4 sloty
              </button>
              <button type="button" className="landing-link" onClick={() => go("glos")}>
                Głos
              </button>
            </div>
          </header>
          <div className="landing-defaults-rows">
            <div className="landing-default-row">
              <span className="landing-default-label">Tryb (preset)</span>
              <div className="landing-default-pills" role="group" aria-label="Preset głosu i klikania">
                {VOICE_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="landing-default-pill"
                    aria-pressed={preset === p.id}
                    title={p.desc}
                    onClick={() => applyPreset(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="landing-default-row">
              <span className="landing-default-label">Rozmowa na żywo</span>
              <div className="landing-default-pills" role="group" aria-label="Domyślny model rozmowy na żywo">
                {VOICE_AGENT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className="landing-default-pill"
                    aria-pressed={voiceAgent === opt.id}
                    title={opt.hint}
                    onClick={() => setVoiceAgent(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="landing-default-row">
              <span className="landing-default-label">Klikanie ekranu</span>
              <div className="landing-default-pills" role="group" aria-label="Domyślny model do klikania">
                {CLICK_MODEL_OPTIONS.map((opt) => (
                  <button
                    key={opt.idx}
                    type="button"
                    className="landing-default-pill"
                    aria-pressed={clickModelIdx === opt.idx}
                    title={opt.fullName}
                    onClick={() => setClickModelIdx(opt.idx)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {recentProjects.length > 0 && (
          <section className="landing-card" aria-label={t("start.live")}>
            <header className="landing-card-head">
              <span className="landing-card-title">
                <Folder size={14} aria-hidden="true" />
                <span>{t("start.live")}</span>
              </span>
              <button type="button" className="landing-link" onClick={() => go("sesje")}>
                {t("start.allSessions")}
              </button>
            </header>
            <div className="landing-card-list">
              {recentProjects.map(p => (
                <button
                  key={p.path}
                  type="button"
                  className="landing-project-row"
                  title={p.path}
                  onClick={() => (openProject ? openProject(p.path) : go("sesje"))}
                >
                  <span className="landing-project-name clip">{p.name}</span>
                  {p.branch && <span className="landing-branch-pill mono clip">{p.branch}</span>}
                  <span className="grow" />
                  <span className={projectDotClass(p.state)} aria-hidden="true" />
                  <ChevronRight size={14} className="landing-row-chev" aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>
        )}

        {openTasks.length > 0 && (
          <section className="landing-card" aria-label={t("start.tasks")}>
            <header className="landing-card-head">
              <span className="landing-card-title">
                <span>{t("start.tasks")}</span>
              </span>
              {openTasks.length < snapshot.tasks.length && (
                <button type="button" className="landing-link" onClick={() => setAllTasks(true)}>
                  {t("start.tasksAll", { n: snapshot.tasks.length })}
                </button>
              )}
            </header>
            <div className="landing-card-list">
              {openTasks.map(task => (
                <button
                  key={task.id}
                  type="button"
                  className="landing-project-row"
                  onClick={() => (openProject ? openProject(task.projectPath) : go("sesje"))}
                >
                  <span className="landing-branch-pill mono">{task.createdBy || "MCP"}</span>
                  <span className="landing-project-name clip">{task.title}</span>
                  <ChevronRight size={14} className="landing-row-chev" aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>
        )}

        {loading && <p role="status" className="caption muted">{t("data.loading")}</p>}

        <div className="landing-hints" aria-label={t("opt.t.shortcuts")}>
          <span><kbd>{kNew}</kbd> {t("start.newProject")}</span>
          <span><kbd>{kSessions}</kbd> {t("nav.sesje")}</span>
          <span><kbd>{kChat}</kbd> {t("start.chat")}</span>
          <span><kbd>{kPalette}</kbd> {t("nav.search")}</span>
        </div>
      </div>
    </div>
  );
}
