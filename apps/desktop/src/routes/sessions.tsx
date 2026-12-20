import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PreviewBounds } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { isDropPathSupported } from "@/lib/dropPath";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { TerminalTile } from "@/components/TerminalTile";
import { ChatPane } from "@/components/chat/ChatPane";
import { useChats } from "@/state/chats";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import { approvalSummary } from "@/lib/chatModel";
import { joinProjectPath } from "./filesModel";
import { buildSesModel, rootPathOf, type ChatPendingEntry, type WorkflowLoadStatus } from "./sessionsModel";
import { Component } from "./dc/sessions.logic";
import template from "./dc/sessions.tpl.html?raw";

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
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { term } = usePrefs();
  const {
    home, layout, projects, sessions, hiddenSessions, states, branches, activeSlug, setActiveSlug,
    accounts, accountSwitchSlug, setAccountSwitchSlug,
    openProjectSession, closeSessionTile, restoreSessionTiles, restoreLatestSessionTile, killSession, updateLayout,
    paletteOpen, setPaletteOpen, runOpen, setRunOpen,
    newProjectOpen, setNewProjectOpen, setNewProjectName, setWorkflowFocus, locked,
    sessionPreviewRequested, setSessionPreviewRequested,
  } = useDesk();
  const tauri = isTauriRuntime();
  const shortcutHandlerRef = useRef<((id: string) => boolean) | null>(null);
  const [hosts, setHosts] = useState<Record<string, HTMLElement>>({});
  const [chatHosts, setChatHosts] = useState<Record<string, HTMLElement>>({});
  const { store, threads } = useChats();
  const [now, setNow] = useState(() => Date.now());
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

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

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

  const model = useMemo(
    () => (layout ? buildSesModel({ projects, sessions, hidden: hiddenSessions, states, branches, layout, now, accounts }) : null),
    [layout, projects, sessions, hiddenSessions, states, branches, now, accounts],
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

  // A Claude tile in chat view shows the terminal's own conversation (mirror.rs): one conversation,
  // two views. Other agents still get a headless chat in the session's folder.
  useEffect(() => {
    for (const slug of Object.keys(chatHosts)) {
      const sess = sessions.find((x) => x.slug === slug);
      const id = `tile:${slug}`;
      if (!sess || store.get(id)) continue;
      const modelIdx = Math.max(0, CHAT_MODELS.findIndex((m) => m.agent === sess.agent));
      const mirror = sess.agent === "claude" && isTauriRuntime();
      store.create({ id, cwd: sess.path, projectPath: sess.path, projectName: sess.path.split(/[\\/]/).filter(Boolean).pop() ?? sess.path, modelIdx, tile: slug, mirror });
      if (mirror) void store.attach(id);
    }
    // Back to Terminal (or tile gone): stop following; switching to Czat again reloads the conversation.
    for (const t of store.getSnapshot()) {
      if (t.meta.mirror && t.meta.tile && !chatHosts[t.meta.tile]) void store.close(t.meta.id);
    }
  }, [chatHosts, sessions, store]);

  useEffect(() => {
    if (model && sessionPreviewRequested) setSessionPreviewRequested(false);
  }, [model, sessionPreviewRequested, setSessionPreviewRequested]);

  if (!layout || !model) return null;

  const chatPending: Record<string, ChatPendingEntry> = {};
  for (const t of threads) {
    const p = t.meta.tile && t.chat.pending;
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
  const actions = {
    open: async (path: string, agent: string) => {
      await openProjectSession(path, agent);
    },
    reopen: async (path: string) => {
      const mine = hiddenSessions.filter((s) => rootPathOf(s.path, projects) === path).map((s) => s.slug);
      if (mine.length) await restoreSessionTiles(mine);
      else await openProjectSession(path, "claude");
    },
    closeTile: (slug: string) => closeSessionTile(slug),
    restoreTiles: (slugs: string[]) => restoreSessionTiles(slugs),
    restoreLatestTile: restoreLatestSessionTile,
    kill: async (slug: string) => {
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
    chatAnswer: (slug: string, requestId: string, allow: boolean) => void store.answerPending(`tile:${slug}`, requestId, allow),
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

  return (
    <>
      <DcView
        template={template}
        logic={Component}
        props={{
          model, actions, go, toast, tr, activeSlug, fontSize, home,
          req: sessionPreviewRequested ? { mode: "preview", n: 1 } : undefined,
          keys: layout.keys,
          isTauri: tauri,
          overlayOpen: paletteOpen || runOpen || newProjectOpen || locked || Boolean(accountSwitchSlug),
          chatPending,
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
        store.get(`tile:${slug}`)
          ? createPortal(
              <div className="dc-talk chat-tile">
                <div className="sheet grow" style={{ flex: 1 }}>
                  <ChatPane threadId={`tile:${slug}`} tile go={(to) => go(to)} />
                </div>
              </div>,
              host,
              `chat-${slug}`,
            )
          : null,
      )}
      {sessions.map((s) => {
        const host = hosts[s.slug];
        if (!host) return null;
        return createPortal(
          <TerminalTile
            key={s.slug}
            bare
            session={s}
            themeId={term}
            fontSize={fontSize}
            active={activeSlug === s.slug}
            focusInput={!accountSwitchSlug && !paletteOpen && !runOpen && !newProjectOpen && !locked}
            keys={layout.keys}
            dropPathEnabled={isDropPathSupported() && (layout.dropPath ?? true)}
            onFocus={() => setActiveSlug(s.slug)}
          />,
          host,
          s.slug,
        );
      })}
    </>
  );
}

