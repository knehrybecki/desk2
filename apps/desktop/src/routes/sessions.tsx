import { FilePanelLayout } from "@/components/file-panel/FilePanel";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Bootstrap, PreviewBounds } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { isDropPathSupported } from "@/lib/dropPath";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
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
  applyRemoveProject,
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
import { sessionTileViews } from "@/lib/chatUi";
import { useChats } from "@/state/chats";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import { brandAvatarId } from "@/lib/chatChoices";
import { approvalSummary } from "@/lib/chatModel";
import { threadModel } from "@/lib/tileChat";
import { joinProjectPath } from "./filesModel";
import { useFlowRuns } from "./flow/flowData";
import { flowSessions } from "./flow/flowModel";
import { buildSesModel, rootPathOf, type ChatPendingEntry, type SessionThreadOverride, type WorkflowLoadStatus } from "./sessionsModel";
import { useProgramStatuses } from "@/lib/programStatus";
import { Component } from "./dc/sessions.logic";
import template from "./dc/sessions.tpl.html?raw";

/** Non-`tile:` id so unified `mirror: false` tile chats never collide with the backing PTY in Rust `chat_start`. */
const tileChatId = (slug: string) => `seschat:${slug}`;
const normalizeChatAgent = (agent: string) => (agent === "antigravity" || agent === "agy" ? "gemini" : agent);

