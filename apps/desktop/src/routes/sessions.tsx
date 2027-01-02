import { FilePanelLayout } from "@/components/file-panel/FilePanel";
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listedSwarms, swarmSlugs, type Bootstrap, type Layout } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { isDropPathSupported } from "@/lib/dropPath";
import { closeBeside, openBeside, useLinks } from "@/lib/links";
import { nativeBrowser, sessionBrowserId } from "@/lib/nativeBrowser";
import { usePageStage } from "@/lib/pageStage";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { showSwarm, useShownSwarm } from "@/lib/shownSwarm";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { readLastChoice, startChoice } from "@/lib/lastChoice";
import { usePrefs, useT } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { SessionContextDialogs, SessionContextMenu, type SessionMenuState } from "@/components/SessionContextMenu";
import {
  applyCopyValue,
  applyEditDetails,
  applyGroup,
  applyHandToBot,
  applyMute,
  applyPin,
  applySleep,
  applyStatus,
  applyUnread,
  belongsToProject,
  CONTEXT_STATUSES,
  isDestructiveAction,
  targetFromDataset,
  toWake,
  withoutSlept,
  type ContextTarget,
} from "@/lib/contextMenu";
import type { Bot } from "@desk2/protocol";
import { TerminalTile } from "@/components/TerminalTile";
import { disposeAllLiveTerminals, retainLiveTerminals, setLiveTerminalsDocumentVisible } from "@/lib/liveTerminal";
import {ChatLauncher,type LaunchChoice} from "@/components/chat/ChatLauncher";
import { wakeSlept, whileMoving } from "@/lib/wakeSlept";
import { ChatPane } from "@/components/chat/ChatPane";
import { newWorktreesOnDisk, useWorktreeDisk } from "@/lib/worktreeDisk";
import { HelperDialog } from "@/components/chat/HelperDialog";
import { sessionTileViews } from "@/lib/chatUi";
import { readNewSessionView, storeNewSessionView, type NewSessionView } from "@/lib/newSessionView";
import { NewSessionMenu } from "@/components/NewSessionMenu";
import { InstallAgentDialog, type PendingAgentInstall } from "@/components/InstallAgentDialog";
import { isMissingAgent } from "@/lib/agentCatalog";
import { agentName } from "@/lib/projectView";
import { useChatThread, useQuietChats } from "@/state/chats";
import { useNotices } from "@/state/notices";
import { HostHead } from "@/peer/PeerParts";
import { usePeers } from "@/peer/peers";
import "@/components/notices/notices.css";
import { askClose, restoreClosed, useClosing } from "@/lib/closing";
import { focusQuietly, isQuietFocus } from "@/lib/quietFocus";
import { useClosedRecords } from "@/lib/closedProjects";
import { sessionOverrides } from "@/lib/sessionOverrides";
import { resolveHandoffSource } from "@/lib/handoffSource";
import { isLoose, showLoose } from "@/lib/keptChats";
import { arrange, watchArrange, type ArrangeDrop } from "@/lib/arrange";
import { renamedProject, renamedSession } from "@/state/sessionParity";
import { toggleChanges, useChangesPane } from "@/lib/chatView";
import { openHistory, useHistory } from "@/lib/sessionHistory";
import { tileChatId, tileChatOptions, tileQuestion, type TileView } from "@/lib/tileChat";
import { tilePlaces } from "@/lib/tilePlaces";
import { useShownArtifact } from "./artifacts/artifactData";
import { joinProjectPath } from "./filesModel";
import { useFlowRuns } from "./flow/flowData";
import { hideSwarmId, loadHiddenSwarms } from "@/lib/sessionCleanup";
import { flowSessions } from "./flow/flowModel";
import { SwarmRow } from "./flow/SwarmRows";
import { SwarmScreen } from "./flow/SwarmScreen";
import { useSwarmWords } from "./flow/swarmOpen";
import { buildSesModel, rootPathOf, type WorkflowLoadStatus } from "./sessionsModel";
import { waitingRows } from "./sessionsWaiting";
import { useProgramStatuses } from "@/lib/programStatus";
import { Component } from "./dc/sessions.logic";
import { useSessionBackground } from "@/components/BackgroundPanel";
import { useQueued } from "@/components/workStatus";
import { useCloudRuns, useCloudStatus } from "@/components/cloudStatus";
import { CLOUD_RUNS_KEY, cloudApi, isCloudSlug, type CloudRunAction, type CloudWish } from "@/lib/cloud";
import { FrontConnectedView } from "@/components/front";
import { consumePendingOpenFront, type OpenFrontRequest } from "@/lib/frontSource";
import "@/components/cloud.css";
import template from "./dc/sessions.tpl.html?raw";

const hostHead = (head: ComponentProps<typeof HostHead>) => <HostHead {...head} />;

/** The panel beside the sessions follows every word of the open conversation; the screen around it does not. */
function OpenFilePanel({ chat, ...props }: Omit<ComponentProps<typeof FilePanelLayout>, "turns"> & { chat?: string }) {
  return <FilePanelLayout {...props} turns={useChatThread(chat ?? "")?.chat.turns} />;
}

function OpenHelper({ chat, ...props }: Omit<ComponentProps<typeof HelperDialog>, "chatId" | "turns"> & { chat: string }) {
  return <HelperDialog {...props} chatId={chat} turns={useChatThread(chat)?.chat.turns ?? []} />;
}

