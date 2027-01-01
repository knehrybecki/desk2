import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SHOW_BOT, takeBot } from "@/lib/showBot";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUp,
  Brain,
  Clock,
  FileText,
  Globe,
  Info,
  LayoutGrid,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Users,
  X,
  Zap,
} from "lucide-react";
import { Button, Check, DialogFoot, DialogHead } from "@desk2/ui";
import { clipText, resolveAvatarSpec, splitRun, type AvatarState, type Bot, type BotPermissionMode, type BotRun, type BotSpec, type BotTrigger } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { listMotion } from "@/lib/listMotion";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { useChats } from "@/state/chats";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { AgentAvatar, avatarToneStyle } from "@/components/AgentAvatar";
import { ChatPane } from "@/components/chat/ChatPane";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { UserMessageText } from "@/components/chat/UserMessageText";
import { AskDeleteBot } from "@/components/bots/AskDeleteBot";
import { BotInspector, type InspectorTab } from "@/components/bots/BotInspector";
import { RunCard } from "@/components/bots/RunCard";
import type { AskRoutine } from "@/components/bots/Routines";
import { WakeCard } from "@/components/bots/WakeCard";
import { firstEvent, GitHubFields } from "@/components/bots/RoutineForm";
import { isEvent, listLine, stateOf } from "@/components/bots/wakeWords";
import { TeamChannelPane } from "@/components/bots/TeamChannelPane";
import { effortLabel } from "@/lib/chatChoices";
import { awaitsDot, dotHistoryKey, dotOutgoingKey, readDotPage, sendToDot, withNewest, withOlder, type DotOutgoing, type DotPage } from "@/lib/dotChat";
import {
  MODEL_CATALOG_GC_MS,
  MODEL_CATALOG_STALE_MS,
  fetchChatCatalogCached,
  readCachedCatalog,
  readCachedCatalogTimestamp,
} from "@/lib/modelCatalogCache";
import { buildBotSystemContext, parseBotMemory } from "@/lib/botMemory";
import { botsWorkingInChat, buildHandoffMessage } from "@/lib/botTeam";
import { addRoutine, removeRoutine as withoutRoutine } from "@/lib/botRoutines";
import { BOT_AVATARS, OPENBOT_QUICK_PRESETS, type QuickBotPreset } from "@/lib/botPresets";
import { botThreadId, botThreadSettings, deleteBotHistory, manageByMessage, markSavedBotSwitched, openBotThread, saveBotMemory, saveRoutines } from "@/lib/botThread";
import { threadModel } from "@/lib/tileChat";
import { closeBeside, openBeside, registerBesideHost, useLinks } from "@/lib/links";
import { botSession } from "@/lib/nativeBrowser";
import { SideListToggle, useSideList } from "@/components/SideListToggle";
import { BotMenu } from "@/components/notices/BotMenu";
import { MutedMark } from "@/components/notices/parts";
import { useNotices } from "@/state/notices";
import { SessionBrowser } from "@/components/links/SessionBrowser";
import {
  AGENTS,
  canReadGitHub,
  cleanGitHub,
  EVENTS,
  isGitHub,
  READER_REQUIRED,
  type GitHubTrigger,
  baseName,
  botModelsForAgent,
  chatRuns,
  detectGeminiProgram,
  draftFromSpec,
  effortsForBotModel,
  findBotModelOption,
  formatBotModelBadge,
  inferEffortFromModelId,
  installedBotAgentIds,
  isPersonalBot,
  resolveBotModelIdForEffort,
  specFromDraft,
  specOf,
} from "./automationsModel";
import "./bots.css";

const CHATGPT_DOT_ID = "__chatgpt_dot__";
const TEAM_CHANNEL_ID = "__bots_team__";
const CHATGPT_DOT_URL = "https://chatgpt.com";
/** Up to this window width the details lie over the conversation (the same number is in bots.css), so they start closed. */
const INSPECTOR_BESIDE = 1000;

interface ChatGptDotStatus {
  available: boolean;
  connected: boolean;
  dotId: string | null;
  dotName: string | null;
  accountEmail: string | null;
  transport: string;
  detail: string;
}

/** The face of a bot, the same in the list and over its chat. `stopped`: Desk took it off the work after errors. */
function botFace(bot: Bot, working: boolean, stopped: boolean): AvatarState {
  if (working) return "working";
  if (stopped) return "error";
  const hold = bot.wakes?.hold;
  return bot.paused || hold === "night" || hold === "pace" || hold === "own" ? "asleep" : "idle";
}

/** The hour, with the day in front when it was not today. */
function fmtMsgClock(ms: number): string {
  if (!ms) return "";
  const at = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  const clock = `${two(at.getHours())}:${two(at.getMinutes())}`;
  return at.toDateString() === new Date().toDateString() ? clock : `${two(at.getDate())}.${two(at.getMonth() + 1)}, ${clock}`;
}

