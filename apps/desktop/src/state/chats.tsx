import {invoke} from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {chooseAuto} from "@/lib/chatChoices";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { ChatStore, IDLE_HIBERNATE_CHECK_MS, IDLE_HIBERNATE_MS, type ChatBackend, type Thread } from "@/lib/chatStore";
import { visibleChats } from "@/lib/visibleChats";
import { backgroundApi, openTasks } from "@/lib/background";
import { accountWithRoom, ChildReports } from "@/lib/childReports";
import { decidingWindows } from "@/lib/limits";
import { DiskPauses } from "@/lib/diskPauses";
import { planOf, UpdateResume } from "@/lib/updateResume";
import { DISK_KEY, useWorktreeDisk, worktreeDisk } from "@/lib/worktreeDisk";
import { KeptChats } from "@/lib/keptChats";
import { NightMoves } from "@/lib/nightMoves";
import { watchManagers } from "@/lib/managerYolo";
import { pastChat } from "@/lib/sessionHistory";
import { lastSaid } from "@/phone/phoneChat";
import { idleOrphans } from "@/lib/orphans";
import { MessageQueue } from "@/lib/messageQueue";
import { quietThreads } from "@/lib/quietThreads";
import { threadModel, tileChatId } from "@/lib/tileChat";
import { followBots, ingestMigratedBot, keepBotThreads, withBotPermission } from "@/lib/botThread";
import { activeHistoryBackend, flushAllChatHistory } from "@/lib/chatHistory";
import { migrateLegacyChatStorage } from "@/lib/chatHistoryMigration";
import { TeamChannel } from "@/lib/teamChannel";
import type { PhoneBridge } from "@/phone/bridge";
import { useOwnerEvents } from "@/phone/useOwnerEvents";
import { usePhone } from "@/phone/usePhone";
import { useDesk } from "./deskContext";
import { legacySessionKey, storedSessionKey } from "./sessionParity";
import { useNight } from "./evening";
import { seedFixtureThreads } from "@/lib/chatSeed";
import { apiBotCommand, apiBotsSnapshot } from "@/routes/apiBotsApi";
import { useFlowRuns } from "@/routes/flow/flowData";
import { flowSessions } from "@/routes/flow/flowModel";
import { sessionTileViews, type TileView } from "@/lib/chatUi";

import { ChatsCoreContext, type ChatsCoreValue } from "./chatsCoreContext";
export type { ChatsCoreValue };

interface ChatsValue extends ChatsCoreValue {
  threads: Thread[];
}

const agentChats: ChatBackend = {
  start: api.chatStart,
  warm: api.chatWarm,
  resolveAuto: (prompt, options) => chooseAuto(invoke, prompt, options),
  nextAccount: async (agent, model, excluded) => {
    if (!isTauriRuntime() || agent === "agy") return null;
    const [accounts, usage] = await Promise.all([
      api.accountsList().catch(() => []),
      api.accountsUsage([agent]).catch(() => []),
    ]);
    const usageById = new Map(usage.filter((u) => u.agent === agent).map((u) => [u.accountId, u]));
    const peakOf = (id: string): number | null => {
      const entry = usageById.get(id);
      if (!entry?.windows.length) return null;
      const wins = decidingWindows(entry.windows);
      return wins.length ? Math.max(...wins.map((w) => w.usedPercent)) : null;
    };
    // Only subscription accounts (never silently switch to paid API-key accounts).
    const candidates = accounts
      .filter((a) => a.agent === agent && !a.apiProvider && !excluded.includes(`account:${a.id}`))
      .sort((a, b) => {
        const pa = peakOf(a.id);
        const pb = peakOf(b.id);
        if (pa !== null && pb !== null) return pa - pb;
        if (pa !== null) return -1;
        if (pb !== null) return 1;
        return Number(b.isDefault) - Number(a.isDefault) || Number(b.builtin) - Number(a.builtin);
      });
    for (const acc of candidates) {
      const peak = peakOf(acc.id);
      if (peak !== null && peak >= 99.5) continue;
      const why = await api.routingLimited(agent, acc.id, model).catch(() => "unknown");
      if (!why) return acc.id;
    }
    return null;
  },
  limited: api.routingLimited,
  send: api.chatSend,
  known: api.chatKnownSession,
  carry: api.chatCarrySession,
  interrupt: api.chatInterrupt,
  steer: api.chatSteer,
  unsteer: api.chatUnsteer,
  adjust: api.chatAdjust,
  title: api.chatTitle,
  answer: api.chatAnswerPermission,
  answerQuestion: api.chatAnswerQuestion,
  close: api.chatClose,
};
const storage = () => { try { return localStorage; } catch { return null; } };

