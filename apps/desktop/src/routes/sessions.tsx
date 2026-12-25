import { FilePanelLayout } from "@/components/file-panel/FilePanel";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Bootstrap, Layout } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { isDropPathSupported } from "@/lib/dropPath";
import { closeBeside, openBeside, useLinks } from "@/lib/links";
import { DESK_SESSION, nativeBrowser } from "@/lib/nativeBrowser";
import { usePageStage } from "@/lib/pageStage";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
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
  applyWake,
  CONTEXT_STATUSES,
  isDestructiveAction,
  targetFromDataset,
  type ContextTarget,
} from "@/lib/contextMenu";
import type { Bot } from "@desk2/protocol";
import { TerminalTile } from "@/components/TerminalTile";
import { disposeAllLiveTerminals, retainLiveTerminals, setLiveTerminalsDocumentVisible } from "@/lib/liveTerminal";
import {ChatLauncher,type LaunchChoice} from "@/components/chat/ChatLauncher";
import { ChatPane } from "@/components/chat/ChatPane";
import { newWorktreesOnDisk, useWorktreeDisk } from "@/lib/worktreeDisk";
import { HelperDialog } from "@/components/chat/HelperDialog";
import { sessionTileViews } from "@/lib/chatUi";
import { readNewSessionView, storeNewSessionView } from "@/lib/newSessionView";
import { NewSessionMenu } from "@/components/NewSessionMenu";
import { useChats } from "@/state/chats";
import { useNotices } from "@/state/notices";
import "@/components/notices/notices.css";
import { askClose, restoreClosed, useClosing } from "@/lib/closing";
import { useClosedRecords } from "@/lib/closedProjects";
import { sessionOverrides } from "@/lib/sessionOverrides";
import { BROWSER_TOOL } from "@/lib/browserSteps";
import { arrange, watchArrange, type ArrangeDrop } from "@/lib/arrange";
import { isQuestionTool } from "@/lib/attention";
import { approvalLine } from "@/lib/chatModel";
import { renamedProject, renamedSession } from "@/state/sessionParity";
import { toggleChanges, useChangesPane } from "@/lib/chatView";
import { openHistory, useHistory } from "@/lib/sessionHistory";
import { tileChatId, tileChatOptions, tileQuestion, type TileView } from "@/lib/tileChat";
import { useShownArtifact } from "./artifacts/artifactData";
import { joinProjectPath } from "./filesModel";
import { useFlowRuns } from "./flow/flowData";
import { flowSessions } from "./flow/flowModel";
import { buildSesModel, type ChatPendingEntry, type WorkflowLoadStatus } from "./sessionsModel";
import { useProgramStatuses } from "@/lib/programStatus";
import { Component } from "./dc/sessions.logic";
import { useSessionBackground } from "@/components/BackgroundPanel";
import { useQueued } from "@/components/workStatus";
import { useCloudRuns, useCloudStatus } from "@/components/cloudStatus";
import { CLOUD_RUNS_KEY, cloudApi, isCloudSlug, type CloudRunAction, type CloudWish } from "@/lib/cloud";
import "@/components/cloud.css";
import template from "./dc/sessions.tpl.html?raw";

