import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { AUTOMATIONS_RUN_EVENT, type BotRun } from "@desk2/protocol";
import { accountDataApi } from "@/lib/accountDataApi";
import { api } from "@/lib/api";
import { onboardingProgress } from "@/lib/onboarding";
import { useProgramStatuses } from "@/lib/programStatus";
import { isTauriRuntime } from "@/lib/runtime";
import { sessionOverrides } from "@/lib/sessionOverrides";
import { createPreflightController, type PreflightController } from "@/lib/eveningPreflight";
import { morningFixtureActs } from "@/lib/morningFixture";
import { threadOf } from "@/lib/notices";
import { workSince } from "@/lib/workSince";
import { useWorktreeDisk } from "@/lib/worktreeDisk";
import { useTr } from "@/dc/useTr";
import { useChats } from "@/state/chats";
import { knownChats } from "@/lib/historyManagers";
import { useDesk } from "@/state/deskContext";
import { useGestures } from "@/state/gestures";
import { useBarButton } from "@/state/bar";
import { useEvening } from "@/state/evening";
import { useNotices } from "@/state/notices";
import { useOnboardingStatus } from "@/state/onboarding";
import { useResumeSession } from "@/state/resume";
import { useToast } from "@/components/ui/toast";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useFlows } from "./flow/flowData";
import { flowSessions } from "./flow/flowModel";
import { buildSesModel, sessionTitle } from "./sessionsModel";
import type { MorningActs } from "./startMorning";
import type { StartFeatureToggle } from "./startFunctions";
import { buildStartSnapshot, workAccounts, workRows } from "./startModel";
import { fill } from "./startText";
import { NativeStartContent } from "./startView";

/** Conversations to go back to: the last one large, the rest below it. */
const RECENT = 5;

