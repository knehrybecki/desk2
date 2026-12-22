import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUp,
  Brain,
  Clock,
  Globe,
  Info,
  LayoutGrid,
  Loader2,
  Paperclip,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { Bot, BotPermissionMode, BotRun, BotSpec, BotTrigger } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { useChats } from "@/state/chats";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ChatPane } from "@/components/chat/ChatPane";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { BotInspector, type InspectorTab } from "@/components/bots/BotInspector";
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
import { keptTurns, reopened } from "@/lib/keptChats";
import {
  appendBotMemoryBullet,
  buildBotSystemContext,
  parseBotMemory,
  parseBotMemoryCommand,
} from "@/lib/botMemory";
import { buildHandoffMessage } from "@/lib/botTeam";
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
const TEAM_CHANNEL_ID = "__bots_team__";
const FULL_ACCESS_KEY = "desk2.bots.fullAccess.v1";
const CHATGPT_DOT_URL = "https://chatgpt.com";

interface QuickBotPreset {
  id: string;
  name: string;
  role: string;
  avatar: string;
  prompt: string;
  cron?: string;
  perm: BotPermissionMode;
  quiet?: boolean;
}

const OPENBOT_QUICK_PRESETS: QuickBotPreset[] = [
  {
    id: "chief-of-staff",
    name: "Szef Sztabu",
    role: "Poranny brief, priorytety i ustalenia",
    avatar: "bot-pet-owl",
    prompt:
      "Jesteś moim Szefem Sztabu. Pilnujesz priorytetów dnia, zbierasz postępy z projektów, nowych PR i zaległych ustaleń. Odpowiadasz krótko, konkretnie w punktach i zapisujesz ważne decyzje w pamięci.",
    cron: "30 8 * * 1-5",
    perm: "read",
    quiet: true,
  },
  {
    id: "researcher",
    name: "Badacz Sieci",
    role: "Monitoring rynku, konkurencji i newsów",
    avatar: "bot-pet-squirrel",
    prompt:
      "Jesteś moim Badaczem Sieci. Monitorujesz wskazane strony, nowości AI, ceny i działania konkurencji (korzystając z własnej przeglądarki bota). Zawsze podajesz źródła i konkretne wnioski do działania.",
    perm: "yolo",
    quiet: true,
  },
  {
    id: "code-reviewer",
    name: "Recenzent Kodu",
    role: "Przegląd zmian, ryzyk i testów",
    avatar: "bot-pet-beaver",
    prompt:
      "Jesteś starszym inżynierem od code review. Czytasz diffy, testy i architekturę, wskazujesz konkretne ryzyka z plikiem i linią oraz proponujesz najprostsze poprawki bez zbędnego lania wody.",
    perm: "read",
    quiet: true,
  },
  {
    id: "ops-assistant",
    name: "Asystent Operacyjny",
    role: "Zadania, notatki, CRM i follow-upy",
    avatar: "bot-blob-blue",
    prompt:
      "Jesteś moim Asystentem Operacyjnym. Pomagasz porządkować zadania, przygotowywać maile, follow-upy, checklisty oraz pilnować terminów. Pamiętasz moje preferencje i styl pracy między rozmowami.",
    perm: "yolo",
  },
];