function slotBounds(): PreviewBounds {
  const el =
    document.querySelector(".se .se-preview .se-view") ??
    document.querySelector(".se .se-preview") ??
    document.body;
  const rect = el.getBoundingClientRect();
  return {
    x: Math.round(Math.max(0, rect.left)),
    y: Math.round(Math.max(0, rect.top)),
    width: Math.max(120, Math.round(rect.width)),
    height: Math.max(120, Math.round(rect.height)),
  };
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
    home, layout, projects, sessions, hiddenSessions, states, branches, dirtyCounts, activeSlug, setActiveSlug,
    accounts, agents, accountSwitchSlug, setAccountSwitchSlug, accountAsk,
    openProjectSession, closeSessionTile, restoreSessionTiles, restoreLatestSessionTile, killSession, updateLayout,
    paletteOpen, setPaletteOpen, runOpen, setRunOpen,
    newProjectOpen, setNewProjectOpen, setNewProjectName, setWorkflowFocus, locked,
    sessionPreviewRequested, setSessionPreviewRequested,
  } = useDesk();
  const tauri = isTauriRuntime();
  const shortcutHandlerRef = useRef<((id: string) => boolean) | null>(null);
  const [launcher,setLauncher]=useState<{path:string;agent:string}|null>(null);
  const [hosts, setHosts] = useState<Record<string, HTMLElement>>({});
  const [chatHosts, setChatHosts] = useState<Record<string, HTMLElement>>({});
  const { store, threads } = useChats();
  const [now, setNow] = useState(() => Date.now());
  const [menu, setMenu] = useState<SessionMenuState | null>(null);
  const [dialog, setDialog] = useState<"remove" | "edit" | "group" | null>(null);
  const [dialogTarget, setDialogTarget] = useState<ContextTarget | null>(null);
  const botsQuery = useQuery({ queryKey: ["automations"], queryFn: () => api.automationsList(), retry: false });
  const bots: Bot[] = botsQuery.data ?? [];
  const [fromChat, setFromChat] = useState<{ title: string; fromChat: string } | null>(null);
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
    const id = window.setInterval(() => setNow(Date.now()), cacheTimerActive ? 1_000 : 15_000);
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

  useEffect(() => {
    if (!tauri) return;
    const onResize = () => {
      if (document.querySelector(".se .se-preview .se-view")) {
        void api.previewBounds(slotBounds()).catch(() => {});
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [tauri]);

  const programs = useProgramStatuses();
  const agyInstalled = useMemo(
    () => agents.some((a) => a.installed && (a.id === "antigravity" || a.command === "agy")),
    [agents],
  );
  const installedChatAgents = useMemo(
    () => agents.filter((a) => a.installed && ["claude", "codex", "gemini", "antigravity", "opencode"].includes(a.id)),
    [agents],
  );
  const threadOverrides = useMemo(() => {
    const map = new Map<string, SessionThreadOverride>();
    for (const t of threads) {
      if (!t.meta.tile || t.meta.mirror) continue;
      const m = threadModel(t.meta);
      const prog = t.meta.selectedModel?.program ?? (m.agent === "gemini" && agyInstalled ? "agy" : undefined);
      const resolvedBrand = t.meta.autoModel && !t.meta.autoDecision
        ? "auto"
        : brandAvatarId(m.agent, prog);
      const activeName = t.chat.models.find((cm) => cm.id === t.chat.currentModel)?.name ?? t.chat.currentModel;
      const baseModelLabel = t.meta.autoModel
        ? (t.meta.autoDecision ? `Auto · ${activeName || m.name}` : "Auto")
        : (t.meta.selectedModel?.name ?? activeName ?? m.name);
      const modelLabel = t.meta.managerMode ? `${baseModelLabel} · Kierownik` : baseModelLabel;
      map.set(t.meta.tile, {
        brandAvatar: resolvedBrand,
        modelLabel,
        title: t.meta.title || undefined,
        accountId: t.meta.account,
        busy: t.chat.busy,
      });
    }
    return map;
  }, [threads, agyInstalled]);

  const { data: flowRuns } = useFlowRuns();
  const flows = useMemo(() => flowSessions(flowRuns ?? []), [flowRuns]);
  const model = useMemo(
    () => (layout ? buildSesModel({ projects, sessions, hidden: hiddenSessions, states, branches, dirtyCounts, layout, now, accounts, programs, threadOverrides, flows }) : null),
    [layout, projects, sessions, hiddenSessions, states, branches, dirtyCounts, now, accounts, programs, threadOverrides, flows],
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
    const mo = new MutationObserver(find);
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [model]);

  // Each tile chat owns a real background unified session (mirror: false), never locked to one agent:
  // the user can switch freely between any installed provider, Auto, Kierownik, or Claude profile.
  const [unavailable, setUnavailable] = useState<Set<string>>(new Set());
  useEffect(() => {
    const defaultPerm = layout?.permDefault === "yolo" ? "yolo" : "ask";
    const availableCliNames = installedChatAgents.map((a) => (a.id === "gemini" && a.command === "agy" ? "agy" : a.id));
    for (const slug of Object.keys(chatHosts)) {
      const sess = sessions.find((x) => x.slug === slug);
      const id = tileChatId(slug);
      if (!sess) continue;
      const existing = store.get(id);
      if (existing && !existing.meta.mirror) continue;
      if (existing?.meta.mirror) void store.close(id);
      const modelIdx = Math.max(0, CHAT_MODELS.findIndex((m) => m.agent === normalizeChatAgent(sess.agent)));
      store.create({
        id,
        cwd: sess.path,
        projectPath: sess.path,
        projectName: sess.path.split(/[\\/]/).filter(Boolean).pop() ?? sess.path,
        modelIdx,
        perm: defaultPerm,
        tile: slug,
        availableAgents: availableCliNames,
        account: sess.account || undefined,
        mirror: false,
      });
    }
  }, [chatHosts, installedChatAgents, layout?.permDefault, sessions, store]);

  useEffect(() => {
    setUnavailable((prev) => {
      const live = [...prev].filter((slug) => sessions.some((s) => s.slug === slug));
      return live.length === prev.size ? prev : new Set(live);
    });
  }, [sessions]);

  useEffect(() => {
    if (model && sessionPreviewRequested) setSessionPreviewRequested(false);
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
      const host = hostOf(document.activeElement);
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

  if (!layout || !model) return null;

  const chatPending: Record<string, ChatPendingEntry> = {};
  for (const t of threads) {
    const p = t.meta.tile && chatHosts[t.meta.tile] && t.chat.pending;
    if (p && t.meta.tile) {
      chatPending[t.meta.tile] = {
        id: p.id,
        text: tr("Zezwolić: {tool}?").replace("{tool}", p.tool) + " " + approvalSummary(p.tool, p.summary),
        cwd: p.cwd,
        raw: p.summary,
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
  const openUnifiedSession = async (path: string, preferredAgent?: string) => {
    const startAgent = pickUnifiedStartAgent(preferredAgent);
    const claudeAccount = startAgent === "claude"
      ? (accounts.find((a) => a.agent === "claude" && !a.isDefault)?.id ?? accounts.find((a) => a.agent === "claude")?.id ?? "")
      : "";
    const slug = await openProjectSession(path, startAgent, { view: "chat", account: claudeAccount });
    if (slug) {
      sessionTileViews.set(slug, "chat");
      const id = tileChatId(slug);
      if (!store.get(id)) {
        const modelIdx = Math.max(0, CHAT_MODELS.findIndex((m) => m.agent === normalizeChatAgent(startAgent)));
        const availableCliNames = [...new Set(installedChatAgents.map((a) => (a.id === "antigravity" || (a.id === "gemini" && a.command === "agy") ? "agy" : a.id)))];
        store.create({
          id,
          cwd: path,
          projectPath: path,
          projectName: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
          modelIdx,
          perm: layout?.permDefault === "yolo" ? "yolo" : "ask",
          tile: slug,
          autoModel: layout?.leaderAgent === "auto",
          availableAgents: availableCliNames,
          account: claudeAccount || undefined,
          mirror: false,
        });
      }
    }
  };
  const actions = {
    // Unified session launch: 1 click opens a ready chat session where any installed model/Auto/Kierownik can be picked.
    launch: (path: string, agent: string) => {
      void openUnifiedSession(path, agent).catch((e) => toast(String(e)));
    },
    open: async (path: string, agent: string) => {
      await openProjectSession(path, agent);
    },
    reopen: async (path: string) => {
      await openUnifiedSession(path);
    },
    closeTile: (slug: string) => {
      void store.close(tileChatId(slug));
      closeSessionTile(slug);
    },
    restoreTiles: (slugs: string[]) => restoreSessionTiles(slugs),
    restoreLatestTile: restoreLatestSessionTile,
    kill: async (slug: string) => {
      void store.close(tileChatId(slug));
      await killSession(slug);
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    },
    focus: (slug: string) => setActiveSlug(slug),
    switchAccount: (slug: string) => {
      const session = sessions.find((s) => s.slug === slug);
      if (session?.agent !== "claude") { toast(tr("Konto można zmienić tylko w sesji Claude.")); return; }
      setActiveSlug(slug);
      setAccountSwitchSlug(slug);
    },
    // Answers exactly the request the bar displayed, and only while it is still pending.
    chatAnswer: (slug: string, requestId: string, allow: boolean) => void store.answerPending(tileChatId(slug), requestId, allow),
    // Display names of tiles and sessions live in layout.titles (keyed by project path or session slug).
    rename: (key: string, name: string) => updateLayout({ titles: { ...layout.titles, [key]: name } }),
    setAutostart: (path: string, on: boolean) =>
      updateLayout({ autostart: on ? [...new Set([...layout.autostart, path])] : layout.autostart.filter((p) => p !== path) }),
    loadBranches: (path: string) => api.gitBranches(path),
    switchBranch: async (path: string, branch: string) => {
      await api.gitSwitch(path, branch);
      await qc.invalidateQueries({ queryKey: ["branches"] });
    },
    setFont: (n: number) => void updateLayout({ fontSize: n }),
    listFiles: (path: string) => api.projectFiles(path),
    readProjectFile: async (projectPath: string, rel: string): Promise<{ absPath: string; text: string }> => {
      if (!tauri) {
        const absPath = joinProjectPath(projectPath, rel);
        const text = await api.readText(absPath);
        return { absPath, text };
      }
      const absPath = await api.previewFile(projectPath, rel, slotBounds());
      await api.previewVisible(false).catch(() => {});
      const text = await api.readText(absPath);
      return { absPath, text };
    },
    saveProjectFile: async (projectPath: string, rel: string, absPath: string | undefined, text: string): Promise<void> => {
      if (!tauri) throw new Error(tr("Zapis pliku wymaga aplikacji desktopowej Desk."));
      const target = absPath || (await api.previewFile(projectPath, rel, slotBounds()));
      if (!absPath) await api.previewVisible(false).catch(() => {});
      await api.writeText(target, text);
    },
    showNativeFile: async (projectPath: string, rel: string): Promise<void> => {
      if (!tauri) return;
      await api.previewFile(projectPath, rel, slotBounds());
      await api.previewVisible(true).catch(() => {});
    },
    showNativeUrl: async (url: string): Promise<string> => {
      if (!tauri) return url;
      const shown = await api.openPreview(url, slotBounds());
      await api.previewVisible(true).catch(() => {});
      return shown;
    },
    updatePreviewBounds: () => {
      if (tauri) void api.previewBounds(slotBounds()).catch(() => {});
    },
    hideNativePreview: () => {
      if (tauri) void api.previewVisible(false).catch(() => {});
    },
    closeNativePreview: () => {
      if (tauri) void api.previewClose().catch(() => {});
    },
    previewNav: async (action: "back" | "forward" | "reload") => {
      if (tauri) await api.previewNav(action).catch(() => {});
    },
    openExternal: (url: string) => api.openExternal(url, layout.browser),
    reveal: (path: string) => api.revealPath(path),
    createWorktree: async (projectPath: string, branch: string, base?: string) => {
      const created = await api.createSessionWorktree(projectPath, branch, base);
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
      if (isDestructiveAction(id)) {
        setDialogTarget(target);
        setDialog("remove");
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
        for (const item of next.wake) await openProjectSession(item.path, item.agent, { account: item.account ?? undefined });
        toast(t("ctx.woke"));
        return;
      }
      if (id === "unread" || id === "read") {
        await updateLayout(applyUnread(layout, target, id === "unread"));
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
  const headless = activeSlug && chatHosts[activeSlug] && activeThread && !activeThread.meta.mirror;
  return (
    <FilePanelLayout sessionKey={activeSlug ?? ""} root={pathOf(activeSlug ?? "") ?? ""}
      tile={headless ? undefined : activeSlug ?? undefined} base={headless ? activeThread.meta.fileBase : undefined}
      conversation={activeThread?.chat.sessionId ?? sessions.find(s => s.slug === activeSlug)?.sessionId}
      review={activeSlug ? { tile: activeSlug } : undefined}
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
          const id=tileChatId(slug);
          if(!store.get(id)){
            const modelIdx=Math.max(0,CHAT_MODELS.findIndex((m)=>m.agent===normalizeChatAgent(choice.agent)));
            store.create({
              id,
              cwd:launcher.path,
              projectPath:launcher.path,
              projectName:launcher.path.split(/[\\/]/).filter(Boolean).pop()??launcher.path,
              modelIdx,
              perm:layout.permDefault==="yolo"?"yolo":"ask",
              tile:slug,
              account:choice.account||undefined,
              selectedModel:choice.model,
              mirror:false,
            });
          }
        }
       }}/>}
      <DcView
        template={template}
        logic={Component}
        props={{
          model, actions, go, toast, tr, activeSlug, fontSize, home, layout, tileViews: sessionTileViews,
          req: sessionPreviewRequested ? { mode: "preview", n: 1 } : undefined,
          keys: layout.keys,
          isTauri: tauri,
          overlayOpen: paletteOpen || runOpen || newProjectOpen || locked || Boolean(accountSwitchSlug || accountAsk) || !!launcher,
          chatPending, unavailable, persistent: qc.getQueryData<Bootstrap>(["bootstrap"])?.persistent,
          workflows,
          workflowStatus,
          bindShortcutRef: (fn: ((id: string) => boolean) | null) => { shortcutHandlerRef.current = fn; },
          openNew: () => {
            setPaletteOpen(false);
            setRunOpen(false);
            setNewProjectName("");
            setNewProjectOpen(true);
          },
          openRun: () => setRunOpen(true),
        }}
        tr={tr}
      />
      {Object.entries(chatHosts).map(([slug, host]) =>
        store.get(tileChatId(slug))
          ? createPortal(
              <div className="dc-talk chat-tile">
                <div className="sheet grow" style={{ flex: 1 }}>
                  <ChatPane threadId={tileChatId(slug)} tile go={(to) => go(to)} />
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
            focusInput={!accountSwitchSlug && !accountAsk && !paletteOpen && !runOpen && !newProjectOpen && !locked}
            keys={layout.keys}
            dropPathEnabled={isDropPathSupported() && (layout.dropPath ?? true)}
            lensesEnabled={(layout.lenses ?? true) && !(layout.lensesOff ?? []).includes(s.slug)}
            onFocus={() => setActiveSlug(s.slug)}
          />,
          host,
          s.slug,
        );
      })}
      <SessionContextMenu
        menu={menu}
        layout={layout}
        bots={bots}
        t={t}
        onClose={() => setMenu(null)}
        onAction={(id, target) => void runCtxAction(id, target)}
      />
      <SessionContextDialogs
        kind={dialog}
        target={dialogTarget}
        t={t}
        onCancel={() => { setDialog(null); setDialogTarget(null); }}
        onConfirmRemove={() => {
          const target = dialogTarget;
          setDialog(null);
          setDialogTarget(null);
          if (!target) return;
          void (async () => {
            try {
              const next = applyRemoveProject(layout, target.projectPath, [...sessions, ...hiddenSessions]);
              await updateLayout(next.layout);
              for (const slug of next.kill) await killSession(slug);
              await qc.invalidateQueries({ queryKey: ["projects"] });
              toast(t("ctx.removed"));
            } catch (error) {
              fail(error);
            }
          })();
        }}
        onSaveEdit={(name, color) => {
          const target = dialogTarget;
          setDialog(null);
          setDialogTarget(null);
          if (!target) return;
          void updateLayout(applyEditDetails(layout, target.id, name, color)).then(() => toast(t("ctx.saved"))).catch(fail);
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

