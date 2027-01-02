import { isNaming } from "@/lib/naming";
import { touchComposer } from "@/lib/composerDrafts";
import { rememberChoice } from "@/lib/lastChoice";
import { invoke } from "@tauri-apps/api/core";
import { configureChat } from "@/lib/botThread";
import type { PickedAttachment } from "@/lib/chatStore";
import { attachFiles, preparePicked } from "@/lib/attachments";
import { createElement, Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { takesConsents } from "@/lib/attention";
import { isMac } from "@/lib/platform";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useChatsCore, useChatThread } from "@/state/chats";
import { useOptionalCall } from "@/state/call";
import { useOptionalRemarks } from "@/state/remarks";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { useChangesPane, useChatView } from "@/lib/chatView";
import { copyText } from "@/lib/clipboard";
import { useTalkComputers } from "@/peer/talkComputers";
import { isLoose, showLoose, startAfresh } from "@/lib/keptChats";
import { getHistoryWindow, loadOlderHistory, loadWholeHistory, subscribeHistoryWindow } from "@/lib/chatHistory";
import { SWARM_NOTE } from "@/lib/swarmAsk";
import { chatPeers, isAcp, threadModel } from "@/lib/tileChat";
import { openHistory, projectRoot } from "@/lib/sessionHistory";
import { watchVisibleChat } from "@/lib/visibleChats";
import { getDefaultVoiceAgent, hasSmarterVoiceAgent, getLiveScreen } from "@/lib/voiceDefaults";
import { Component, type ChatPaneProps } from "./chat.logic";
import { SessionLinksProvider } from "./SessionLinksProvider";
import template from "./chat.tpl.html?raw";
import { ChatAppearance } from "./ChatAppearance";
import { CorruptHistoryBar } from "./CorruptHistoryBar";
import { DiskPauseBar } from "./DiskPauseBar";
import { ToolsOffBar } from "./ToolsOffBar";
import { ConnectedSessionConflictStack } from "@/components/conflicts/SessionConflictStack";
import { GoneFolderBar, goneText } from "./GoneFolderBar";
import { PersistentBar } from "./PersistentBar";
import { RemarksBar } from "./RemarksBar";
import { ScreenBlindNotice } from "@/components/ScreenBlindNotice";
import type { FlowDraft } from "@/routes/flow/drafts";
import { FlowCard } from "@/routes/flow/FlowCard";
import { ArtifactCard } from "@/routes/artifacts/ArtifactCard";
import { useSessionArtifacts } from "@/routes/artifacts/artifactData";
import { artifactUrl } from "@/routes/artifacts/ArtifactFrame";
import { ChatCardProvider, type ChatCardEnv } from "./cards/ChatCardContext";
import { findPlanVersionInTexts } from "@desk2/protocol";
import "./attachments.css";

const flowCard = (draft: FlowDraft) => createElement(FlowCard, draft);
const artifactCard = (id: string) => createElement(ArtifactCard, { id });