/** Sesje (Sesje.dc.html): tiles of live agent terminals on the real tmux/pty sessions. */
export function SessionsView() {
  const tr = useTr();
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { term } = usePrefs();
  const {
    home, layout, projects, sessions, hiddenSessions, states, branches, dirtyCounts, activeSlug, setActiveSlug,
    accounts, agents, accountSwitchSlug, setAccountSwitchSlug, accountAsk,
    openProjectSession, restoreSessionTiles, killSession, updateLayout,
    paletteOpen, setPaletteOpen, runOpen, setRunOpen,
    newProjectOpen, setNewProjectOpen, setNewProjectName, setWorkflowFocus, locked,
    sessionPreviewRequested, setSessionPreviewRequested,
  } = useDesk();
  const tauri = isTauriRuntime();
  // An artifact in the panel covers the browser: ⌘W then shows the browser, not closes it.
  const covered = !!useShownArtifact("panel");
  const browserOpen = useLinks().open.has(DESK_SESSION) && !covered;
  const activeChat = tileChatId(activeSlug ?? "");
  const changesOpen = useChangesPane(activeChat).open;
  const shortcutHandlerRef = useRef<((id: string) => boolean) | null>(null);
  const keysRef = useRef<((e: React.KeyboardEvent) => void) | null>(null);
  const [launcher,setLauncher]=useState<{path:string;agent:string}|null>(null);
  const [hosts, setHosts] = useState<Record<string, HTMLElement>>({});
  const [chatHosts, setChatHosts] = useState<Record<string, HTMLElement>>({});
  const { store, threads, kept } = useChats();
  const historyOpen = !!useHistory();
  const closing = !!useClosing();
  const closed = useClosedRecords();
  const [now,setNow] = useState(() => Date.now());
  const [menu, setMenu] = useState<SessionMenuState | null>(null);
  /** "+" of a project that waits for the answer: a chat or a terminal. */
  const [newSession, setNewSession] = useState<{ path: string; agent: string; button: HTMLElement } | null>(null);
  const [helper, setHelper] = useState<{ slug: string; id: string } | null>(null);
  const [dialog, setDialog] = useState<"edit" | "group" | null>(null);
  const [dialogTarget, setDialogTarget] = useState<ContextTarget | null>(null);
  const botsQuery = useQuery({ queryKey: ["automations"], queryFn: () => api.automationsList(), retry: false });
  const bots: Bot[] = botsQuery.data ?? [];
  const [fromChat, setFromChat] = useState<{ title: string; fromChat: string } | null>(null);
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

  const cacheTimerActive = Boolean(layout?.promptCacheTimer) && sessions.some((s) => s.agent === "claude");
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, cacheTimerActive ? 1_000 : 15_000);
    return () => window.clearInterval(id);
  }, [cacheTimerActive]);
  useEffect(() => {
    const applyFocus = (slug: string) => {
      if (!slug || !sessions.some((s) => s.slug === slug)) return false;
      setActiveSlug(slug);
      try { sessionStorage.removeItem("desk.focusSlug"); } catch { /* ignore */ }
      void api.handoffForSession(slug).then((rec) => {
        if (rec) setFromChat({ title: rec.title, fromChat: rec.fromChat });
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
  const threadOverrides = useMemo(() => sessionOverrides(threads, agents), [threads, agents]);

  const { data: flowRuns } = useFlowRuns();
  const { data: chatDir } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const flows = useMemo(() => flowSessions(flowRuns ?? []), [flowRuns]);
  const disk = useWorktreeDisk();
  const notices = useNotices();
  const { dots } = notices.view;
  // Marked by hand, or something came that was not opened yet, here or on a phone.
  const listed = useMemo(() => layout && { ...layout, unread: [...(layout.unread ?? []), ...dots] }, [layout, dots]);
  const model = useMemo(
    () => (listed ? buildSesModel({ projects, sessions, hidden: hiddenSessions, states, branches, dirtyCounts, layout: listed, now, accounts, programs, threadOverrides, flows, chatDir, disks: disk.disks, cloudRuns, tr }) : null),
    [listed, projects, sessions, hiddenSessions, states, branches, dirtyCounts, now, accounts, programs, threadOverrides, flows, chatDir, disk, cloudRuns, tr],
  );

  // The mockup renders an empty `.se-xterm[data-xterm=slug]` per pane; the real xterm is portalled into it.
  useEffect(() => {
    const root = document.querySelector(".desk-sessions, .scr");
    if (!root) return;
    const find = () => {
      const next: Record<string, HTMLElement> = {};
      root.querySelectorAll<HTMLElement>(".se-xterm[data-xterm]").forEach((el) => {
        next[el.dataset.xterm!] = el;
      });
      setHosts((cur) => {
        const same = Object.keys(next).length === Object.keys(cur).length && Object.keys(next).every((k) => cur[k] === next[k]);
        return same ? cur : next;
      });
      const chats: Record<string, HTMLElement> = {};
      root.querySelectorAll<HTMLElement>(".se-chat-host[data-chat]").forEach((el) => {
        chats[el.dataset.chat!] = el;
      });
      setChatHosts((cur) => {
        const same = Object.keys(chats).length === Object.keys(cur).length && Object.keys(chats).every((k) => cur[k] === chats[k]);
        return same ? cur : chats;
      });
    };
    find();
    // Terminals change their own rows all the time; no place for a tile appears inside one.
    const mo = new MutationObserver((records) => {
      if (records.some((r) => !(r.target as Element).closest(".xterm"))) find();
    });
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [model]);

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
    if (kind === "session") setActiveSlug(focus);
    else {
      const hit = model.sessions.find((session) => session.projId === focus || session.slug === focus);
      if (hit) setActiveSlug(hit.slug);
    }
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

  const chatPending: Record<string, ChatPendingEntry> = {};
  for (const slug of Object.keys(chatHosts)) {
    const p = tileQuestion(threads, slug);
    // A question has its own form: a yes here would close it without an answer.
    if (p && !isQuestionTool(p.tool)) {
      chatPending[slug] = {
        id: p.id,
        text: approvalLine(p.tool, p.summary, tr, p.brake),
        cwd: p.cwd,
        raw: p.summary,
        // A step of the browser is told whole in words.
        rawClosed: p.tool === BROWSER_TOOL,
        alwaysRule: p.alwaysRule,
      };
    }
  }
  const pathOf = (slug: string) => sessions.find((s) => s.slug === slug)?.path;
  const pickUnifiedStartAgent = (preferred?: string) => {
    if (preferred && installedChatAgents.some((a) => a.id === preferred)) return preferred;
    const configured = layout?.leaderAgent;
    if (configured && configured !== "auto" && installedChatAgents.some((a) => a.id === configured)) return configured;
    return installedChatAgents[0]?.id ?? "claude";
  };
  const openUnifiedSession = async (path: string, preferredAgent?: string, view: TileView = "chat") => {
    const startAgent = pickUnifiedStartAgent(preferredAgent);
    // One click asks nothing: it takes what the person picked last, else the project's or the default account.
    const start = startChoice(readLastChoice(), startAgent, path, layout, accounts, agents);
    const slug = await openProjectSession(path, startAgent, { view, account: start.account });
    if (!slug) return;
    sessionTileViews.set(slug, view);
    if (view === "term") return;
    // The new tile may have made its chat already, without knowing about Auto.
    if (!store.get(tileChatId(slug))?.chat.turns.length) {
      store.create({ ...tileChatOptions({ slug, path, agent: startAgent, account: start.account }, layout, agents), ...start.chat });
    }
  };
  const actions = {
    // Unified session launch: 1 click opens a ready chat session where any installed model/Auto/Kierownik can be picked.
    launch: (path: string, agent: string) => {
      void openUnifiedSession(path, agent).catch((e) => toast(String(e)));
    },
    // "+" of a project: asks for a chat or a terminal, unless the answer is remembered. Shift asks again.
    launchFrom: (path: string, agent: string, button: HTMLElement, ask: boolean) => {
      const view = layout.chatUi === false ? "chat" : readNewSessionView();
      if (view && (!ask || layout.chatUi === false)) void openUnifiedSession(path, agent, view).catch((e) => toast(String(e)));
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
    // The question, the end of the agents and the way back: ClosingHost.
    closeProject: (path: string, name: string) => askClose({ kind: "project", path, name }),
    closeSession: (slug: string, ask?: boolean) => askClose({ kind: "session", slug, ask }),
    showSessions: (slugs: string[]) => restoreSessionTiles(slugs),
    restoreClosed: (id?: string) => restoreClosed(id),
    focus: (slug: string) => setActiveSlug(slug),
    switchAccount: (slug: string) => {
      const session = sessions.find((s) => s.slug === slug);
      if (session?.agent !== "claude") { toast(tr("Konto można zmienić tylko w sesji Claude.")); return; }
      setActiveSlug(slug);
      setAccountSwitchSlug(slug);
    },
    // Answers exactly the request the bar displayed, and only while it is still pending.
    chatAnswer: (slug: string, requestId: string, allow: boolean, always: boolean) => void store.answerPending(tileChatId(slug), requestId, allow, always),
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
    saveProjectFile: async (projectPath: string, rel: string, absPath: string | undefined, text: string): Promise<void> => {
      if (!tauri) throw new Error(tr("Zapis pliku wymaga aplikacji desktopowej Desk."));
      const target = absPath || (await api.previewFile(projectPath, rel));
      if (!absPath) await api.previewVisible(false).catch(() => {});
      await api.writeText(target, text);
    },
    showNativeFile: async (projectPath: string, rel: string): Promise<void> => {
      if (!tauri) return;
      setNativeFile(true);
      await api.previewFile(projectPath, rel);
      await api.previewVisible(true).catch(() => {});
    },
    openBrowser: (url?: string) => void openBeside(url),
    closeBrowser: () => closeBeside(),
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

  const runCtxAction = async (id: string, target: ContextTarget) => {
    setMenu(null);
    try {
      if (id === "closeBrowser") {
        closeBeside();
        return;
      }
      if (isDestructiveAction(id)) {
        const name = model.projects.find((p) => p.path === target.projectPath)?.name ?? target.name;
        askClose({ kind: "project", path: target.projectPath, name, remove: true });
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
        for (const slug of next.kill) await killSession(slug);
        toast(t("ctx.slept"));
        return;
      }
      if (id === "wake") {
        const next = applyWake(layout, target);
        await updateLayout({ slept: next.slept });
        for (const item of next.wake) {
          // It may get another slug. Its terminal and its chat are two conversations: both go on.
          const putChat = kept.carry(item.slug);
          const slug = await openProjectSession(item.path, item.agent, { account: item.account ?? undefined, resume: item.sessionId ?? undefined });
          if (slug) putChat(slug);
        }
        toast(t("ctx.woke"));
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
  const overlayOpen = paletteOpen || runOpen || newProjectOpen || locked || historyOpen || closing || !!accountSwitchSlug || !!accountAsk;
  const headless = activeSlug && chatHosts[activeSlug] && activeThread && !activeThread.meta.mirror;
  return (
    <FilePanelLayout sessionKey={activeSlug ?? ""} root={pathOf(activeSlug ?? "") ?? ""}
      tile={headless ? undefined : activeSlug ?? undefined} base={headless ? activeThread.meta.fileBase : undefined}
      conversation={activeThread?.chat.sessionId ?? sessions.find(s => s.slug === activeSlug)?.sessionId}
      review={activeSlug && !isCloudSlug(activeSlug) ? { tile: activeSlug } : undefined}
      turns={headless || activeThread?.meta.mirror ? activeThread?.chat.turns : undefined}>
    <>
      {fromChat && (
        <div className="muted" style={{ padding: "8px 16px" }}>
          Z rozmowy{fromChat.title ? ` · ${fromChat.title}` : ""}
          <button className="btn-ghost" onClick={() => { setFromChat(null); void navigate({ to: SCREEN_ROUTE.rozmowa }); }}>Rozmowa</button>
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
          model, actions, go, toast, tr, activeSlug, fontSize, home, layout, tileViews: sessionTileViews,
          browserOpen,
          worktreesOnDisk: (project: string) => newWorktreesOnDisk(project, disk),
          keys: layout.keys,
          isTauri: tauri,
          overlayOpen: overlayOpen || !!launcher,
          closed, chatPending, unavailable, persistent: qc.getQueryData<Bootstrap>(["bootstrap"])?.persistent,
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
          cloudStatus,
          openHistory: () => openHistory(pathOf(activeSlug ?? "") ?? ""),
          changesOpen,
          toggleChanges: activeSlug && chatHosts[activeSlug] && activeThread ? () => toggleChanges(activeChat) : undefined,
        }}
        tr={tr}
      />
      {/* React events of a portal go to its React parent, not to the screen it is drawn in: the shortcuts pass through here. */}
      <div style={{ display: "contents" }} onKeyDown={(e) => keysRef.current?.(e)}>
        {Object.entries(chatHosts).map(([slug, host]) =>
          store.get(tileChatId(slug))
            ? createPortal(
                <div className="dc-talk chat-tile" onFocus={() => setActiveSlug(slug)}
                  // Not on mouse down: the message field takes the focus then, which would break selecting text.
                  onClick={() => { if (window.getSelection()?.isCollapsed !== false) setActiveSlug(slug); }}>
                  <div className="sheet grow" style={{ flex: 1 }}>
                    <ChatPane threadId={tileChatId(slug)} tile focusInput={activeSlug === slug && !overlayOpen} go={(to) => go(to)} />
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
        <HelperDialog
          chatId={tileChatId(helper.slug)}
          turns={store.get(tileChatId(helper.slug))?.chat.turns ?? []}
          root={pathOf(helper.slug) ?? ""}
          helperId={helper.id}
          onClose={() => setHelper(null)}
        />
      )}
      {newSession && (
        <NewSessionMenu
          button={newSession.button}
          saved={readNewSessionView()}
          onClose={() => setNewSession(null)}
          onPick={(view, remember) => {
            storeNewSessionView(remember ? view : null);
            setNewSession(null);
            void openUnifiedSession(newSession.path, newSession.agent, view).catch((e) => toast(String(e)));
          }}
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
        t={t}
        onCancel={() => { setDialog(null); setDialogTarget(null); }}
        onSaveEdit={(name, color) => {
          const target = dialogTarget;
          setDialog(null);
          setDialogTarget(null);
          if (!target) return;
          void updateLayout(applyEditDetails(layout, target, name, color)).then(() => toast(t("ctx.saved"))).catch(fail);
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
    </FilePanelLayout>
  );
}

