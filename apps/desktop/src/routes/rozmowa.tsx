import { FilePanelLayout } from "@/components/file-panel/FilePanel";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useChats } from "@/state/chats";
import { useToast } from "@/components/ui/toast";
import { ChatPane } from "@/components/chat/ChatPane";
import { Component, type RzConversation, type RzSaved } from "./dc/rozmowa.logic";
import template from "./dc/rozmowa.tpl.html?raw";

const stamp = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toTimeString().slice(0, 5);
  const y = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === y.toDateString()) return "wczoraj";
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** Rozmowy (Rozmowa.dc.html) on the chat backend: headless agent chats plus the project's recent and saved conversations. */
export function ConversationsView() {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { store, threads: all } = useChats();
  const { projects, sessions, layout, updateLayout, home } = useDesk();
  const roots = useMemo(() => projects.filter((p) => !p.worktreeOf).map((p) => ({ path: p.path, name: p.name })), [projects]);
  const [project, setProject] = useState("");
  const [activeId, setActiveId] = useState("");
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [handoff, setHandoff] = useState<{ projectName: string; slug: string } | null>(null);
  const threads = useMemo(() => all.filter((t) => !t.meta.tile && !t.meta.id.startsWith("bot:")), [all]);
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });

  useEffect(() => {
    if (!project && roots[0]) setProject(roots[0].path);
  }, [project, roots]);
  useEffect(() => {
    if (!threads.some((t) => t.meta.id === activeId)) setActiveId(threads[0]?.meta.id ?? "");
  }, [threads, activeId]);
  // A thread started elsewhere (a held-Fn question) comes in at the front: show it.
  const newest = threads[0]?.meta.id;
  const seenNewest = useRef(newest);
  useEffect(() => {
    if (newest && newest !== seenNewest.current) setActiveId(newest);
    seenNewest.current = newest;
  }, [newest]);

  const savedMap = layout?.saved?.[project] ?? {};
  const savedIds = useMemo(() => Object.keys(savedMap), [savedMap]);
  const { data: convs = [] } = useQuery({
    queryKey: ["recent-conv", project, savedIds],
    queryFn: () => api.recentConversations(project, savedIds),
    enabled: !!project,
  });

  const active = threads.find((t) => t.meta.id === activeId);
  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });

  const defaultPerm = layout?.permDefault === "yolo" ? "yolo" : "ask";
  const newChat = () => {
    const id = store.create({ cwd: cleanDir || home || "/", projectPath: null, projectName: "", perm: defaultPerm });
    setActiveId(id);
  };
  const newTempChat = () => {
    const id = `chat-${Date.now().toString(36)}-t`;
    void api.tempChatCreate(id).then((created) => {
      store.create({ id: created.id, cwd: created.cwd, projectPath: null, projectName: "", temporary: true, title: tr("Rozmowa tymczasowa") });
      setActiveId(created.id);
    }).catch((e) => toast(String(e)));
  };
  useEffect(() => {
    let off: (() => void) | undefined;
    void api.onHandoff((ev) => {
      setHandoff({ projectName: ev.projectName, slug: ev.slug });
    }).then((fn) => { off = fn; });
    return () => off?.();
  }, []);
  /** A recent or saved conversation continues in a headless chat (same agent session, `--resume`). */
  const resumeHere = (path: string, id: string, title: string) => {
    const name = roots.find((r) => r.path === path)?.name ?? "";
    setActiveId(store.create({ cwd: path, projectPath: path, projectName: name, sessionId: id, title, perm: defaultPerm }));
    toast(tr("Wznawiam rozmowę"));
  };
  const resumeInTile = async (path: string, id: string) => {
    const same = sessions.filter((s) => s.path === path && s.agent === "claude").map((s) => s.instance);
    await api.openSession(path, "claude", same.length ? Math.max(...same) + 1 : 1, undefined, id);
    await qc.invalidateQueries({ queryKey: ["sessions"] });
    toast(tr("Wznawiam rozmowę w nowym kafelku"));
    go("sesje");
  };
  const writeSaved = (next: Record<string, string>) => {
    if (!layout) return Promise.resolve();
    const saved = { ...layout.saved, [project]: next };
    if (!Object.keys(next).length) delete saved[project];
    return updateLayout({ saved });
  };

  const rz = useMemo(() => {
    const open = new Set(threads.map((t) => t.chat.sessionId).filter(Boolean));
    const recent: RzConversation[] = convs.map((c) => ({ id: c.id, title: c.title ?? c.prompt, branch: c.branch, time: stamp(c.modifiedMs), open: open.has(c.id) }));
    const saved: RzSaved[] = Object.entries(savedMap).map(([id, name]) => {
      const c = convs.find((x) => x.id === id);
      return { id, name, description: (c?.title ?? c?.prompt ?? "") + " · " + (roots.find((r) => r.path === project)?.name ?? "") };
    });
    return { recent, saved };
  }, [threads, convs, savedMap, roots, project]);

  const sessionId = active?.chat.sessionId ?? null;
  const pinned = !!sessionId && sessionId in savedMap;
  const actions = {
    newChat,
    newTempChat,
    keepTemp: () => {
      if (!active?.meta.temporary) return;
      void api.tempChatKeep(active.meta.id).then(() => {
        store.keep(active.meta.id);
        toast(tr("Rozmowa zachowana"));
      }).catch((e) => toast(String(e)));
    },
    openHandoff: () => {
      if (!handoff) return;
      try { sessionStorage.setItem("desk.focusSlug", handoff.slug); } catch { /* ignore */ }
      void navigate({ to: SCREEN_ROUTE.sesje });
      window.location.hash = `#${SCREEN_ROUTE.sesje}?view=chat`;
    },
    pick: (id: string) => setActiveId(id),
    closeTab: (id: string) => {
      const temp = threads.find((t) => t.meta.id === id)?.meta.temporary;
      void store.close(id).then(() => {
        if (temp) void api.tempChatClose(id).catch(() => {});
      });
    },
    chooseProject: (path: string) => setProject(path),
    resumeRecent: (id: string) => {
      const live = threads.find((t) => t.chat.sessionId === id);
      if (live) setActiveId(live.meta.id);
      else resumeHere(project, id, convs.find((c) => c.id === id)?.title ?? convs.find((c) => c.id === id)?.prompt ?? savedMap[id] ?? "");
    },
    openSaved: (id: string) => {
      const live = threads.find((t) => t.chat.sessionId === id);
      if (live) setActiveId(live.meta.id);
      else resumeHere(project, id, savedMap[id] ?? "");
    },
    renameSaved: (id: string, name: string) => void writeSaved({ ...savedMap, [id]: name }),
    removeSaved: (id: string) => {
      const { [id]: _drop, ...rest } = savedMap;
      void writeSaved(rest);
      toast(tr("Usunięto z zapisanych"));
    },
    pinActive: () => {
      if (!active || !sessionId || !active.meta.projectPath) {
        toast(tr("Zapisać można rozmowę w projekcie po pierwszej odpowiedzi agenta."));
        return;
      }
      if (active.meta.projectPath !== project) setProject(active.meta.projectPath);
      const { [sessionId]: _drop, ...rest } = layout?.saved?.[active.meta.projectPath] ?? {};
      const next = pinned ? rest : { ...(layout?.saved?.[active.meta.projectPath] ?? {}), [sessionId]: active.meta.title || tr("Rozmowa") };
      if (layout) void updateLayout({ saved: { ...layout.saved, [active.meta.projectPath]: next } });
      toast(pinned ? tr("Usunięto z zapisanych") : tr("Zapisano rozmowę"));
    },
    isPinned: pinned,
    canResume: !!sessionId && !!active?.meta.projectPath,
    resumeInTile: () => {
      if (sessionId && active?.meta.projectPath) void resumeInTile(active.meta.projectPath, sessionId);
      else toast(tr("Wznowienie możliwe po pierwszej odpowiedzi agenta w projekcie."));
    },
  };

  // The shared chat pane renders into the `.chat-host` the template leaves for it.
  useEffect(() => {
    const root = document.querySelector(".dc-talk");
    if (!root) return;
    const find = () => setHost((cur) => {
      const el = root.querySelector<HTMLElement>("[data-chat-host=main]");
      return el === cur ? cur : el;
    });
    find();
    const mo = new MutationObserver(find);
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [activeId]);

  return (
    <FilePanelLayout sessionKey={active?.meta.id ?? ""} root={active?.meta.cwd ?? ""} base={active?.meta.fileBase} turns={active?.chat.turns}
      conversation={active?.chat.sessionId} temporary={active?.meta.temporary}
      review={active?.meta.projectPath ? { thread: active.meta.id } : undefined}>
      <DcView
        template={template}
        logic={Component}
        props={{ threads, activeId, projects: roots, project, ...rz, keys: layout?.keys, actions, tr, toast: (t: string) => toast(t), handoff }}
        tr={tr}
      />
      {host && active && createPortal(<ChatPane threadId={active.meta.id} go={(to) => go(to === "pliki" ? "pliki" : "workflow")} />, host)}
    </FilePanelLayout>
  );
}
