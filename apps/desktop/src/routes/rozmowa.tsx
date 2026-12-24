import { FilePanelLayout } from "@/components/file-panel/FilePanel";
import { useSideList } from "@/components/SideListToggle";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@/lib/api";
import { sessionTileViews } from "@/lib/chatUi";
import { toggleChanges, useChangesPane } from "@/lib/chatView";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { isLoose, looseRows, SHOW_LOOSE, takeLoose, TRANSCRIPT_ROW } from "@/lib/keptChats";
import { threadModel } from "@/lib/tileChat";
import { useDesk } from "@/state/deskContext";
import { useChats } from "@/state/chats";
import { useResumeSession } from "@/state/resume";
import { useNotices } from "@/state/notices";
import { taskWaits } from "@/lib/childReports";
import { conversationState, conversationTime, dayGroup, useToday } from "@/lib/conversationList";
import "@/components/notices/notices.css";
import { useToast } from "@/components/ui/toast";
import { ChatPane } from "@/components/chat/ChatPane";
import { Component, type RzConversation, type RzSaved } from "./dc/rozmowa.logic";
import template from "./dc/rozmowa.tpl.html?raw";

/** Rozmowy (Rozmowa.dc.html) on the chat backend: every conversation that is not a Sesje tile or a bot. */
export function ConversationsView() {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const resume = useResumeSession();
  const { store, threads: all, kept, queue } = useChats();
  const { view: notices } = useNotices();
  const today = useToday();
  const { accounts, layout, updateLayout, home, openProjectSession } = useDesk();
  const list = useSideList();
  const [activeId, setActiveId] = useState("");
  const changesOpen = useChangesPane(activeId).open;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [handoff, setHandoff] = useState<{ projectName: string; slug: string } | null>(null);
  const threads = useMemo(() => all.filter(isLoose), [all]);
  // Chats that go on by themselves with a queued task, as one string: the queue has its own changes.
  const queued = useSyncExternalStore(queue.subscribe, () => threads.filter((t) => taskWaits(queue, t.meta.id)).map((t) => t.meta.id).join("\n"));
  const records = useSyncExternalStore(kept.subscribe, kept.loose);
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const { data: history } = useQuery({ queryKey: ["session-history"], queryFn: () => api.sessionHistory(false) });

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
  // One chosen elsewhere, in the history of sessions.
  useEffect(() => {
    const show = () => {
      const id = takeLoose();
      if (id) setActiveId(id);
    };
    show();
    window.addEventListener(SHOW_LOOSE, show);
    return () => window.removeEventListener(SHOW_LOOSE, show);
  }, []);

  // Saved names are kept per folder. Rozmowy shows those of its own folder and of the conversations it holds.
  const savedNames = useMemo(() => {
    const own = new Set([...threads.map((t) => t.chat.sessionId), ...records.map((r) => r.sessionId)]);
    const out = new Map<string, { path: string; name: string }>();
    for (const [path, names] of Object.entries(layout?.saved ?? {})) {
      for (const [id, name] of Object.entries(names)) if (path === cleanDir || own.has(id)) out.set(id, { path, name });
    }
    return out;
  }, [layout?.saved, cleanDir, threads, records]);
  // Those held in a terminal or by an earlier version of Desk.
  const transcripts = useMemo(() => (history ?? []).filter((s) => s.path === cleanDir), [history, cleanDir]);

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
  const sessionId = active?.chat.sessionId ?? null;
  const agent = active ? threadModel(active.meta).agent : "claude";
  const project = active?.meta.projectPath;
  const canResume = !!sessionId && !!project && !active.meta.temporary && !active.chat.busy && (agent === "claude" || agent === "codex");
  const resumeInTile = async () => {
    if (!canResume) return;
    const { id, account = accounts.find((a) => a.agent === agent && a.isDefault)?.id } = active.meta;
    // Only one process can hold the conversation: the chat lets go of it first.
    await store.close(id);
    const slug = await openProjectSession(project, agent, { view: "term", account, resume: sessionId }).catch((e) => toast(String(e)));
    if (!slug) {
      if (kept.open(id)) setActiveId(id);
      return;
    }
    sessionTileViews.set(slug, "term");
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

  const rows = useMemo(() => looseRows(threads, records, transcripts), [threads, records, transcripts]);
  const rz = useMemo(() => {
    const now = Date.now();
    const byId = new Map(threads.map((t) => [t.meta.id, t]));
    const goingOn = new Set(queued.split("\n"));
    const list: RzConversation[] = rows.map((r) => ({
      ...r, ...conversationState(r.id, byId.get(r.id), goingOn.has(r.id), notices), time: conversationTime(r.at, now), group: dayGroup(r.at, now),
    }));
    const saved: RzSaved[] = [...savedNames].map(([id, { name }]) => ({ id, name, description: rows.find((r) => r.sessionId === id)?.title ?? name }));
    return { rows: list, saved };
    // `today`: after midnight the same conversations fall into other days.
  }, [rows, savedNames, threads, queued, notices, today]);

  /** The conversation from the list, in its tab. One known only from its transcript goes on in a new chat. */
  const open = (id: string) => {
    if (kept.open(id)) return setActiveId(id);
    const session = transcripts.find((s) => TRANSCRIPT_ROW + s.id === id);
    if (!session) return toast(tr("Nie ma już zapisu tej rozmowy."));
    void resume(session, "chat").catch((e) => toast(String(e)));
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

  const pinned = !!sessionId && savedNames.has(sessionId);
  const actions = {
    newChat: () => { list.picked(); newChat(); },
    newTempChat: () => { list.picked(); newTempChat(); },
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
    open: (id: string) => { list.picked(); open(id); },
    remove: (id: string) => {
      const undo = kept.remove(id);
      toast(tr("Usunięto rozmowę"), tr("Cofnij"), undo);
    },
    save: (id: string) => {
      const row = rows.find((r) => r.id === id);
      save(row?.sessionId, row?.title ?? "");
    },
    openSaved: (id: string) => actions.open(rows.find((r) => r.sessionId === id)?.id ?? TRANSCRIPT_ROW + id),
    renameSaved: (id: string, name: string) => {
      const path = savedNames.get(id)?.path;
      if (path) writeSaved(path, (names) => { names[id] = name; });
    },
    removeSaved: unsave,
    pinActive: () => (pinned ? unsave(sessionId) : save(active?.meta.temporary ? null : sessionId, active?.meta.title ?? "")),
    isPinned: pinned,
    canResume,
    resumeInTile: () => void resumeInTile(),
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
        props={{ threads, activeId, ...rz, list, keys: layout?.keys, actions, tr, toast: (t: string) => toast(t), handoff, changesOpen, toggleChanges: () => toggleChanges(activeId) }}
        tr={tr}
      />
      {host && active && createPortal(<ChatPane threadId={active.meta.id} go={(to) => go(to === "pliki" ? "pliki" : "workflow")} />, host)}
    </FilePanelLayout>
  );
}