/** Dedicated synced ChatGPT Dot chat panel rendered right inside Boty when Dot is selected. */
function ChatGptDotPane({
  status,
  inspectorOpen,
  onToggleInspector,
  onRefreshStatus,
  onOpenBrowser,
  browser,
  lead,
}: {
  /** First in the header: the button that brings back the list of bots. */
  lead: ReactNode;
  /** Dot's own browser beside the chat, when it is open. */
  browser: ReactNode;
  status: ChatGptDotStatus;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onRefreshStatus: () => Promise<void>;
  onOpenBrowser: () => void;
}) {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const [draft, setDraft] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  /** Distance to the bottom before older messages came in on top. */
  const keepFromEnd = useRef(0);

  const { dotId } = status;
  const dotTitle =
    status.dotName && status.dotName.toLowerCase() !== "dot"
      ? `${status.dotName} (ChatGPT)`
      : "Dot (ChatGPT)";

  const historyQuery = useQuery({
    queryKey: dotHistoryKey(dotId),
    queryFn: async () => {
      const page = await readDotPage(dotId);
      return withNewest(qc.getQueryData<DotPage>(dotHistoryKey(dotId)), page);
    },
    enabled: isTauriRuntime() && status.available && status.connected,
    refetchInterval: (query) => (awaitsDot(query.state.data) ? 2_500 : 12_000),
    retry: false,
  });
  const { data: outgoing = [] } = useQuery<DotOutgoing[]>({
    queryKey: dotOutgoingKey(dotId),
    queryFn: () => [],
    enabled: false,
    gcTime: Infinity,
  });

  const messages = historyQuery.data?.messages ?? [];
  const older = historyQuery.data?.older ?? null;
  const sending = outgoing.some((m) => !m.error);
  const awaitingReply = !outgoing.length && awaitsDot(historyQuery.data);
  const firstId = messages[0]?.id;
  const lastId = messages.at(-1)?.id;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [lastId, outgoing.length, awaitingReply]);

  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (box && keepFromEnd.current) box.scrollTop = box.scrollHeight - keepFromEnd.current;
    keepFromEnd.current = 0;
  }, [firstId]);

  const loadOlder = async (before: string) => {
    setLoadingOlder(true);
    try {
      const page = await readDotPage(dotId, before);
      const box = scrollRef.current;
      keepFromEnd.current = box ? box.scrollHeight - box.scrollTop : 0;
      qc.setQueryData<DotPage>(dotHistoryKey(dotId), (known) => known && withOlder(known, page, before));
    } catch (e) {
      toast(String(e));
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshStatus();
      await qc.invalidateQueries({ queryKey: ["chatgpt-dot-history"] });
    } catch (e) {
      toast(String(e));
    } finally {
      setRefreshing(false);
    }
  }, [onRefreshStatus, qc, refreshing, toast]);

  const handleSend = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    void sendToDot(qc, dotId, { requestId: crypto.randomUUID(), text, createdAtMs: Date.now() });
  };
  const forget = (requestId: string) =>
    qc.setQueryData<DotOutgoing[]>(dotOutgoingKey(dotId), (list = []) => list.filter((m) => m.requestId !== requestId));

  const historyError = historyQuery.error ? String(historyQuery.error) : "";

  return (
    <>
      <header className="pane-bar row between bots-main-head">
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          {lead}
          <span className="bots-dot-av-wrap">
            <AgentAvatar id="codex" size="sm" busy={sending || awaitingReply} />
            <span className="bots-dot-live-dot" data-on={status.connected} aria-hidden="true" />
          </span>
          <div className="stack" style={{ gap: 2, minWidth: 0 }}>
            <div className="row" style={{ gap: 6, minWidth: 0 }}>
              <span className="ui-strong clip">{dotTitle}</span>
              <span className="bots-dot-pill" data-on={status.connected}>
                {status.connected ? tr("ChatGPT Dot · sync") : tr("ChatGPT Dot")}
              </span>
            </div>
            <span className="muted clip" style={{ fontSize: 11 }}>
              {status.accountEmail ? `${status.accountEmail} · ` : ""}
              {status.connected ? tr("Zsynchronizowany z ChatGPT") : status.detail}
            </span>
          </div>
        </div>
        <div className="row" style={{ gap: 4, flex: "none" }}>
          <Button onClick={onOpenBrowser} title={tr("Otwórz ChatGPT Dot we wbudowanej przeglądarce bota")} aria-label={tr("Przeglądarka bota")}>
            <Globe size={14} aria-hidden="true" />
            <span className="bots-word">{tr("Przeglądarka bota")}</span>
          </Button>
          <button
            type="button"
            className="icon-btn"
            disabled={refreshing}
            title={tr("Odśwież historię Dot")}
            aria-label={tr("Odśwież historię Dot")}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={14} className={refreshing || historyQuery.isFetching ? "is-loading-icon" : undefined} />
          </button>
          <Button aria-pressed={inspectorOpen} title={tr("Informacje o połączeniu Dot")} aria-label={tr("Info")} onClick={onToggleInspector}>
            <Info size={14} aria-hidden="true" />
            <span className="bots-word">{tr("Info")}</span>
          </Button>
        </div>
      </header>

      <div className="bots-body-split">
        <div className="bots-dot-chat grow">
          {!status.connected && (
            <div className="bots-dot-banner" role="status">
              <div className="stack" style={{ gap: 4, minWidth: 0 }}>
                <strong style={{ fontSize: 12 }}>{tr("ChatGPT Dot nie jest jeszcze połączony")}</strong>
                <span className="muted" style={{ fontSize: 12 }}>{status.detail}</span>
              </div>
              <div className="row" style={{ gap: 6, flex: "none" }}>
                <button type="button" className="btn-ghost btn-sm" onClick={() => void handleRefresh()}>
                  <RefreshCw size={12} aria-hidden="true" /> {tr("Sprawdź")}
                </button>
                <button type="button" className="btn-primary btn-sm" onClick={onOpenBrowser}>
                  <Globe size={12} aria-hidden="true" /> {tr("Otwórz chatgpt.com")}
                </button>
              </div>
            </div>
          )}

          {historyError && <div className="bots-dot-error" role="alert"><span>{historyError}</span></div>}

          <div className="bots-dot-scroll grow" ref={scrollRef}>
            <div className="content bots-dot-turns">
              {older && (
                <button type="button" className="btn-ghost btn-sm bots-dot-older" disabled={loadingOlder} onClick={() => void loadOlder(older)}>
                  {loadingOlder && <Loader2 size={12} className="is-loading-icon" aria-hidden="true" />} {tr("Starsze wiadomości")}
                </button>
              )}

              {historyQuery.isPending && status.connected && messages.length === 0 && (
                <div className="bots-dot-empty">
                  <Loader2 size={18} className="is-loading-icon muted" aria-hidden="true" />
                  <p className="muted">{tr("Synchronizuję wiadomości z ChatGPT Dot…")}</p>
                </div>
              )}

              {!historyQuery.isPending && !messages.length && !outgoing.length && (
                <div className="bots-dot-empty">
                  <AgentAvatar id="codex" size={48} state={status.connected ? "idle" : "asleep"} />
                  <div className="hero-title" style={{ fontSize: 18 }}>{dotTitle}</div>
                  <p className="muted">
                    {status.connected
                      ? tr("To ten sam Dot, który działa w Twoim ChatGPT. Każda wiadomość wysłana tutaj trafia bezpośrednio do niego i synchronizuje się w obie strony.")
                      : tr("Po zalogowaniu i włączeniu Dota na chatgpt.com będziesz rozmawiać z nim bezpośrednio z Desk.")}
                  </p>
                  {!status.connected && (
                    <button type="button" className="btn-primary btn-sm" onClick={onOpenBrowser}>
                      <Globe size={13} aria-hidden="true" /> {tr("Otwórz chatgpt.com w przeglądarce bota")}
                    </button>
                  )}
                </div>
              )}

              {messages.map((m) => {
                const files = m.files?.length ? (
                  <div className="sent-files">
                    {m.files.map((name, i) => (
                      <span key={i} className="sent-file">
                        <FileText size={14} aria-hidden="true" />
                        <b>{name || tr("Plik bez nazwy")}</b>
                      </span>
                    ))}
                  </div>
                ) : null;
                return m.role === "user" ? (
                  <div key={m.id} className="stack user-turn">
                    {m.text && <div className="bubble say"><UserMessageText text={m.text} /></div>}
                    {files}
                    <div className="msg-actions is-user"><span className="msg-time">{fmtMsgClock(m.createdAtMs)}</span></div>
                  </div>
                ) : (
                  <div key={m.id} className="agent-turn" data-agent="codex">
                    <div className="row" style={{ gap: 6, alignItems: "center" }}>
                      <AgentAvatar id="codex" size="xs" />
                      <span className="ui-strong" style={{ fontSize: 12 }}>{status.dotName || "Dot"}</span>
                      <span className="msg-time">{fmtMsgClock(m.createdAtMs)}</span>
                    </div>
                    <div className="turn-body">
                      {m.text && <RichMarkdown text={m.text} />}
                      {files}
                    </div>
                  </div>
                );
              })}

              {outgoing.map((m) => (
                <div key={m.requestId} className="stack user-turn">
                  <div className="bubble say is-pending"><UserMessageText text={m.text} /></div>
                  {m.error ? (
                    <div className="row bots-dot-failed" role="alert">
                      <span>{tr("Nie wysłano.")} {m.error}</span>
                      <button type="button" className="btn-ghost btn-sm" onClick={() => void sendToDot(qc, dotId, m)}>{tr("Wyślij ponownie")}</button>
                      <button type="button" className="icon-btn" title={tr("Usuń wiadomość")} aria-label={tr("Usuń wiadomość")} onClick={() => forget(m.requestId)}><X size={13} /></button>
                    </div>
                  ) : (
                    <div className="msg-actions is-user"><span className="msg-time">{tr("Wysyłam…")}</span></div>
                  )}
                </div>
              ))}

              {awaitingReply && (
                <div className="agent-turn bots-dot-thinking">
                  <div className="row work-line" role="status">
                    <AgentAvatar id="codex" size="xs" state="working" />
                    <span>{tr("Czekam na odpowiedź Dota…")}</span>
                  </div>
                </div>
              )}
              <div ref={endRef} />
            </div>
          </div>

          <div className="content composer-wrap">
            <div className="composer">
              <textarea
                rows={2}
                value={draft}
                placeholder={
                  status.connected
                    ? tr("Napisz wiadomość do ChatGPT Dot…")
                    : tr("Napisz do ChatGPT Dot (wymaga aktywnego Dota na koncie)…")
                }
                aria-label={tr("Wiadomość do ChatGPT Dot")}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
              />
              <div className="between ctools">
                <div className="row" style={{ gap: 6 }}>
                  <span className="bots-dot-sync-note">
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{tr("Bezpośrednia synchronizacja z ChatGPT Dot")}</span>
                  </span>
                </div>
                <button
                  type="button"
                  className="icon-btn send"
                  disabled={!draft.trim()}
                  title={tr("Wyślij do ChatGPT Dot")}
                  aria-label={tr("Wyślij do ChatGPT Dot")}
                  onClick={handleSend}
                >
                  <ArrowUp size={15} />
                </button>
              </div>
            </div>
          </div>
        </div>
        {browser}

        {inspectorOpen && (
          <aside className="bots-inspector" aria-label={tr("Informacje o ChatGPT Dot")}>
            <div className="between bots-insp-top">
              <button
                type="button"
                className="icon-btn"
                title={tr("Odśwież status")}
                aria-label={tr("Odśwież status")}
                onClick={() => void handleRefresh()}
              >
                <RefreshCw size={14} className={refreshing ? "is-loading-icon" : undefined} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title={tr("Zamknij panel")}
                aria-label={tr("Zamknij panel")}
                onClick={onToggleInspector}
              >
                <X size={15} />
              </button>
            </div>

            <div className="bots-insp-hero">
              <AgentAvatar id="codex" size="xl" busy={sending || awaitingReply} />
              <h2 className="bots-insp-name clip">{dotTitle}</h2>
              <span className="bots-dot-pill" data-on={status.connected}>
                {status.connected ? tr("ChatGPT Dot · sync") : tr("Rozłączony")}
              </span>
            </div>

            <div className="bots-insp-section">
              <span className="bots-insp-lbl">{tr("Informacje")}</span>
              <div className="bots-insp-card stack" style={{ gap: 8 }}>
                <p className="bots-insp-bio">{status.detail}</p>
                <div className="bots-insp-kv">
                  <span className="muted">{tr("Konto")}</span>
                  <span className="clip">{status.accountEmail || tr("ChatGPT OAuth")}</span>
                </div>
                <div className="bots-insp-kv">
                  <span className="muted">{tr("Transport")}</span>
                  <span className="mono clip">{status.transport}</span>
                </div>
                {status.dotId && (
                  <div className="bots-insp-kv">
                    <span className="muted">{tr("ID Dota")}</span>
                    <span className="mono clip">{status.dotId}</span>
                  </div>
                )}
                <div className="bots-insp-kv">
                  <span className="muted">{tr("Wiadomości")}</span>
                  <span className="bots-num">{messages.length}</span>
                </div>
              </div>
            </div>

            <div className="bots-insp-section">
              <span className="bots-insp-lbl">{tr("Przeglądarka bota")}</span>
              <div className="bots-insp-card stack" style={{ gap: 8 }}>
                <p className="bots-insp-bio" style={{ fontSize: 12, color: "var(--fg-muted)" }}>
                  {tr("Otwórz chatgpt.com w dedykowanej sesji przeglądarki Dota, aby podejrzeć jego aktywność i ustawienia.")}
                </p>
                <button type="button" className="btn-ghost btn-sm bots-insp-browser-btn" onClick={onOpenBrowser}>
                  <Globe size={13} aria-hidden="true" /> {tr("Otwórz ChatGPT w przeglądarce bota")}
                </button>
              </div>
            </div>
          </aside>
        )}
      </div>
    </>
  );
}

