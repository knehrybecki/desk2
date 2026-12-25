import {invoke} from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {chooseAuto} from "@/lib/chatChoices";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { ChatStore, type ChatBackend, type Thread } from "@/lib/chatStore";
import { accountWithRoom, ChildReports } from "@/lib/childReports";
import { DiskPauses } from "@/lib/diskPauses";
import { planOf, UpdateResume } from "@/lib/updateResume";
import { DISK_KEY, useWorktreeDisk, worktreeDisk } from "@/lib/worktreeDisk";
import { KeptChats } from "@/lib/keptChats";
import { watchManagers } from "@/lib/managerYolo";
import { pastChat } from "@/lib/sessionHistory";
import { lastSaid } from "@/phone/phoneChat";
import { idleOrphans } from "@/lib/orphans";
import { MessageQueue } from "@/lib/messageQueue";
import { tileChatId } from "@/lib/tileChat";
import { followBots, keepBotThreads, withBotPermission } from "@/lib/botThread";
import { TeamChannel } from "@/lib/teamChannel";
import type { PhoneBridge } from "@/phone/bridge";
import { useOwnerEvents } from "@/phone/useOwnerEvents";
import { usePhone } from "@/phone/usePhone";
import { useDesk } from "./deskContext";
import { seedFixtureThreads } from "@/lib/chatSeed";
import { apiBotCommand, apiBotsSnapshot } from "@/routes/apiBotsApi";

interface ChatsValue {
  store: ChatStore;
  threads: Thread[];
  /** Messages the owner wrote while an agent was working. */
  queue: MessageQueue;
  /** Conversations of Rozmowy and of the tiles, kept across a restart. */
  kept: KeptChats;
  /** The channel shared by the bots. */
  team: TeamChannel;
  phone: PhoneBridge;
}

const agentChats: ChatBackend = {
  start: api.chatStart,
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
  const { sessions, hiddenSessions, states, locked } = useDesk();
  const reports = useMemo(() => new ChildReports(store, queue, async ({ slug, agent, account }, { sessionId }) => {
    const limit = agent === "claude" ? await api.sessionLimit(slug).catch(() => null) : null;
    if (limit) return { limit };
    // Only these two keep a record that Desk reads.
    if (!sessionId || (agent !== "claude" && agent !== "codex")) return "";
    const past = pastChat(await api.sessionTranscript(agent, account ?? "", sessionId), { id: sessionId, agent, account: account ?? "", model: null });
    return lastSaid(past.turns);
  }, Date.now, async ({ agent, account }) => accountWithRoom(await api.accountsUsage(["claude", "codex"]), agent, account)), [store, queue]);
  useEffect(() => { reports.desk([...sessions, ...hiddenSessions], states); }, [reports, sessions, hiddenSessions, states]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    // Here and not in the constructors: React (strict mode) builds each of them twice and drops one.
    const stop = [kept.connect(), queue.connect(), team.connect(), keepBotThreads(store), reports.connect(), pauses.connect(), watchManagers(store, api.managerChats)];
    void api.onChatEvent((e) => { store.handleEvent(e); queue.handleEvent(e); }).then((fn) => (dead ? fn() : (off = fn)));
    if (!isTauriRuntime() && !store.getSnapshot().some((t) => t.meta.tile)) seedFixtureThreads(store);
    return () => {
      dead = true;
      off?.();
      stop.forEach((fn) => fn());
    };
  }, [store, queue, kept, team, reports, pauses]);
  // An update ends the agents of all chats: those that work now go on in the new version.
  const desk = useRef({ locked, sessions: [...sessions, ...hiddenSessions] });
  desk.current = { locked, sessions: [...sessions, ...hiddenSessions] };
  useEffect(() => {
    if (!isTauriRuntime() || getCurrentWebview().label !== "main") return;
    let off: (() => void) | undefined;
    let dead = false;
    void api.onUpdateLeaving(() => void api.updateResumeSave(planOf({ store, queue, team, waitsForDisk: pauses.worked })).catch(() => {}))
      .then((fn) => (dead ? fn() : (off = fn)));
    return () => { dead = true; off?.(); };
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
    if (isTauriRuntime() && getCurrentWebview().label === "main") void resume.run().catch((e) => console.error("resume after update", e));
  }, [resume]);
  const phone = usePhone({ store, queue, kept, team });
  const tileStates = useMemo(() => new Map<string, "open" | "orphan">(), []);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const open = [...sessions, ...hiddenSessions];
    const live = new Set(open.map((s) => s.slug));
    for (const { meta } of store.getSnapshot()) {
      if (meta.tile && !live.has(meta.tile)) void store.close(meta.id);
    }
    for (const slug of idleOrphans(open, store, tileStates)) void store.close(tileChatId(slug));
  }, [sessions, hiddenSessions, store, tileStates]);
  const threads = useSyncExternalStore(store.subscribe, store.getSnapshot);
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
  const value = useMemo(() => ({ store, threads, queue, kept, team, phone }), [store, threads, queue, kept, team, phone]);
  return <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>;
}

export function useChats(): ChatsValue {
  const v = useContext(ChatsContext);
  if (!v) throw new Error("useChats outside ChatProvider");
  return v;
}
