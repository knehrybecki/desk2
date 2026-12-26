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
import { threadModel, tileChatId } from "@/lib/tileChat";
import { followBots, keepBotThreads, withBotPermission } from "@/lib/botThread";
import { TeamChannel } from "@/lib/teamChannel";
import type { PhoneBridge } from "@/phone/bridge";
import { useOwnerEvents } from "@/phone/useOwnerEvents";
import { usePhone } from "@/phone/usePhone";
import { useDesk } from "./deskContext";
import { useNight } from "./evening";
import { seedFixtureThreads } from "@/lib/chatSeed";
import { apiBotCommand, apiBotsSnapshot } from "@/routes/apiBotsApi";

import { ChatsCoreContext, type ChatsCoreValue } from "./chatsCoreContext";
export type { ChatsCoreValue };

interface ChatsValue extends ChatsCoreValue {
  threads: Thread[];
}

const agentChats: ChatBackend = {
  start: api.chatStart,
  warm: api.chatWarm,
  resolveAuto: (prompt, options) => chooseAuto(invoke, prompt, options),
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
  const { sessions, hiddenSessions, states, locked, layout, moveAccount, restored = [], startupRestoring = false } = useDesk();
  const mover = useRef(moveAccount);
  mover.current = moveAccount;
  const nights = useMemo(() => new NightMoves(store, queue, {
    limit: api.sessionLimit, account: api.eveningAccount, moved: api.eveningMoved, sessions: api.listSessions, place: api.placeSession,
    move: (session, account, task) => mover.current(session, account, task),
  }), [store, queue]);
  const reports = useMemo(() => new ChildReports(store, queue, async ({ slug, agent, account }, { sessionId }) => {
    const limit = agent === "claude" ? await api.sessionLimit(slug).catch(() => null) : null;
    if (limit) return { limit };
    // Only these two keep a record that Desk reads.
    if (!sessionId || (agent !== "claude" && agent !== "codex")) return "";
    const past = pastChat(await api.sessionTranscript(agent, account ?? "", sessionId), { id: sessionId, agent, account: account ?? "", model: null });
    return lastSaid(past.turns);
  }, Date.now, async ({ agent, account }) => accountWithRoom(await api.accountsUsage(["claude", "codex"]), agent, account), nights.holds, {
    background: openTasks(), commits: api.childCommits, storage: storage(),
    // Auto looks for another account itself.
    full: async ({ meta }) => (meta.autoModel ? null : api.routingLimited(meta.selectedModel?.program === "agy" ? "agy" : threadModel(meta).agent, meta.account ?? "", threadModel(meta).id)),
  }), [store, queue, nights]);
  const [main] = useState(() => isTauriRuntime() && getCurrentWebview().label === "main");
  const night = useNight(main);
  // Before the reports: they ask it whether a session has really ended.
  useEffect(() => {
    nights.desk({
      sessions: [...sessions, ...hiddenSessions], states, locked, auto: !!layout?.autoSwitchAccounts,
      night: main && !startupRestoring && night ? { since: night.since, moves: night.moves ?? [] } : null,
    });
  }, [nights, sessions, hiddenSessions, states, locked, layout?.autoSwitchAccounts, main, startupRestoring, night]);
  useEffect(() => { reports.desk([...sessions, ...hiddenSessions], states); }, [reports, sessions, hiddenSessions, states]);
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
    if (!isTauriRuntime() || getCurrentWebview().label !== "main") return;
    let off: (() => void) | undefined;
    let dead = false;
    const snapshot = () => planOf({ store, queue, team, waitsForDisk: pauses.worked });
    void api.onUpdateLeaving(() => void api.updateResumeSave(snapshot()).catch(() => {}))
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
    const onLeaving = () => flushCheckpoint();
    window.addEventListener("desk-goodbye", onLeaving);
    window.addEventListener("beforeunload", onLeaving);
    return () => {
      dead = true;
      if (timer !== undefined) window.clearTimeout(timer);
      unsubStore();
      unsubQueue();
      window.removeEventListener("desk-goodbye", onLeaving);
      window.removeEventListener("beforeunload", onLeaving);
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
    if (isTauriRuntime() && getCurrentWebview().label === "main") void resume.run().catch((e) => console.error("resume after restart/update", e));
  }, [resume]);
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
    void api.onFocusSession(showSession).then((fn) => { offFocus = fn; });
    void api.onProjectsChanged(() => {
      void qc.invalidateQueries({ queryKey: ["bootstrap"] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    }).then((fn) => { offProjects = fn; });
    return () => {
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

export function useChats(): ChatsValue {
  const v = useContext(ChatsContext);
  if (!v) throw new Error("useChats outside ChatProvider");
  return v;
}