/** Conversation + composer of one chat thread (Rozmowa.dc.html), shared by Rozmowy and the chat view of Sesje tiles. */
export function ChatPane({
  threadId,
  tile = false,
  botAvatar,
  botName,
  onUserMessage,
  events,
  focusRun,
  focusInput = true,
  holdScroll,
  go,
}: {
  threadId: string;
  tile?: boolean;
  botAvatar?: string;
  botName?: string;
  /** Lets the screen act on a message first; resolves to a note for the agent (null: nothing to do). */
  onUserMessage?: (text: string) => Promise<string> | null;
  /** Cards of what happened beside the conversation, shown where they fall in time. */
  events?: ChatPaneProps["events"];
  /** A run card to show and scroll to, also when it is outside the visible turn window. */
  focusRun?: ChatPaneProps["focusRun"];
  /** This conversation is the one in use: switching to it puts the cursor in its message field. */
  focusInput?: boolean;
  /** Asked at the moment of focusing: true when the cursor must not scroll the screen to the chat. */
  holdScroll?: () => boolean;
  go:(to: "pliki" | "workflow") => void;
}) {
  const tr = useTr();
  const { lang } = usePrefs();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { store, queue } = useChatsCore();
  const thread = useChatThread(threadId);
  const historyWindow = useSyncExternalStore(
    subscribeHistoryWindow,
    useCallback(() => getHistoryWindow(threadId), [threadId]),
    useCallback(() => getHistoryWindow(threadId), [threadId]),
  );
  const { projects, layout, updateLayout, ownerFirstName, agents, accounts, dirtyCounts, setAccountSwitchSlug } = useDesk();
  const callCtx = useOptionalCall();
  const remarks = useOptionalRemarks();
  const view = useChatView();
  const loose = !!thread && isLoose(thread) && !botName;
  const talkComputers = useTalkComputers(!thread?.chat.turns.length);
  // A temporary conversation is only of this computer.
  const computers = loose && !thread.meta.temporary ? talkComputers : undefined;
  const { artifacts, newestOf } = useSessionArtifacts(thread?.meta.tile ?? null);
  const changesOpen = useChangesPane(threadId).open;
  const [persistentOpen, setPersistentOpen] = useState(false);
  const [nativeLive, setNativeLive] = useState<{
    engine: string;
    state: "listening" | "thinking" | "speaking" | "muted";
    text: string;
  } | null>(null);
  const [blind, setBlind] = useState<string | null>(null);
  const nativeOwnedHereRef = useRef(false);
  const [localCallId, setLocalCallId] = useState<string | null>(null);

  useEffect(() => {
    setPersistentOpen(false);
  }, [threadId]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    let off: (() => void) | null = null;
    void api
      .onVoiceLive((ev) => {
        if (!alive || !nativeOwnedHereRef.current) return;
        const raw = ev as unknown as { kind?: string; engine?: string; mode?: string; text?: string };
        const isNativeEngine = raw.engine === "gemini" || raw.engine === "openai" || raw.engine === "claude";
        const defaultStartText = "Łączę…";
        if (raw.kind === "start" && isNativeEngine && raw.engine) {
          const mode = raw.mode === "listening" || raw.mode === "speaking" || raw.mode === "muted" ? raw.mode : "thinking";
          setNativeLive({
            engine: raw.engine,
            state: mode,
            text: raw.text || defaultStartText,
          });
          setBlind(null);
        } else if (raw.kind === "blind") {
          setBlind(raw.text ?? null);
        } else if (raw.kind === "status" && isNativeEngine) {
          const mode = raw.mode === "listening" || raw.mode === "speaking" || raw.mode === "muted" ? raw.mode : "thinking";
          setNativeLive((prev) => ({
            engine: raw.engine || prev?.engine || "gemini",
            state: mode,
            text: raw.text || prev?.text || "",
          }));
        } else if (raw.kind === "stop" || raw.kind === "fallback") {
          nativeOwnedHereRef.current = false;
          setNativeLive(null);
          window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: false }));
          if (raw.kind === "fallback" && raw.text) {
            toastRef.current(raw.text);
          }
        }
      })
      .then((fn) => {
        if (alive) off = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      off?.();
      if (nativeOwnedHereRef.current) {
        nativeOwnedHereRef.current = false;
        window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: false }));
      }
    };
  }, []);

  useEffect(() => {
    if (callCtx?.state.phase !== "active" && localCallId) {
      setLocalCallId(null);
    }
  }, [callCtx?.state.phase, localCallId]);
  const cwd = thread?.meta.cwd ?? "";
  const extra = layout?.extraFolders ?? [];
  const { data: files = [] } = useQuery({ queryKey: ["project-files", cwd], queryFn: () => api.projectFiles(cwd), enabled: !!cwd, staleTime: 60_000 });
  const { data: discover } = useQuery({ queryKey: ["claude-discover", extra], queryFn: () => api.claudeDiscoverAll(extra), staleTime: 60_000 });
  const acpAgent = !!thread && !thread.meta.mirror && isAcp(threadModel(thread.meta).agent) ? threadModel(thread.meta).agent : "";
  // Only OpenCode gets its connections from Desk, chat by chat. The others read their own settings.
  const usesSharedMcp = acpAgent === "opencode";
  const { data: sharedMcp } = useQuery({
    queryKey: ["chat-shared-mcp"],
    queryFn: () => isTauriRuntime() ? invoke<string[]>("chat_shared_mcp") : Promise.resolve([]),
    enabled: usesSharedMcp,
  });
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const { data: info = [] } = useQuery({ queryKey: ["tile-info", [cwd]], queryFn: () => api.tileInfo([cwd]), enabled: !!cwd && (!!thread?.meta.projectPath || (!!cleanDir && cwd !== cleanDir)), staleTime: 30_000 });
  const roots = useMemo(() => projects.filter((p) => !p.worktreeOf).map((p) => ({ path: p.path, name: p.name })), [projects]);
  /** A conversation of Rozmowy whose folder was removed; the session of a tile says so on the list. */
  const gone = !!thread && isLoose(thread) && !!info[0]?.missing;
  const goneFrom = useMemo(() => {
    const root = gone ? projectRoot(info[0]?.worktreeOf ?? cwd, projects) : "";
    return roots.find((r) => projectRoot(r.path, projects) === root) ?? null;
  }, [gone, info, cwd, projects, roots]);
  const agyInstalled = useMemo(
    () => agents.some((a) => a.installed && (a.id === "antigravity" || a.command === "agy")),
    [agents],
  );
  const availableAgents = useMemo(() => chatPeers(agents), [agents]);
  const brakedAgents = useMemo(() => agents.filter((a) => a.brake).map((a) => a.id), [agents]);
  const claudeAccounts = useMemo(
    () => accounts.filter((a) => a.agent === "claude"),
    [accounts],
  );

  const persistentBar = useMemo(
    () => createElement(PersistentBar, { threadId, open: persistentOpen, onOpenChange: setPersistentOpen }),
    [threadId, persistentOpen],
  );
  const localCall = callCtx?.state;
  const localHere = localCall?.phase === "active" && localCallId !== null && localCall.call?.id === localCallId;
  const blindText = nativeLive ? blind : localHere ? localCall.screenProblem : null;
  const blindWanted = !nativeLive && localHere && localCall.screenVision;
  const talksHere = !!nativeLive || localHere;
  const agentSession = thread?.chat.sessionId ?? null;
  const liveNotice = useMemo(
    () => createElement(
      Fragment,
      null,
      threadId ? createElement(ConnectedSessionConflictStack, { sessionId: threadId, projectRoot: cwd }) : null,
      blindText || blindWanted ? createElement(ScreenBlindNotice, { text: blindText, wanted: blindWanted }) : null,
      remarks ? createElement(RemarksBar, { remarks, chat: threadId, session: agentSession, live: talksHere }) : null,
    ),
    [blindText, blindWanted, remarks, threadId, agentSession, talksHere, cwd],
  );
  const branch = (thread?.meta.projectPath && info[0]?.branch) || null;
  const dirtyCount = dirtyCounts.get(cwd) ?? info[0]?.dirtyCount ?? null;

  const props = useMemo<ChatPaneProps | null>(() => {
    if (!thread) return null;
    const { meta, chat } = thread;
    const id = meta.id;
    const account = meta.account ?? null;
    /** What the screen did about the message goes to the agent together with it. */
    const told = (text: string, deliver: () => unknown) => {
      const done = onUserMessage?.(text);
      if (!done) return void deliver();
      void done.then((note) => {
        store.note(id, note);
        void deliver();
      });
    };
    return {
      thread,
      computers,
      ownerFirstName,
      files,
      skills: (discover?.skills ?? []).map((s) => s.name),
      mcp: thread.meta.mirror && thread.meta.tileAgent !== "claude" ? [] : usesSharedMcp
        ? (sharedMcp ?? []).map((name) => ({ id: name, name }))
        // What was turned off here before stays on the list, so that it can be turned on again.
        : acpAgent ? (thread.meta.disabledMcp ?? []).map((name) => ({ id: name, name }))
        : (discover?.mcpServers ?? [])
          .filter((m) => !m.projectPath || m.projectPath === thread.meta.cwd)
          .map((m) => ({ id: m.id, name: m.name })),
      ownMcp: thread.meta.mirror ? thread.meta.tileAgent !== "claude" : !!acpAgent && !usesSharedMcp,
      projects: roots,
      cleanDir,
      branch,
      dirtyCount,
      agyInstalled,
      availableAgents, brakedAgents,
      accounts,
      claudeAccounts,
      autoSwitchAccounts: Boolean(layout?.autoSwitchAccounts),
      persistentOpen,
      persistentStatus: thread.chat.persistent?.status ?? "idle",
      persistentBar,
      liveNotice,
      flowCard,
      artifactCard,
      artifacts,
      events,
      focusRun,
      view,
      changesOpen,
      tile,
      keys: layout?.keys,
      botAvatar,
      botName,
      hasMoreHistory: historyWindow.diskPrefix > 0 || historyWindow.hasMoreTranscript,
      moreHistoryCount: historyWindow.diskPrefix,
      loadingOlderHistory: historyWindow.loading,
      onLoadOlderHistory: () => { void loadOlderHistory(threadId); },
      loadWholeHistory: async () => {
        const whole = await loadWholeHistory(threadId);
        return { turns: store.get(threadId)?.chat.turns ?? [], whole };
      },
      swarms: !botName && layout?.mcpEnabled !== false,
      blocked: gone ? goneText(tr, goneFrom?.name) : "",
      actions: {
        // While the disk of the chat is away the message waits in the queue.
        // With the button "Rój" the owner was promised to see the plan first, so then a Manager does not get their word
        // to start it by itself.
        send: (text, attachments, swarm) => told(text, () => (store.isSuspended(id)
          ? queue.add(id, text, attachments, undefined, swarm ? { swarm } : { owner: true })
          : store.send(id, text, attachments, false, swarm ? SWARM_NOTE : undefined, undefined, swarm ? undefined : true))),
        sendFromCard: (text, attachments) => told(text, () => (store.get(id)?.chat.busy || store.isSuspended(id)
          ? queue.add(id, text, attachments)
          : store.send(id, text, attachments))),
        queue,
        enqueue: (text, attachments, swarm, when) => told(text, () =>
          queue.addFromComposer(id, text, attachments, when, swarm ? { swarm } : { owner: true }),
        ),
        interrupt: () => { queue.cancelPreempt(id); void store.interrupt(id); },
        answer: (rid, allow, always) => void store.answer(id, rid, allow, always),
        answerQuestion: (rid, answers) => store.answerQuestion(id, rid, answers),
        holdOption: isMac() && takesConsents(threadModel(thread.meta).agent) ? (rid, question, option) => api.chatHoldOption(id, rid, question, option) : undefined,
        configure: async (patch) => {
          const done = await configureChat(store, qc, id, patch).catch(() => false);
          const meta = store.get(id)?.meta;
          if (done && meta?.tile && !meta.mirror && !meta.tileAgent) rememberChoice(meta, patch);
          return done;
        },
        changeApplies: (before) => store.applies(id, before),
        switchSessionAccount: thread.meta.tile ? () => setAccountSwitchSlug(thread.meta.tile!) : undefined,
        liveMcp: async (operation) => {
          await store.warm(id);
          return api.chatMcpLive(id, operation);
        },
        setMcp: (name, enabled) => store.setMcp(id, name, enabled),
        setFolder: (path) => {
          const p = roots.find((r) => r.path === path);
          store.configure(id, path && p ? { cwd: path, projectPath: path, projectName: p.name } : { cwd: cleanDir, projectPath: null, projectName: "" });
        },
        pickFiles: async () => {
          if (!isTauriRuntime()) return [{ path: "zrzut-ekranu.png", external: false, image: null }];
          try {
            return await preparePicked(await invoke<PickedAttachment[]>("chat_pick_attachments", { cwd }));
          } catch (e) {
            toast(String(e));
            return [];
          }
        },
        attachFiles: async (list, from, nativePaths) => {
          const paths = nativePaths ?? await (from === "drop" ? api.droppedPaths() : api.pastedPaths()).catch(() => []);
          const { attachments, refused } = await attachFiles(list, paths, { cwd, keep: api.chatKeepImage, terminal: !!thread.meta.mirror });
          if (refused.length) toast(tr("Nie udało się dołączyć: {names}. Wybierz plik przez + → Załącznik.").replace("{names}", refused.join(", ")));
          return attachments;
        },
        openFolder: () => go("pliki"),
        openReview: tile ? () => void navigate({ to: SCREEN_ROUTE.przeglad }) : undefined,
        openHistory: (search) => openHistory(cwd, search),
        loadCommands: () => qc.fetchQuery({ queryKey: ["chat-commands", account], queryFn: () => api.chatCommands(account), staleTime: 5 * 60_000 }),
        loadContext: () => api.chatContext({
          chatId: id, cwd: meta.cwd, account, permission: meta.perm, session: chat.sessionId,
          model: (meta.mirror ? meta.mirrorModel : threadModel(meta).id) || null,
        }),
        // The terminal that a chat mirrors does these two itself.
        ...(!meta.mirror && {
          clear: () => {
            // The chat of a tile or a bot has one place; a conversation of Rozmowy stays on the list and a new one opens.
            if (!isLoose(thread) || meta.temporary || !chat.turns.length) return store.clear(id);
            if (!store.accepts(id)) return false;
            startAfresh(store, thread);
            return true;
          },
          rename: meta.tile
            ? (name: string) => updateLayout({ titles: { ...layout?.titles, [meta.tile!]: name } })
            : isLoose(thread) ? (name: string) => store.rename(id, name) : undefined,
        }),
        workflow: () => go("workflow"),
        openAccounts: () => void navigate({ to: SCREEN_ROUTE.konta }),
        togglePersistent: () => setPersistentOpen((v) => !v),
        loadBranches: () => (cwd ? api.gitBranches(cwd) : Promise.resolve([])),
        switchBranch: async (branchName: string) => {
          if (!cwd) return;
          await api.gitSwitch(cwd, branchName);
          await Promise.all([
            qc.invalidateQueries({ queryKey: ["tile-info"] }),
            qc.invalidateQueries({ queryKey: ["branches"] }),
          ]);
        },
        startLiveCall: () => {
          if (nativeLive) {
            nativeOwnedHereRef.current = false;
            setNativeLive(null);
            window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: false }));
            void api.voiceLiveStop().catch(() => {}).then(() => remarks?.send(id));
            return;
          }
          if (!callCtx) return;
          const activeHere =
            callCtx.state.phase === "active" &&
            (callCtx.state.chatId === id || (localCallId !== null && callCtx.state.call?.id === localCallId));
          if (activeHere) {
            setLocalCallId(null);
            callCtx.engine.end();
            return;
          }
          if (callCtx.state.phase === "active") {
            callCtx.engine.end();
          }
          const defaultAgent = getDefaultVoiceAgent();
          if (defaultAgent === "gemini" || defaultAgent === "codex" || defaultAgent === "claude") {
            if (!isTauriRuntime()) {
              toast("Natywna rozmowa na żywo wymaga aplikacji Desk.");
              return;
            }
            const targetEngine =
              defaultAgent === "gemini" ? "gemini" : defaultAgent === "claude" ? "claude" : "openai";
            nativeOwnedHereRef.current = true;
            // "Write here" said in the conversation means this field.
            touchComposer(id);
            window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: true }));
            setNativeLive({
              engine: targetEngine,
              state: "thinking",
              text:
                defaultAgent === "gemini"
                  ? "Łączę z Antigravity…"
                  : defaultAgent === "claude"
                    ? (lang === "en" ? "Starting Claude…" : "Uruchamiam Claude…")
                    : "Łączę z Codex…",
            });
            void api
              .voiceLiveStart(defaultAgent, defaultAgent === "claude" ? undefined : thread.meta.projectPath || thread.meta.cwd || undefined, id)
              .then((liveSt) => {
                if (liveSt.active !== "gemini" && liveSt.active !== "openai" && liveSt.active !== "claude") {
                  nativeOwnedHereRef.current = false;
                  setNativeLive(null);
                  window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: false }));
                  toast(`Nie udało się uruchomić natywnej rozmowy (${defaultAgent}).`);
                }
              })
              .catch((e) => {
                nativeOwnedHereRef.current = false;
                setNativeLive(null);
                window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: false }));
                toast(String(e));
              });
            return;
          }
          // Only runs when the user explicitly selected `Lokalny` in Settings (never as silent fallback).
          touchComposer(id);
          if (hasSmarterVoiceAgent()) toast(tr("Rozmawiasz z małym modelem na tym komputerze. Claude rozumie więcej i widzi ekran: ekran Głos, Rozmowa."));
          const m = threadModel(thread.meta);
          const callId = `live-${Date.now().toString(36)}`;
          setLocalCallId(callId);
          void callCtx.engine.startLive(
            {
              id: callId,
              agent: "local",
              title: botName || thread.meta.title || m.author,
              subtitle: thread.meta.projectName || tr("Rozmowa na żywo"),
              reason: "",
              cwd: thread.meta.cwd,
            },
            undefined,
            {
              inline: true,
              screenVision: getLiveScreen(),
              greeting: "Słucham.",
              notesFor: id,
            },
          );
        },
        liveActive:
          Boolean(nativeLive) ||
          (callCtx?.state.phase === "active" &&
            (callCtx.state.chatId === id || (localCallId !== null && callCtx.state.call?.id === localCallId))),
        liveState: nativeLive
          ? nativeLive.state
          : callCtx?.state.phase === "active" &&
              (callCtx.state.chatId === id || (localCallId !== null && callCtx.state.call?.id === localCallId))
            ? callCtx.state.muted
              ? "muted"
              : callCtx.state.speaking
                ? "speaking"
                : callCtx.state.thinking || callCtx.state.streamingReply
                  ? "thinking"
                  : "listening"
            : null,
        liveText: nativeLive?.text ?? null,
        liveError:
          !nativeLive &&
          callCtx?.state.phase === "active" &&
          (callCtx.state.chatId === id || (localCallId !== null && callCtx.state.call?.id === localCallId))
            ? callCtx.state.error
            : null,
        toggleLiveMute: () => {
          if (nativeLive) {
            void api.voiceLiveText("__MUTE__").catch(() => {});
            setNativeLive((prev) =>
              prev
                ? {
                    ...prev,
                    state: prev.state === "muted" ? "listening" : "muted",
                    text:
                      prev.state === "muted"
                        ? "Słucham, mów teraz"
                        : "Mikrofon wyciszony",
                  }
                : prev,
            );
            return;
          }
          callCtx?.engine.toggleMute();
        },
        expandLiveCall: () => {
          if (nativeLive) {
            nativeOwnedHereRef.current = false;
            setNativeLive(null);
            window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: false }));
            return;
          }
          callCtx?.engine.setInline(false);
        },
        stopLiveCall: () => {
          if (nativeLive) {
            nativeOwnedHereRef.current = false;
            setNativeLive(null);
            window.dispatchEvent(new CustomEvent("desk2:inline-native-live", { detail: false }));
            void api.voiceLiveStop().catch(() => {}).then(() => remarks?.send(id));
            return;
          }
          setLocalCallId(null);
          callCtx?.engine.end();
        },
        improve: (text) => invoke<string>("chat_rewrite", { text }),
        ...(!botName && {
          runShell: async (command: string) => {
            const targetCwd = meta.cwd || cleanDir;
            if (!targetCwd) throw new Error(tr("Wybierz folder rozmowy, aby uruchomić polecenie."));
            await api.chatShellRun(id, targetCwd, command);
          },
          stopShell: async (runId: string) => {
            await api.chatShellStop(runId);
          },
        }),
        copy: copyText,
        fork: (turnId) => {
          const fork = store.fork(id, turnId);
          if (!fork) return;
          showLoose(fork);
          void navigate({ to: SCREEN_ROUTE.rozmowa });
        },
      },
      tr: (text: string, vars?: Record<string, string | number>) => {
        const out = tr(text);
        return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m)) : out;
      },
      lang,
      toast: (t: string) => toast(t),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread, computers, layout, updateLayout, ownerFirstName, files, discover, usesSharedMcp, sharedMcp, roots, gone, goneFrom, cleanDir, branch, dirtyCount, setAccountSwitchSlug, agyInstalled, availableAgents, brakedAgents, accounts, claudeAccounts, persistentOpen, persistentBar, liveNotice, artifacts, events, focusRun, view, changesOpen, tile, botAvatar, botName, historyWindow, threadId, onUserMessage, callCtx, remarks, nativeLive, localCallId, store, queue, tr, lang, cwd, qc]);

  const paneRef = useRef<HTMLDivElement>(null);
  const ready = !!props;
  useEffect(() => {
    if (!focusInput || !ready) return;
    // After the click that switched here: the browser focuses the clicked button last.
    const frame = requestAnimationFrame(() => {
      const pane = paneRef.current;
      // The person already clicked another field of this chat.
      if (pane?.contains(document.activeElement) || isNaming()) return;
      pane?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus({ preventScroll: !!holdScroll?.() });
    });
    return () => cancelAnimationFrame(frame);
  }, [threadId, focusInput, ready]);
  useEffect(() => (ready && paneRef.current ? watchVisibleChat(paneRef.current, threadId) : undefined), [threadId, ready]);

  const cardEnv = useMemo<ChatCardEnv>(() => {
    const busy = Boolean(thread?.chat.busy || store.isSuspended?.(threadId));
    return {
      threadId,
      turnId: "",
      root: cwd,
      stale: false,
      streaming: false,
      animate: false,
      busy,
      sendMessage: (text, attachments) => {
        props?.actions.sendFromCard?.(text, attachments ?? []);
      },
      prepareSketchAttachment: async (base64Png) => {
        if (!isTauriRuntime()) {
          return { path: `szkic-${Date.now()}.png`, external: true, image: base64Png };
        }
        try {
          const savedPath = await api.chatKeepImage(base64Png);
          return { path: savedPath, external: true, image: base64Png };
        } catch {
          return null;
        }
      },
      resolveImage: async (ref) => {
        if (ref.startsWith("artifact:")) {
          const body = ref.slice("artifact:".length);
          const match = /^([a-z0-9._-]+)(?:\/v(\d+))?$/i.exec(body);
          if (!match) return null;
          const id = match[1]!;
          if (!isTauriRuntime()) return null;
          const ver = match[2] ? Number(match[2]) : await newestOf(id).catch(() => undefined);
          if (!ver) return null;
          return { kind: "frame", url: artifactUrl(id, ver, "still") };
        }
        if (!cwd || !isTauriRuntime()) return null;
        try {
          const dataUrl = await invoke<string>("chat_card_image", { root: cwd, path: ref });
          return dataUrl ? { kind: "image", url: dataUrl } : null;
        } catch {
          return null;
        }
      },
      resolvePlanVersion: async (artefaktId, version) => {
        const turns = thread?.chat.turns ?? [];
        const texts: string[] = [];
        for (const t of turns) {
          if (t.role !== "agent") continue;
          for (const b of t.blocks) {
            if (b.kind === "text" && b.text) texts.push(b.text);
          }
        }
        return findPlanVersionInTexts(texts, artefaktId, version);
      },
    };
  }, [thread?.chat.busy, thread?.chat.turns, threadId, cwd, store, props, newestOf]);

  const revealCorruptFile = useCallback((path: string) => {
    void api.revealPath(path).catch(async () => {
      const parent = path.replace(/[\\/][^\\/]+$/, "");
      if (parent && parent !== path) {
        await api.revealPath(parent).catch(async () => {
          const grand = parent.replace(/[\\/][^\\/]+$/, "");
          if (grand && grand !== parent) {
            await api.revealPath(grand).catch((e) => toastRef.current(String(e)));
          }
        });
      }
    });
  }, []);

  // The screen around draws this pane again at every click on a session; the long conversation only when it has changed.
  const conversation = useMemo(
    () => props && <DcView key={threadId} template={template} logic={Component} props={props} tr={tr} />,
    [threadId, props, tr],
  );

  if (!props) return null;
  return (
    <ChatAppearance layout={layout} paneRef={paneRef}>
      {thread && <DiskPauseBar meta={thread.meta} />}
      {thread && <ToolsOffBar meta={thread.meta} layout={layout} />}
      {gone && <GoneFolderBar project={goneFrom} onContinue={props.actions.setFolder} />}
      {historyWindow.corruptNotice && <CorruptHistoryBar notice={historyWindow.corruptNotice} onReveal={revealCorruptFile} />}
      <ChatCardProvider value={cardEnv}>
        <SessionLinksProvider own={thread?.meta.tile}>
          {conversation}
        </SessionLinksProvider>
      </ChatCardProvider>
    </ChatAppearance>
  );
}
