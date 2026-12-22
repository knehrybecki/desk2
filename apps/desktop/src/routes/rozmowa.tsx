import { FilePanelLayout } from "@/components/file-panel/FilePanel";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { isLoose, looseRows, TRANSCRIPT_ROW } from "@/lib/looseChats";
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

/** Rozmowy (Rozmowa.dc.html) on the chat backend: every conversation that is not a Sesje tile or a bot. */
export function ConversationsView() {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { store, threads: all, loose } = useChats();
  const { sessions, layout, updateLayout, home } = useDesk();
  const [activeId, setActiveId] = useState("");
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [handoff, setHandoff] = useState<{ projectName: string; slug: string } | null>(null);
  const threads = useMemo(() => all.filter(isLoose), [all]);
  const records = useSyncExternalStore(loose.subscribe, loose.list);
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });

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

  // Saved names are kept per folder. Rozmowy shows those of its own folder and of the conversations it holds.
  const savedNames = useMemo(() => {
    const own = new Set([...threads.map((t) => t.chat.sessionId), ...records.map((r) => r.sessionId)]);
    const out = new Map<string, { path: string; name: string }>();
    for (const [path, names] of Object.entries(layout?.saved ?? {})) {
      for (const [id, name] of Object.entries(names)) if (path === cleanDir || own.has(id)) out.set(id, { path, name });
    }
    return out;
  }, [layout?.saved, cleanDir, threads, records]);
  const savedIds = useMemo(() => [...savedNames.keys()], [savedNames]);
  const { data: transcripts = [] } = useQuery({
    queryKey: ["recent-conv", cleanDir, savedIds],
    queryFn: () => api.recentConversations(cleanDir, savedIds),
    enabled: !!cleanDir,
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
  const resumeInTile = async (path: string, id: string) => {
    const same = sessions.filter((s) => s.path === path && s.agent === "claude").map((s) => s.instance);
    await api.openSession(path, "claude", same.length ? Math.max(...same) + 1 : 1, undefined, id);
    await qc.invalidateQueries({ queryKey: ["sessions"] });
    toast(tr("Wznawiam rozmowę w nowym kafelku"));
    go("sesje");
  };
  const writeSaved = (path: string, change: (names: Record<string, string>) => void) => {
    if (!layout) return;
    const names = { ...layout.saved?.[path] };
    change(names);
    const saved = { ...layout.saved, [path]: names };
    if (!Object.keys(names).length) delete saved[path];
    void updateLayout({ saved });
  };

  const rows = useMemo(
    () => looseRows(threads, records, transcripts.map((c) => ({ id: c.id, title: c.title ?? c.prompt, at: c.modifiedMs }))),
    [threads, records, transcripts],
  );
  const rz = useMemo(() => {
    const list: RzConversation[] = rows.map((r) => ({ ...r, time: stamp(r.at) }));
    const saved: RzSaved[] = [...savedNames].map(([id, { name }]) => ({ id, name, description: rows.find((r) => r.sessionId === id)?.title ?? name }));
    return { rows: list, saved };
  }, [rows, savedNames]);

  /** The conversation from the list, in its tab. One known only from its transcript goes on in a new chat (`--resume`). */
  const open = (id: string) => {
    if (loose.open(id)) return setActiveId(id);
    const sessionId = id.slice(TRANSCRIPT_ROW.length);
    const title = rows.find((r) => r.id === id)?.title ?? savedNames.get(sessionId)?.name;
    setActiveId(store.create({ cwd: cleanDir, projectPath: null, projectName: "", sessionId, title, perm: defaultPerm }));
    toast(tr("Wznawiam rozmowę"));
  };
  const save = (sessionId: string | null | undefined, name: string) => {
    if (!sessionId) return toast(tr("Rozmowę można zapisać po pierwszej odpowiedzi agenta."));
    writeSaved(cleanDir, (names) => { names[sessionId] = name || tr("Rozmowa"); });
    toast(tr("Zapisano rozmowę"));
  };
  const unsave = (sessionId: string) => {
    const path = savedNames.get(sessionId)?.path;
    if (path) writeSaved(path, (names) => { delete names[sessionId]; });
    toast(tr("Usunięto z zapisanych"));
  };

  const sessionId = active?.chat.sessionId ?? null;
  const pinned = !!sessionId && savedNames.has(sessionId);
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
    open,
    remove: (id: string) => {
      const undo = loose.remove(id);
      toast(tr("Usunięto rozmowę"), tr("Cofnij"), undo);
    },
    save: (id: string) => {
      const row = rows.find((r) => r.id === id);
      save(row?.sessionId, row?.title ?? "");
    },
    openSaved: (id: string) => open(rows.find((r) => r.sessionId === id)?.id ?? TRANSCRIPT_ROW + id),
    renameSaved: (id: string, name: string) => {
      const path = savedNames.get(id)?.path;
      if (path) writeSaved(path, (names) => { names[id] = name; });
    },
    removeSaved: unsave,
    pinActive: () => (pinned ? unsave(sessionId) : save(active?.meta.temporary ? null : sessionId, active?.meta.title ?? "")),
    isPinned: pinned,
    canResume: !!sessionId && !!active?.meta.projectPath,
    resumeInTile: () => {
      if (sessionId && active?.meta.projectPath) void resumeInTile(active.meta.projectPath, sessionId);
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
        props={{ threads, activeId, ...rz, keys: layout?.keys, actions, tr, toast: (t: string) => toast(t), handoff }}
        tr={tr}
      />
      {host && active && createPortal(<ChatPane threadId={active.meta.id} go={(to) => go(to === "pliki" ? "pliki" : "workflow")} />, host)}
    </FilePanelLayout>
  );
}