/** Clean Rozmowa-style Bot workspace: left list of your bots + "+" quick-create modal + live bot chat on the right. */
export function BotsView() {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { store, threads } = useChats();
  // A bot answering in its own chat is working too, not only one on a routine run.
  const chatWorking = useMemo(() => botsWorkingInChat(threads), [threads]);
  const { projects, layout, home, agents, accounts, locked, paletteOpen, runOpen, newProjectOpen } = useDesk();
  const notices = useNotices();
  const [rows] = useState(() => listMotion(".bots-row"));
  const [botMenu, setBotMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  /** The bot asked about before it is removed, and the bin that asked. */
  const [deleting, setDeleting] = useState<{ id: string; at: "list" | "head"; bin: HTMLElement } | null>(null);
  const native = isTauriRuntime();

  const { data: rawAutomations = [], isPending: loading } = useQuery({
    queryKey: ["automations"], queryFn: api.automationsList,
    // What Desk has checked is only counted and tells nobody.
    refetchInterval: (query) => (query.state.data?.some((b) => b.wakes) ? 30_000 : false),
  });
  // Only show personal bots (not scheduled Automatyzacje jobs) so Boty and Automatyzacje never duplicate.
  const bots = useMemo(() => rawAutomations.filter(isPersonalBot), [rawAutomations]);
  const { data: templates = [] } = useQuery({ queryKey: ["automation-templates"], queryFn: api.automationsTemplates });
  const { data: channels } = useQuery({ queryKey: ["automation-channels"], queryFn: api.automationsChannels });
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const [liveRunningIds, setLiveRunningIds] = useState<Set<string>>(() => new Set());
  const [botFilter, setBotFilter] = useState("");

  // Live Tauri event listeners (scoped via listenLocal) so routine runs & changes update immediately without polling lag.
  useEffect(() => {
    if (!native) return;
    let alive = true;
    const offs: Array<() => void> = [];
    void api
      .onAutomationsRun((run) => {
        if (!alive) return;
        setLiveRunningIds((prev) => {
          const next = new Set(prev);
          if (run.status === "running") next.add(run.botId);
          else next.delete(run.botId);
          return next;
        });
        void qc.invalidateQueries({ queryKey: ["automation-runs", run.botId] });
      })
      .then((off) => (alive ? offs.push(off) : off()))
      .catch(() => {});
    void api
      .onAutomationsChanged(() => {
        if (!alive) return;
        void qc.invalidateQueries({ queryKey: ["automations"] });
      })
      .then((off) => (alive ? offs.push(off) : off()))
      .catch(() => {});
    return () => {
      alive = false;
      offs.forEach((off) => off());
    };
  }, [native, qc]);

  const catalogCwd = cleanDir || home;
  const { data: catalog } = useQuery({
    queryKey: ["chat-catalog", "", "all"],
    queryFn: () => fetchChatCatalogCached(catalogCwd, "", undefined, false),
    initialData: () => readCachedCatalog("", undefined),
    initialDataUpdatedAt: () => readCachedCatalogTimestamp("", undefined),
    placeholderData: (prev) => prev,
    enabled: Boolean(catalogCwd) || !native,
    staleTime: MODEL_CATALOG_STALE_MS,
    gcTime: MODEL_CATALOG_GC_MS,
    retry: false,
  });

  const dotStatusQuery = useQuery({
    queryKey: ["chatgpt-dot-status"],
    queryFn: async () => {
      if (!native) return null;
      try {
        return await invoke<ChatGptDotStatus>("chatgpt_dot_status");
      } catch {
        return null;
      }
    },
    staleTime: 45_000,
    retry: false,
  });

  const dotStatus = dotStatusQuery.data ?? null;
  const hasChatGptDot = Boolean(dotStatus?.available);

  const installedAgents = useMemo(() => installedBotAgentIds(agents), [agents]);
  const geminiProgram = useMemo(() => detectGeminiProgram(agents, catalog), [agents, catalog]);
  const defaultNewAgent = useMemo(
    () => installedAgents.find((id) => id !== "auto") ?? "auto",
    [installedAgents],
  );

  const roots = useMemo(() => {
    const privateRoot = cleanDir.replaceAll("\\", "/").replace(/\/rozmowa$/, "/automations");
    return projects.filter((project) => {
      const path = project.path.replaceAll("\\", "/");
      return !project.worktreeOf && (!privateRoot || (path !== privateRoot && !path.startsWith(`${privateRoot}/`)));
    });
  }, [projects, cleanDir]);
  const [selectedId, setSelectedId] = useState<string>("");
  const list = useSideList();
  const [inspectorOpen, setInspectorOpen] = useState(() => window.innerWidth > INSPECTOR_BESIDE);
  const inspectorNow = useRef(inspectorOpen);
  inspectorNow.current = inspectorOpen;
  useEffect(() => {
    const narrow = window.matchMedia?.(`(max-width: ${INSPECTOR_BESIDE}px)`);
    if (!narrow) return;
    // Started narrow, or closed by the window and not by the owner: they come back once there is room.
    let closedByWidth = narrow.matches;
    const fit = () => {
      if (narrow.matches) {
        closedByWidth = inspectorNow.current;
        setInspectorOpen(false);
      } else if (closedByWidth) setInspectorOpen(true);
    };
    narrow.addEventListener?.("change", fit);
    return () => narrow.removeEventListener?.("change", fit);
  }, []);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("overview");
  /** The run whose card the conversation should scroll to, and when it was asked for. */
  const [focusRun, setFocusRun] = useState<{ botId: string; id: string; at: number } | null>(null);
  const focusRunAgain = useRef(0);
  const [askRoutine, setAskRoutine] = useState<AskRoutine | null>(null);
  const askedRoutine = useCallback(() => setAskRoutine(null), []);
  const [runningBot, setRunningBot] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Bot | null>(null);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [avatar, setAvatar] = useState(BOT_AVATARS[0]);
  const [host, setHost] = useState("local");
  const [agent, setAgent] = useState("claude");
  const [accountId, setAccountId] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [permMode, setPermMode] = useState<BotPermissionMode>("yolo");
  const [autoFailover, setAutoFailover] = useState(true);
  const [fallbackAgent, setFallbackAgent] = useState("");
  const [quietWhenNoAction, setQuietWhenNoAction] = useState(false);
  const [pendingCron, setPendingCron] = useState("");
  const [github, setGithub] = useState<GitHubTrigger>();
  const [projectPath, setProjectPath] = useState("");
  const [showAvatars, setShowAvatars] = useState(false);
  const [showProject, setShowProject] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    // Not before the bots are here: the choice below would take the first one.
    const show = async () => {
      if (loading) return;
      const wanted = takeBot();
      if (!wanted) return;
      const of = (list: readonly Bot[] = []) => list.find((b) => b.id === wanted.id);
      // One made a moment ago may not be in the list yet.
      const found = of(qc.getQueryData<Bot[]>(["automations"]))
        ?? of(await qc.fetchQuery({ queryKey: ["automations"], queryFn: api.automationsList, staleTime: 0 }).catch(() => []));
      // An automation has its own screen; a bot that was deleted has none, and another one does not take its place.
      if (found && !isPersonalBot(found)) return void navigate({ to: SCREEN_ROUTE.automaty });
      if (!found) return toast(tr("Nie ma już tego bota ani automatyzacji."));
      setSelectedId(wanted.id);
      focusRunAgain.current += 1;
      setFocusRun(wanted.runId ? { botId: wanted.id, id: wanted.runId, at: focusRunAgain.current } : null);
    };
    const look = () => void show();
    look();
    window.addEventListener(SHOW_BOT, look);
    return () => window.removeEventListener(SHOW_BOT, look);
  }, [bots, loading, navigate, qc, toast, tr]);

  useEffect(() => {
    if (selectedId === CHATGPT_DOT_ID && hasChatGptDot) return;
    if (selectedId === TEAM_CHANNEL_ID && bots.length > 0) return;
    if (bots.some((b) => b.id === selectedId)) return;
    if (hasChatGptDot && !bots.length) {
      setSelectedId(CHATGPT_DOT_ID);
    } else if (bots.length) {
      // A bot that a notice asked for is already on its way: the first one does not take its place.
      setSelectedId((now) => (bots.some((b) => b.id === now) ? now : bots[0].id));
    } else if (selectedId) {
      setSelectedId("");
    }
  }, [bots, hasChatGptDot, selectedId]);

  const isDotSelected = hasChatGptDot && selectedId === CHATGPT_DOT_ID;
  const isTeamSelected = bots.length > 0 && selectedId === TEAM_CHANNEL_ID;
  const activeBot = isDotSelected || isTeamSelected ? null : bots.find((b) => b.id === selectedId) ?? null;

  // Another bot, another conversation: the card to scroll to belongs to the previous one.
  useEffect(() => setFocusRun((current) => current?.botId === activeBot?.id ? current : null), [activeBot?.id]);

  const { data: activeRuns = [] } = useQuery({
    queryKey: ["automation-runs", activeBot?.id],
    queryFn: () => (activeBot ? api.automationsRuns(activeBot.id) : Promise.resolve([])),
    enabled: Boolean(activeBot),
    refetchInterval: 15_000,
  });

  const { data: activeMemory = "", isPending: memoryLoading } = useQuery({
    queryKey: ["automation-memory", activeBot?.id],
    queryFn: () => (activeBot ? api.automationsMemory(activeBot.id) : Promise.resolve("")),
    enabled: Boolean(activeBot),
    staleTime: 30_000,
  });

  const { data: activeWorkspace = "" } = useQuery({
    queryKey: ["automation-workspace", activeBot?.id, activeBot?.projectPath],
    queryFn: () => (activeBot ? api.automationsWorkspace(activeBot.id) : Promise.resolve("")),
    // A locked Desk does not tell it, and the chat of the bot waits for it.
    enabled: Boolean(activeBot) && !locked,
    staleTime: 60_000,
  });

  const activeRoutines = activeBot?.triggers.filter((t) => t.kind !== "manual").length ?? 0;
  const activeMemoryCount = useMemo(() => parseBotMemory(activeMemory).items.length, [activeMemory]);
  const activeBotRunning = Boolean(
    activeBot && (liveRunningIds.has(activeBot.id) || activeRuns.some((r) => r.status === "running")),
  );

  // Each bot's browser opens beside its own chat, never on the Przeglądarka screen.
  const browserSession = isDotSelected ? botSession("chatgpt-dot") : activeBot ? botSession(activeBot.id) : null;
  const browserOpen = useLinks().open.has(browserSession ?? "");
  useEffect(() => (browserSession ? registerBesideHost(browserSession) : undefined), [browserSession]);
  const toggleBotBrowser = () => {
    if (browserSession && browserOpen) closeBeside(browserSession);
    else openBeside();
  };
  const botBrowser = browserSession && browserOpen && (
    <SessionBrowser key={browserSession} session={browserSession} start={isDotSelected ? CHATGPT_DOT_URL : undefined}
      blocked={modalOpen || locked || paletteOpen || runOpen || newProjectOpen} />
  );

  const saveRoutine = (bot: Bot, cron: string, task = "") => saveRoutines(qc, bot, addRoutine(bot, cron, task));

  const handleBotUserMessage = (text: string): Promise<string> | null => {
    if (!activeBot) return null;
    return manageByMessage(qc, activeBot, () => Promise.resolve(activeMemory), text, tr)?.then(({ note, toast: said, routines }) => {
      if (said) toast(said);
      if (routines) {
        setInspectorOpen(true);
        setInspectorTab("routines");
      }
      return note;
    }) ?? null;
  };

  const toggleBotPaused = async (bot: Bot) => {
    try {
      await api.automationsUpdate(bot.id, { ...specOf(bot), paused: !bot.paused });
      await qc.invalidateQueries({ queryKey: ["automations"] });
    } catch (e) {
      toast(String(e));
    }
  };

  const updateBotSpec = async (bot: Bot, next: BotSpec) => {
    await api.automationsUpdate(bot.id, next);
    await qc.invalidateQueries({ queryKey: ["automations"] });
  };

  const removeRoutine = async (bot: Bot, cron: string) => {
    try {
      await saveRoutines(qc, bot, withoutRoutine(bot, cron));
      toast(tr("Usunięto rutynę."));
    } catch (e) {
      toast(String(e));
    }
  };

  const runBotNow = (bot: Bot, run?: BotRun) => startBot(bot, () => api.automationsRunNow(bot.id, run?.id));
  const wakeBot = (bot: Bot, sample = false) => startBot(bot, () => api.automationsWake(bot.id, sample));
  const startBot = async (bot: Bot, start: () => Promise<void>) => {
    if (runningBot) return;
    setRunningBot(true);
    try {
      await start();
      await qc.invalidateQueries({ queryKey: ["automation-runs", bot.id] });
      toast(tr("Uruchomiono bota · {name}").replace("{name}", bot.name));
    } catch (e) {
      toast(String(e));
    } finally {
      setRunningBot(false);
    }
  };

  const copyBotWebhook = async (bot: Bot) => {
    try {
      const { url, secret } = await api.automationsWebhook(bot.id);
      const cmd = `curl -X POST -H "Authorization: Bearer ${secret}" "${url}"`;
      if (native) {
        const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
        await writeText(cmd);
      } else {
        await navigator.clipboard.writeText(cmd);
      }
      toast(tr("Skopiowano polecenie curl webhooka."));
    } catch (e) {
      toast(String(e));
    }
  };

  // Each bot has one dedicated persistent chat (`bot:<id>`), never shared with Rozmowy and with no tabs.
  const threadId = activeBot ? `bot:${activeBot.id}` : "";
  const activeThread = threads.find((t) => t.meta.id === threadId);

  const openRun = useCallback((run: BotRun) => {
    focusRunAgain.current += 1;
    setFocusRun({ botId: run.botId, id: run.id, at: focusRunAgain.current });
    setSelectedId(run.botId);
    if (window.innerWidth <= INSPECTOR_BESIDE) setInspectorOpen(false);
  }, []);
  const discussCase = (what: string) => {
    if (!activeThread) return;
    void store.send(activeThread.meta.id, `${tr("Omówmy tę sprawę z raportu:")} ${what}`);
  };

  const openRoutine = (ask: AskRoutine) => {
    setInspectorTab("routines");
    setInspectorOpen(true);
    setAskRoutine({ ...ask, trigger: ask.trigger ?? (activeBot ? firstEvent(activeBot) : undefined) });
  };

  const focusForBot = activeBot && focusRun?.botId === activeBot.id ? focusRun : null;
  const shownRuns = activeBot
    ? chatRuns(activeRuns, !!activeBot.quietWhenNoAction, activeThread?.chat.turns[0]?.at)
    : [];
  const requestedRun = focusForBot && !shownRuns.some((r) => r.id === focusForBot.id)
    ? activeRuns.find((r) => r.id === focusForBot.id)
    : undefined;
  const visibleRuns = requestedRun
    ? [...shownRuns, requestedRun].sort((a, b) => a.startedMs - b.startedMs)
    : shownRuns;

  // The runs of the bot show in its own conversation: the whole report, or why there is none and a button to run it again.
  const runEvents = activeBot
    ? visibleRuns.map((run) => ({
        at: run.startedMs,
        id: run.id,
        card: <RunCard key={run.id} run={run} botAvatar={activeBot.avatar} now={Date.now()} busy={runningBot || activeBotRunning} onRun={() => void runBotNow(activeBot, run)}
          fullAccess={activeBot.permissions?.mode === "yolo"} onEdit={() => openEdit(activeBot)} onDiscuss={discussCase}
          onDiscussRun={() => discussRunInChat(run)} focus={focusForBot?.id === run.id ? focusForBot.at : undefined} />,
      }))
    : [];
  if (activeBot && !activeBotRunning && stateOf(activeBot)) {
    runEvents.push({
      // After everything that was said.
      at: Number.MAX_SAFE_INTEGER,
      id: "wake",
      card: <WakeCard key="wake" bot={activeBot} now={Date.now()} busy={runningBot} onWake={() => void wakeBot(activeBot)}
        onLook={() => void api.automationsLook().catch((e) => toast(String(e)))} onRoutine={openRoutine} onEdit={() => openEdit(activeBot)} />,
    });
  }

  const activeBotContext = useMemo(() => {
    if (!activeBot) return "";
    return buildBotSystemContext({
      bot: activeBot,
      memory: activeMemory,
      workspaceDir: activeBot.projectPath || activeWorkspace || "",
      teammates: bots,
    });
  }, [activeBot, activeMemory, activeWorkspace, bots]);

  // Keep live thread's botContext & autoFailover synced whenever persona, MEMORY.md, or teammates update!
  useEffect(() => {
    if (!activeBot || !activeThread) return;
    const nextFailover = activeBot.autoFailover ?? true;
    if (
      activeThread.meta.botContext !== activeBotContext ||
      activeThread.meta.autoFailover !== nextFailover
    ) {
      void store.configure(activeThread.meta.id, {
        botContext: activeBotContext,
        autoFailover: nextFailover,
      });
    }
  }, [activeBot, activeBotContext, activeThread, store]);

  const world = useMemo(
    () => ({ bots, projects: roots, catalog, geminiProgram }),
    [bots, roots, catalog, geminiProgram],
  );
  useEffect(() => {
    if (activeBot && !activeThread) openBotThread(store, activeBot, activeBotContext, activeWorkspace, world);
  }, [activeBot, activeBotContext, activeThread, activeWorkspace, store, world]);

  const discussRunInChat = (run: BotRun) => {
    if (!activeBot || !activeThread) return;
    const msg = `Omówmy wynik uruchomienia (${run.trigger}, status: ${run.status}):\n\n${clipText(splitRun(run.summary, run.status).answer, 3500)}\n\nCo z tego jest najważniejsze i jakie proponujesz kolejne kroki?`;
    void store.send(activeThread.meta.id, msg);
  };

  const handoffToBot = (fromBotName: string, content: string, targetBotId: string) => {
    const target = bots.find((b) => b.id === targetBotId);
    if (!target) return;
    setSelectedId(target.id);
    const targetThreadId = `bot:${target.id}`;
    const msg = buildHandoffMessage(fromBotName, content);
    // Defer slightly so the target bot's thread seeds/creates cleanly if not opened yet.
    setTimeout(() => {
      if (store.get(targetThreadId)) {
        void store.send(targetThreadId, msg);
        toast(tr("Przekazano wynik do bota · {name}").replace("{name}", target.name));
      }
    }, 150);
  };

  const modalAgentModels = useMemo(
    () => botModelsForAgent(agent, catalog, geminiProgram),
    [agent, catalog, geminiProgram],
  );
  const modalEfforts = useMemo(
    () => effortsForBotModel(agent, model, modalAgentModels),
    [agent, model, modalAgentModels],
  );
  const modalAgentChoices = useMemo(() => {
    const ids = [...installedAgents];
    if (agent && !ids.includes(agent)) ids.push(agent);
    return ids;
  }, [agent, installedAgents]);
  const modalAccountsForAgent = useMemo(() => {
    const key = agent === "agy" ? "gemini" : agent;
    return accounts.filter((a) => a.agent === key);
  }, [accounts, agent]);

  const handleAgentChange = (nextAgent: string) => {
    setAgent(nextAgent);
    setAccountId("");
    setModel("");
    if (nextAgent === "auto") {
      setEffort("");
    } else {
      const nextModels = botModelsForAgent(nextAgent, catalog, geminiProgram);
      const nextEfforts = effortsForBotModel(nextAgent, "", nextModels);
      setEffort((prev) => (prev && nextEfforts.includes(prev) ? prev : ""));
    }
  };

  const handleModelChange = (nextModel: string) => {
    setModel(nextModel);
    const nextEfforts = effortsForBotModel(agent, nextModel, modalAgentModels);
    setEffort((prev) => (prev && nextEfforts.includes(prev) ? prev : ""));
  };

  const openCreate = (preset?: QuickBotPreset) => {
    setEditing(null);
    setName(preset ? tr(preset.name) : "");
    setPrompt(preset ? tr(preset.prompt) : "");
    setAvatar(preset?.avatar ?? BOT_AVATARS[bots.length % BOT_AVATARS.length]);
    setHost("local");
    setAgent(defaultNewAgent);
    setAccountId("");
    setModel("");
    setEffort("");
    setPermMode("yolo");
    setAutoFailover(true);
    setFallbackAgent("");
    setQuietWhenNoAction(Boolean(preset?.quiet));
    setPendingCron(preset?.cron ?? "");
    setGithub(undefined);
    setProjectPath("");
    setShowAvatars(false);
    setShowProject(false);
    setShowTemplates(false);
    setError("");
    setModalOpen(true);
  };

  const openEdit = (bot: Bot) => {
    const botAgent = bot.agent || defaultNewAgent;
    const models = botModelsForAgent(botAgent, catalog, geminiProgram);
    const matched = findBotModelOption(models, bot.model);
    const inferredEffort = bot.effort || inferEffortFromModelId(bot.model);
    setEditing(bot);
    setName(bot.name);
    setPrompt(bot.prompt);
    setAvatar(bot.avatar || BOT_AVATARS[0]);
    setHost(bot.host || "local");
    setAgent(botAgent);
    setAccountId(bot.accountId || "");
    setModel(botAgent === "auto" ? "" : (matched?.id ?? (bot.model || "")));
    setEffort(botAgent === "auto" ? "" : inferredEffort);
    setPermMode(bot.permissions?.mode ?? "ask");
    setAutoFailover(bot.autoFailover ?? false);
    setFallbackAgent(bot.fallbackAgent || "");
    setQuietWhenNoAction(Boolean(bot.quietWhenNoAction));
    setPendingCron("");
    setGithub(bot.triggers.find(isGitHub));
    setProjectPath(bot.projectPath || "");
    setShowAvatars(false);
    setShowProject(Boolean(bot.projectPath));
    setShowTemplates(false);
    setError("");
    setModalOpen(true);
  };

  const closeModal = () => {
    if (saving) return;
    setModalOpen(false);
    setEditing(null);
    setShowAvatars(false);
    setShowTemplates(false);
    setError("");
  };

  const submit = async () => {
    if (saving) return;
    if (!name.trim()) {
      setError(tr("Wpisz nazwę bota."));
      return;
    }
    // Never silently attach a bot to a random workspace project — only link when user explicitly chose one.
    const targetProject = showProject ? projectPath : "";
    const original = editing?.triggers.find(isGitHub);
    const hasGitHub = github || editing?.triggers.some((t) => t !== original && isGitHub(t));
    if (hasGitHub && (!targetProject || !canReadGitHub(agent))) {
      setError(tr(!targetProject ? "Wybierz folder projektu." : READER_REQUIRED));
      return;
    }
    const chosenOption = findBotModelOption(modalAgentModels, model);
    const cleanEffort = agent === "auto" || !modalEfforts.length ? "" : effort.trim();
    const cleanModel =
      agent === "auto"
        ? ""
        : chosenOption
          ? resolveBotModelIdForEffort(chosenOption, cleanEffort)
          : model.trim();
    const cleanAccountId = agent === "auto" ? "" : accountId.trim();
    const cleanFallbackAgent = agent === "auto" || fallbackAgent === agent ? "" : fallbackAgent;

    const baseSpec: BotSpec = editing
      ? {
          ...specOf(editing),
          name: name.trim(),
          prompt: prompt.trim() || name.trim(),
          avatar,
          host,
          agent,
          accountId: cleanAccountId,
          model: cleanModel,
          effort: cleanEffort,
          permissions: { ...editing.permissions, mode: permMode },
          autoFailover: agent === "auto" ? false : autoFailover,
          fallbackAgent: cleanFallbackAgent,
          quietWhenNoAction,
          projectPath: targetProject,
        }
      : {
          ...specFromDraft({
            ...draftFromSpec(targetProject),
            name: name.trim(),
            prompt: prompt.trim() || name.trim(),
            avatar,
            host,
            agent,
            accountId: cleanAccountId,
            model: cleanModel,
            effort: cleanEffort,
            autoFailover: agent === "auto" ? false : autoFailover,
            fallbackAgent: cleanFallbackAgent,
            quietWhenNoAction,
            permissions: { mode: permMode, allowedTools: [] },
            kind: pendingCron ? "schedule" : "manual",
            preset: pendingCron ? 4 : 0,
            cron: pendingCron,
          }),
          avatar,
        };
    if (original || github) {
      const rest = baseSpec.triggers.filter((t) => t !== original && (editing || t.kind !== "manual"));
      if (github) rest.splice(original ? baseSpec.triggers.indexOf(original) : rest.length, 0, cleanGitHub(github));
      baseSpec.triggers = rest.length ? rest : [{ kind: "manual" }];
    }
    setSaving(true);
    setError("");
    try {
      if (editing) {
        // As saved: Desk decides about the folder.
        const saved = await api.automationsUpdate(editing.id, baseSpec);
        const nextSettings = botThreadSettings(saved, await api.automationsWorkspace(editing.id).catch(() => ""), world);
        if (!nextSettings.cwd) {
          // The chat goes on as it is, and opens in the new folder the next time.
        } else if (store.get(botThreadId(editing.id))) {
          void store.configure(botThreadId(editing.id), nextSettings);
        } else {
          const m = threadModel(nextSettings);
          markSavedBotSwitched(editing.id, {
            cwd: nextSettings.cwd,
            owner: { agent: m.agent, program: nextSettings.selectedModel?.program, account: nextSettings.account },
          });
        }
        toast(tr("Zapisano bota · {name}").replace("{name}", baseSpec.name));
      } else {
        const created = await api.automationsCreate(baseSpec);
        if (created?.id) setSelectedId(created.id);
        toast(tr("Dodano bota · {name}").replace("{name}", baseSpec.name));
      }
      await qc.invalidateQueries({ queryKey: ["automations"] });
      setModalOpen(false);
      setEditing(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  /** Only for the yes in `askDelete`: a bin asks, it never removes. */
  const removeBot = async (bot: Bot) => {
    await api.automationsDelete(bot.id);
    deleteBotHistory(bot.id);
    void store.close(`bot:${bot.id}`);
    void store.close(`bot-team:${bot.id}`);
    await qc.invalidateQueries({ queryKey: ["automations"] });
    toast(tr("Usunięto bota · {name}").replace("{name}", bot.name));
  };
  const askDelete = (bot: Bot, at: "list" | "head") => deleting?.id === bot.id && deleting.at === at && (
    <AskDeleteBot key={bot.id} name={bot.name} onDelete={() => removeBot(bot)}
      // Back to the bin it came from; after a yes the bin is gone with its bot.
      onClose={() => { deleting.bin.focus(); setDeleting(null); }} />
  );

  /** Fills the form. What the bot may do stays: a new one has full access, and only the person takes it away. */
  const applyTemplate = (tplId: string) => {
    const quick = OPENBOT_QUICK_PRESETS.find((p) => p.id === tplId);
    if (quick) {
      setName(tr(quick.name));
      setPrompt(tr(quick.prompt));
      setAvatar(quick.avatar);
      setQuietWhenNoAction(Boolean(quick.quiet));
      setPendingCron(quick.cron ?? "");
      if (!editing) setGithub(undefined);
      setShowTemplates(false);
      return;
    }
    const tpl = templates.find((t) => t.id === tplId);
    if (!tpl) return;
    setName(tr(tpl.spec.name));
    setPrompt(tr(tpl.spec.prompt));
    if (tpl.spec.avatar) setAvatar(tpl.spec.avatar);
    setQuietWhenNoAction(Boolean(tpl.spec.quietWhenNoAction));
    const sched = tpl.spec.triggers.find((t): t is Extract<BotTrigger, { kind: "schedule" }> => t.kind === "schedule");
    setPendingCron(sched?.cron ?? "");
    if (!editing) {
      const trigger = tpl.spec.triggers.find(isGitHub);
      setGithub(trigger);
      if (trigger) setShowProject(true);
    }
    if (tpl.spec.agent && installedAgents.includes(tpl.spec.agent)) {
      setAgent(tpl.spec.agent);
      setModel(tpl.spec.model || "");
      setEffort(tpl.spec.effort || "");
    }
    setShowTemplates(false);
  };

  const filteredBots = useMemo(() => {
    const q = botFilter.trim().toLowerCase();
    if (!q) return bots;
    return bots.filter(
      (b) =>
        b.name.toLowerCase().includes(q) ||
        b.prompt.toLowerCase().includes(q) ||
        b.agent.toLowerCase().includes(q),
    );
  }, [botFilter, bots]);

  const remoteHosts = channels?.hosts ?? [];
  const totalCount = bots.length + (hasChatGptDot ? 1 : 0);
  const activeModelBadge = activeBot ? formatBotModelBadge(activeBot, catalog, geminiProgram) : "";
  const activeAgentLabel = activeBot ? (AGENTS[activeBot.agent as keyof typeof AGENTS] ?? activeBot.agent) : "";

  const pick = (id: string) => { setSelectedId(id); list.picked(); };
  const ofBots = (chats: readonly string[]) => new Set(chats.filter((c) => c.startsWith("bot:")).map((c) => c.slice("bot:".length)));
  const [dots, mutedBots] = [ofBots(notices.view.dots), ofBots(layout?.muted ?? [])];
  const openList = <SideListToggle list={list} opens />;

  return (
    <div className="scr stage-bg dc-talk bots-workspace" style={{ flexDirection: "row", overflow: "hidden" }}>
      <aside className="threads rail-bg bots-side" aria-label={tr("Boty")} data-side-list="" data-show={list.show} data-drawer={list.drawer}>
        <header className="bots-side-head between">
          <div className="row" style={{ gap: 8 }}>
            <span className="bots-side-title">{tr("Boty")}</span>
            <span className="badge bots-num">{totalCount}</span>
          </div>
          <div className="row" style={{ gap: 2 }}>
            <button
              type="button"
              className="icon-btn bots-add-btn"
              onClick={() => openCreate()}
              aria-label={tr("Nowy bot")}
              title={tr("Nowy bot")}
            >
              <Plus size={16} />
            </button>
            <SideListToggle list={list} />
          </div>
        </header>

        {bots.length >= 4 && (
          <div className="bots-search-wrap">
            <Search size={12} className="muted" aria-hidden="true" />
            <input
              className="bots-search-input"
              autoCorrect="off"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              value={botFilter}
              onChange={(e) => setBotFilter(e.target.value)}
              placeholder={tr("Szukaj bota…")}
              aria-label={tr("Szukaj bota")}
            />
            {botFilter && (
              <button type="button" className="icon-btn" style={{ width: 20, height: 20 }} aria-label={tr("Wyczyść szukanie")} title={tr("Wyczyść szukanie")} onClick={() => setBotFilter("")}>
                <X size={11} />
              </button>
            )}
          </div>
        )}

        <div className="bots-list" ref={rows}>
          {hasChatGptDot && dotStatus && (
            <div className="bots-row bots-row--dot" data-active={isDotSelected} style={avatarToneStyle("codex")}>
              <button
                type="button"
                className="bot-item grow"
                aria-current={isDotSelected ? "true" : undefined}
                onClick={() => pick(CHATGPT_DOT_ID)}
              >
                <span className="bots-dot-av-wrap">
                  <AgentAvatar id="codex" size="sm" />
                  <span className="bots-dot-live-dot" data-on={dotStatus.connected} aria-hidden="true" />
                </span>
                <span className="bots-row-meta grow">
                  <span className="row" style={{ gap: 4, minWidth: 0 }}>
                    <span className="ui-strong clip">
                      {dotStatus.dotName && dotStatus.dotName.toLowerCase() !== "dot"
                        ? `${dotStatus.dotName} (ChatGPT)`
                        : "Dot (ChatGPT)"}
                    </span>
                  </span>
                  <span className={`bots-row-sub clip ${dotStatus.connected ? "bots-row-sub--dot" : "muted"}`}>
                    {dotStatus.connected ? tr("ChatGPT Dot · sync") : tr("Rozłączony")}
                  </span>
                </span>
              </button>
            </div>
          )}

          {bots.length > 0 && (
            <div className="bots-row bots-row--team" data-active={isTeamSelected} style={{ "--av-base": "var(--accent)" } as CSSProperties}>
              <button
                type="button"
                className="bot-item grow"
                aria-current={isTeamSelected ? "true" : undefined}
                onClick={() => pick(TEAM_CHANNEL_ID)}
              >
                <span className="bots-team-side-ic">
                  <Users size={15} aria-hidden="true" />
                </span>
                <span className="bots-row-meta grow">
                  <span className="ui-strong clip">{tr("Kanał zespołu")}</span>
                  <span className="muted clip bots-row-sub">
                    {tr("@boty · wspólny wątek ({n})").replace("{n}", String(bots.length))}
                  </span>
                </span>
              </button>
            </div>
          )}

          {loading && <p className="muted bots-hint">{tr("Wczytuję boty…")}</p>}
          {!loading && !bots.length && !hasChatGptDot && (
            <p className="muted bots-hint">{tr("Kliknij +, aby dodać pierwszego bota.")}</p>
          )}
          {filteredBots.map((bot) => {
            const active = bot.id === selectedId;
            const isRunning = liveRunningIds.has(bot.id) || chatWorking.has(bot.id);
            const hasRoutine = !bot.paused && bot.triggers.some((t) => t.kind !== "manual");
            const badge = formatBotModelBadge(bot, catalog, geminiProgram);
            const asleep = listLine(bot, tr);
            const Sign = bot.triggers.some(isEvent) ? Zap : Clock;
            const botAvatar = bot.avatar || "bot-blob-yellow";
            const botState = botFace(bot, isRunning, asleep?.tone === "rose");
            return (
              <Fragment key={bot.id}>
              <div className="bots-row" data-row={bot.id} data-active={active} data-status={botState} data-unread={dots.has(bot.id) || undefined}
                style={avatarToneStyle(botAvatar)}
                onContextMenu={(e) => { e.preventDefault(); setBotMenu({ id: bot.id, x: e.clientX, y: e.clientY }); }}
                onKeyDown={(e) => {
                  if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
                  e.preventDefault();
                  const at = e.currentTarget.getBoundingClientRect();
                  setBotMenu({ id: bot.id, x: at.left + 12, y: at.bottom });
                }}>
                <button
                  type="button"
                  className="bot-item grow"
                  aria-current={active ? "true" : undefined}
                  onClick={() => pick(bot.id)}
                >
                  <span className="bots-dot-av-wrap">
                    <AgentAvatar id={botAvatar} size="sm" state={botState} label={isRunning ? tr("pracuje") : undefined} />
                  </span>
                  <span className="bots-row-meta grow">
                    <span className="row" style={{ gap: 4, minWidth: 0 }}>
                      <span className="ui-strong clip">{bot.name}</span>
                      {mutedBots.has(bot.id) && <MutedMark />}
                      {hasRoutine && <Sign size={12} className="muted" style={{ flex: "none" }} aria-label={tr("Aktywna rutyna")} />}
                    </span>
                    {asleep ? <span className="clip bots-row-sub bz-teraz" data-zle={asleep.tone}>{asleep.text}</span> : (
                      <span className="muted clip bots-row-sub">
                        {badge}
                        {bot.projectPath ? ` · ${baseName(bot.projectPath)}` : ""}
                      </span>
                    )}
                  </span>
                </button>
                <div className="bots-row-acts">
                  <button
                    type="button"
                    className="icon-btn"
                    title={tr("Uruchom teraz")}
                    aria-label={`${tr("Uruchom teraz")} ${bot.name}`}
                    onClick={() => void runBotNow(bot)}
                  >
                    <Play size={12} />
                  </button>
                  <button type="button" className="icon-btn" title={tr("Edytuj")} aria-label={`${tr("Edytuj")} ${bot.name}`} onClick={() => openEdit(bot)}>
                    <Pencil size={13} />
                  </button>
                  <button type="button" className="icon-btn" title={tr("Usuń")} aria-label={`${tr("Usuń")} ${bot.name}`} onClick={(e) => setDeleting({ id: bot.id, at: "list", bin: e.currentTarget })}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              {askDelete(bot, "list")}
              </Fragment>
            );
          })}
        </div>
        {botMenu && <BotMenu at={botMenu} unread={dots.has(botMenu.id)} muted={mutedBots.has(botMenu.id)} onClose={() => setBotMenu(null)}
          onOpen={() => pick(botMenu.id)}
          onRead={(read) => notices.act(read ? { act: "seen", chat: `bot:${botMenu.id}` } : { act: "unread", chat: `bot:${botMenu.id}` })}
          onMute={(on) => notices.mute(`bot:${botMenu.id}`, on)} />}
      </aside>

      <section
        className="sheet grow bots-main"
        aria-label={
          isDotSelected
            ? "Dot (ChatGPT)"
            : isTeamSelected
              ? tr("Kanał zespołu")
              : activeBot
                ? activeBot.name
                : tr("Boty")
        }
      >
        {isDotSelected && dotStatus ? (
          <ChatGptDotPane
            status={dotStatus}
            inspectorOpen={inspectorOpen}
            onToggleInspector={() => setInspectorOpen((v) => !v)}
            onRefreshStatus={async () => {
              await dotStatusQuery.refetch();
            }}
            onOpenBrowser={() => void openBeside()}
            browser={botBrowser}
            lead={openList}
          />
        ) : isTeamSelected ? (
          <TeamChannelPane
            world={world}
            onSelectBot={(id) => setSelectedId(id)}
            onHandoffToBot={handoffToBot}
            lead={openList}
          />
        ) : activeBot ? (
          <>
            <header className="pane-bar row between bots-main-head">
              <div className="row" style={{ gap: 8, minWidth: 0 }}>
                {openList}
                <AgentAvatar id={activeBot.avatar || "bot-blob-yellow"} size="sm"
                  state={botFace(activeBot, activeBotRunning || chatWorking.has(activeBot.id), listLine(activeBot, tr)?.tone === "rose")} />
                <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                  <div className="row" style={{ gap: 6, minWidth: 0 }}>
                    <span className="ui-strong clip">{activeBot.name}</span>
                    <button
                      type="button"
                      className="bots-model-pill bots-model-pill--head"
                      title={tr("Kliknij, aby zmienić model, konto lub zapas bota")}
                      onClick={() => openEdit(activeBot)}
                    >
                      {activeModelBadge}
                      {activeBot.autoFailover && activeBot.agent !== "auto" && " · Failover"}
                    </button>
                  </div>
                  <span className="muted clip" style={{ fontSize: 11 }}>
                    {activeAgentLabel}
                    {activeBot.projectPath ? ` · ${baseName(activeBot.projectPath)}` : ` · ${tr("Prywatna przestrzeń")}`}
                  </span>
                </div>
              </div>
              <div className="row" style={{ gap: 4, flex: "none" }}>
                <Button aria-pressed={browserOpen} title={tr("Własna przeglądarka tego bota, obok rozmowy")} aria-label={tr("Przeglądarka")} onClick={toggleBotBrowser}>
                  <Globe size={14} aria-hidden="true" />
                  <span className="bots-word">{tr("Przeglądarka")}</span>
                </Button>
                <Button
                  aria-pressed={inspectorOpen && inspectorTab === "memory"}
                  title={tr("Pamięć długoterminowa bota (MEMORY.md)")}
                  aria-label={activeMemoryCount > 0 ? `${tr("Pamięć")} (${activeMemoryCount})` : tr("Pamięć")}
                  onClick={() => {
                    if (inspectorOpen && inspectorTab === "memory") setInspectorOpen(false);
                    else {
                      setInspectorTab("memory");
                      setInspectorOpen(true);
                    }
                  }}
                >
                  <Brain size={14} aria-hidden="true" />
                  <span className="bots-word">{tr("Pamięć")}</span>
                  {activeMemoryCount > 0 && <span className="badge bots-num">{activeMemoryCount}</span>}
                </Button>
                <Button
                  aria-pressed={inspectorOpen && inspectorTab === "routines"}
                  title={tr("Rutyny, wyzwalacze i inspektor")}
                  aria-label={activeRoutines > 0 ? `${tr("Rutyny")} (${activeRoutines})` : tr("Rutyny")}
                  onClick={() => {
                    if (inspectorOpen && inspectorTab === "routines") setInspectorOpen(false);
                    else {
                      setInspectorTab("routines");
                      setInspectorOpen(true);
                    }
                  }}
                >
                  <Clock size={14} aria-hidden="true" />
                  <span className="bots-word">{tr("Rutyny")}</span>
                  {activeRoutines > 0 && <span className="badge bots-num">{activeRoutines}</span>}
                </Button>
                <Button
                  disabled={runningBot || activeBotRunning}
                  data-busy={runningBot || activeBotRunning ? "true" : undefined}
                  title={tr("Uruchom teraz w tle")}
                  aria-label={runningBot || activeBotRunning ? tr("Pracuję") : tr("Uruchom teraz w tle")}
                  onClick={() => void runBotNow(activeBot)}
                >
                  {runningBot || activeBotRunning ? <span className="dot dot--emerald is-work" style={{ "--dot": "10px" } as CSSProperties} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                  <span className="bots-word bots-word--run">{runningBot || activeBotRunning ? tr("Pracuję") : tr("Uruchom")}</span>
                </Button>
                <button type="button" className="icon-btn" title={tr("Edytuj bota")} aria-label={tr("Edytuj bota")} onClick={() => openEdit(activeBot)}>
                  <Pencil size={15} />
                </button>
                <button type="button" className="icon-btn" title={tr("Usuń bota")} aria-label={tr("Usuń bota")} onClick={(e) => setDeleting({ id: activeBot.id, at: "head", bin: e.currentTarget })}>
                  <Trash2 size={15} />
                </button>
              </div>
            </header>
            {askDelete(activeBot, "head")}
            <div className="bots-body-split">
              <div className="chat-host grow">
                {activeThread && (
                  <ChatPane
                    threadId={activeThread.meta.id}
                    botAvatar={activeBot.avatar || "bot-blob-yellow"}
                    botName={activeBot.name}
                    onUserMessage={handleBotUserMessage}
                    events={runEvents}
                    focusRun={focusRun?.botId === activeBot.id ? focusRun : null}
                    go={(to) => void navigate({ to: to === "pliki" ? SCREEN_ROUTE.pliki : SCREEN_ROUTE.workflow })}
                  />
                )}
              </div>
              {botBrowser}

              {inspectorOpen && (
                <BotInspector
                  bot={activeBot}
                  runs={activeRuns}
                  memory={activeMemory}
                  memoryLoading={memoryLoading}
                  workspaceDir={activeBot.projectPath || activeWorkspace || ""}
                  turns={activeThread?.chat.turns ?? []}
                  accounts={accounts}
                  catalog={catalog}
                  geminiProgram={geminiProgram}
                  runningBot={runningBot}
                  smtpReady={Boolean(channels?.smtpReady)}
                  tab={inspectorTab}
                  onTabChange={setInspectorTab}
                  onClose={() => setInspectorOpen(false)}
                  onEdit={openEdit}
                  onUpdateSpec={updateBotSpec}
                  onAddSchedule={async (b, cron, task) => {
                    await saveRoutine(b, cron, task);
                  }}
                  onRemoveSchedule={removeRoutine}
                  onTogglePaused={toggleBotPaused}
                  onRunNow={runBotNow}
                  onSaveMemory={(b, next) => saveBotMemory(qc, b.id, next)}
                  onOpenBrowser={toggleBotBrowser}
                  onOpenWorkspace={(dir) => void api.revealPath(dir).catch((e) => toast(String(e)))}
                  onCopyWebhook={copyBotWebhook}
                  onOpenRun={openRun}
                  openRunId={focusRun?.botId === activeBot.id ? focusRun.id : undefined}
                  askRoutine={askRoutine}
                  onAskedRoutine={askedRoutine}
                  onSample={(b) => void wakeBot(b, true)}
                  tr={tr}
                  toast={toast}
                />
              )}
            </div>
          </>
        ) : (
          <div className="chat-host chat-none">
            {openList}
            <div className="stack bots-empty bots-empty--wide">
              <AgentAvatar id="bot-blob-violet" size="xl" />
              <div className="hero-title">{tr("Twój zespół stałych botów")}</div>
              <p className="muted">
                {tr("Każdy bot ma własną rolę, pamięć MEMORY.md, przeglądarkę, rutyny i automatyczny zapas przy limicie — na Twoich istniejących subskrypcjach.")}
              </p>
              <div className="bots-preset-grid">
                {OPENBOT_QUICK_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="bots-preset-card"
                    onClick={() => openCreate(preset)}
                  >
                    <AgentAvatar id={preset.avatar} size="sm" />
                    <div className="stack" style={{ gap: 2, minWidth: 0, textAlign: "left" }}>
                      <strong className="clip" style={{ fontSize: 13 }}>{tr(preset.name)}</strong>
                      <span className="muted" style={{ fontSize: 11 }}>{tr(preset.role)}</span>
                    </div>
                  </button>
                ))}
              </div>
              <Button variant="primary" onClick={() => openCreate()}>
                <Plus size={14} aria-hidden="true" /> {tr("Własny bot od zera")}
              </Button>
            </div>
          </div>
        )}
      </section>

      {modalOpen && (
        <div
          className="scrim bots-form-scrim"
          onClick={closeModal}
          onKeyDown={(e) => {
            // Taken here: the report reader under this dialog closes with Escape too.
            if (e.key === "Escape") {
              e.preventDefault();
              closeModal();
            } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
        >
          <div className="dialog bots-form" role="dialog" aria-modal="true" aria-label={editing ? tr("Edytuj bota") : tr("Nowy bot")} onClick={(e) => e.stopPropagation()}>
            <DialogHead title={editing ? tr("Edytuj bota") : tr("Nowy bot")} onClose={closeModal} closeLabel={tr("Zamknij")} closeDisabled={saving} />

            {/* Only this part scrolls: on a low window the button that saves stays in sight. */}
            <div className="nb-body">
            <div className="row nb-id">
              <div style={{ position: "relative" }}>
                <button type="button" className="nb-av" onClick={() => setShowAvatars((v) => !v)} title={tr("Zmień awatar")} aria-label={tr("Zmień awatar")}>
                  <AgentAvatar id={avatar} size="xl" />
                  <span className="nb-pen" aria-hidden="true"><Pencil size={12} /></span>
                </button>
                {showAvatars && (
                  <div className="menu nb-avpop" role="radiogroup" aria-label={tr("Wybierz awatar")}>
                    <div className="nb-avgrid">
                      {BOT_AVATARS.map((id) => (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={
                            avatar === id ||
                            (!BOT_AVATARS.includes(avatar) &&
                              resolveAvatarSpec(avatar).baseColor === resolveAvatarSpec(id).baseColor)
                          }
                          onClick={() => {
                            setAvatar(id);
                            setShowAvatars(false);
                          }}
                        >
                          <AgentAvatar id={id} size="md" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <input
                className="nb-name"
                autoFocus
                value={name}
                maxLength={80}
                onChange={(e) => {
                  setName(e.target.value);
                  setError("");
                }}
                placeholder={tr("Nazwa bota, np. Szef Sztabu")}
                aria-label={tr("Nazwa")}
              />
            </div>

            <textarea
              className="field nb-desc"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={tr("Kim jest, jaką ma rolę i jak ma odpowiadać (stała instrukcja)")}
              aria-label={tr("Kim jest i czym się zajmuje")}
            />

            <div className="nb-grid">
              <div>
                <div className="nb-lab">{tr("Agent")}</div>
                <select
                  className="field"
                  value={agent}
                  onChange={(e) => handleAgentChange(e.target.value)}
                  aria-label={tr("Agent")}
                >
                  {modalAgentChoices.map((id) => {
                    const label = AGENTS[id as keyof typeof AGENTS] ?? id;
                    const missing = !installedAgents.includes(id);
                    return (
                      <option key={id} value={id}>
                        {missing ? `${label} (${tr("niezainstalowany")})` : label}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <div className="nb-lab">{tr("Model domyślny")}</div>
                <select
                  className="field"
                  value={agent === "auto" ? "" : model}
                  disabled={agent === "auto"}
                  onChange={(e) => handleModelChange(e.target.value)}
                  aria-label={tr("Model domyślny")}
                >
                  {agent === "auto" ? (
                    <option value="">{tr("Dobiera automatycznie")}</option>
                  ) : (
                    <>
                      <option value="">{tr("Domyślny modelu agenta")}</option>
                      {modalAgentModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                      {model && !findBotModelOption(modalAgentModels, model) && (
                        <option value={model}>{model}</option>
                      )}
                    </>
                  )}
                </select>
              </div>
            </div>

            <div className="nb-grid">
              <div>
                <div className="nb-lab">{tr("Wysiłek")}</div>
                <select
                  className="field"
                  value={agent === "auto" || !modalEfforts.length ? "" : effort}
                  disabled={agent === "auto" || !modalEfforts.length}
                  onChange={(e) => setEffort(e.target.value)}
                  aria-label={tr("Wysiłek")}
                >
                  <option value="">
                    {agent === "auto"
                      ? tr("Automatyczny")
                      : modalEfforts.length
                        ? tr("Domyślny")
                        : tr("Nie dotyczy")}
                  </option>
                  {modalEfforts.map((lv) => (
                    <option key={lv} value={lv}>
                      {tr(effortLabel(lv))}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="nb-lab">{tr("Uprawnienia")}</div>
                <select
                  className="field"
                  value={permMode}
                  onChange={(e) => setPermMode(e.target.value as BotPermissionMode)}
                  aria-label={tr("Uprawnienia")}
                >
                  <option value="read">{tr("Tylko odczyt (raporty)")}</option>
                  <option value="ask">{tr("Pytaj o zgodę")}</option>
                  <option value="yolo">
                    {agent === "auto" || agents.find((a) => a.id === agent)?.brake === "everywhere"
                      ? tr("Pełny dostęp (autonomiczny)")
                      : tr("Pełny dostęp (autonomiczny), bez hamulca")}
                  </option>
                </select>
              </div>
            </div>

            {agent !== "auto" && (
              <div className="nb-grid">
                {modalAccountsForAgent.length > 1 ? (
                  <div>
                    <div className="nb-lab">{tr("Konto / Profil")}</div>
                    <select
                      className="field"
                      value={accountId}
                      onChange={(e) => setAccountId(e.target.value)}
                      aria-label={tr("Konto")}
                    >
                      <option value="">{tr("Domyślne konto agenta")}</option>
                      {modalAccountsForAgent.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <div className="nb-lab">{tr("Host")}</div>
                    <select className="field" value={host} onChange={(e) => setHost(e.target.value)} aria-label={tr("Host")}>
                      <option value="local">{tr("Ten Mac")}</option>
                      {remoteHosts.map((h) => <option key={h} value={h}>{h}</option>)}
                    </select>
                  </div>
                )}
                <div>
                  <div className="nb-lab">{tr("Zapasowy agent przy limicie")}</div>
                  <select
                    className="field"
                    value={fallbackAgent}
                    onChange={(e) => setFallbackAgent(e.target.value)}
                    aria-label={tr("Zapasowy agent przy limicie")}
                  >
                    <option value="">{tr("Wybiera automatycznie (Auto)")}</option>
                    {installedAgents
                      .filter((id) => id !== "auto" && id !== agent)
                      .map((id) => (
                        <option key={id} value={id}>
                          {AGENTS[id as keyof typeof AGENTS] ?? id}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
            )}

            {agent !== "auto" && (
              <Check className="bots-check-row" checked={autoFailover} onChange={(e) => setAutoFailover(e.target.checked)}>
                {tr("Auto-failover przy limicie — automatycznie przełącz na kolejne konto lub dostępny model zamiast przerywać pracę")}
              </Check>
            )}

            <Check className="bots-check-row" checked={quietWhenNoAction} onChange={(e) => setQuietWhenNoAction(e.target.checked)}>
              {tr("Cisza, gdy nie ma nic nowego — bot nie wysyła wtedy powiadomienia")}
            </Check>

            <div>
              {!showProject ? (
                <div className="between" style={{ gap: 8 }}>
                  <Button onClick={() => setShowProject(true)}>
                    <Plus size={14} aria-hidden="true" /> {tr("Podepnij do projektu")}
                  </Button>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {tr("Domyślnie: prywatny folder bota")}
                  </span>
                </div>
              ) : (
                <div className="row" style={{ gap: 8 }}>
                  <select className="field grow" value={projectPath} onChange={(e) => setProjectPath(e.target.value)} aria-label={tr("Projekt")}>
                    <option value="">{tr("Prywatny folder bota (bez projektu)")}</option>
                    {roots.filter((p) => p.path !== cleanDir).map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
                  </select>
                  <button type="button" className="icon-btn" onClick={() => { setProjectPath(""); setShowProject(false); }} aria-label={tr("Odepnij projekt")} title={tr("Odepnij projekt")}>
                    <X size={14} />
                  </button>
                </div>
              )}
            </div>

            {host === "local" && (showProject || github) && <div className="bz-form">
              <label className="bz-pole">
                <span>{tr("Zdarzenie na GitHubie")}</span>
                <select className="nb-select" value={github?.kind ?? ""} onChange={(e) => {
                  const kind = e.target.value;
                  setGithub(kind === "gitPr" || kind === "testResult" || kind === "gitIssue" ? { kind } : undefined);
                }}>
                  <option value="">{tr("Brak")}</option>
                  {(["testResult", "gitIssue", "gitPr"] as const).map((kind) => <option key={kind} value={kind}>{tr(EVENTS[kind])}</option>)}
                </select>
              </label>
              {github && <GitHubFields value={github} change={setGithub} agent={agent} tr={tr} />}
            </div>}
            </div>

            {showTemplates && (
              <div className="nb-tpls">
                {OPENBOT_QUICK_PRESETS.map((p) => (
                  <button key={p.id} type="button" className="chip nb-tpl-chip" onClick={() => applyTemplate(p.id)}>
                    {tr(p.name)}
                  </button>
                ))}
                {templates
                  .filter((t) => t.spec.host === "local" && !OPENBOT_QUICK_PRESETS.some((p) => p.id === t.id))
                  .map((t) => (
                    <button key={t.id} type="button" className="chip nb-tpl-chip" onClick={() => applyTemplate(t.id)}>
                      {tr(t.spec.name)}
                    </button>
                  ))}
              </div>
            )}

            {error && <p className="t-rose" role="alert" style={{ margin: 0, fontSize: 12 }}>{error}</p>}

            <DialogFoot>
              <Button className="bots-form-tpl" aria-expanded={showTemplates} onClick={() => setShowTemplates((v) => !v)}>
                <LayoutGrid size={14} aria-hidden="true" /> {tr("Szablony")}
              </Button>
              <Button variant="quiet" disabled={saving} onClick={closeModal}>{tr("Anuluj")}</Button>
              <Button variant="primary" busy={saving} onClick={() => void submit()}>
                <span>{editing ? tr("Zapisz") : tr("Utwórz")}</span>
                <span className="kbd">⌘↵</span>
              </Button>
            </DialogFoot>
          </div>
        </div>
      )}
    </div>
  );
}
