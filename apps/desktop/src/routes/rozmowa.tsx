import { hasAntigravity } from "@/lib/sessionOverrides";
import { FilePanelLayout } from "@/components/file-panel/FilePanel";
import { useSideList } from "@/components/SideListToggle";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { replaceEqualDeep, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, isTauriRuntime } from "@/lib/api";
import { BACKGROUND_KEY, backgroundApi, wakesIn, workingIn } from "@/lib/background";
import { sessionTileViews } from "@/lib/chatUi";
import type { Thread } from "@/lib/chatStore";
import { readDraft } from "@/lib/composerDrafts";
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
import { cardOf, Component, type RozmowaProps, type RzConversation, type RzSaved } from "./dc/rozmowa.logic";
import template from "./dc/rozmowa.tpl.html?raw";

/** The value of the render before, while nothing in it is different: what is drawn from it need not be drawn again. */
function useUnchanged<T>(value: T): T {
  const last = useRef(value);
  last.current = replaceEqualDeep(last.current, value);
  return last.current;
}

/** Rozmowy (Rozmowa.dc.html) on the chat backend: every conversation that is not a Sesje tile or a bot. */
export function ConversationsView() {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const resume = useResumeSession();
  const { store, threads: all, kept, queue } = useChats();
  const { view: notices } = useNotices();
  const today = useToday();
  const { accounts, agents, layout, updateLayout, home, openProjectSession, locked } = useDesk();
  const agyInstalled = hasAntigravity(agents);
  const list = useSideList();
  const cards = useSyncExternalStore(kept.tabs.subscribe, kept.tabs.get);
  const activeId = cards.active;
  const changesOpen = useChangesPane(activeId).open;
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [handoff, setHandoff] = useState<{ projectName: string; slug: string } | null>(null);
  const { data: history } = useQuery({ queryKey: ["session-history"], queryFn: () => api.sessionHistoryListing(false) });
  const botSessions = useMemo(() => new Set(history?.botSessions), [history?.botSessions]);
  const threads = useMemo(() => all.filter((t) => isLoose(t) && !botSessions.has(t.chat.sessionId ?? "")), [all, botSessions]);
  const tabs = useMemo(() => cards.ids.flatMap((id) => threads.find((t) => t.meta.id === id) ?? []), [cards.ids, threads]);
  // Chats that go on by themselves with a queued task, as one string: the queue has its own changes.
  const queued = useSyncExternalStore(queue.subscribe, () => threads.filter((t) => taskWaits(queue, t.meta.id)).map((t) => t.meta.id).join("\n"));
  const keptRecords = useSyncExternalStore(kept.subscribe, kept.loose);
  const records = useMemo(() => keptRecords.filter((r) => !botSessions.has(r.sessionId ?? "")), [keptRecords, botSessions]);
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const { data: background } = useQuery({ queryKey: BACKGROUND_KEY, queryFn: backgroundApi.view, enabled: isTauriRuntime() && !locked, refetchInterval: 3_000, retry: false });

  // One the owner asked for elsewhere: in the history of sessions, by a notification, with the held Fn key.
  useEffect(() => {
    const show = () => {
      const id = takeLoose();
      // A session from the history may be one of a bot: that one has no card here.
      const thread = id && kept.open(id) ? store.get(id) : undefined;
      if (thread && isLoose(thread) && !botSessions.has(thread.chat.sessionId ?? "")) kept.tabs.show(thread.meta.id);
    };
    show();
    window.addEventListener(SHOW_LOOSE, show);
    return () => window.removeEventListener(SHOW_LOOSE, show);
  }, [kept, store, botSessions]);
  // The card shown is brought into a strip that has more than it can hold.
  useEffect(() => {
    document.querySelector('.dc-talk .ptab[data-on="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  // Saved names are kept per folder. Rozmowy shows those of its own folder and of the conversations it holds.
  const savedNames = useMemo(() => {
    const own = new Set([...threads.map((t) => t.chat.sessionId), ...records.map((r) => r.sessionId)]);
    const out = new Map<string, { path: string; name: string }>();
    for (const [path, names] of Object.entries(layout?.saved ?? {})) {
      for (const [id, name] of Object.entries(names)) if (!botSessions.has(id) && (path === cleanDir || own.has(id))) out.set(id, { path, name });
    }
    return out;
  }, [layout?.saved, cleanDir, threads, records, botSessions]);
  // Those held in a terminal or by an earlier version of Desk.
  const transcripts = useMemo(() => (history?.sessions ?? []).filter((s) => s.path === cleanDir), [history?.sessions, cleanDir]);

  const active = threads.find((t) => t.meta.id === activeId);
  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });

  const defaultPerm = layout?.permDefault === "yolo" ? "yolo" : "ask";
  const newChat = () => {
    const id = store.create({ cwd: cleanDir || home || "/", projectPath: null, projectName: "", perm: defaultPerm });
    kept.tabs.show(id, true);
  };
  const newTempChat = () => {
    const id = `chat-${Date.now().toString(36)}-t`;
    void api.tempChatCreate(id).then((created) => {
      store.create({ id: created.id, cwd: created.cwd, projectPath: null, projectName: "", perm: defaultPerm, temporary: true, title: tr("Rozmowa tymczasowa") });
      kept.tabs.show(created.id, true);
    }).catch((e) => toast(String(e)));
  };
  const untouched = ({ meta, chat }: Thread) => {
    const draft = readDraft(meta.id);
    return !chat.turns.length && !chat.sessionId && !chat.busy && !draft.text && !draft.attachments.length && !queue.list(meta.id).length;
  };
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    void api.onHandoff((ev) => {
      setHandoff({ projectName: ev.projectName, slug: ev.slug });
    }).then((fn) => (dead ? fn() : (off = fn)));
    return () => { dead = true; off?.(); };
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
      if (kept.open(id)) kept.tabs.show(id);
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
  const rz = useUnchanged(useMemo(() => {
    const now = Date.now();
    const byId = new Map(threads.map((t) => [t.meta.id, t]));
    const goingOn = new Set(queued.split("\n"));
    const works = workingIn(background ?? []);
    const wakes = wakesIn(background ?? []);
    const list: RzConversation[] = rows.map((r) => ({
      ...r, ...conversationState(r.id, byId.get(r.id), goingOn.has(r.id), notices, works.has(r.id), wakes[r.id]), time: conversationTime(r.at, now), group: dayGroup(r.at, now),
    }));
    const saved: RzSaved[] = [...savedNames].map(([id, { name }]) => ({ id, name, description: rows.find((r) => r.sessionId === id)?.title ?? name }));
    return { rows: list, saved };
    // `today`: after midnight the same conversations fall into other days.
  }, [rows, savedNames, threads, queued, notices, today, background]));
  const shownCards = useUnchanged(useMemo(() => tabs.map(cardOf), [tabs]));

  /** The conversation from the list, in its tab. One known only from its transcript goes on in a new chat. */
  const open = (id: string) => {
    if (kept.open(id)) return kept.tabs.show(id);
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
    pick: (id: string) => kept.tabs.show(id),
    // Only the card goes: the conversation works on, with its queue and what was being written. Two have nothing to
    // keep: a temporary one, as its button promises, and one in which nothing was written.
    closeTab: (id: string) => {
      const thread = store.get(id);
      kept.tabs.close(id);
      const temp = !!thread?.meta.temporary;
      if (thread && (temp || untouched(thread))) {
        void store.close(id).then(() => {
          if (temp) void api.tempChatClose(id).catch(() => {});
        });
      }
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

  // The list has hundreds of rows, and this component renders with every piece of an answer: the list is drawn anew only
  // when something in it changed. What it calls is always of the last render.
  const latest = useRef({ actions, toast, hide: list.hide, open: list.open });
  latest.current = { actions, toast, hide: list.hide, open: list.open };
  const { show, drawer } = list;
  const view = useMemo(() => {
    const now = () => latest.current.actions;
    const stable: RozmowaProps["actions"] = {
      newChat: () => now().newChat(), newTempChat: () => now().newTempChat(), keepTemp: () => now().keepTemp(), openHandoff: () => now().openHandoff(),
      pick: (id) => now().pick(id), closeTab: (id) => now().closeTab(id), open: (id) => now().open(id), remove: (id) => now().remove(id),
      save: (id) => now().save(id), openSaved: (id) => now().openSaved(id), renameSaved: (id, name) => now().renameSaved(id, name), removeSaved: (id) => now().removeSaved(id),
      pinActive: () => now().pinActive(), resumeInTile: () => now().resumeInTile(), isPinned: pinned, canResume,
    };
    return (
      <DcView
        template={template}
        logic={Component}
        props={{
          threads: shownCards, activeId, agyInstalled, ...rz, keys: layout?.keys, actions: stable, tr, handoff, changesOpen,
          list: { show, drawer, hide: () => latest.current.hide(), open: () => latest.current.open() },
          toast: (text: string) => latest.current.toast(text), toggleChanges: () => toggleChanges(activeId),
        }}
        tr={tr}
      />
    );
  }, [shownCards, activeId, agyInstalled, rz, show, drawer, layout?.keys, pinned, canResume, tr, handoff, changesOpen]);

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
      {view}
      {host && active && createPortal(<ChatPane threadId={active.meta.id} go={(to) => go(to === "pliki" ? "pliki" : "workflow")} />, host)}
    </FilePanelLayout>
  );
}