/** Sesje (Sesje.dc.html): tiles of live agent terminals on the real tmux/pty sessions. */
export function SessionsView() {
  const tr = useTr();
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { term } = usePrefs();
  const {
    home, layout, projects, sessions, hiddenSessions, states, branches, missingFolders, dirtyCounts, activeSlug, setActiveSlug,
    accounts, agents, accountSwitchSlug, setAccountSwitchSlug, accountAsk,
    openProjectSession, restoreSessionTiles, killSession, updateLayout,
    paletteOpen, setPaletteOpen, runOpen, setRunOpen,
    newProjectOpen, setNewProjectOpen, setNewProjectName, setWorkflowFocus, locked, startupRestoring,
    sessionPreviewRequested, setSessionPreviewRequested,
  } = useDesk();
  const tauri = isTauriRuntime();
  // An artifact in the panel covers the browser: ⌘W then shows the browser, not closes it.
  const covered = !!useShownArtifact("panel");
  const browserSession = sessionBrowserId(activeSlug);
  const browserOpen = useLinks().open.has(browserSession) && !covered;
  const activeChat = tileChatId(activeSlug ?? "");
  const changesOpen = useChangesPane(activeChat).open;
  const shortcutHandlerRef = useRef<((id: string) => boolean) | null>(null);
  const keysRef = useRef<((e: React.KeyboardEvent) => void) | null>(null);
  const activeRef = useRef(activeSlug);
  activeRef.current = activeSlug;
  const [launcher,setLauncher]=useState<{path:string;agent:string}|null>(null);
  const [hosts, setHosts] = useState<Record<string, HTMLElement>>({});
  const [chatHosts, setChatHosts] = useState<Record<string, HTMLElement>>({});
  const [frontHosts, setFrontHosts] = useState<Record<string, HTMLElement>>({});
  const place = useMemo(() => tilePlaces({ term: setHosts, chat: setChatHosts, front: setFrontHosts }), []);
  const [frontOpenByProj, setFrontOpenByProj] = useState<Record<string, boolean>>({});
  const [frontProblemByProj, setFrontProblemByProj] = useState<Record<string, string | null>>({});
  const { store, threads, kept } = useQuietChats();
  const historyOpen = !!useHistory();
  const closing = !!useClosing();
  const closed = useClosedRecords();
  const [now,setNow] = useState(() => Date.now());
  const [menu, setMenu] = useState<SessionMenuState | null>(null);
  /** "+" of a project that waits for the answer: a chat or a terminal. */
  const [newSession, setNewSession] = useState<{ path: string; agent: string; button: HTMLElement } | null>(null);
  const [pendingInstall, setPendingInstall] = useState<(PendingAgentInstall & { path: string }) | null>(null);
  const [installBusy, setInstallBusy] = useState(false);
  const [helper, setHelper] = useState<{ slug: string; id: string } | null>(null);
  const [dialog, setDialog] = useState<"edit" | "group" | null>(null);
  const [dialogTarget, setDialogTarget] = useState<ContextTarget | null>(null);
  const botsQuery = useQuery({ queryKey: ["automations"], queryFn: () => api.automationsList(), retry: false });
  const bots: Bot[] = botsQuery.data ?? [];
  const [fromChat, setFromChat] = useState<{ slug: string; title: string; fromChat: string } | null>(null);
  const prevActiveRef = useRef(activeSlug);
  const queued = useQueued(tauri && !locked);
  const background = useSessionBackground(tauri && !locked, now);
  const mainProjectPaths = useMemo(() => projects.filter((p) => !p.worktreeOf).map((p) => p.path), [projects]);
  const { data: cloudStatus } = useCloudStatus(mainProjectPaths, tauri && !locked);
  const { data: cloudRuns } = useCloudRuns(tauri && !locked);
  const workflowsQuery = useQuery({
    queryKey: ["workflows"],
    queryFn: () => api.workflowList(),
    retry: false,
  });
  const workflows = workflowsQuery.data ?? [];
  const workflowStatus: WorkflowLoadStatus = workflowsQuery.isError
    ? "error"
    : workflowsQuery.isSuccess
      ? "ready"
      : "loading";

  useEffect(() => {
    const onShortcut = (ev: Event) => {
      const id = (ev as CustomEvent<string>).detail;
      if (shortcutHandlerRef.current?.(id)) {
        ev.preventDefault();
      }
    };
    window.addEventListener("desk-shortcut", onShortcut);
    return () => window.removeEventListener("desk-shortcut", onShortcut);
  }, []);

  // For the ages in minutes. What counts seconds draws itself (`EverySecond`).
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    const applyFocus = (slug: string) => {
      if (!slug || !sessions.some((s) => s.slug === slug)) return false;
      setActiveSlug(slug);
      try { sessionStorage.removeItem("desk.focusSlug"); } catch { /* ignore */ }
      void api.handoffForSession(slug).then((rec) => {
        if (rec) {
          setFromChat({ slug, title: rec.title, fromChat: rec.fromChat });
        }
      }).catch(() => {});
      return true;
    };
    let pending = "";
    try { pending = sessionStorage.getItem("desk.focusSlug") ?? ""; } catch { pending = ""; }
    if (pending) applyFocus(pending);
    const onFocus = (ev: Event) => {
      const slug = (ev as CustomEvent<{ slug?: string }>).detail?.slug ?? "";
      if (slug && !applyFocus(slug)) {
        void qc.refetchQueries({ queryKey: ["sessions"] });
      }
    };
    window.addEventListener("desk2:focus-session", onFocus);
    return () => window.removeEventListener("desk2:focus-session", onFocus);
  }, [sessions, setActiveSlug, qc]);

  useEffect(() => {
    const prev = prevActiveRef.current;
    prevActiveRef.current = activeSlug;
    if (fromChat && activeSlug !== fromChat.slug && prev === fromChat.slug) setFromChat(null);
  }, [activeSlug, fromChat]);

  const [nativeFile, setNativeFile] = useState(false);
  usePageStage("preview", () => document.querySelector(".se .se-preview .native-slot"), nativeFile);
  // ⌘W while the file on screen has the keyboard; the browser beside the session closes itself.
  useEffect(() => {
    if (!tauri || !nativeFile) return;
    const listening = nativeBrowser.onCloseKey(() => {
      if (document.querySelector(".se .se-preview")) shortcutHandlerRef.current?.("preview");
    });
    return () => void listening.then((off) => off());
  }, [tauri, nativeFile]);

  const programs = useProgramStatuses();
  const installedChatAgents = useMemo(
    () => agents.filter((a) => a.installed && ["claude", "codex", "gemini", "antigravity", "opencode"].includes(a.id)),
    [agents],
  );
  const { data: flowRuns } = useFlowRuns();
  const { data: chatDir } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const flows = useMemo(() => flowSessions(flowRuns ?? []), [flowRuns]);
  const threadOverrides = useMemo(
    () => sessionOverrides(threads, agents, {
      sessions: [...sessions, ...hiddenSessions, ...(layout?.slept ?? [])],
      layout,
      flows,
    }),
    [threads, agents, sessions, hiddenSessions, layout, flows],
  );
  // Read again when a chat opens or a session comes: a kept name changes only in an open chat.
  const chatNames = useMemo(() => kept.tileNames(), [kept, threads, sessions, hiddenSessions]); // eslint-disable-line react-hooks/exhaustive-deps
  const disk = useWorktreeDisk();
  const notices = useNotices();
  // Without another computer the first row of the tree stays as it is.
  const several = usePeers().computers.length > 0;
  const { dots } = notices.view;
  // Marked by hand, or something came that was not opened yet, here or on a phone.
  const listed = useMemo(() => layout && { ...layout, unread: [...(layout.unread ?? []), ...dots] }, [layout, dots]);
  const shown = useShownSwarm();
  const minute = Math.floor(now / 60_000);
  const [hiddenSwarms, setHiddenSwarms] = useState<Set<string>>(() => loadHiddenSwarms());
  const swarms = useMemo(
    () => listedSwarms(flowRuns ?? [], minute * 60_000).filter((run) => !hiddenSwarms.has(run.id)),
    [flowRuns, minute, hiddenSwarms],
  );
  // A swarm is one row: the sessions of its agents are in it, not next to it. The one the owner looks at stays.
  const theirs = useMemo(() => swarmSlugs(swarms), [swarms]);
  const looked = !shown && activeSlug && theirs.has(activeSlug) ? activeSlug : null;
  const model = useMemo(
    () => {
      if (!listed) return null;
      const own = <T extends { slug: string }>(all: T[]) => (theirs.size ? all.filter((s) => s.slug === looked || !theirs.has(s.slug)) : all);
      return buildSesModel({
        projects, sessions: own(sessions), hidden: own(hiddenSessions), states, branches, missingFolders, dirtyCounts, layout: theirs.size ? { ...listed, slept: own(listed.slept ?? []) } : listed,
        now, accounts, programs, threadOverrides, chatNames, flows, swarms: swarms.map((run) => run.project), chatDir, disks: disk.disks, cloudRuns, tr,
      });
    },
    [listed, projects, sessions, hiddenSessions, states, branches, missingFolders, dirtyCounts, now, accounts, programs, threadOverrides, chatNames, flows, swarms, theirs, looked, chatDir, disk, cloudRuns, tr],
  );
  const swarm = shown && flowRuns?.find((run) => run.id === shown.run);
  const words = useSwarmWords();
  // Drawn again with the tree, never with the words of an agent: `threads` stays the same while they only write.
  const waiting = useMemo(
    () => (model ? waitingRows({
      sessions: model.sessions.filter((s) => !theirs.has(s.slug)), projects: model.projects, pending: (slug) => tileQuestion(threads, slug),
      states, notices: notices.view.rows, swarms: swarms.map((run) => ({ run, projId: rootPathOf(run.project, projects) })), words, now,
    }) : []),
    [model, theirs, threads, states, notices.view.rows, swarms, projects, words, now],
  );

  useEffect(() => {
    const applyOpenFront = (req: OpenFrontRequest) => {
      if (!req.projectPath) return;
      setFrontOpenByProj((prev) => ({ ...prev, [req.projectPath]: true }));
      if (req.problemId !== undefined) {
        setFrontProblemByProj((prev) => ({ ...prev, [req.projectPath]: req.problemId ?? null }));
      }
      const hit = sessions.find((s) => s.path === req.projectPath);
      if (hit) setActiveSlug(hit.slug);
    };
    const pending = consumePendingOpenFront();
    if (pending) applyOpenFront(pending);
    const onOpenFront = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenFrontRequest>).detail;
      if (detail) applyOpenFront(detail);
    };
    window.addEventListener("desk2:open-front", onOpenFront);
    return () => window.removeEventListener("desk2:open-front", onOpenFront);
  }, [sessions, setActiveSlug]);

  // The chat of a tile is its own agent session. After a restart or a reload it goes on where it was.
  const [unavailable, setUnavailable] = useState<Set<string>>(new Set());
  useEffect(() => {
    for (const slug of Object.keys(chatHosts)) {
      const session = sessions.find((x) => x.slug === slug);
      if (session && !kept.open(tileChatId(slug))) store.create(tileChatOptions(session, layout, agents));
    }
  }, [chatHosts, agents, layout, sessions, store, kept]);

  useEffect(() => {
    setUnavailable((prev) => {
      const live = [...prev].filter((slug) => sessions.some((s) => s.slug === slug));
      return live.length === prev.size ? prev : new Set(live);
    });
  }, [sessions]);

  useEffect(() => {
    if (!model || !sessionPreviewRequested) return;
    // ⌘W on another screen: the pane below has registered itself by now.
    setSessionPreviewRequested(false);
    openBeside();
  }, [model, sessionPreviewRequested, setSessionPreviewRequested]);

  useEffect(() => {
    retainLiveTerminals(sessions.map((s) => s.slug));
  }, [sessions]);

  useEffect(() => {
    const onVisibility = () => setLiveTerminalsDocumentVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      disposeAllLiveTerminals();
    };
  }, []);

  useEffect(() => {
    const hash = window.location.hash;
    const query = hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "";
    const params = new URLSearchParams(query);
    const focus = params.get("focus");
    const kind = params.get("kind");
    if (!focus || !model) return;
    const slug = kind === "session" ? focus : model.sessions.find((session) => session.projId === focus || session.slug === focus)?.slug;
    // The model changes all the time: what is active already is not chosen again, which would close a swarm.
    if (slug && slug !== activeRef.current) setActiveSlug(slug);
  }, [model, setActiveSlug]);

  const readSlug = useRef<string | null>(null);
  useEffect(() => {
    if (!layout || !activeSlug) return;
    // Opening a session marks it read. Staying on it must not undo "mark unread".
    if (sessions.length === 0) return;
    if (readSlug.current === activeSlug) return;
    readSlug.current = activeSlug;
    const unread = layout.unread ?? [];
    if (!unread.includes(activeSlug) && !unread.some((key) => sessions.find((session) => session.slug === activeSlug)?.path === key)) return;
    const session = sessions.find((item) => item.slug === activeSlug);
    void updateLayout(applyUnread(layout, {
      kind: "session",
      id: activeSlug,
      path: session?.path ?? activeSlug,
      projectPath: session?.path ?? activeSlug,
      name: activeSlug,
      slug: activeSlug,
      live: true,
      slept: false,
    }, false));
  }, [activeSlug, layout, sessions, updateLayout]);

  useEffect(() => {
    const extras = () => ({
      sessions: [...sessions, ...hiddenSessions],
      branches,
      states: states.map((state) => ({ slug: state.slug, sessionId: state.sessionId })),
      slept: layout?.slept ?? [],
      liveSlugs: new Set(sessions.map((session) => session.slug)),
    });
    const hostOf = (node: EventTarget | null) => {
      const el = node instanceof Element ? node : null;
      if (!el || el.closest(".se-xterm, .xterm")) return null;
      return el.closest<HTMLElement>("[data-ctx-kind]");
    };
    const openAt = (host: HTMLElement, x: number, y: number, fromKeyboard: boolean, restore: HTMLElement | null) => {
      if (!layout) return;
      const target = targetFromDataset(host, extras());
      if (!target) return;
      setMenu({ target, x, y, fromKeyboard, restore });
    };
    const onContext = (event: MouseEvent) => {
      const host = hostOf(event.target);
      if (!host) return;
      event.preventDefault();
      openAt(host, event.clientX, event.clientY, false, host);
    };
    const onClick = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-ctx-more]") : null;
      if (!button) return;
      const host = hostOf(button);
      if (!host) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = button.getBoundingClientRect();
      openAt(host, rect.left, rect.bottom + 4, true, button);
    };
    const onKey = (event: KeyboardEvent) => {
      if (!(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
      const focus = document.activeElement;
      // With the focus on the screen itself, the chosen row is that of the open session.
      const host = hostOf(focus) ?? (focus?.matches(".scr.se") ? hostOf(focus.querySelector(".se-item[aria-current=true]")) : null);
      if (!host) return;
      event.preventDefault();
      const rect = host.getBoundingClientRect();
      openAt(host, rect.left + 12, rect.bottom, true, document.activeElement instanceof HTMLElement ? document.activeElement : host);
    };
    window.addEventListener("contextmenu", onContext);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("contextmenu", onContext);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [layout, sessions, hiddenSessions, branches, states]);

  const dropRef = useRef<(drop: ArrangeDrop) => void>(() => {});
  dropRef.current = (drop) => {
    const patch = layout && model && arrange(layout, model, drop);
    if (patch) void updateLayout(patch).catch((e) => toast(String(e)));
  };
  useEffect(() => watchArrange((drop) => dropRef.current(drop)), []);

  if (!layout || !model) return null;

  const pathOf = (slug: string) => sessions.find((s) => s.slug === slug)?.path;
  const pickUnifiedStartAgent = (preferred?: string) => {
    if (preferred && installedChatAgents.some((a) => a.id === preferred)) return preferred;
    const configured = layout?.leaderAgent;
    if (configured && configured !== "auto" && installedChatAgents.some((a) => a.id === configured)) return configured;
    return installedChatAgents[0]?.id ?? "claude";
  };
  const openUnifiedSession = async (path: string, preferredAgent?: string, view: TileView = "chat") => {
    const startAgent = pickUnifiedStartAgent(preferredAgent);
    // Never silently run a background installer behind a broken "not found" chat (W-04):
    // if the chosen agent CLI is missing, ask first and run installation with visible progress in a terminal.
    if (startAgent !== "shell") {
      let latestAgents = agents;
      if (tauri && !latestAgents.some((a) => a.id === startAgent && a.installed)) {
        const refreshed = await api.listAgents().catch(() => null);
        if (refreshed) {
          latestAgents = refreshed;
          qc.setQueryData(["agents"], refreshed);
        }
      }
      if (isMissingAgent(latestAgents, startAgent)) {
        const command = tauri
          ? await api.agentCliCommand(startAgent)
          : (latestAgents.find((a) => a.id === startAgent)?.installHint || "");
        if (!command) throw new Error(tr("Nie znaleziono programu tego agenta na komputerze."));
        setPendingInstall({ path, agent: startAgent, agentName: agentName(startAgent), command, mode: "chat" });
        return;
      }
    }
    // One click asks nothing: it takes what the person picked last, else the project's or the default account.
    const start = startChoice(readLastChoice(), startAgent, path, layout, accounts, agents);
    const slug = await openProjectSession(path, startAgent, { view, account: start.account });
    if (!slug || view === "term") return;
    // The new tile may have made its chat already, without knowing about Auto.
    if (!store.get(tileChatId(slug))?.chat.turns.length) {
      store.create({ ...tileChatOptions({ slug, path, agent: startAgent, account: start.account }, layout, agents), ...start.chat });
    }
  };
  const confirmPendingInstall = async () => {
    if (!pendingInstall || installBusy) return;
    setInstallBusy(true);
    try {
      const script = tauri
        ? await api.agentCliCommand(pendingInstall.agent, { runLogin: true })
        : pendingInstall.command;
      const targetPath = pendingInstall.path;
      setPendingInstall(null);
      await openProjectSession(targetPath, "shell", { view: "term", input: script });
      void qc.invalidateQueries({ queryKey: ["agents"] });
    } catch (e) {
      setPendingInstall(null);
      toast(String(e));
    } finally {
      setInstallBusy(false);
    }
  };
  const openPicked = (path: string, agent: string, view: NewSessionView) =>
    void (view === "shell" ? openProjectSession(path, "shell", { view: "term" }) : openUnifiedSession(path, agent, view)).catch((e) => toast(String(e)));
  const actions = {
    // Unified session launch: 1 click opens a ready chat session where any installed model/Auto/Kierownik can be picked.
    launch: (path: string, agent: string) => {
      void openUnifiedSession(path, agent).catch((e) => toast(String(e)));
    },
    // "+" of a project: asks for a chat, the CLI of the agent or a shell, unless the answer is remembered. Shift asks again.
    launchFrom: (path: string, agent: string, button: HTMLElement, ask: boolean) => {
      const view = readNewSessionView();
      if (view && !ask && !(view === "chat" && layout.chatUi === false)) openPicked(path, agent, view);
      else setNewSession({ path, agent, button });
    },
    open: (path: string, agent: string, opts?: { place?: CloudWish; task?: string; branch?: string }) =>
      opts ? openProjectSession(path, agent, opts) : openProjectSession(path, agent),
    cloudDecide: (path: string, agent: string, wish: CloudWish, needsComputer = false) =>
      cloudApi.decide(path, agent, wish, needsComputer),
    cloudAct: async (id: string, action: CloudRunAction) => {
      const updated = await cloudApi.act(id, action);
      await qc.invalidateQueries({ queryKey: CLOUD_RUNS_KEY });
      if ((action === "close" || action === "moveLocal") && activeSlug === `cloud:${id}`) setActiveSlug(null);
      if (action === "merge" || action === "discard") await qc.invalidateQueries({ queryKey: ["branches"] });
      return updated;
    },
    reviewCloud: (id: string) => void navigate({ to: SCREEN_ROUTE.przeglad, search: { cloud: id } as never }),
    openCloudSession: (url: string) => api.openExternal(url),
    openCloudConsent: () => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "smooth" } as never }),
    reopen: async (path: string) => {
      await openUnifiedSession(path);
    },
    wakeProject: async (path: string) => {
      const target: ContextTarget = {
        kind: "project",
        id: path,
        path,
        projectPath: path,
        name: projects.find((p) => p.path === path)?.name ?? path,
        live: false,
        slept: true,
      };
      await wakeTarget(target);
    },
    wakeSession: async (slug: string) => {
      const asleep = layout.slept?.find((s) => s.slug === slug);
      if (asleep) await wakeTarget({ kind: "session", id: slug, slug, path: asleep.path, projectPath: asleep.path, name: slug, live: false, slept: true });
    },
    // The question, the end of the agents and the way back: ClosingHost.
    closeWorktree: (path: string, name: string) => askClose({ kind: "project", path, name, worktree: true }),
    closeProject: (path: string, name: string) => askClose({ kind: "project", path, name }),
    removeProject: (path: string, name: string) => askClose({ kind: "project", path, name, remove: true }),
    closeSession: (slug: string, ask?: boolean) => askClose({ kind: "session", slug, ask }),
    sleepSession: (slug: string) => askClose({ kind: "session", slug, sleep: true }),
    showSessions: (slugs: string[]) => restoreSessionTiles(slugs),
    restoreClosed: (id?: string) => restoreClosed(id),
    focus: (slug: string) => setActiveSlug(slug),
    switchAccount: (slug: string) => {
      const session = sessions.find((s) => s.slug === slug);
      if (session?.agent !== "claude") { toast(tr("Konto można zmienić tylko w sesji Claude.")); return; }
      setActiveSlug(slug);
      setAccountSwitchSlug(slug);
    },
    rename: (path: string, name: string) => updateLayout({ titles: renamedProject(layout.titles, path, name) }),
    renameSession: async (slug: string, name: string) => {
      const session = [...sessions, ...hiddenSessions].find((s) => s.slug === slug);
      if (session) await updateLayout({ titles: renamedSession(layout.titles, session, name) });
    },
    setAutostart: (path: string, on: boolean) =>
      updateLayout({ autostart: on ? [...new Set([...layout.autostart, path])] : layout.autostart.filter((p) => p !== path) }),
    loadBranches: (path: string) => api.gitBranches(path),
    switchBranch: async (path: string, branch: string) => {
      await api.gitSwitch(path, branch);
      await qc.invalidateQueries({ queryKey: ["branches"] });
    },
    saveLayout: (patch: Partial<Layout>) => updateLayout(patch),
    setFont: (n: number) => void updateLayout({ fontSize: n }),
    listFiles: (path: string) => api.projectFiles(path),
    readProjectFile: async (projectPath: string, rel: string): Promise<{ absPath: string; text: string }> => {
      if (!tauri) {
        const absPath = joinProjectPath(projectPath, rel);
        const text = await api.readText(absPath);
        return { absPath, text };
      }
      const absPath = await api.previewFile(projectPath, rel);
      await api.previewVisible(false).catch(() => {});
      const text = await api.readText(absPath);
      return { absPath, text };
    },
    saveProjectFile: async (projectPath: string, rel: string, absPath: string | undefined, text: string, base?: string): Promise<boolean> => {
      if (!tauri) throw new Error(tr("Zapis pliku wymaga aplikacji desktopowej Desk."));
      const target = absPath || (await api.previewFile(projectPath, rel));
      if (!absPath) await api.previewVisible(false).catch(() => {});
      return api.writeText(target, text, base);
    },
    showNativeFile: async (projectPath: string, rel: string): Promise<void> => {
      if (!tauri) return;
      setNativeFile(true);
      await api.previewFile(projectPath, rel);
      await api.previewVisible(true).catch(() => {});
    },
    openBrowser: (url?: string) => void openBeside(url),
    closeBrowser: () => closeBeside(browserSession),
    hideNativePreview: () => {
      setNativeFile(false);
      if (tauri) void api.previewVisible(false).catch(() => {});
    },
    closeNativePreview: () => {
      if (tauri) void api.previewClose().catch(() => {});
    },
    reveal: (path: string) => api.revealPath(path),
    createWorktree: async (projectPath: string, branch: string, base?: string, agent?: string) => {
      const created = await api.createSessionWorktree(projectPath, branch, base, agent);
      await qc.invalidateQueries({ queryKey: ["projects"] });
      return created;
    },
    openRole: (role: "lead" | "worker", slug?: string) => {
      if (slug) setActiveSlug(slug);
      setWorkflowFocus(role);
      void navigate({ to: SCREEN_ROUTE.workflow });
    },
  };
  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });
  const fontSize = layout.fontSize || 12;

  const copyText = async (text: string) => {
    if (tauri) {
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await writeText(text);
      return;
    }
    if (!navigator.clipboard?.writeText) throw new Error("clipboard");
    await navigator.clipboard.writeText(text);
  };

  const fail = (error: unknown) => toast(t("ctx.failed", { e: String(error) }));

  const wakeTarget = async (target: ContextTarget) => {
    const awake = (slugs: string[]) => updateLayout((now) => withoutSlept(now, slugs));
    // It may get another slug. Its terminal and its chat are two conversations: both go on.
    const { woken, cancelled, noCommand, failed } = await wakeSlept(toWake(layout, target), {
      live: api.listSessions,
      open: (item) => openProjectSession(item.path, item.agent, {
        account: item.account || undefined, resume: item.sessionId ?? undefined, command: item.command ?? undefined, wake: item,
      }),
      carry: (slug) => kept.carry(slug),
      show: (slug) => { kept.revive(slug); setActiveSlug(slug); },
      awake: (slug) => awake([slug]),
    });
    const names = (items: { slug: string }[]) => items.map(({ slug }) => model.sessions.find((s) => s.slug === slug)?.title ?? slug).join(", ");
    if (woken.length) toast(cancelled.length + noCommand.length + failed.length ? t("ctx.wokeSome", { n: woken.length }) : t("ctx.woke"));
    if (failed.length) toast(t("ctx.notWoke", { list: names(failed.map((f) => f.item)), e: failed[0].error }));
    if (noCommand.length) {
      toast(t("ctx.wakeNoCommand", { list: names(noCommand) }), t("ctx.wakeForget"), () => void awake(noCommand.map((s) => s.slug)).catch(fail));
    }
  };

  const runCtxAction = async (id: string, target: ContextTarget) => {
    setMenu(null);
    try {
      if (id === "closeBrowser") {
        closeBeside(browserSession);
        return;
      }
      if (isDestructiveAction(id)) {
        const name = model.projects.find((p) => p.path === target.projectPath)?.name ?? target.name;
        actions.removeProject(target.projectPath, name);
        return;
      }
      if (id === "close") {
        if (target.slug) askClose({ kind: "session", slug: target.slug });
        return;
      }
      if (id === "edit") {
        setDialogTarget(target);
        setDialog("edit");
        return;
      }
      if (id === "groupNew") {
        setDialogTarget(target);
        setDialog("group");
        return;
      }
      if (id === "sleep") {
        const next = applySleep(layout, target, [...sessions, ...hiddenSessions]);
        await updateLayout({ slept: next.layout.slept });
        await whileMoving(next.kill, async () => { for (const slug of next.kill) await killSession(slug); });
        if (activeSlug && next.kill.includes(activeSlug)) {
          const sleptNow = new Set(next.kill);
          const nextAwake =
            sessions.find((s) => !sleptNow.has(s.slug) && belongsToProject(s.path, target.projectPath)) ??
            sessions.find((s) => !sleptNow.has(s.slug));
          focusQuietly(nextAwake?.slug);
          if (nextAwake) setActiveSlug(nextAwake.slug);
        }
        toast(t("ctx.slept"));
        return;
      }
      if (id === "wake") {
        await wakeTarget(target);
        return;
      }
      if (id === "unread" || id === "read") {
        // A session is on the list of the notices, so its dot is the same on the phones.
        if (target.kind === "session" && target.slug) notices.act(id === "unread" ? { act: "unread", chat: target.slug } : { act: "seen", chat: target.slug });
        if (target.kind !== "session" || id === "read") await updateLayout(applyUnread(layout, target, id === "unread"));
        return;
      }
      if (id === "mute" || id === "unmute") {
        await updateLayout(applyMute(layout, target, id === "mute"));
        return;
      }
      if (id === "pin" || id === "unpin") {
        await updateLayout(applyPin(layout, target.id, id === "pin"));
        return;
      }
      if ((CONTEXT_STATUSES as readonly string[]).includes(id) || id === "clearStatus") {
        await updateLayout(applyStatus(layout, target.id, id === "clearStatus" ? null : id));
        return;
      }
      if (bots.some((bot) => bot.id === id)) {
        applyHandToBot(bots, target.projectPath, id);
        await api.automationsRunNow(id);
        toast(t("ctx.handed"));
        return;
      }
      if (id === "newWindow") {
        if (!tauri) { toast(t("ctx.desktopOnly")); return; }
        await api.openSessionWindow(target.kind, target.id);
        return;
      }
      if (id === "openFinder" || id === "openEditor" || id === "openTerminal") {
        if (!tauri) { toast(t("ctx.desktopOnly")); return; }
        if (id === "openFinder") await api.revealPath(target.path);
        if (id === "openEditor") await api.openFolderInEditor(target.path);
        if (id === "openTerminal") await api.openInTerminal(target.path);
        return;
      }
      if (id === "copyPath" || id === "copyBranch" || id === "copySessionId") {
        const value = applyCopyValue(target, id === "copyPath" ? "path" : id === "copyBranch" ? "branch" : "sessionId");
        if (!value) return;
        await copyText(value);
        toast(t("ctx.copied"));
        return;
      }
      if (id === "groupRemove") {
        await updateLayout(applyGroup(layout, target.projectPath, { type: "remove" }));
        return;
      }
      if ((layout.projectGroups ?? []).some((group) => group.id === id)) {
        await updateLayout(applyGroup(layout, target.projectPath, { type: "move", groupId: id }));
      }
    } catch (error) {
      fail(error);
    }
  };

  const activeThread = threads.find(t => t.meta.tile === activeSlug);
  const visibleFromChat = fromChat && fromChat.slug === activeSlug ? fromChat : null;
  const handoffSource = visibleFromChat
    ? resolveHandoffSource(visibleFromChat.fromChat, {
        sessions,
        hiddenSessions,
        slept: layout.slept,
        looseThreadIds: threads.filter(isLoose).map((t) => t.meta.id),
        looseRecordIds: (kept.loose?.() ?? []).map((r) => r.id),
      })
    : null;
  const openHandoffSource = () => {
    if (!handoffSource) return;
    setFromChat(null);
    if (handoffSource.kind === "session") {
      setActiveSlug(handoffSource.slug);
    } else if (handoffSource.kind === "hiddenSession") {
      void restoreSessionTiles([handoffSource.slug]).catch(fail);
    } else {
      showLoose(handoffSource.id);
      void navigate({ to: SCREEN_ROUTE.rozmowa });
    }
  };
  const overlayOpen = paletteOpen || runOpen || newProjectOpen || locked || historyOpen || closing || !!accountSwitchSlug || !!accountAsk;
  const headless = activeSlug && chatHosts[activeSlug] && activeThread && !activeThread.meta.mirror;
  const edited = model.projects.find((p) => p.path === dialogTarget?.id);
  return (
    <OpenFilePanel {...(swarm ? { sessionKey: `swarm:${swarm.id}`, root: swarm.project } : {
      sessionKey: activeSlug ?? "", root: pathOf(activeSlug ?? "") ?? "",
      tile: headless ? undefined : activeSlug ?? undefined, base: headless ? activeThread.meta.fileBase : undefined,
      conversation: activeThread?.chat.sessionId ?? sessions.find(s => s.slug === activeSlug)?.sessionId,
      review: activeSlug && !isCloudSlug(activeSlug) ? { tile: activeSlug } : undefined,
      chat: headless || activeThread?.meta.mirror ? activeThread?.meta.id : undefined,
    })}>
    <>
      {visibleFromChat && (
        <div className="muted" style={{ padding: "8px 16px" }}>
          {tr("Z rozmowy")}{visibleFromChat.title ? ` · ${visibleFromChat.title}` : ""}
          {handoffSource ? (
            <button className="btn-ghost" onClick={openHandoffSource}>{tr("Rozmowa")}</button>
          ) : (
            <span> · {tr("nie ma już źródłowej rozmowy")}</span>
          )}
        </div>
      )}
      {launcher&&<ChatLauncher path={launcher.path} initial={launcher.agent} agents={agents} accounts={accounts} onClose={()=>setLauncher(null)}
       onSettings={()=>{setLauncher(null);go("opcje");}} onWorkflow={()=>{setLauncher(null);go("workflow");}}
       onTerminal={()=>{void openProjectSession(launcher.path,"shell",{view:"term"}).then(()=>setLauncher(null)).catch(e=>toast(String(e)));}}
       onLaunch={async(choice:LaunchChoice)=>{
        const slug=await openProjectSession(launcher.path,choice.agent,{view:choice.view,account:choice.account||undefined,model:choice.model?.id,effort:choice.model?.effort??undefined});
        if(slug&&choice.view==="chat"){
          sessionTileViews.set(slug,"chat");
          if(!store.get(tileChatId(slug))?.chat.turns.length){
            store.create({...tileChatOptions({slug,path:launcher.path,agent:choice.agent,account:choice.account},layout,agents),...(choice.model&&{selectedModel:choice.model})});
          }
        }
       }}/>}
      <DcView
        template={template}
        logic={Component}
        props={{
          hostHead: several ? hostHead : undefined,
          model, actions, go, toast, tr, activeSlug, fontSize, home, layout, tileViews: sessionTileViews,
          startupRestoring, startupLocked: locked,
          browserOpen,
          swarms: {
            list: swarms.map((run) => {
              const r = run as unknown as { id: string; project: string; manager?: string; title?: string; name?: string; state?: string; status?: string; endedMs?: number; updatedMs?: number; startedMs?: number };
              const st = r.state || r.status || "";
              const finished = st === "done" || st === "stopped" || st === "failed" || st === "cancelled";
              const refMs = r.endedMs ?? r.updatedMs ?? r.startedMs ?? Date.now();
              return {
                id: run.id,
                projId: rootPathOf(run.project, projects),
                manager: run.manager,
                title: r.title || r.name || run.id,
                finished,
                idleMinutes: Math.max(0, Math.floor((Date.now() - refMs) / 60000)),
              };
            }),
            remove: (id: string) => {
              hideSwarmId(id);
              setHiddenSwarms((prev) => new Set([...prev, id]));
            },
            shown: swarm ? { id: swarm.id, projId: rootPathOf(swarm.project, projects) } : null,
            show: (id: string) => showSwarm(id),
            row: (id: string, shortcut: string, keyOn: boolean, onOpen: () => void, depth?: number, rails?: number[]) => {
              const run = swarms.find((r) => r.id === id);
              return run ? <SwarmRow key={id} run={run} shortcut={shortcut} keyOn={keyOn} onOpen={onOpen} depth={depth} rails={rails} /> : null;
            },
            screen: (lead: ReactNode) => swarm && <SwarmScreen key={swarm.id} run={swarm} lead={lead} agent={shown.agent} onAgent={(agent) => showSwarm(swarm.id, agent)} />,
          },
          place,
          worktreesOnDisk: (project: string) => newWorktreesOnDisk(project, disk),
          keys: layout.keys,
          isTauri: tauri,
          overlayOpen: overlayOpen || !!launcher,
          closed, waiting, unavailable, persistent: qc.getQueryData<Bootstrap>(["bootstrap"])?.persistent,
          workflows,
          workflowStatus,
          bindShortcutRef: (fn: ((id: string) => boolean) | null) => { shortcutHandlerRef.current = fn; },
          bindKeysRef: (fn: ((e: React.KeyboardEvent) => void) | null) => { keysRef.current = fn; },
          openNew: () => {
            setPaletteOpen(false);
            setRunOpen(false);
            setNewProjectName("");
            setNewProjectOpen(true);
          },
          openRun: () => setRunOpen(true),
          openHelper: (slug: string, id: string) => setHelper({ slug, id }),
          queued,
          background: background.rows,
          wakes: background.wakes,
          cloudStatus,
          openHistory: () => openHistory(pathOf(activeSlug ?? "") ?? ""),
          openSettings: (tab: string) => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab } as never }),
          changesOpen,
          toggleChanges: activeSlug && chatHosts[activeSlug] && activeThread ? () => toggleChanges(activeChat) : undefined,
          frontOpenByProj,
          setProjectFrontOpen: (projectPath: string, open: boolean) => {
            setFrontOpenByProj((prev) => (prev[projectPath] === open ? prev : { ...prev, [projectPath]: open }));
          },
        }}
        tr={tr}
      />
      {/* React events of a portal go to its React parent, not to the screen it is drawn in: the shortcuts pass through here. */}
      <div style={{ display: "contents" }} onKeyDown={(e) => keysRef.current?.(e)}>
        {Object.entries(frontHosts).map(([projPath, host]) => {
          const projSess =
            sessions.find((s) => s.path === projPath && s.slug === activeSlug) ??
            sessions.find((s) => s.path === projPath);
          return createPortal(
            <FrontConnectedView
              projectPath={projPath}
              initialProblemId={frontProblemByProj[projPath] ?? null}
              onSwitchAccount={projSess ? () => setAccountSwitchSlug(projSess.slug) : undefined}
            />,
            host,
            `front-${projPath}`,
          );
        })}
        {Object.entries(chatHosts).map(([slug, host]) =>
          store.get(tileChatId(slug))
            ? createPortal(
                <div className="dc-talk chat-tile" onFocus={() => setActiveSlug(slug)}
                  // Not on mouse down: the message field takes the focus then, which would break selecting text.
                  onClick={() => { if (window.getSelection()?.isCollapsed !== false) setActiveSlug(slug); }}>
                  <div className="sheet grow" style={{ flex: 1 }}>
                    <ChatPane threadId={tileChatId(slug)} tile focusInput={activeSlug === slug && !overlayOpen} holdScroll={() => isQuietFocus(slug)} go={(to) => go(to)} />
                  </div>
                </div>,
                host,
                `chat-${slug}`,
              )
            : null,
        )}
        {sessions.map((s) => {
          const host = hosts[s.slug];
          if (!host || s.view === "chat") return null;
          return createPortal(
            <TerminalTile
              key={s.slug}
              bare
              session={s}
              themeId={term}
              fontSize={fontSize}
              active={activeSlug === s.slug}
              focusInput={!overlayOpen}
              keys={layout.keys}
              dropPathEnabled={isDropPathSupported() && (layout.dropPath ?? true)}
              lensesEnabled={(layout.lenses ?? true) && !(layout.lensesOff ?? []).includes(s.slug)}
              onFocus={() => setActiveSlug(s.slug)}
              tmux={qc.getQueryData<Bootstrap>(["bootstrap"])?.persistent}
            />,
            host,
            s.slug,
          );
        })}
      </div>
      {background.panel}
      {helper && (
        <OpenHelper
          chat={tileChatId(helper.slug)}
          root={pathOf(helper.slug) ?? ""}
          helperId={helper.id}
          onClose={() => setHelper(null)}
        />
      )}
      {newSession && (
        <NewSessionMenu
          button={newSession.button}
          chat={layout.chatUi !== false}
          saved={readNewSessionView()}
          onClose={() => setNewSession(null)}
          onPick={(view, remember) => {
            storeNewSessionView(remember ? view : null);
            setNewSession(null);
            openPicked(newSession.path, newSession.agent, view);
          }}
        />
      )}
      {pendingInstall && (
        <InstallAgentDialog
          pending={pendingInstall}
          busy={installBusy}
          onConfirm={() => void confirmPendingInstall()}
          onCancel={() => setPendingInstall(null)}
        />
      )}
      <SessionContextMenu
        menu={menu}
        layout={listed ?? layout}
        bots={bots}
        browserOpen={browserOpen}
        t={t}
        onClose={() => setMenu(null)}
        onAction={(id, target) => void runCtxAction(id, target)}
      />
      <SessionContextDialogs
        kind={dialog}
        target={dialogTarget}
        layout={layout}
        project={edited && { path: edited.path, name: projects.find((p) => p.path === edited.path)?.name ?? edited.name, talks: edited.talks }}
        t={t}
        onCancel={() => { setDialog(null); setDialogTarget(null); }}
        onSaveEdit={(name, color, icon) => {
          const target = dialogTarget;
          setDialog(null);
          setDialogTarget(null);
          if (!target) return;
          void updateLayout(applyEditDetails(layout, target, name, color, target.kind === "project" ? icon : undefined)).then(() => toast(t("ctx.saved"))).catch(fail);
        }}
        onSaveGroup={(name) => {
          const target = dialogTarget;
          setDialog(null);
          setDialogTarget(null);
          if (!target || !name.trim()) return;
          void updateLayout(applyGroup(layout, target.projectPath, { type: "new", name })).then(() => toast(t("ctx.saved"))).catch(fail);
        }}
      />
    </>
    </OpenFilePanel>
  );
}

