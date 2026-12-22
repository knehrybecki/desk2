import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUp,
  Clock,
  Cpu,
  Globe,
  Info,
  LayoutGrid,
  Loader2,
  Paperclip,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { Bot, BotSpec, BotTrigger } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { useChats } from "@/state/chats";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ChatPane } from "@/components/chat/ChatPane";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { effortLabel } from "@/lib/chatChoices";
import { awaitsDot, dotHistoryKey, dotOutgoingKey, readDotPage, sendToDot, withNewest, withOlder, type DotOutgoing, type DotPage } from "@/lib/dotChat";
import {
  MODEL_CATALOG_GC_MS,
  MODEL_CATALOG_STALE_MS,
  fetchChatCatalogCached,
  readCachedCatalog,
  readCachedCatalogTimestamp,
} from "@/lib/modelCatalogCache";
import { keptTurns, reopened } from "@/lib/keptChats";
import { describeCron } from "@/lib/routineParser";
import { addRoutine, applyRoutineRequest, removeRoutine as withoutRoutine, routineNote, routineRequest, type RoutineResult } from "@/lib/botRoutines";
import { closeBeside, openBeside, registerBesideHost, useLinks } from "@/lib/links";
import { botSession } from "@/lib/nativeBrowser";
import { SessionBrowser } from "@/components/links/SessionBrowser";
import {
  AGENTS,
  baseName,
  botModelsForAgent,
  detectGeminiProgram,
  draftFromSpec,
  effortsForBotModel,
  findBotModelOption,
  fmtRunTime,
  formatBotModelBadge,
  inferEffortFromModelId,
  installedBotAgentIds,
  isPersonalBot,
  resolveBotModelIdForEffort,
  resolveBotThreadModel,
  specFromDraft,
  specOf,
} from "./automationsModel";
import "./bots.css";

const CHATGPT_DOT_ID = "__chatgpt_dot__";
const CHATGPT_DOT_URL = "https://chatgpt.com";

interface ChatGptDotStatus {
  available: boolean;
  connected: boolean;
  dotId: string | null;
  dotName: string | null;
  accountEmail: string | null;
  transport: string;
  detail: string;
}

const ROUTINE_PRESETS = [
  { label: "Co 15 min", cron: "*/15 * * * *" },
  { label: "Co 30 min", cron: "*/30 * * * *" },
  { label: "Co godzinę", cron: "0 * * * *" },
  { label: "Codziennie 8:30", cron: "30 8 * * *" },
  { label: "Dni robocze 9:00", cron: "0 9 * * 1-5" },
];