const ChatsContext = createContext<ChatsValue | null>(null);

function ThreadsBridge({ core, children }: { core: ChatsCoreValue; children: React.ReactNode }) {
  const threads = useSyncExternalStore(core.store.subscribe, core.store.getSnapshot);
  const value = useMemo<ChatsValue>(() => ({ ...core, threads }), [core, threads]);
  return <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>;
}

/** Chat threads of the app (Rozmowy and the chat view of Sesje tiles) and the `chat://event` subscription. */
export function ChatProvider({ children }: { children: React.ReactNode }) {
  const store = useMemo(
    () =>
      new ChatStore(agentChats, Date.now, {
        open: api.mirrorOpen,
        close: api.mirrorClose,
        send: api.mirrorSend,
        interrupt: api.mirrorInterrupt,
        answer: api.mirrorAnswer,
        setMcp: api.mirrorSetMcp,
      }, {
        // The Claude API fallback the owner set up in Konta → Boty API ("Zapas dla konta Claude").
        target: async () => {
          if (!isTauriRuntime()) return null;
          const p = (await apiBotsSnapshot()).profiles.find((p) => p.enabled && p.provider === "anthropic" && p.fallbackFrom);
          return p?.fallbackFrom ? { profileId: p.id, name: p.name, sourceAccount: p.fallbackFrom } : null;
        },
        // The owner consented when saving the fallback profile; the backend caps each answer's cost.
        resume: (t, project, session, prompt) =>
          apiBotCommand<string>("api_bots_fallback", { profileId: t.profileId, sourceAccount: t.sourceAccount, project, resume: session, prompt, confirm: true }),
      }),
    [],
  );
  const queue = useMemo(() => new MessageQueue(store, agentChats, storage()), [store]);
  const kept = useMemo(() => new KeptChats(store, storage()), [store]);
  const team = useMemo(() => new TeamChannel(store), [store]);
  const pauses = useMemo(() => new DiskPauses(store, queue), [store, queue]);
  const { sessions, hiddenSessions, states, locked, layout, updateLayout, moveAccount, restored = [], startupRestoring = false } = useDesk();
  const mover = useRef(moveAccount);
  mover.current = moveAccount;
  const nights = useMemo(() => new NightMoves(store, queue, {
    limit: api.sessionLimit, account: api.eveningAccount, moved: api.eveningMoved, sessions: api.listSessions, place: api.placeSession,
    move: (session, account, task) => mover.current(session, account, task),
  }), [store, queue]);
  const [main] = useState(() => isTauriRuntime() && getCurrentWebview().label === "main");
  const reports = useMemo(() => new ChildReports(store, queue, async ({ slug, agent, account }, { sessionId }) => {
    const limit = agent === "claude" ? await api.sessionLimit(slug).catch(() => null) : null;
    if (limit) return { limit };
    // Only these two keep a record that Desk reads.
    if (!sessionId || (agent !== "claude" && agent !== "codex")) return "";
    const past = pastChat(await api.sessionTranscript(agent, account ?? "", sessionId), { id: sessionId, agent, account: account ?? "", model: null });
    return lastSaid(past.turns);
  }, Date.now, async ({ agent, account }) => accountWithRoom(await api.accountsUsage(["claude", "codex"]), agent, account), (slug) => nights.holds(slug) || store.isAutoSwitching(tileChatId(slug)), {
    background: openTasks(), commits: api.childCommits, storage: storage(),
    // Auto looks for another account itself.
    full: async ({ meta }) => (meta.autoModel ? null : api.routingLimited(meta.selectedModel?.program === "agy" ? "agy" : threadModel(meta).agent, meta.account ?? "", threadModel(meta).id)),
    ...(main && {
      open: (slug: string, lead: boolean) => {
        const id = tileChatId(slug);
        if (!lead || kept.all().some((r) => r.id === id && r.manager)) kept.open(id);
      },
    }),
  }), [store, queue, kept, nights, main]);
  const night = useNight(main);
  // Before the reports: they ask it whether a session has really ended.
  useEffect(() => {
    store.setAutoSwitch(!!layout?.autoSwitchAccounts);
  }, [store, layout?.autoSwitchAccounts]);
  useEffect(() => {
    store.setDeskTools(layout?.mcpEnabled !== false);
  }, [store, layout?.mcpEnabled]);
  useEffect(() => {
    const titles = layout?.titles ?? {};
    const saved = new Map(Object.entries(layout?.saved ?? {}).flatMap(([path, names]) => Object.keys(names).map(id => [id, path] as const)));
    const named = new Set([...sessions, ...hiddenSessions]
      .filter(s => titles[storedSessionKey(s)] || titles[legacySessionKey(s)])
      .map(s => s.slug));
    store.hasLayoutTitle = ({ meta, chat }) => meta.tile
      ? !!titles[meta.tile] || named.has(meta.tile)
      : !!chat.sessionId && saved.has(chat.sessionId);
    store.renameBookmark = (id, title) => {
      const path = saved.get(id);
      if (path && layout?.saved) void updateLayout({ saved: { ...layout.saved, [path]: { ...layout.saved[path], [id]: title } } });
    };
  }, [store, layout?.titles, layout?.saved, sessions, hiddenSessions, updateLayout]);
  useEffect(() => {
    nights.desk({
      sessions: [...sessions, ...hiddenSessions], states, locked, auto: !!layout?.autoSwitchAccounts,
      night: main && !startupRestoring && night ? { since: night.since, moves: night.moves ?? [] } : null,
    });
  }, [nights, sessions, hiddenSessions, states, locked, layout?.autoSwitchAccounts, main, startupRestoring, night]);
  useEffect(() => { reports.desk([...sessions, ...hiddenSessions], states); }, [reports, sessions, hiddenSessions, states]);
  const { data: flowRuns } = useFlowRuns();
  useEffect(() => { if (main && flowRuns) reports.flows(flowRuns); }, [reports, main, flowRuns]);
  // The core reads the terminal under each chat, and only the window knows which of the two a session works in.
  useEffect(() => {
    if (!main || !layout) return;
    const flows = flowSessions(flowRuns ?? []);
    let told = "";
    const tell = () => {
      const talked = kept.tileNames();
      const views: Record<string, TileView> = {};
      for (const { slug, agent } of [...sessions, ...hiddenSessions]) {
        const view = sessionTileViews.peek(slug, agent, layout, flows.has(slug));
        // A chat that nobody has written in yet decides nothing.
        if (view === "term" || talked.has(slug) || store.get(tileChatId(slug))?.chat.turns.length) views[slug] = view;
      }
      const now = JSON.stringify(views);
      if (now === told) return;
      told = now;
      void api.tileViews(views).catch((e) => { told = ""; console.error("tile views", e); });
    };
    tell();
    const stop = [sessionTileViews.subscribe(tell), store.subscribe(tell), kept.subscribe(tell)];
    return () => stop.forEach((off) => off());
  }, [main, layout, sessions, hiddenSessions, flowRuns, store, kept]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    // Here and not in the constructors: React (strict mode) builds each of them twice and drops one.
    nights.settled = () => reports.again();
    const stop = [nights.connect(), kept.connect(), queue.connect(), team.connect(), keepBotThreads(store), reports.connect(), pauses.connect(), watchManagers(store, api.managerChats)];
    void api.onChatEvent((e) => { store.handleEvent(e); queue.handleEvent(e); }).then((fn) => (dead ? fn() : (off = fn)));
    if (!isTauriRuntime() && !store.getSnapshot().some((t) => t.meta.tile)) seedFixtureThreads(store);
    return () => {
      dead = true;
      off?.();
      stop.forEach((fn) => fn());
    };
  }, [store, queue, kept, team, reports, pauses, nights]);
  // An update or restart ends the agents of all chats: those that work now go on in the next launch.
  const desk = useRef({ locked, sessions: [...sessions, ...hiddenSessions] });
  desk.current = { locked, sessions: [...sessions, ...hiddenSessions] };
  useEffect(() => {
    if (!main || locked) return;
    const backend = activeHistoryBackend();
    if (!backend) return;
    let cancelled = false;
    void migrateLegacyChatStorage({
      storage: storage(),
      backend,
      onMigrated: (entry) => {
        kept.ingestMigrated(entry);
        if (entry.kind === "bot") ingestMigratedBot(store, entry, backend);
      },
      isCancelled: () => cancelled,
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [main, locked, kept]);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let offFlush: (() => void) | undefined;
    let dead = false;
    const flushNow = () => {
      void flushAllChatHistory();
    };
    const onVis = () => {
      if (document.hidden) void flushAllChatHistory();
    };
    void api
      .onChatHistoryFlush(() => void flushAllChatHistory().finally(() => void api.chatHistoryFlushed().catch(() => {})))
      .then((fn) => (dead ? fn() : (offFlush = fn)));
    window.addEventListener("desk-goodbye", flushNow);
    window.addEventListener("beforeunload", flushNow);
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      dead = true;
      offFlush?.();
      window.removeEventListener("desk-goodbye", flushNow);
      window.removeEventListener("beforeunload", flushNow);
      window.removeEventListener("pagehide", flushNow);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);
  useEffect(() => {
    if (!isTauriRuntime() || getCurrentWebview().label !== "main") return;
    let off: (() => void) | undefined;
    let dead = false;
    const snapshot = () => planOf({ store, queue, team, waitsForDisk: pauses.worked, since: performance.timeOrigin });
    void api.onUpdateLeaving(() => void flushAllChatHistory().finally(() => void api.updateResumeSave(snapshot()).catch(() => {})))
      .then((fn) => (dead ? fn() : (off = fn)));

    // Crash-safe live checkpoint: persists working/queued/pending/manager state whenever
    // lifecycle state changes (never on raw text_delta streaming), and clears once idle.
    let lastFingerprint = "";
    let timer: number | undefined;
    const fingerprint = () =>
      store
        .getSnapshot()
        .filter((t) => !t.meta.mirror)
        .map((t) => `${t.meta.id}:${t.chat.busy ? 1 : 0}:${t.chat.pending?.id ?? ""}:${queue.list(t.meta.id).length}:${t.chat.sessionId ?? ""}:${t.chat.turns.length}:${t.meta.managerMode ? 1 : 0}`)
        .join("|");
    const flushCheckpoint = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      if (dead) return;
      const fp = fingerprint();
      if (fp === lastFingerprint) return;
      lastFingerprint = fp;
      void api.updateResumeCheckpoint(snapshot()).catch(() => {});
    };
    const scheduleCheckpoint = () => {
      const fp = fingerprint();
      if (fp === lastFingerprint) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(flushCheckpoint, 500);
    };
    const unsubStore = store.subscribe(scheduleCheckpoint);
    const unsubQueue = queue.subscribe(scheduleCheckpoint);
    window.addEventListener("desk-goodbye", flushCheckpoint);
    window.addEventListener("beforeunload", flushCheckpoint);
    return () => {
      dead = true;
      if (timer !== undefined) window.clearTimeout(timer);
      unsubStore();
      unsubQueue();
      window.removeEventListener("desk-goodbye", flushCheckpoint);
      window.removeEventListener("beforeunload", flushCheckpoint);
      off?.();
    };
  }, [store, queue, team, pauses]);
  const resume = useMemo(() => new UpdateResume({
    store, queue, kept, team,
    backend: {
      plan: api.updateResumePlan, claim: api.updateResumeClaim, done: api.updateResumeDone, persist: api.persistentResume,
      sessions: async () => (await api.listSessions()).map((s) => s.slug),
    },
    locked: () => desk.current.locked,
    parent: (slug) => desk.current.sessions.find((s) => s.slug === slug)?.parent,
    settings: withBotPermission,
  }), [store, queue, kept, team]);
  useEffect(() => {
    if (isTauriRuntime() && getCurrentWebview().label === "main") void resume.run().catch((e) => console.error("resume after restart/update", e)).finally(() => reports.goOn());
  }, [resume, reports]);
  const phone = usePhone({ store, queue, kept, team });
  const tileStates = useMemo(() => new Map<string, "open" | "orphan">(), []);
  useEffect(() => {
    if (!isTauriRuntime() || startupRestoring) return;
    const open = [...sessions, ...hiddenSessions];
    const live = new Set([...open.map((s) => s.slug), ...restored.map((r) => r.slug)]);
    for (const { meta } of store.getSnapshot()) {
      if (meta.tile && !live.has(meta.tile)) void store.close(meta.id);
    }
    for (const slug of idleOrphans(open, store, tileStates)) void store.close(tileChatId(slug));
  }, [sessions, hiddenSessions, restored, startupRestoring, store, tileStates]);
  // Reclaim ~270 MB OS RAM per idle background chat process while preserving resumable sessionIds.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = window.setInterval(() => {
      // An agent with a command in the background stays: asleep, it would leave the command without a watch.
      void backgroundApi.busy()
        .then((busy) => store.hibernateIdle(IDLE_HIBERNATE_MS, { keepIds: new Set([...visibleChats(), ...busy]) }))
        .catch((e) => console.error("hibernate idle chats", e));
    }, IDLE_HIBERNATE_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [store]);
  const qc = useQueryClient();
  useEffect(() => followBots(store, qc), [store, qc]);
  const showSession = useCallback((ev: { slug: string }) => {
    try { sessionStorage.setItem("desk.focusSlug", ev.slug); } catch { /* ignore */ }
    void qc.refetchQueries({ queryKey: ["sessions"] });
    window.dispatchEvent(new CustomEvent("desk2:focus-session", { detail: ev }));
    const targetHash = `#${SCREEN_ROUTE.sesje}?view=chat`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }, [qc]);
  useOwnerEvents({ store, queue, reports, showSession: (slug) => showSession({ slug }) });
  const disk = useWorktreeDisk();
  useEffect(() => { pauses.show(disk); }, [pauses, disk]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    void worktreeDisk.onState((view) => {
      // Before the screen: the core stops the terminals soon after it told.
      pauses.show(view);
      qc.setQueryData(DISK_KEY, view);
      // The worktree of a waiting session was made, or a tile has another path now.
      void qc.invalidateQueries({ queryKey: ["sessions"] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
    }).then((fn) => (dead ? fn() : (off = fn)));
    return () => { dead = true; off?.(); };
  }, [qc, pauses]);
  useEffect(() => {
    let offFocus: (() => void) | undefined;
    let offProjects: (() => void) | undefined;
    let dead = false;
    void api.onFocusSession(showSession).then((fn) => (dead ? fn() : (offFocus = fn)));
    void api.onProjectsChanged(() => {
      void qc.invalidateQueries({ queryKey: ["bootstrap"] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    }).then((fn) => (dead ? fn() : (offProjects = fn)));
    return () => {
      dead = true;
      offFocus?.();
      offProjects?.();
    };
  }, [qc, showSession]);
  const core = useMemo<ChatsCoreValue>(() => ({ store, queue, kept, team, phone, nights }), [store, queue, kept, team, phone, nights]);
  return (
    <ChatsCoreContext.Provider value={core}>
      <ThreadsBridge core={core}>{children}</ThreadsBridge>
    </ChatsCoreContext.Provider>
  );
}

/** Stable chat store handles that never trigger re-renders when unrelated background threads stream. */
export function useChatsCore(): ChatsCoreValue {
  const v = useContext(ChatsCoreContext);
  if (!v) throw new Error("useChatsCore outside ChatProvider");
  return v;
}

/** Subscribes to a single thread by id so streaming in other background threads causes zero re-renders. */
export function useChatThread(id: string): Thread | undefined {
  const { store } = useChatsCore();
  return useSyncExternalStore(
    useCallback((cb) => store.subscribeThread(id, cb), [store, id]),
    useCallback(() => store.get(id), [store, id]),
    useCallback(() => store.get(id), [store, id]),
  );
}

/**
 * For a screen that lists conversations: a new array comes when one appears, ends, asks or changes its name or state,
 * not with every word of an answer (`quietThreads`).
 */
export function useQuietChats(): ChatsValue {
  const core = useChatsCore();
  const read = useMemo(() => quietThreads(core.store), [core.store]);
  const threads = useSyncExternalStore(core.store.subscribe, read, read);
  return useMemo(() => ({ ...core, threads }), [core, threads]);
}

export function useChats(): ChatsValue {
  const v = useContext(ChatsContext);
  if (!v) throw new Error("useChats outside ChatProvider");
  return v;
}