export function NativeStartView() {
  const desk = useDesk();
  const gestures = useGestures();
  const bar = useBarButton();
  const evening = useEvening();
  const toast = useToast();
  const tr = useTr();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { threads, store, queue, nights, kept } = useChats();
  const { parts } = useNotices();
  const resume = useResumeSession();
  const bots = useQuery({ queryKey: ["automations"], queryFn: api.automationsList, refetchInterval: 30_000 });
  const tasks = useQuery({ queryKey: ["mcp-plan"], queryFn: () => api.mcpPlan(), refetchInterval: 15_000 });
  const browserStatus = useQuery({ queryKey: ["agent-browser-status"], queryFn: () => api.agentBrowserStatus(), staleTime: 30_000, retry: false });
  const accountAgents = [...new Set(desk.accounts.map(a => a.agent).filter(a => a !== "gemini"))].sort();
  const usage = useQuery({ queryKey: ["accounts-usage", accountAgents], queryFn: () => api.accountsUsage(accountAgents), enabled: accountAgents.length > 0, refetchInterval: 60_000 });
  const runs = useQueries({ queries: (bots.data ?? []).map(b => ({ queryKey: ["automation-runs", b.id], queryFn: () => api.automationsRuns(b.id) })) });
  useEffect(() => {
    const listeners = [
      api.onMcpActionLog(() => { void qc.invalidateQueries({ queryKey: ["mcp-plan"] }); }),
      ...(isTauriRuntime() ? [
        listen<BotRun>(AUTOMATIONS_RUN_EVENT, ({ payload }) => { void qc.invalidateQueries({ queryKey: ["automation-runs", payload.botId] }); }),
        listen("automations://changed", () => { void qc.invalidateQueries({ queryKey: ["automations"] }); }),
      ] : []),
    ];
    return () => listeners.forEach(p => void p.then(off => off()).catch(() => {}));
  }, [qc]);

  // The names and states are those of the Sessions screen, so the two never say different things.
  const { layout, projects, sessions, hiddenSessions, states, branches, agents, accounts } = desk;
  const programs = useProgramStatuses();
  const { flows, runs: flowRuns } = useFlows();
  // The same readings as the screen of the accounts; without them the window only says what is left.
  const samples = useQuery({ queryKey: ["account-usage-history"], queryFn: accountDataApi.history, refetchInterval: 60_000 });
  const { data: chatDir } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const { disks } = useWorktreeDisk();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 20_000);
    return () => window.clearInterval(id);
  }, []);
  const work = useMemo(() => {
    const model = layout ? buildSesModel({
      projects, sessions, hidden: hiddenSessions, states, branches, layout, now, accounts, programs,
      threadOverrides: sessionOverrides(threads, agents), chatNames: kept.tileNames(), flows: flowSessions(flowRuns), chatDir, disks, tr,
    }) : null;
    const paidBy = workAccounts([...sessions, ...hiddenSessions], threads);
    return workRows(model, workSince(states, threads), now).map((r) => ({ ...r, account: paidBy.get(r.slug) }));
  }, [layout, projects, sessions, hiddenSessions, states, branches, now, accounts, programs, threads, agents, flowRuns, chatDir, disks, tr, kept]);

  const preflight = useMemo<PreflightController>(() => createPreflightController(store, queue, {
    start: api.chatStart,
    send: api.chatSend,
    answer: api.chatAnswerPermission,
    close: api.chatClose,
  }), [store, queue]);

  const morningActs = useMemo<MorningActs>(() => (isTauriRuntime() ? {
    // The page asks before the store of the chats has heard of the same change.
    spent: async (slug) => { await Promise.resolve(); return nights.spentAt(slug); },
    finish: (slug, account) => nights.finish(slug, account),
    undo: ({ chat, question, answer }) => {
      const thread = threadOf(chat);
      if (!thread || !store.get(thread)) return false;
      queue.add(thread, fill(tr("Cofam odpowiedź „{answer}” na pytanie „{question}”. Przerwij to, co z niej wynika, i napisz, co już zrobiłeś. Potem zadaj to pytanie jeszcze raz i poczekaj na odpowiedź."), { answer, question }), []);
      return true;
    },
    changeDecision: (d, nextChoice) => {
      const thread = threadOf(d.chat);
      if (!thread || !store.get(thread)) return false;
      queue.add(thread, fill(tr("Zmieniam decyzję podjętą za mnie dla pytania „{question}”: zamiast „{before}” zastosuj „{after}” i zaktualizuj zmiany."), { question: d.question, before: d.chosen, after: nextChoice }), []);
      return true;
    },
    undoDecision: (d) => {
      const thread = threadOf(d.chat);
      if (!thread || !store.get(thread)) return false;
      queue.add(thread, fill(tr("Cofam domyślną decyzję „{answer}” dla pytania „{question}”. Wycofaj to, co z niej wynika, i zapytaj mnie ponownie."), { answer: d.chosen, question: d.question }), []);
      return true;
    },
    // Asked again when the sessions change: at the start they are not known yet.
  } : morningFixtureActs), [nights, store, queue, tr, sessions, hiddenSessions, states]); // eslint-disable-line react-hooks/exhaustive-deps

  const quiet = !parts.waiting.length && !work.length;
  const history = useQuery({ queryKey: ["session-history"], queryFn: () => api.sessionHistoryListing(false), enabled: quiet });
  const latest = useMemo(() => (history.data?.sessions ?? []).filter(s => !s.lead)
    .sort((a, b) => b.modifiedMs - a.modifiedMs).slice(0, RECENT), [history.data]);
  const recent = useMemo(() => {
    if (!quiet || !latest.length) return [];
    const names = knownChats(threads, kept.all(), [], layout?.titles);
    const saved = new Map(Object.values(layout?.saved ?? {}).flatMap(group => Object.entries(group)));
    const tiles = [...sessions, ...hiddenSessions];
    return latest.map(s => {
      const tile = s.tile && tiles.find(t => t.slug === s.tile);
      const terminal = tile && sessionTitle(tile, layout?.titles ?? {}, undefined, undefined, tr, s.title);
      return { ...s, title: saved.get(s.id) || names.get(s.id)?.title || terminal || s.title };
    });
  }, [quiet, latest, threads, kept, layout?.titles, layout?.saved, sessions, hiddenSessions, tr]);

  const queries = [bots, tasks, usage, ...runs];
  const snapshot = buildStartSnapshot({
    projects, sessions: [...sessions, ...hiddenSessions], states, accounts,
    bots: bots.data ?? [], tasks: tasks.data ?? [], usage: usage.data ?? [],
    runs: runs.flatMap(q => q.data ?? []),
    samples: samples.data, flows, autoSwitch: layout?.autoSwitchAccounts,
  });
  const setup = useOnboardingStatus().data;
  const ownerName = setup?.state.ownerName?.trim() || desk.ownerFirstName;
  const browserOn = Boolean(browserStatus.data?.browserUse);
  const patch = (p: Parameters<typeof desk.updateLayout>[0]) =>
    void desk.updateLayout(p).catch(e => toast(String(e)));

  const features: StartFeatureToggle[] = layout
    ? [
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
          toggle: () => {
            patch({ computerUse: !layout.computerUse });
            // Without the macOS permission every action fails: say so now, not at the first one.
            if (!layout.computerUse) void api.screenPermissions().then(p => { if (!p.accessibility && p.reason) toast(p.reason); }).catch(() => {});
          },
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
      firstAgent={setup?.state.agent || undefined}
      keys={layout?.keys}
      features={features}
      onEnableAllFeatures={enableAllFeatures}
      bar={bar}
      evening={evening}
      preflight={preflight}
      morningActs={morningActs}
      onError={toast}
      onNewProject={() => desk.setNewProjectOpen(true)}
      snapshot={snapshot}
      work={work}
      recent={recent}
      steps={setup && onboardingProgress(setup).steps}
      loading={queries.some(q => q.isLoading) || (quiet && history.isLoading)}
      failed={{ limits: usage.isError, bots: bots.isError || runs.some(q => q.isError), tasks: tasks.isError }}
      refresh={() => { queries.forEach(q => void q.refetch()); }}
      resume={session => void resume(session, "chat").catch(e => toast(String(e)))}
      openProject={path => {
        const session = [...sessions, ...hiddenSessions].find(s => s.path === path);
        if (session) {
          desk.setActiveSlug(session.slug);
          void desk.restoreSessionTiles([session.slug]).catch(e => toast(String(e)));
        }
        void navigate({ to: SCREEN_ROUTE.sesje });
      }}
    />
  );
}