const BOT_AVATARS = [
  "bot-blob-yellow",
  "bot-pet-beaver",
  "bot-pet-owl",
  "bot-pet-bison",
  "bot-pet-squirrel",
  "bot-pet-stork",
  "bot-blob-blue",
  "bot-blob-green",
  "bot-blob-orange",
  "bot-blob-pink",
  "bot-blob-teal",
  "bot-blob-violet",
  "bot-blob-grey",
];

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
}: {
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
        <div className="row" style={{ gap: 10, minWidth: 0 }}>
          <span className="bots-dot-av-wrap">
            <AgentAvatar id="codex" size="sm" busy={sending || awaitingReply} />
            <span className="bots-dot-live-dot" data-on={status.connected} aria-hidden="true" />
          </span>
          <div className="stack" style={{ gap: 1, minWidth: 0 }}>
            <div className="row" style={{ gap: 6, minWidth: 0 }}>
              <span className="ui-strong clip">{dotTitle}</span>
              <span className="bots-dot-pill" data-on={status.connected}>
                {status.connected ? tr("ChatGPT Dot · sync") : tr("ChatGPT Dot")}
              </span>
            </div>
            <span className="muted clip" style={{ fontSize: 11.5 }}>
              {status.accountEmail ? `${status.accountEmail} · ` : ""}
              {status.connected ? tr("Zsynchronizowany z ChatGPT") : status.detail}
            </span>
          </div>
        </div>
        <div className="row" style={{ gap: 5, flex: "none" }}>
          <button
            type="button"
            className="bots-browser-btn"
            onClick={onOpenBrowser}
            title={tr("Otwórz ChatGPT Dot we wbudowanej przeglądarce bota")}
          >
            <Globe size={13} aria-hidden="true" />
            <span>{tr("Przeglądarka bota")}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={refreshing}
            title={tr("Odśwież historię Dot")}
            aria-label={tr("Odśwież historię Dot")}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={14} className={refreshing || historyQuery.isFetching ? "bots-spin" : undefined} />
          </button>
          <button
            type="button"
            className="bots-routines-btn"
            aria-pressed={inspectorOpen}
            title={tr("Informacje o połączeniu Dot")}
            onClick={onToggleInspector}
          >
            <Info size={13} aria-hidden="true" />
            <span>{tr("Info")}</span>
          </button>
        </div>
      </header>

      <div className="bots-body-split">
        <div className="bots-dot-chat grow">
          {!status.connected && (
            <div className="bots-dot-banner" role="status">
              <div className="stack" style={{ gap: 4, minWidth: 0 }}>
                <strong style={{ fontSize: 12.5 }}>{tr("ChatGPT Dot nie jest jeszcze połączony")}</strong>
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
                  {loadingOlder && <Loader2 size={12} className="bots-spin" aria-hidden="true" />} {tr("Starsze wiadomości")}
                </button>
              )}

              {historyQuery.isPending && status.connected && messages.length === 0 && (
                <div className="bots-dot-empty">
                  <Loader2 size={18} className="bots-spin muted" aria-hidden="true" />
                  <p className="muted">{tr("Synchronizuję wiadomości z ChatGPT Dot…")}</p>
                </div>
              )}

              {!historyQuery.isPending && !messages.length && !outgoing.length && (
                <div className="bots-dot-empty">
                  <span className="bots-dot-hero-badge">
                    <Sparkles size={18} aria-hidden="true" />
                  </span>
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
                const files = m.files?.map((name, i) => (
                  <div key={i} className="row mono muted bots-dot-file"><Paperclip size={13} aria-hidden="true" /> {name || tr("Plik bez nazwy")}</div>
                ));
                return m.role === "user" ? (
                  <div key={m.id} className="stack user-turn">
                    {m.text && <div className="bubble say">{m.text}</div>}
                    {files}
                    <div className="msg-actions is-user"><span className="msg-time">{fmtMsgClock(m.createdAtMs)}</span></div>
                  </div>
                ) : (
                  <div key={m.id} className="agent-turn">
                    <div className="row" style={{ gap: 7, alignItems: "center" }}>
                      <AgentAvatar id="codex" size="xs" />
                      <span className="ui-strong" style={{ fontSize: 12.5 }}>{status.dotName || "Dot"}</span>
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
                  <div className="bubble say is-pending">{m.text}</div>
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
                  <div className="row work-line">
                    <Loader2 size={13} className="bots-spin" aria-hidden="true" />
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
                <RefreshCw size={14} className={refreshing ? "bots-spin" : undefined} />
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
                  <span className="mono">{messages.length}</span>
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
  const { projects, layout, home, agents, locked, paletteOpen, runOpen, newProjectOpen } = useDesk();
  const native = isTauriRuntime();

  const { data: rawAutomations = [], isPending: loading } = useQuery({ queryKey: ["automations"], queryFn: api.automationsList });
  // Only show personal bots (not scheduled Automatyzacje jobs) so Boty and Automatyzacje never duplicate.
  const bots = useMemo(() => rawAutomations.filter(isPersonalBot), [rawAutomations]);
  const { data: templates = [] } = useQuery({ queryKey: ["automation-templates"], queryFn: api.automationsTemplates });
  const { data: channels } = useQuery({ queryKey: ["automation-channels"], queryFn: api.automationsChannels });
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });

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

  const roots = useMemo(() => projects.filter((p) => !p.worktreeOf), [projects]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [addingRoutine, setAddingRoutine] = useState(false);
  const [routineCron, setRoutineCron] = useState(ROUTINE_PRESETS[0].cron);
  const [routineTask, setRoutineTask] = useState("");
  const [runningBot, setRunningBot] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Bot | null>(null);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [avatar, setAvatar] = useState(BOT_AVATARS[0]);
  const [host, setHost] = useState("local");
  const [agent, setAgent] = useState("claude");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [projectPath, setProjectPath] = useState("");
  const [showAvatars, setShowAvatars] = useState(false);
  const [showProject, setShowProject] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (selectedId === CHATGPT_DOT_ID && hasChatGptDot) return;
    if (bots.some((b) => b.id === selectedId)) return;
    if (hasChatGptDot && !bots.length) {
      setSelectedId(CHATGPT_DOT_ID);
    } else if (bots.length) {
      setSelectedId(bots[0].id);
    } else if (selectedId) {
      setSelectedId("");
    }
  }, [bots, hasChatGptDot, selectedId]);

  const isDotSelected = hasChatGptDot && selectedId === CHATGPT_DOT_ID;
  const activeBot = isDotSelected ? null : bots.find((b) => b.id === selectedId) ?? null;

  const { data: activeRuns = [] } = useQuery({
    queryKey: ["automation-runs", activeBot?.id],
    queryFn: () => (activeBot ? api.automationsRuns(activeBot.id) : Promise.resolve([])),
    enabled: Boolean(activeBot),
    refetchInterval: 15_000,
  });

  const activeSchedules = useMemo(
    () => (activeBot ? activeBot.triggers.filter((t): t is Extract<BotTrigger, { kind: "schedule" }> => t.kind === "schedule") : []),
    [activeBot],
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

  const saveRoutines = async (bot: Bot, result: RoutineResult) => {
    if (!result.patch) return;
    await api.automationsUpdate(bot.id, { ...specOf(bot), ...result.patch });
    await qc.invalidateQueries({ queryKey: ["automations"] });
  };
  const saveRoutine = (bot: Bot, cron: string, task = "") => saveRoutines(bot, addRoutine(bot, cron, task));

  /** Desk runs the bot's routines, so it changes them itself; the agent only gets to know what happened. */
  const handleBotUserMessage = (text: string): Promise<string> | null => {
    const request = activeBot && routineRequest(text);
    if (!activeBot || !request) return null;
    const result = applyRoutineRequest(activeBot, request);
    return saveRoutines(activeBot, result).then(() => {
      if (result.patch) {
        setInspectorOpen(true);
        const message = { added: tr("Dodano rutynę · {label}"), changed: tr("Zmieniono rutynę · {label}"), removed: tr("Usunięto rutynę."), paused: tr("Wstrzymano rutyny bota."), which: "", talk: "" }[result.kind];
        toast(message.replace("{label}", result.previous ? `${result.previous} → ${result.label}` : result.label));
      }
      return routineNote(result);
    }).catch((e) => {
      toast(String(e));
      return `[Desk: nie udało się zapisać rutyny (${String(e)}). Powiedz o tym właścicielowi. Nie twórz własnej pętli ani crona.]`;
    });
  };

  const toggleBotPaused = async (bot: Bot) => {
    try {
      await api.automationsUpdate(bot.id, { ...specOf(bot), paused: !bot.paused });
      await qc.invalidateQueries({ queryKey: ["automations"] });
    } catch (e) {
      toast(String(e));
    }
  };

  const removeRoutine = async (bot: Bot, cron: string) => {
    try {
      await saveRoutines(bot, withoutRoutine(bot, cron));
      toast(tr("Usunięto rutynę."));
    } catch (e) {
      toast(String(e));
    }
  };

  const runBotNow = async (bot: Bot) => {
    if (runningBot) return;
    setRunningBot(true);
    try {
      await api.automationsRunNow(bot.id);
      await qc.invalidateQueries({ queryKey: ["automation-runs", bot.id] });
      toast(tr("Uruchomiono bota · {name}").replace("{name}", bot.name));
    } catch (e) {
      toast(String(e));
    } finally {
      setRunningBot(false);
    }
  };

  // Each bot has one dedicated persistent chat (`bot:<id>`), never shared with Rozmowy and with no tabs.
  const threadId = activeBot ? `bot:${activeBot.id}` : "";
  const activeThread = threads.find((t) => t.meta.id === threadId);

  // Persist bot sessionId + turns in localStorage so every bot keeps its conversation history across restarts.
  const activeChat = activeThread?.chat;
  useEffect(() => {
    if (!activeBot || !activeChat) return;
    const key = `desk2.bot.chat.${activeBot.id}`;
    try {
      localStorage.setItem(key, JSON.stringify({ sessionId: activeChat.sessionId, turns: keptTurns(activeChat.turns) }));
    } catch {
      // Ignore quota errors
    }
    // Streamed text changes the turns many times a second: written when a message is added or an answer ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBot, activeChat?.sessionId, activeChat?.turns.length, activeChat?.busy]);

  useEffect(() => {
    if (!activeBot || activeThread) return;
    const cwd = activeBot.projectPath || cleanDir || home;
    if (!cwd) return; // Wait for real chatDir / home instead of falling back to a nonexistent /tmp/desk-chat.
    const proj = activeBot.projectPath ? roots.find((p) => p.path === activeBot.projectPath) : undefined;
    let savedSessionId: string | null = null;
    let savedTurns: NonNullable<ReturnType<typeof store.get>>["chat"]["turns"] = [];
    try {
      const raw = JSON.parse(localStorage.getItem(`desk2.bot.chat.${activeBot.id}`) || "null");
      if (raw && typeof raw === "object") {
        if (typeof raw.sessionId === "string" && raw.sessionId) savedSessionId = raw.sessionId;
        if (Array.isArray(raw.turns)) savedTurns = raw.turns;
      }
    } catch {
      // Ignore corrupt cache
    }
    const id = `bot:${activeBot.id}`;
    const resolved = resolveBotThreadModel(activeBot, catalog, geminiProgram);
    if (savedTurns.length > 0) {
      store.seed(
        {
          id,
          title: activeBot.name,
          cwd,
          projectPath: proj ? proj.path : activeBot.projectPath || null,
          projectName: proj ? proj.name : activeBot.projectPath ? baseName(activeBot.projectPath) : "",
          modelIdx: resolved.modelIdx,
          effort: resolved.effort,
          selectedModel: resolved.selectedModel,
          autoModel: resolved.autoModel,
          perm: layout?.permDefault === "yolo" ? "yolo" : "ask",
          started: false,
          createdAt: Date.now(),
          tile: null,
          mirror: false,
          disabledMcp: [],
        },
        { ...reopened(id, savedTurns), sessionId: savedSessionId },
      );
    } else {
      store.create({
        id,
        title: activeBot.name,
        cwd,
        projectPath: proj ? proj.path : activeBot.projectPath || null,
        projectName: proj ? proj.name : activeBot.projectPath ? baseName(activeBot.projectPath) : "",
        modelIdx: resolved.modelIdx,
        effort: resolved.effort,
        selectedModel: resolved.selectedModel,
        autoModel: resolved.autoModel,
        perm: layout?.permDefault === "yolo" ? "yolo" : "ask",
        sessionId: savedSessionId ?? undefined,
        mirror: false,
      });
    }
  }, [activeBot, activeThread, catalog, cleanDir, geminiProgram, home, layout?.permDefault, roots, store]);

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

  const handleAgentChange = (nextAgent: string) => {
    setAgent(nextAgent);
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

  const openCreate = () => {
    setEditing(null);
    setName("");
    setPrompt("");
    setAvatar(BOT_AVATARS[bots.length % BOT_AVATARS.length]);
    setHost("local");
    setAgent(defaultNewAgent);
    setModel("");
    setEffort("");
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
    setModel(botAgent === "auto" ? "" : (matched?.id ?? (bot.model || "")));
    setEffort(botAgent === "auto" ? "" : inferredEffort);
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
    const chosenOption = findBotModelOption(modalAgentModels, model);
    const cleanEffort = agent === "auto" || !modalEfforts.length ? "" : effort.trim();
    const cleanModel =
      agent === "auto"
        ? ""
        : chosenOption
          ? resolveBotModelIdForEffort(chosenOption, cleanEffort)
          : model.trim();

    const baseSpec: BotSpec = editing
      ? {
          ...specOf(editing),
          name: name.trim(),
          prompt: prompt.trim() || name.trim(),
          avatar,
          host,
          agent,
          model: cleanModel,
          effort: cleanEffort,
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
            model: cleanModel,
            effort: cleanEffort,
            kind: "manual",
            replies: ["inApp"],
          }),
          avatar,
        };
    setSaving(true);
    setError("");
    try {
      if (editing) {
        await api.automationsUpdate(editing.id, baseSpec);
        const proj = targetProject ? roots.find((p) => p.path === targetProject) : undefined;
        const resolved = resolveBotThreadModel(baseSpec, catalog, geminiProgram);
        void store.configure(`bot:${editing.id}`, {
          cwd: targetProject || cleanDir || home || "/tmp/desk-chat",
          projectPath: targetProject || null,
          projectName: proj ? proj.name : targetProject ? baseName(targetProject) : "",
          modelIdx: resolved.modelIdx,
          effort: resolved.effort,
          selectedModel: resolved.selectedModel,
          autoModel: resolved.autoModel,
        });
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

  const removeBot = async (bot: Bot) => {
    try {
      await api.automationsDelete(bot.id);
      void store.close(`bot:${bot.id}`);
      await qc.invalidateQueries({ queryKey: ["automations"] });
      toast(tr("Usunięto bota · {name}").replace("{name}", bot.name));
    } catch (e) {
      toast(String(e));
    }
  };

  const applyTemplate = (tplId: string) => {
    const tpl = templates.find((t) => t.id === tplId);
    if (!tpl) return;
    setName(tpl.spec.name);
    setPrompt(tpl.spec.prompt);
    if (tpl.spec.avatar) setAvatar(tpl.spec.avatar);
    if (tpl.spec.agent && installedAgents.includes(tpl.spec.agent)) {
      setAgent(tpl.spec.agent);
      setModel(tpl.spec.model || "");
      setEffort(tpl.spec.effort || "");
    }
    setShowTemplates(false);
  };

  const remoteHosts = channels?.hosts ?? [];
  const totalCount = bots.length + (hasChatGptDot ? 1 : 0);
  const activeModelBadge = activeBot ? formatBotModelBadge(activeBot, catalog, geminiProgram) : "";
  const activeAgentLabel = activeBot ? (AGENTS[activeBot.agent as keyof typeof AGENTS] ?? activeBot.agent) : "";
  const activeEffortRaw = activeBot ? (activeBot.effort || inferEffortFromModelId(activeBot.model)) : "";

  return (
    <div className="scr stage-bg dc-talk bots-workspace" style={{ flexDirection: "row", overflow: "hidden" }}>
      <aside className="threads rail-bg bots-side" aria-label={tr("Boty")}>
        <header className="bots-side-head between">
          <div className="row" style={{ gap: 8 }}>
            <span className="bots-side-title">{tr("Boty")}</span>
            <span className="badge mono">{totalCount}</span>
          </div>
          <button
            type="button"
            className="icon-btn bots-add-btn"
            onClick={openCreate}
            aria-label={tr("Nowy bot")}
            title={tr("Nowy bot")}
          >
            <Plus size={16} />
          </button>
        </header>

        <div className="bots-list">
          {hasChatGptDot && dotStatus && (
            <div className="bots-row bots-row--dot" data-active={isDotSelected}>
              <button
                type="button"
                className="bot-item grow"
                aria-current={isDotSelected ? "true" : undefined}
                onClick={() => setSelectedId(CHATGPT_DOT_ID)}
              >
                <span className="bots-dot-av-wrap">
                  <AgentAvatar id="codex" size="sm" />
                  <span className="bots-dot-live-dot" data-on={dotStatus.connected} aria-hidden="true" />
                </span>
                <span className="bots-row-meta grow">
                  <span className="row" style={{ gap: 5, minWidth: 0 }}>
                    <span className="ui-strong clip">
                      {dotStatus.dotName && dotStatus.dotName.toLowerCase() !== "dot"
                        ? `${dotStatus.dotName} (ChatGPT)`
                        : "Dot (ChatGPT)"}
                    </span>
                  </span>
                  <span className="bots-row-sub clip bots-row-sub--dot">
                    {tr("ChatGPT Dot · sync")}
                  </span>
                </span>
              </button>
            </div>
          )}

          {loading && <p className="muted bots-hint">{tr("Wczytuję boty…")}</p>}
          {!loading && !bots.length && !hasChatGptDot && (
            <p className="muted bots-hint">{tr("Kliknij +, aby dodać pierwszego bota.")}</p>
          )}
          {bots.map((bot) => {
            const active = bot.id === selectedId;
            const hasRoutine = !bot.paused && bot.triggers.some((t) => t.kind === "schedule");
            const badge = formatBotModelBadge(bot, catalog, geminiProgram);
            return (
              <div key={bot.id} className="bots-row" data-active={active}>
                <button
                  type="button"
                  className="bot-item grow"
                  aria-current={active ? "true" : undefined}
                  onClick={() => setSelectedId(bot.id)}
                >
                  <AgentAvatar id={bot.avatar || "bot-blob-yellow"} size="sm" />
                  <span className="bots-row-meta grow">
                    <span className="row" style={{ gap: 5, minWidth: 0 }}>
                      <span className="ui-strong clip">{bot.name}</span>
                      {hasRoutine && <Clock size={11} className="t-amber" style={{ flex: "none" }} aria-label={tr("Aktywna rutyna")} />}
                    </span>
                    <span className="muted clip bots-row-sub">
                      {badge}
                      {bot.projectPath ? ` · ${baseName(bot.projectPath)}` : ""}
                    </span>
                  </span>
                </button>
                <div className="bots-row-acts">
                  <button type="button" className="icon-btn" title={tr("Edytuj")} aria-label={`${tr("Edytuj")} ${bot.name}`} onClick={() => openEdit(bot)}>
                    <Pencil size={13} />
                  </button>
                  <button type="button" className="icon-btn" title={tr("Usuń")} aria-label={`${tr("Usuń")} ${bot.name}`} onClick={() => void removeBot(bot)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      <section
        className="sheet grow bots-main"
        aria-label={isDotSelected ? "Dot (ChatGPT)" : activeBot ? activeBot.name : tr("Boty")}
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
          />
        ) : activeBot ? (
          <>
            <header className="pane-bar row between bots-main-head">
              <div className="row" style={{ gap: 10, minWidth: 0 }}>
                <AgentAvatar id={activeBot.avatar || "bot-blob-yellow"} size="sm" />
                <div className="stack" style={{ gap: 1, minWidth: 0 }}>
                  <div className="row" style={{ gap: 6, minWidth: 0 }}>
                    <span className="ui-strong clip">{activeBot.name}</span>
                    <span className="bots-model-pill" title={`${activeAgentLabel} · ${activeModelBadge}`}>
                      {activeModelBadge}
                    </span>
                  </div>
                  <span className="muted clip" style={{ fontSize: 11.5 }}>
                    {activeAgentLabel}
                    {activeBot.projectPath ? ` · ${baseName(activeBot.projectPath)}` : ""}
                  </span>
                </div>
              </div>
              <div className="row" style={{ gap: 4, flex: "none" }}>
                <button
                  type="button"
                  className="bots-browser-btn"
                  aria-pressed={browserOpen}
                  title={tr("Własna przeglądarka tego bota, obok rozmowy")}
                  onClick={toggleBotBrowser}
                >
                  <Globe size={13} aria-hidden="true" />
                  <span>{tr("Przeglądarka bota")}</span>
                </button>
                <button
                  type="button"
                  className="bots-routines-btn"
                  aria-pressed={inspectorOpen}
                  title={tr("Rutyny i informacje")}
                  onClick={() => setInspectorOpen((v) => !v)}
                >
                  <Clock size={13} aria-hidden="true" />
                  <span>{tr("Rutyny")}</span>
                  {activeSchedules.length > 0 && <span className="bots-routines-count mono">{activeSchedules.length}</span>}
                </button>
                <button type="button" className="icon-btn" title={tr("Edytuj bota")} aria-label={tr("Edytuj bota")} onClick={() => openEdit(activeBot)}>
                  <Pencil size={15} />
                </button>
                <button type="button" className="icon-btn" title={tr("Usuń bota")} aria-label={tr("Usuń bota")} onClick={() => void removeBot(activeBot)}>
                  <Trash2 size={15} />
                </button>
              </div>
            </header>
            <div className="bots-body-split">
              <div className="chat-host grow">
                {activeThread && (
                  <ChatPane
                    threadId={activeThread.meta.id}
                    botAvatar={activeBot.avatar || "bot-blob-yellow"}
                    botName={activeBot.name}
                    onUserMessage={handleBotUserMessage}
                    go={(to) => void navigate({ to: to === "pliki" ? SCREEN_ROUTE.pliki : SCREEN_ROUTE.workflow })}
                  />
                )}
              </div>
              {botBrowser}

              {inspectorOpen && (
                <aside className="bots-inspector" aria-label={tr("Rutyny bota")}>
                  <div className="between bots-insp-top">
                    <button type="button" className="icon-btn" title={tr("Ustawienia bota")} aria-label={tr("Ustawienia bota")} onClick={() => openEdit(activeBot)}>
                      <Settings size={15} />
                    </button>
                    <button type="button" className="icon-btn" title={tr("Zamknij panel")} aria-label={tr("Zamknij panel")} onClick={() => setInspectorOpen(false)}>
                      <X size={15} />
                    </button>
                  </div>

                  <div className="bots-insp-hero">
                    <AgentAvatar id={activeBot.avatar || "bot-blob-yellow"} size="xl" />
                    <h2 className="bots-insp-name clip">{activeBot.name}</h2>
                    <span className="muted caption">
                      {activeAgentLabel}
                      {activeBot.projectPath ? ` · ${baseName(activeBot.projectPath)}` : ""}
                    </span>
                    <button
                      type="button"
                      className="bots-model-pill bots-model-pill--btn"
                      onClick={() => openEdit(activeBot)}
                      title={tr("Zmień domyślny model i wysiłek bota")}
                    >
                      <Cpu size={11} aria-hidden="true" />
                      <span>{activeModelBadge}</span>
                    </button>
                  </div>

                  <div className="bots-insp-section">
                    <span className="bots-insp-lbl">{tr("Informacje")}</span>
                    <div className="bots-insp-card stack" style={{ gap: 9 }}>
                      <p className="bots-insp-bio">{activeBot.prompt || tr("Brak opisu. Kliknij ustawienia, aby dodać instrukcję.")}</p>
                      <div className="bots-insp-model-rows">
                        <div className="bots-insp-kv">
                          <span className="muted">{tr("Agent")}</span>
                          <span className="clip">{activeAgentLabel}</span>
                        </div>
                        <div className="bots-insp-kv">
                          <span className="muted">{tr("Model")}</span>
                          <span className="clip">
                            {activeBot.agent === "auto"
                              ? tr("Automatyczny")
                              : activeBot.model
                                ? (findBotModelOption(botModelsForAgent(activeBot.agent, catalog, geminiProgram), activeBot.model)?.name ?? activeBot.model)
                                : tr("Domyślny agenta")}
                          </span>
                        </div>
                        {activeEffortRaw && activeBot.agent !== "auto" && (
                          <div className="bots-insp-kv">
                            <span className="muted">{tr("Wysiłek")}</span>
                            <span className="clip">{effortLabel(activeEffortRaw)}</span>
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn-ghost btn-sm bots-insp-browser-btn"
                        onClick={toggleBotBrowser}
                      >
                        <Globe size={13} aria-hidden="true" /> {tr("Przeglądarka bota")}
                      </button>
                    </div>
                  </div>

                  <div className="bots-insp-section">
                    <div className="between">
                      <span className="bots-insp-lbl">{tr("Rutyny")}</span>
                      <button
                        type="button"
                        className="bots-insp-add"
                        onClick={() => {
                          setAddingRoutine((v) => !v);
                          setRoutineTask("");
                        }}
                      >
                        <Plus size={12} /> {tr("Dodaj")}
                      </button>
                    </div>

                    {addingRoutine && (
                      <div className="bots-insp-card bots-routine-form">
                        <div className="bots-routine-chips">
                          {ROUTINE_PRESETS.map((p) => (
                            <button
                              key={p.cron}
                              type="button"
                              className="bots-routine-chip"
                              aria-pressed={routineCron === p.cron}
                              onClick={() => setRoutineCron(p.cron)}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                        <input
                          className="bots-routine-input"
                          placeholder={tr("Co ma sprawdzać? np. czy coś doszło do Tensorfold")}
                          value={routineTask}
                          onChange={(e) => setRoutineTask(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void saveRoutine(activeBot, routineCron, routineTask).then(() => {
                                setAddingRoutine(false);
                                setRoutineTask("");
                                toast(tr("Dodano rutynę · {label}").replace("{label}", describeCron(routineCron)));
                              });
                            }
                          }}
                        />
                        <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                          <button type="button" className="btn-ghost btn-sm" onClick={() => setAddingRoutine(false)}>
                            {tr("Anuluj")}
                          </button>
                          <button
                            type="button"
                            className="btn-primary btn-sm"
                            onClick={() =>
                              void saveRoutine(activeBot, routineCron, routineTask).then(() => {
                                setAddingRoutine(false);
                                setRoutineTask("");
                                toast(tr("Dodano rutynę · {label}").replace("{label}", describeCron(routineCron)));
                              })
                            }
                          >
                            {tr("Zapisz")}
                          </button>
                        </div>
                      </div>
                    )}

                    {activeSchedules.length > 0 ? (
                      <div className="bots-insp-routines">
                        {activeSchedules.map((sched) => (
                          <div key={sched.cron} className="bots-insp-card bots-routine-row">
                            <Clock size={15} className="bots-routine-ic" aria-hidden="true" />
                            <div className="bots-routine-meta grow">
                              <strong className="clip">{activeBot.name}</strong>
                              <span className="muted clip">{describeCron(sched.cron)}</span>
                            </div>
                            <button
                              type="button"
                              className="bots-switch"
                              role="switch"
                              aria-checked={!activeBot.paused}
                              aria-label={describeCron(sched.cron)}
                              onClick={() => void toggleBotPaused(activeBot)}
                            />
                            <button
                              type="button"
                              className="icon-btn bots-routine-del"
                              title={tr("Usuń rutynę")}
                              aria-label={tr("Usuń rutynę")}
                              onClick={() => void removeRoutine(activeBot, sched.cron)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      !addingRoutine && (
                        <div className="bots-insp-card bots-routine-empty">
                          <span>{tr("Napisz w czacie np. „co 15 minut sprawdzaj Tensorfold”, a rutyna doda się sama.")}</span>
                        </div>
                      )
                    )}
                  </div>

                  <div className="bots-insp-section">
                    <span className="bots-insp-lbl">{tr("Aktywność")}</span>
                    <div className="bots-insp-card bots-status-card">
                      <div className="between">
                        <div>
                          <div className="ui-strong" style={{ fontSize: 13 }}>
                            {activeSchedules.length > 0 && !activeBot.paused ? tr("Aktywny w tle") : tr("Uśpiony")}
                          </div>
                          <div className="muted caption">
                            {activeRuns[0]
                              ? `${fmtRunTime(activeRuns[0].startedMs, Date.now(), tr)} · ${activeRuns[0].status === "failed" ? tr("błąd") : tr("ok")}`
                              : tr("Brak jeszcze uruchomień")}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          disabled={runningBot}
                          onClick={() => void runBotNow(activeBot)}
                        >
                          <Play size={11} aria-hidden="true" /> {tr("Teraz")}
                        </button>
                      </div>
                      {activeRuns[0]?.summary && (
                        <p className="bots-run-summary">{activeRuns[0].summary}</p>
                      )}
                    </div>
                  </div>
                </aside>
              )}
            </div>
          </>
        ) : (
          <div className="chat-host chat-none">
            <div className="stack pop-in bots-empty">
              <AgentAvatar id="bot-blob-yellow" size="xl" />
              <div className="hero-title">{tr("Twoje boty")}</div>
              <p className="muted">{tr("Dodaj bota z nazwą i krótkim opisem, a potem rozmawiaj z nim bezpośrednio tutaj.")}</p>
              <button type="button" className="btn-primary bots-empty-cta" onClick={openCreate}>
                <Plus size={15} /> {tr("Nowy bot")}
              </button>
            </div>
          </div>
        )}
      </section>

      {modalOpen && (
        <div
          className="nb-scrim"
          onClick={closeModal}
          onKeyDown={(e) => {
            if (e.key === "Escape") closeModal();
            else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
        >
          <div className="nb-dlg" role="dialog" aria-modal="true" aria-label={editing ? tr("Edytuj bota") : tr("Nowy bot")} onClick={(e) => e.stopPropagation()}>
            <div className="between">
              <h2 className="nb-title">{editing ? tr("Edytuj bota") : tr("Nowy bot")}</h2>
              <button type="button" className="icon-btn" onClick={closeModal} aria-label={tr("Zamknij")}>
                <X size={16} />
              </button>
            </div>

            <div className="row nb-id">
              <div style={{ position: "relative" }}>
                <button type="button" className="nb-av" onClick={() => setShowAvatars((v) => !v)} title={tr("Zmień awatar")} aria-label={tr("Zmień awatar")}>
                  <AgentAvatar id={avatar} size="xl" />
                  <span className="nb-pen" aria-hidden="true"><Pencil size={12} /></span>
                </button>
                {showAvatars && (
                  <div className="menu glass nb-avpop" role="radiogroup" aria-label={tr("Wybierz awatar")}>
                    <div className="nb-avgrid">
                      {BOT_AVATARS.map((id) => (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={avatar === id}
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
                placeholder={tr("Nazwa")}
                aria-label={tr("Nazwa")}
              />
            </div>

            <textarea
              className="field nb-desc"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={tr("Kim jest i czym się zajmuje")}
              aria-label={tr("Kim jest i czym się zajmuje")}
            />

            <div className="nb-grid">
              <div>
                <div className="nb-lab">{tr("Agent")}</div>
                <select
                  className="nb-select"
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
                  className="nb-select"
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
                  className="nb-select"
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
                      {effortLabel(lv)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="nb-lab">{tr("Host")}</div>
                <select className="nb-select" value={host} onChange={(e) => setHost(e.target.value)} aria-label={tr("Host")}>
                  <option value="local">{tr("Ten Mac")}</option>
                  {remoteHosts.map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
              </div>
            </div>

            <div>
              {!showProject ? (
                <button type="button" className="nb-link" onClick={() => setShowProject(true)}>
                  <Plus size={13} /> {tr("Podepnij do projektu")}
                </button>
              ) : (
                <div className="row" style={{ gap: 8 }}>
                  <select className="nb-select grow" value={projectPath} onChange={(e) => setProjectPath(e.target.value)} aria-label={tr("Projekt")}>
                    <option value="">{tr("Bez przypisanego projektu")}</option>
                    {roots.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
                  </select>
                  <button type="button" className="icon-btn" onClick={() => { setProjectPath(""); setShowProject(false); }} aria-label={tr("Odepnij projekt")}>
                    <X size={14} />
                  </button>
                </div>
              )}
            </div>

            {showTemplates && templates.length > 0 && (
              <div className="nb-tpls">
                {templates.filter((t) => t.spec.host === "local").map((t) => (
                  <button key={t.id} type="button" className="nb-tpl-chip" onClick={() => applyTemplate(t.id)}>
                    {t.spec.name}
                  </button>
                ))}
              </div>
            )}

            {error && <p className="t-rose" role="alert" style={{ margin: 0, fontSize: 12 }}>{error}</p>}

            <div className="nb-foot">
              {templates.length > 0 && (
                <button type="button" className="nb-tpl-btn" onClick={() => setShowTemplates((v) => !v)}>
                  <LayoutGrid size={14} /> {tr("Szablon")}
                </button>
              )}
              <button type="button" className="btn-primary" disabled={saving} onClick={() => void submit()}>
                <span>{editing ? tr("Zapisz") : tr("Utwórz")}</span>
                <span className="kbd">⌘↵</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