interface ChatGptDotStatus {
  available: boolean;
  connected: boolean;
  dotId: string | null;
  dotName: string | null;
  accountEmail: string | null;
  transport: string;
  detail: string;
}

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
  const { projects, layout, home, agents, accounts, locked, paletteOpen, runOpen, newProjectOpen } = useDesk();
  const native = isTauriRuntime();

  const { data: rawAutomations = [], isPending: loading } = useQuery({ queryKey: ["automations"], queryFn: api.automationsList });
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

  const roots = useMemo(() => projects.filter((p) => !p.worktreeOf), [projects]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("overview");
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
  const [projectPath, setProjectPath] = useState("");
  const [showAvatars, setShowAvatars] = useState(false);
  const [showProject, setShowProject] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (selectedId === CHATGPT_DOT_ID && hasChatGptDot) return;
    if (selectedId === TEAM_CHANNEL_ID && bots.length > 0) return;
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
  const isTeamSelected = bots.length > 0 && selectedId === TEAM_CHANNEL_ID;
  const activeBot = isDotSelected || isTeamSelected ? null : bots.find((b) => b.id === selectedId) ?? null;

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
    enabled: Boolean(activeBot),
    staleTime: 60_000,
  });

  const activeSchedules = useMemo(
    () => (activeBot ? activeBot.triggers.filter((t): t is Extract<BotTrigger, { kind: "schedule" }> => t.kind === "schedule") : []),
    [activeBot],
  );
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

  const saveRoutines = async (bot: Bot, result: RoutineResult) => {
    if (!result.patch) return;
    await api.automationsUpdate(bot.id, { ...specOf(bot), ...result.patch });
    await qc.invalidateQueries({ queryKey: ["automations"] });
  };
  const saveRoutine = (bot: Bot, cron: string, task = "") => saveRoutines(bot, addRoutine(bot, cron, task));

  const saveBotMemory = async (bot: Bot, nextMemory: string) => {
    await api.automationsSaveMemory(bot.id, nextMemory);
    qc.setQueryData(["automation-memory", bot.id], nextMemory);
  };

  /** Desk manages the bot's routines and MEMORY.md natively; the agent only receives a hidden confirmation note. */
  const handleBotUserMessage = (text: string): Promise<string> | null => {
    if (!activeBot) return null;

    const request = routineRequest(text);
    if (request) {
      const result = applyRoutineRequest(activeBot, request);
      return saveRoutines(activeBot, result).then(() => {
        if (result.patch) {
          setInspectorOpen(true);
          setInspectorTab("routines");
          const message = { added: tr("Dodano rutynę · {label}"), changed: tr("Zmieniono rutynę · {label}"), removed: tr("Usunięto rutynę."), paused: tr("Wstrzymano rutyny bota."), which: "", talk: "" }[result.kind];
          if (message) toast(message.replace("{label}", result.previous ? `${result.previous} → ${result.label}` : result.label));
        }
        return routineNote(result);
      }).catch((e) => {
        toast(String(e));
        return `[Desk: nie udało się zapisać rutyny (${String(e)}). Powiedz o tym właścicielowi. Nie twórz własnej pętli ani crona.]`;
      });
    }

    const memFact = parseBotMemoryCommand(text);
    if (memFact) {
      const { next, added } = appendBotMemoryBullet(activeMemory, memFact);
      return (added ? saveBotMemory(activeBot, next) : Promise.resolve())
        .then(() => {
          if (added) toast(tr("Zapisano w pamięci bota (MEMORY.md)."));
          return `[Desk: zapisano ten fakt w trwałej pamięci bota MEMORY.md („${memFact}”). Będzie dostępny w kolejnych rozmowach i rutynach. Potwierdź krótko właścicielowi.]`;
        })
        .catch((e) => {
          toast(String(e));
          return `[Desk: nie udało się zapisać pamięci (${String(e)}).]`;
        });
    }

    return null;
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

  // Bots saved with "ask" worked without asking when Desk's own default is full access, but said otherwise and their
  // routines could only read. They get what they had in the chat, once: "ask" chosen later stays.
  useEffect(() => {
    if (!native || loading || !layout || localStorage.getItem(FULL_ACCESS_KEY)) return;
    localStorage.setItem(FULL_ACCESS_KEY, "1");
    if (layout.permDefault !== "yolo") return;
    const asking = bots.filter((bot) => bot.permissions.mode === "ask");
    void Promise.all(asking.map(async (bot) => {
      await api.automationsUpdate(bot.id, { ...specOf(bot), permissions: { ...bot.permissions, mode: "yolo" } });
      await store.configure(`bot:${bot.id}`, { perm: "yolo" });
    }))
      .then(() => qc.invalidateQueries({ queryKey: ["automations"] }))
      .catch((e) => {
        localStorage.removeItem(FULL_ACCESS_KEY);
        toast(String(e));
      });
  }, [bots, layout, loading, native, qc, store, toast]);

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

  const copyPlainText = async (text: string) => {
    try {
      if (native) {
        const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
        await writeText(text);
      } else {
        await navigator.clipboard.writeText(text);
      }
      toast(tr("Skopiowano do schowka."));
    } catch (e) {
      toast(String(e));
    }
  };

  // Each bot has one dedicated persistent chat (`bot:<id>`), never shared with Rozmowy and with no tabs.
  const threadId = activeBot ? `bot:${activeBot.id}` : "";
  const activeThread = threads.find((t) => t.meta.id === threadId);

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
    const cwd = activeBot.projectPath || activeWorkspace || cleanDir || home;
    if (!cwd) return; // Wait for real workspace / chatDir / home instead of falling back to a nonexistent path.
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
    const botPerm = activeBot.permissions.mode;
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
          autoFailover: activeBot.autoFailover ?? true,
          botContext: activeBotContext,
          account: activeBot.accountId || undefined,
          perm: botPerm,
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
        autoFailover: activeBot.autoFailover ?? true,
        botContext: activeBotContext,
        account: activeBot.accountId || undefined,
        perm: botPerm,
        sessionId: savedSessionId ?? undefined,
        mirror: false,
      });
    }
  }, [activeBot, activeBotContext, activeThread, activeWorkspace, catalog, cleanDir, geminiProgram, home, roots, store]);

  const discussRunInChat = (run: BotRun) => {
    if (!activeBot || !activeThread) return;
    const msg = `Omówmy wynik uruchomienia (${run.trigger}, status: ${run.status}):\n\n${run.summary.slice(0, 3500)}\n\nCo z tego jest najważniejsze i jakie proponujesz kolejne kroki?`;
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
    setName(preset?.name ?? "");
    setPrompt(preset?.prompt ?? "");
    setAvatar(preset?.avatar ?? BOT_AVATARS[bots.length % BOT_AVATARS.length]);
    setHost("local");
    setAgent(defaultNewAgent);
    setAccountId("");
    setModel("");
    setEffort("");
    setPermMode(preset?.perm ?? "yolo");
    setAutoFailover(true);
    setFallbackAgent("");
    setQuietWhenNoAction(Boolean(preset?.quiet));
    setPendingCron(preset?.cron ?? "");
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
            replies: pendingCron ? ["inApp", "notification"] : ["inApp"],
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
        const wsCwd = targetProject || activeWorkspace || cleanDir || home;
        void store.configure(`bot:${editing.id}`, {
          cwd: wsCwd,
          projectPath: targetProject || null,
          projectName: proj ? proj.name : targetProject ? baseName(targetProject) : "",
          modelIdx: resolved.modelIdx,
          effort: resolved.effort,
          selectedModel: resolved.selectedModel,
          autoModel: resolved.autoModel,
          autoFailover: baseSpec.autoFailover ?? true,
          account: cleanAccountId || undefined,
          perm: permMode,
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
      void store.close(`bot-team:${bot.id}`);
      await qc.invalidateQueries({ queryKey: ["automations"] });
      toast(tr("Usunięto bota · {name}").replace("{name}", bot.name));
    } catch (e) {
      toast(String(e));
    }
  };

  const applyTemplate = (tplId: string) => {
    const quick = OPENBOT_QUICK_PRESETS.find((p) => p.id === tplId);
    if (quick) {
      setName(quick.name);
      setPrompt(quick.prompt);
      setAvatar(quick.avatar);
      setPermMode(quick.perm);
      setQuietWhenNoAction(Boolean(quick.quiet));
      setPendingCron(quick.cron ?? "");
      setShowTemplates(false);
      return;
    }
    const tpl = templates.find((t) => t.id === tplId);
    if (!tpl) return;
    setName(tpl.spec.name);
    setPrompt(tpl.spec.prompt);
    if (tpl.spec.avatar) setAvatar(tpl.spec.avatar);
    // A bot works on its own: only a template that just reads keeps its limit.
    setPermMode(tpl.spec.permissions?.mode === "read" ? "read" : "yolo");
    setQuietWhenNoAction(Boolean(tpl.spec.quietWhenNoAction));
    const sched = tpl.spec.triggers.find((t): t is Extract<BotTrigger, { kind: "schedule" }> => t.kind === "schedule");
    setPendingCron(sched?.cron ?? "");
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
            onClick={() => openCreate()}
            aria-label={tr("Nowy bot")}
            title={tr("Nowy bot")}
          >
            <Plus size={16} />
          </button>
        </header>

        {bots.length >= 4 && (
          <div className="bots-search-wrap">
            <Search size={12} className="muted" aria-hidden="true" />
            <input
              className="bots-search-input"
              value={botFilter}
              onChange={(e) => setBotFilter(e.target.value)}
              placeholder={tr("Szukaj bota…")}
              aria-label={tr("Szukaj bota")}
            />
            {botFilter && (
              <button type="button" className="icon-btn" style={{ width: 18, height: 18 }} onClick={() => setBotFilter("")}>
                <X size={11} />
              </button>
            )}
          </div>
        )}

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

          {bots.length > 0 && (
            <div className="bots-row bots-row--team" data-active={isTeamSelected}>
              <button
                type="button"
                className="bot-item grow"
                aria-current={isTeamSelected ? "true" : undefined}
                onClick={() => setSelectedId(TEAM_CHANNEL_ID)}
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
            const isRunning = liveRunningIds.has(bot.id);
            const hasRoutine = !bot.paused && bot.triggers.some((t) => t.kind !== "manual");
            const badge = formatBotModelBadge(bot, catalog, geminiProgram);
            return (
              <div key={bot.id} className="bots-row" data-active={active}>
                <button
                  type="button"
                  className="bot-item grow"
                  aria-current={active ? "true" : undefined}
                  onClick={() => setSelectedId(bot.id)}
                >
                  <span className="bots-dot-av-wrap">
                    <AgentAvatar id={bot.avatar || "bot-blob-yellow"} size="sm" busy={isRunning} />
                    <span
                      className="bots-state-dot"
                      data-state={isRunning ? "busy" : hasRoutine ? "active" : "idle"}
                      aria-hidden="true"
                    />
                  </span>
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
          />
        ) : isTeamSelected ? (
          <TeamChannelPane
            bots={bots}
            cleanDir={cleanDir}
            home={home}
            catalog={catalog}
            geminiProgram={geminiProgram}
            onSelectBot={(id) => setSelectedId(id)}
            onHandoffToBot={handoffToBot}
          />
        ) : activeBot ? (
          <>
            <header className="pane-bar row between bots-main-head">
              <div className="row" style={{ gap: 10, minWidth: 0 }}>
                <AgentAvatar id={activeBot.avatar || "bot-blob-yellow"} size="sm" busy={activeBotRunning} />
                <div className="stack" style={{ gap: 1, minWidth: 0 }}>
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
                  <span className="muted clip" style={{ fontSize: 11.5 }}>
                    {activeAgentLabel}
                    {activeBot.projectPath ? ` · ${baseName(activeBot.projectPath)}` : ` · ${tr("Prywatna przestrzeń")}`}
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
                  <span>{tr("Przeglądarka")}</span>
                </button>
                <button
                  type="button"
                  className="bots-routines-btn"
                  aria-pressed={inspectorOpen && inspectorTab === "memory"}
                  title={tr("Pamięć długoterminowa bota (MEMORY.md)")}
                  onClick={() => {
                    if (inspectorOpen && inspectorTab === "memory") setInspectorOpen(false);
                    else {
                      setInspectorTab("memory");
                      setInspectorOpen(true);
                    }
                  }}
                >
                  <Brain size={13} aria-hidden="true" />
                  <span>{tr("Pamięć")}</span>
                  {activeMemoryCount > 0 && <span className="bots-routines-count mono">{activeMemoryCount}</span>}
                </button>
                <button
                  type="button"
                  className="bots-routines-btn"
                  aria-pressed={inspectorOpen && inspectorTab === "routines"}
                  title={tr("Rutyny, wyzwalacze i inspektor")}
                  onClick={() => {
                    if (inspectorOpen && inspectorTab === "routines") setInspectorOpen(false);
                    else {
                      setInspectorTab("routines");
                      setInspectorOpen(true);
                    }
                  }}
                >
                  <Clock size={13} aria-hidden="true" />
                  <span>{tr("Rutyny")}</span>
                  {activeSchedules.length > 0 && <span className="bots-routines-count mono">{activeSchedules.length}</span>}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={runningBot || activeBotRunning}
                  title={tr("Uruchom teraz w tle")}
                  aria-label={tr("Uruchom teraz w tle")}
                  onClick={() => void runBotNow(activeBot)}
                >
                  {runningBot || activeBotRunning ? <Loader2 size={14} className="bots-spin" /> : <Play size={14} />}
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
                  onSaveMemory={saveBotMemory}
                  onOpenBrowser={toggleBotBrowser}
                  onOpenWorkspace={(dir) => void api.revealPath(dir).catch((e) => toast(String(e)))}
                  onCopyWebhook={copyBotWebhook}
                  onCopyText={copyPlainText}
                  onDiscussRun={discussRunInChat}
                  tr={tr}
                  toast={toast}
                />
              )}
            </div>
          </>
        ) : (
          <div className="chat-host chat-none">
            <div className="stack pop-in bots-empty bots-empty--wide">
              <AgentAvatar id="bot-pet-owl" size="xl" />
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
                      <strong className="clip" style={{ fontSize: 13 }}>{preset.name}</strong>
                      <span className="muted clip" style={{ fontSize: 11.5 }}>{preset.role}</span>
                    </div>
                  </button>
                ))}
              </div>
              <button type="button" className="btn-primary bots-empty-cta" onClick={() => openCreate()}>
                <Plus size={15} /> {tr("Własny bot od zera")}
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
                <div className="nb-lab">{tr("Uprawnienia")}</div>
                <select
                  className="nb-select"
                  value={permMode}
                  onChange={(e) => setPermMode(e.target.value as BotPermissionMode)}
                  aria-label={tr("Uprawnienia")}
                >
                  <option value="read">{tr("Tylko odczyt (raporty)")}</option>
                  <option value="ask">{tr("Pytaj o zgodę")}</option>
                  <option value="yolo">{tr("Pełny dostęp (autonomiczny)")}</option>
                </select>
              </div>
            </div>

            {agent !== "auto" && (
              <div className="nb-grid">
                {modalAccountsForAgent.length > 1 ? (
                  <div>
                    <div className="nb-lab">{tr("Konto / Profil")}</div>
                    <select
                      className="nb-select"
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
                    <select className="nb-select" value={host} onChange={(e) => setHost(e.target.value)} aria-label={tr("Host")}>
                      <option value="local">{tr("Ten Mac")}</option>
                      {remoteHosts.map((h) => <option key={h} value={h}>{h}</option>)}
                    </select>
                  </div>
                )}
                <div>
                  <div className="nb-lab">{tr("Zapasowy agent przy limicie")}</div>
                  <select
                    className="nb-select"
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
              <label className="bots-check-row">
                <input
                  type="checkbox"
                  checked={autoFailover}
                  onChange={(e) => setAutoFailover(e.target.checked)}
                />
                <span>
                  {tr("Auto-failover przy limicie — automatycznie przełącz na kolejne konto lub dostępny model zamiast przerywać pracę")}
                </span>
              </label>
            )}

            <div>
              {!showProject ? (
                <div className="between" style={{ gap: 8 }}>
                  <button type="button" className="nb-link" onClick={() => setShowProject(true)}>
                    <Plus size={13} /> {tr("Podepnij do projektu")}
                  </button>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {tr("Domyślnie: prywatny folder bota")}
                  </span>
                </div>
              ) : (
                <div className="row" style={{ gap: 8 }}>
                  <select className="nb-select grow" value={projectPath} onChange={(e) => setProjectPath(e.target.value)} aria-label={tr("Projekt")}>
                    <option value="">{tr("Prywatny folder bota (bez projektu)")}</option>
                    {roots.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
                  </select>
                  <button type="button" className="icon-btn" onClick={() => { setProjectPath(""); setShowProject(false); }} aria-label={tr("Odepnij projekt")}>
                    <X size={14} />
                  </button>
                </div>
              )}
            </div>

            {showTemplates && (
              <div className="nb-tpls">
                {OPENBOT_QUICK_PRESETS.map((p) => (
                  <button key={p.id} type="button" className="nb-tpl-chip" onClick={() => applyTemplate(p.id)}>
                    {p.name}
                  </button>
                ))}
                {templates
                  .filter((t) => t.spec.host === "local" && !OPENBOT_QUICK_PRESETS.some((p) => p.id === t.id))
                  .map((t) => (
                    <button key={t.id} type="button" className="nb-tpl-chip" onClick={() => applyTemplate(t.id)}>
                      {t.spec.name}
                    </button>
                  ))}
              </div>
            )}

            {error && <p className="t-rose" role="alert" style={{ margin: 0, fontSize: 12 }}>{error}</p>}

            <div className="nb-foot">
              <button type="button" className="nb-tpl-btn" onClick={() => setShowTemplates((v) => !v)}>
                <LayoutGrid size={14} /> {tr("Szablony")}
              </button>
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
