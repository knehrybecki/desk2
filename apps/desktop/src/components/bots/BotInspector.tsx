import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Bell,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  FolderOpen,
  Globe,
  Link2,
  Loader2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { Account, Bot, BotReply, BotRun, BotSpec, BotTrigger } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { effortLabel, type Catalog } from "@/lib/chatChoices";
import { describeCron } from "@/lib/routineParser";
import {
  appendBotMemoryBullet,
  extractBotLearnings,
  extractRoutineTask,
  formatMemoryBytes,
  formatNextCronRun,
  isNoActionRun,
  parseBotMemory,
  removeBotMemoryLine,
  runDenied,
  runHeader,
  runReport,
} from "@/lib/botMemory";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { RunDenied } from "./RunCard";
import type { Turn } from "@/lib/chatModel";
import {
  AGENTS,
  baseName,
  botModelsForAgent,
  findBotModelOption,
  fmtDuration,
  fmtRunTime,
  formatBotModelBadge,
  inferEffortFromModelId,
  specOf,
  TRIGGER_LABELS,
  triggerLabel,
} from "@/routes/automationsModel";

export type InspectorTab = "overview" | "routines" | "memory" | "activity";

const ROUTINE_PRESETS = [
  { label: "Co 15 min", cron: "*/15 * * * *" },
  { label: "Co 30 min", cron: "*/30 * * * *" },
  { label: "Co godzinę", cron: "0 * * * *" },
  { label: "Codziennie 8:30", cron: "30 8 * * *" },
  { label: "Dni robocze 9:00", cron: "0 9 * * 1-5" },
];

const ACCESS_LABELS: Record<Bot["permissions"]["mode"], string> = {
  read: "Tylko odczyt",
  ask: "Pytaj o zgodę",
  yolo: "Pełny dostęp",
};

export interface BotInspectorProps {
  bot: Bot;
  runs: BotRun[];
  memory: string;
  memoryLoading: boolean;
  workspaceDir: string;
  turns: readonly Turn[];
  accounts: readonly Account[];
  catalog?: Catalog;
  geminiProgram?: string;
  runningBot: boolean;
  smtpReady: boolean;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onClose: () => void;
  onEdit: (bot: Bot) => void;
  onUpdateSpec: (bot: Bot, next: BotSpec) => Promise<void>;
  onAddSchedule: (bot: Bot, cron: string, task: string) => Promise<void>;
  onRemoveSchedule: (bot: Bot, cron: string) => Promise<void>;
  onTogglePaused: (bot: Bot) => Promise<void>;
  onRunNow: (bot: Bot) => Promise<void>;
  onSaveMemory: (bot: Bot, nextMemory: string) => Promise<void>;
  onOpenBrowser: () => void;
  onOpenWorkspace: (path: string) => void;
  onCopyWebhook: (bot: Bot) => Promise<void>;
  onCopyText: (text: string) => Promise<void>;
  onDiscussRun: (run: BotRun) => void;
  tr: (s: string) => string;
  toast: (s: string) => void;
}

export function BotInspector({
  bot,
  runs,
  memory,
  memoryLoading,
  workspaceDir,
  turns,
  accounts,
  catalog,
  geminiProgram,
  runningBot,
  smtpReady,
  tab,
  onTabChange,
  onClose,
  onEdit,
  onUpdateSpec,
  onAddSchedule,
  onRemoveSchedule,
  onTogglePaused,
  onRunNow,
  onSaveMemory,
  onOpenBrowser,
  onOpenWorkspace,
  onCopyWebhook,
  onCopyText,
  onDiscussRun,
  tr,
  toast,
}: BotInspectorProps) {
  const [addingRoutine, setAddingRoutine] = useState(false);
  const [triggerKind, setTriggerKind] = useState<"schedule" | "webhook" | "event">("schedule");
  const [routineCron, setRoutineCron] = useState(ROUTINE_PRESETS[0].cron);
  const [customCron, setCustomCron] = useState("");
  const [routineTask, setRoutineTask] = useState("");
  const [webhookPath, setWebhookPath] = useState(() =>
    bot.name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "bot",
  );
  const [eventType, setEventType] = useState<"gitPr" | "gitPush" | "fileChange">("gitPr");
  const [eventDetail, setEventDetail] = useState("");

  // Memory editor state
  const [newFact, setNewFact] = useState("");
  const [rawMode, setRawMode] = useState(false);
  const [rawDraft, setRawDraft] = useState(memory);
  const [savingMemory, setSavingMemory] = useState(false);

  // Activity expansion state
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [emailDraft, setEmailDraft] = useState(bot.emailTo || "");

  useEffect(() => {
    setRawDraft(memory);
  }, [memory, bot.id]);

  useEffect(() => {
    setEmailDraft(bot.emailTo || "");
    setExpandedRunId(null);
    setAddingRoutine(false);
  }, [bot.id, bot.emailTo]);

  const schedules = useMemo(
    () => bot.triggers.filter((t): t is Extract<BotTrigger, { kind: "schedule" }> => t.kind === "schedule"),
    [bot.triggers],
  );
  const otherTriggers = useMemo(
    () => bot.triggers.filter((t) => t.kind !== "schedule" && t.kind !== "manual"),
    [bot.triggers],
  );
  const activeRun = runs.find((r) => r.status === "running") ?? null;
  const isBusy = runningBot || Boolean(activeRun);
  const hasAutoTriggers = schedules.length > 0 || otherTriggers.length > 0;
  const isActiveBg = hasAutoTriggers && !bot.paused;

  const modelBadge = formatBotModelBadge(bot, catalog, geminiProgram);
  const agentLabel = AGENTS[bot.agent as keyof typeof AGENTS] ?? bot.agent;
  const effortRaw = bot.effort || inferEffortFromModelId(bot.model);
  const accountLabel = useMemo(() => {
    if (!bot.accountId) return "";
    return accounts.find((a) => a.id === bot.accountId)?.name ?? bot.accountId;
  }, [accounts, bot.accountId]);

  const failoverLabel = useMemo(() => {
    if (bot.agent === "auto") return tr("Auto (wielokontowy)");
    if (bot.fallbackAgent) {
      const fbAgent = AGENTS[bot.fallbackAgent as keyof typeof AGENTS] ?? bot.fallbackAgent;
      const fbText = bot.fallbackModel ? `${fbAgent} · ${bot.fallbackModel}` : fbAgent;
      return bot.autoFailover ? `${fbText} + Auto` : fbText;
    }
    return bot.autoFailover ? tr("Auto (kolejne konto / model)") : tr("Wyłączony");
  }, [bot.agent, bot.autoFailover, bot.fallbackAgent, bot.fallbackModel, tr]);

  const parsedMemory = useMemo(() => parseBotMemory(memory), [memory]);
  const chatLearnings = useMemo(() => extractBotLearnings(turns, memory), [turns, memory]);

  const handleAddTrigger = async () => {
    try {
      if (triggerKind === "schedule") {
        const cron = customCron.trim() || routineCron;
        await onAddSchedule(bot, cron, routineTask);
        setAddingRoutine(false);
        setRoutineTask("");
        setCustomCron("");
        toast(tr("Dodano rutynę · {label}").replace("{label}", describeCron(cron)));
        return;
      }
      let nextTrigger: BotTrigger;
      if (triggerKind === "webhook") {
        const cleanPath = webhookPath.trim().replace(/^\/+/, "");
        if (!cleanPath) {
          toast(tr("Wpisz ścieżkę webhooka."));
          return;
        }
        nextTrigger = { kind: "webhook", path: cleanPath };
      } else if (eventType === "gitPush") {
        nextTrigger = { kind: "gitPush", branch: eventDetail.trim() || null };
      } else if (eventType === "fileChange") {
        nextTrigger = { kind: "fileChange", glob: eventDetail.trim() || "src/**/*" };
      } else {
        nextTrigger = { kind: "gitPr" };
      }
      const others = bot.triggers.filter((t) => t.kind !== "manual" && t.kind !== nextTrigger.kind);
      await onUpdateSpec(bot, { ...specOf(bot), triggers: [...others, nextTrigger], paused: false });
      setAddingRoutine(false);
      setEventDetail("");
      toast(tr("Dodano wyzwalacz · {label}").replace("{label}", triggerLabel(nextTrigger, tr)));
    } catch (e) {
      toast(String(e));
    }
  };

  const handleRemoveOtherTrigger = async (target: BotTrigger) => {
    try {
      const rest = bot.triggers.filter((t) => t !== target);
      await onUpdateSpec(bot, {
        ...specOf(bot),
        triggers: rest.length ? rest : [{ kind: "manual" }],
      });
      toast(tr("Usunięto wyzwalacz."));
    } catch (e) {
      toast(String(e));
    }
  };

  const toggleReplyChannel = async (channel: BotReply) => {
    const has = bot.replies.includes(channel);
    if (channel === "email" && !has && !emailDraft.trim()) {
      toast(tr("Wpisz adres e-mail odbiorcy poniżej, a potem włącz kanał."));
      return;
    }
    const nextReplies = has
      ? bot.replies.filter((r) => r !== channel)
      : [...bot.replies, channel];
    const safeReplies: BotReply[] = nextReplies.length ? nextReplies : ["inApp"];
    try {
      await onUpdateSpec(bot, {
        ...specOf(bot),
        replies: safeReplies,
        emailTo: safeReplies.includes("email") ? emailDraft.trim() || bot.emailTo || null : bot.emailTo ?? null,
      });
    } catch (e) {
      toast(String(e));
    }
  };

  const toggleQuietMode = async () => {
    try {
      await onUpdateSpec(bot, {
        ...specOf(bot),
        quietWhenNoAction: !bot.quietWhenNoAction,
      });
    } catch (e) {
      toast(String(e));
    }
  };

  const handleAddFact = async () => {
    const fact = newFact.trim();
    if (!fact || savingMemory) return;
    const { next, added } = appendBotMemoryBullet(memory, fact);
    if (!added) {
      toast(tr("Taki wpis jest już w pamięci bota."));
      return;
    }
    setSavingMemory(true);
    try {
      await onSaveMemory(bot, next);
      setNewFact("");
      toast(tr("Zapisano w pamięci bota."));
    } catch (e) {
      toast(String(e));
    } finally {
      setSavingMemory(false);
    }
  };

  const handleDeleteFact = async (lineIndex: number) => {
    if (savingMemory) return;
    setSavingMemory(true);
    try {
      await onSaveMemory(bot, removeBotMemoryLine(memory, lineIndex));
    } catch (e) {
      toast(String(e));
    } finally {
      setSavingMemory(false);
    }
  };

  const handleDistillFromChat = async () => {
    if (!chatLearnings.length || savingMemory) {
      toast(tr("Brak nowych wniosków w ostatniej rozmowie."));
      return;
    }
    setSavingMemory(true);
    try {
      let next = memory;
      let count = 0;
      for (const item of chatLearnings) {
        const res = appendBotMemoryBullet(next, item);
        if (res.added) {
          next = res.next;
          count += 1;
        }
      }
      if (count > 0) {
        await onSaveMemory(bot, next);
        toast(tr("Dodano {n} wpisów z czatu do pamięci bota.").replace("{n}", String(count)));
      }
    } catch (e) {
      toast(String(e));
    } finally {
      setSavingMemory(false);
    }
  };

  const handleSaveRawMemory = async () => {
    if (savingMemory) return;
    setSavingMemory(true);
    try {
      await onSaveMemory(bot, rawDraft);
      toast(tr("Zapisano MEMORY.md."));
    } catch (e) {
      toast(String(e));
    } finally {
      setSavingMemory(false);
    }
  };

  const totalTriggers = schedules.length + otherTriggers.length;
  const recentFailed = runs[0]?.status === "failed";

  return (
    <aside className="bots-inspector" aria-label={tr("Inspektor bota")}>
      <div className="between bots-insp-top">
        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className="icon-btn"
            title={tr("Ustawienia bota")}
            aria-label={tr("Ustawienia bota")}
            onClick={() => onEdit(bot)}
          >
            <Settings size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={isBusy}
            title={tr("Uruchom teraz")}
            aria-label={tr("Uruchom teraz")}
            onClick={() => void onRunNow(bot)}
          >
            {isBusy ? <Loader2 size={14} className="bots-spin" /> : <Play size={13} />}
          </button>
        </div>
        <button
          type="button"
          className="icon-btn"
          title={tr("Zamknij panel")}
          aria-label={tr("Zamknij panel")}
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>

      <nav className="bots-insp-tabs" role="tablist" aria-label={tr("Sekcje bota")}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "overview"}
          className="bots-insp-tab"
          onClick={() => onTabChange("overview")}
        >
          <Sparkles size={12} aria-hidden="true" />
          <span>{tr("Przegląd")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "routines"}
          className="bots-insp-tab"
          onClick={() => onTabChange("routines")}
        >
          <Clock size={12} aria-hidden="true" />
          <span>{tr("Rutyny")}</span>
          {totalTriggers > 0 && <span className="bots-insp-tab-badge mono">{totalTriggers}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "memory"}
          className="bots-insp-tab"
          onClick={() => onTabChange("memory")}
        >
          <Brain size={12} aria-hidden="true" />
          <span>{tr("Pamięć")}</span>
          {parsedMemory.items.length > 0 && (
            <span className="bots-insp-tab-badge mono">{parsedMemory.items.length}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "activity"}
          className="bots-insp-tab"
          onClick={() => onTabChange("activity")}
        >
          <Activity size={12} aria-hidden="true" />
          <span>{tr("Logi")}</span>
          {recentFailed && <span className="bots-insp-tab-dot is-err" aria-hidden="true" />}
          {isBusy && <span className="bots-insp-tab-dot is-live" aria-hidden="true" />}
        </button>
      </nav>

      {tab === "overview" && (
        <div className="bots-insp-body stack" style={{ gap: 12 }}>
          <div className="bots-insp-hero">
            <AgentAvatar id={bot.avatar || "bot-blob-yellow"} size="xl" busy={isBusy} />
            <h2 className="bots-insp-name clip">{bot.name}</h2>
            <span
              className="bots-status-pill"
              data-state={isBusy ? "busy" : isActiveBg ? "active" : "idle"}
            >
              {isBusy
                ? tr("Pracuje w tle…")
                : isActiveBg
                  ? tr("Aktywny w tle")
                  : tr("Tryb ręczny / czat")}
            </span>
            <button
              type="button"
              className="bots-model-pill bots-model-pill--btn"
              onClick={() => onEdit(bot)}
              title={tr("Zmień model, konto i zapas bota")}
            >
              <Cpu size={11} aria-hidden="true" />
              <span>{modelBadge}</span>
            </button>
          </div>

          <div className="bots-insp-section">
            <div className="between">
              <span className="bots-insp-lbl">{tr("Instrukcje (Persona)")}</span>
              <button type="button" className="bots-insp-add" onClick={() => onEdit(bot)}>
                <Pencil size={11} /> {tr("Edytuj")}
              </button>
            </div>
            <div className="bots-insp-card">
              <p className="bots-insp-bio">
                {bot.prompt || tr("Brak opisu. Dodaj instrukcję, aby nadać botowi stałą rolę.")}
              </p>
            </div>
          </div>

          <div className="bots-insp-section">
            <span className="bots-insp-lbl">{tr("Silnik i ochrona limitów")}</span>
            <div className="bots-insp-card stack" style={{ gap: 6 }}>
              <div className="bots-insp-kv">
                <span className="muted">{tr("Agent")}</span>
                <span className="clip">{agentLabel}</span>
              </div>
              {accountLabel && (
                <div className="bots-insp-kv">
                  <span className="muted">{tr("Konto")}</span>
                  <span className="clip">{accountLabel}</span>
                </div>
              )}
              <div className="bots-insp-kv">
                <span className="muted">{tr("Model")}</span>
                <span className="clip">
                  {bot.agent === "auto"
                    ? tr("Automatyczny")
                    : bot.model
                      ? (findBotModelOption(botModelsForAgent(bot.agent, catalog, geminiProgram), bot.model)?.name ?? bot.model)
                      : tr("Domyślny agenta")}
                </span>
              </div>
              {effortRaw && bot.agent !== "auto" && (
                <div className="bots-insp-kv">
                  <span className="muted">{tr("Wysiłek")}</span>
                  <span className="clip">{effortLabel(effortRaw)}</span>
                </div>
              )}
              <div className="bots-insp-kv">
                <span className="muted">{tr("Zapas (Failover)")}</span>
                <span className="clip" title={failoverLabel}>{failoverLabel}</span>
              </div>
              <div className="bots-insp-kv">
                <span className="muted">{tr("Uprawnienia")}</span>
                <span className="row" style={{ gap: 4 }}>
                  <Shield size={11} className="muted" aria-hidden="true" />
                  <span>{tr(ACCESS_LABELS[bot.permissions.mode])}</span>
                </span>
              </div>
              <div className="bots-insp-kv">
                <span className="muted">{tr("Przestrzeń")}</span>
                <span className="clip mono" style={{ fontSize: 11 }} title={workspaceDir || bot.projectPath}>
                  {bot.projectPath ? baseName(bot.projectPath) : tr("Prywatny folder bota")}
                </span>
              </div>
            </div>
          </div>

          <div className="bots-insp-section">
            <span className="bots-insp-lbl">{tr("Narzędzia bota")}</span>
            <div className="stack" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn-ghost btn-sm bots-insp-browser-btn"
                onClick={onOpenBrowser}
              >
                <Globe size={13} aria-hidden="true" /> {tr("Przeglądarka bota (osobna sesja)")}
              </button>
              {workspaceDir && (
                <button
                  type="button"
                  className="btn-ghost btn-sm bots-insp-browser-btn"
                  onClick={() => onOpenWorkspace(workspaceDir)}
                >
                  <FolderOpen size={13} aria-hidden="true" /> {tr("Otwórz folder roboczy bota")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === "routines" && (
        <div className="bots-insp-body stack" style={{ gap: 12 }}>
          <div className="bots-insp-section">
            <div className="between">
              <span className="bots-insp-lbl">{tr("Harmonogram i wyzwalacze")}</span>
              <button
                type="button"
                className="bots-insp-add"
                onClick={() => {
                  setAddingRoutine((v) => !v);
                  setRoutineTask("");
                  setCustomCron("");
                }}
              >
                <Plus size={12} /> {tr("Dodaj")}
              </button>
            </div>

            {addingRoutine && (
              <div className="bots-insp-card bots-routine-form">
                <div className="bots-routine-chips">
                  <button
                    type="button"
                    className="bots-routine-chip"
                    aria-pressed={triggerKind === "schedule"}
                    onClick={() => setTriggerKind("schedule")}
                  >
                    {tr("Harmonogram")}
                  </button>
                  <button
                    type="button"
                    className="bots-routine-chip"
                    aria-pressed={triggerKind === "webhook"}
                    onClick={() => setTriggerKind("webhook")}
                  >
                    Webhook
                  </button>
                  {bot.projectPath && (
                    <button
                      type="button"
                      className="bots-routine-chip"
                      aria-pressed={triggerKind === "event"}
                      onClick={() => setTriggerKind("event")}
                    >
                      Git / Pliki
                    </button>
                  )}
                </div>

                {triggerKind === "schedule" && (
                  <>
                    <div className="bots-routine-chips">
                      {ROUTINE_PRESETS.map((p) => (
                        <button
                          key={p.cron}
                          type="button"
                          className="bots-routine-chip"
                          aria-pressed={!customCron && routineCron === p.cron}
                          onClick={() => {
                            setRoutineCron(p.cron);
                            setCustomCron("");
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <input
                      className="bots-routine-input mono"
                      placeholder={tr("Lub własny cron (np. 0 18 * * 1-5)")}
                      value={customCron}
                      onChange={(e) => setCustomCron(e.target.value)}
                    />
                    <input
                      className="bots-routine-input"
                      placeholder={tr("Co ma robić? np. sprawdź nowe zgłoszenia i podsumuj")}
                      value={routineTask}
                      onChange={(e) => setRoutineTask(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleAddTrigger();
                        }
                      }}
                    />
                  </>
                )}

                {triggerKind === "webhook" && (
                  <input
                    className="bots-routine-input mono"
                    placeholder={tr("Ścieżka webhooka, np. raport-crm")}
                    value={webhookPath}
                    onChange={(e) => setWebhookPath(e.target.value)}
                  />
                )}

                {triggerKind === "event" && (
                  <>
                    <div className="bots-routine-chips">
                      {(["gitPr", "gitPush", "fileChange"] as const).map((k) => (
                        <button
                          key={k}
                          type="button"
                          className="bots-routine-chip"
                          aria-pressed={eventType === k}
                          onClick={() => setEventType(k)}
                        >
                          {k === "gitPr" ? "PR otwarty" : k === "gitPush" ? "Git push" : "Zmiana plików"}
                        </button>
                      ))}
                    </div>
                    {eventType !== "gitPr" && (
                      <input
                        className="bots-routine-input mono"
                        placeholder={eventType === "gitPush" ? tr("Gałąź (puste = dowolna)") : "src/**/*"}
                        value={eventDetail}
                        onChange={(e) => setEventDetail(e.target.value)}
                      />
                    )}
                  </>
                )}

                <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setAddingRoutine(false)}>
                    {tr("Anuluj")}
                  </button>
                  <button type="button" className="btn-primary btn-sm" onClick={() => void handleAddTrigger()}>
                    {tr("Zapisz")}
                  </button>
                </div>
              </div>
            )}

            {schedules.length > 0 || otherTriggers.length > 0 ? (
              <div className="bots-insp-routines">
                {schedules.map((sched) => {
                  const taskText = extractRoutineTask(bot.prompt, sched.cron);
                  const nextRun = !bot.paused ? formatNextCronRun(sched.cron) : tr("Wstrzymano");
                  return (
                    <div key={sched.cron} className="bots-insp-card bots-routine-row">
                      <Clock size={14} className="bots-routine-ic" aria-hidden="true" />
                      <div className="bots-routine-meta grow">
                        <strong className="clip" title={taskText || bot.name}>
                          {taskText || describeCron(sched.cron)}
                        </strong>
                        <span className="muted clip">
                          {describeCron(sched.cron)}
                          {nextRun ? ` · ${nextRun}` : ""}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="bots-switch"
                        role="switch"
                        aria-checked={!bot.paused}
                        aria-label={describeCron(sched.cron)}
                        onClick={() => void onTogglePaused(bot)}
                      />
                      <button
                        type="button"
                        className="icon-btn bots-routine-del"
                        title={tr("Usuń rutynę")}
                        aria-label={tr("Usuń rutynę")}
                        onClick={() => void onRemoveSchedule(bot, sched.cron)}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  );
                })}

                {otherTriggers.map((trig, idx) => (
                  <div key={`${trig.kind}-${idx}`} className="bots-insp-card bots-routine-row">
                    <Link2 size={14} className="bots-routine-ic" aria-hidden="true" />
                    <div className="bots-routine-meta grow">
                      <strong className="clip">{triggerLabel(trig, tr)}</strong>
                      {trig.kind === "webhook" && (
                        <button
                          type="button"
                          className="bots-inline-link"
                          onClick={() => void onCopyWebhook(bot)}
                        >
                          <Copy size={10} /> {tr("Kopiuj curl z tokenem")}
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      className="icon-btn bots-routine-del"
                      title={tr("Usuń wyzwalacz")}
                      aria-label={tr("Usuń wyzwalacz")}
                      onClick={() => void handleRemoveOtherTrigger(trig)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              !addingRoutine && (
                <div className="bots-insp-card bots-routine-empty">
                  <span>
                    {tr("Napisz w czacie np. „co 15 minut sprawdzaj nowe PR” albo kliknij „+ Dodaj”, aby uruchamiać bota automatycznie.")}
                  </span>
                </div>
              )
            )}
          </div>

          <div className="bots-insp-section">
            <span className="bots-insp-lbl">{tr("Proaktywność i powiadomienia")}</span>
            <div className="bots-insp-card stack" style={{ gap: 10 }}>
              <div className="between" style={{ gap: 10 }}>
                <div className="stack" style={{ gap: 2 }}>
                  <strong style={{ fontSize: 12}}>{tr("Ciche rutyny")}</strong>
                  <span className="muted" style={{ fontSize: 11, lineHeight: 1.4 }}>
                    {tr("Powiadamiaj tylko gdy bot wykryje zmianę lub sprawę wymagającą uwagi.")}
                  </span>
                </div>
                <button
                  type="button"
                  className="bots-switch"
                  role="switch"
                  aria-checked={Boolean(bot.quietWhenNoAction)}
                  aria-label={tr("Ciche rutyny")}
                  onClick={() => void toggleQuietMode()}
                />
              </div>

              <div className="bots-insp-model-rows">
                <span className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
                  <Bell size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} aria-hidden="true" />
                  {tr("Kanały dostawy wyników")}
                </span>
                <div className="bots-routine-chips">
                  {(
                    [
                      ["inApp", "Desk"],
                      ["notification", "macOS"],
                      ["phonePush", "Telefon"],
                      ["email", "E-mail"],
                      ["call", tr("Dzwoni")],
                    ] as [BotReply, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className="bots-routine-chip"
                      aria-pressed={bot.replies.includes(id)}
                      onClick={() => void toggleReplyChannel(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {(bot.replies.includes("email") || smtpReady) && (
                  <div className="row" style={{ gap: 4, marginTop: 6 }}>
                    <input
                      className="bots-routine-input"
                      placeholder={tr("E-mail odbiorcy raportów…")}
                      value={emailDraft}
                      onChange={(e) => setEmailDraft(e.target.value)}
                      onBlur={() => {
                        if (bot.replies.includes("email") && emailDraft.trim() && emailDraft.trim() !== (bot.emailTo || "")) {
                          void onUpdateSpec(bot, { ...specOf(bot), emailTo: emailDraft.trim() });
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "memory" && (
        <div className="bots-insp-body stack" style={{ gap: 12 }}>
          <div className="between">
            <span className="bots-insp-lbl">MEMORY.md</span>
            <div className="row" style={{ gap: 6 }}>
              <span className="muted mono" style={{ fontSize: 10}}>
                {formatMemoryBytes(parsedMemory.bytes)}
              </span>
              <button
                type="button"
                className="bots-insp-add"
                onClick={() => setRawMode((v) => !v)}
              >
                {rawMode ? tr("Lista") : "Markdown"}
              </button>
            </div>
          </div>

          {!rawMode ? (
            <>
              <div className="bots-mem-add">
                <input
                  className="bots-routine-input grow"
                  placeholder={tr("Dodaj fakt, zasadę lub preferencję…")}
                  value={newFact}
                  disabled={savingMemory || memoryLoading}
                  onChange={(e) => setNewFact(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAddFact();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={savingMemory || !newFact.trim()}
                  onClick={() => void handleAddFact()}
                >
                  <Plus size={12} />
                </button>
              </div>

              {chatLearnings.length > 0 && (
                <button
                  type="button"
                  className="btn-ghost btn-sm bots-insp-browser-btn"
                  disabled={savingMemory}
                  onClick={() => void handleDistillFromChat()}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  {tr("Wyciągnij wnioski z czatu ({n})").replace("{n}", String(chatLearnings.length))}
                </button>
              )}

              {memoryLoading ? (
                <div className="bots-insp-card bots-routine-empty">
                  <Loader2 size={13} className="bots-spin" /> {tr("Wczytuję pamięć bota…")}
                </div>
              ) : parsedMemory.items.length > 0 ? (
                <div className="bots-mem-list">
                  {parsedMemory.items.map((item) => (
                    <div key={item.id} className="bots-insp-card bots-mem-item">
                      <span className="bots-mem-text grow">{item.text}</span>
                      <button
                        type="button"
                        className="icon-btn bots-routine-del"
                        title={tr("Usuń z pamięci")}
                        aria-label={tr("Usuń z pamięci")}
                        disabled={savingMemory}
                        onClick={() => void handleDeleteFact(item.lineIndex)}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="bots-insp-card bots-routine-empty">
                  {tr("Pamięć jest pusta. Napisz w czacie „zapamiętaj: …” albo dodaj fakt powyżej — bot użyje go w rozmowach i rutynach.")}
                </div>
              )}

              {parsedMemory.otherLines.length > 0 && (
                <div className="bots-insp-card bots-routine-empty">
                  {tr("Plik MEMORY.md zawiera też dodatkowe notatki — przełącz na widok Markdown, aby je edytować.")}
                </div>
              )}
            </>
          ) : (
            <div className="bots-insp-card stack" style={{ gap: 8 }}>
              <textarea
                className="bots-mem-raw mono"
                rows={12}
                value={rawDraft}
                onChange={(e) => setRawDraft(e.target.value)}
                placeholder="# Pamięć bota&#10;- Fakt 1&#10;- Preferencja 2"
                aria-label="MEMORY.md"
              />
              <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={savingMemory || rawDraft === memory}
                  onClick={() => setRawDraft(memory)}
                >
                  {tr("Cofnij")}
                </button>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={savingMemory || rawDraft === memory}
                  onClick={() => void handleSaveRawMemory()}
                >
                  <Check size={12} /> {tr("Zapisz")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "activity" && (
        <div className="bots-insp-body stack" style={{ gap: 10 }}>
          <div className="bots-insp-card bots-status-card">
            <div className="between">
              <div>
                <div className="ui-strong" style={{ fontSize: 13 }}>
                  {isBusy ? tr("Uruchomienie w trakcie…") : isActiveBg ? tr("Aktywny w tle") : tr("Uśpiony")}
                </div>
                <div className="muted caption">
                  {runs.length
                    ? tr("Ostatnie uruchomienia: {n}").replace("{n}", String(runs.length))
                    : tr("Brak jeszcze uruchomień")}
                </div>
              </div>
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={isBusy}
                onClick={() => void onRunNow(bot)}
              >
                {isBusy ? <Loader2 size={11} className="bots-spin" /> : <Play size={11} aria-hidden="true" />}
                {tr("Teraz")}
              </button>
            </div>
            {activeRun?.summary && (
              <p className="bots-run-summary" style={{ WebkitLineClamp: 4 }}>
                {activeRun.summary}
              </p>
            )}
          </div>

          {runs.length > 0 ? (
            <div className="bots-runs-list">
              {runs.slice(0, 30).map((run) => {
                const expanded = expandedRunId === run.id;
                const noAction = run.status === "ok" && isNoActionRun(run.summary);
                const denied = runDenied(run);
                // The words of the bot, as in its conversation; the rest is the text of Desk or an error.
                const words = denied ? denied.report : run.status === "ok" ? runReport(run.summary) : "";
                const statusText =
                  run.status === "running"
                    ? tr("W trakcie")
                    : denied
                    ? tr("Brak uprawnień")
                    : run.status === "failed"
                      ? tr("Błąd")
                      : run.status === "skipped"
                        ? tr("Pominięto")
                        : noAction
                          ? tr("Bez zmian")
                          : "OK";
                const triggerText = TRIGGER_LABELS[run.trigger] ?? run.trigger;
                const dur = run.endedMs ? fmtDuration(run.endedMs - run.startedMs) : "";
                return (
                  <div key={run.id} className="bots-insp-card bots-run-card" data-expanded={expanded}>
                    <button
                      type="button"
                      className="bots-run-head"
                      aria-expanded={expanded}
                      onClick={() => setExpandedRunId(expanded ? null : run.id)}
                    >
                      {expanded ? <ChevronDown size={13} className="muted" /> : <ChevronRight size={13} className="muted" />}
                      <span
                        className="bots-run-pill"
                        data-status={noAction ? "quiet" : run.status}
                      >
                        {statusText}
                      </span>
                      <span className="muted clip grow" style={{ fontSize: 11, textAlign: "left" }}>
                        {fmtRunTime(run.startedMs, Date.now(), tr)} · {triggerText}
                      </span>
                      {dur && <span className="muted mono" style={{ fontSize: 10}}>{dur}</span>}
                    </button>

                    {denied && <RunDenied tools={denied.tools} fullAccess={bot.permissions?.mode === "yolo"} />}

                    {!expanded && run.summary && (
                      <div className="bots-run-summary" style={{ marginTop: 4}}>
                        {words ? <RichMarkdown text={words} /> : run.summary}
                      </div>
                    )}

                    {expanded && (
                      <div className="bots-run-body">
                        {words ? (
                          <>
                            {runHeader(run.summary) && <div className="muted caption" style={{ whiteSpace: "pre-wrap" }}>{runHeader(run.summary)}</div>}
                            <div className="bots-run-full bots-run-words"><RichMarkdown text={words} /></div>
                          </>
                        ) : (
                          <pre className="bots-run-full">
                            {run.summary || tr("(Brak treści wyjścia)")}
                          </pre>
                        )}
                        <div className="bots-run-actions">
                          {run.summary && (
                            <>
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => void onCopyText(run.summary)}
                              >
                                <Copy size={11} /> {tr("Kopiuj")}
                              </button>
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => onDiscussRun(run)}
                              >
                                <MessageSquare size={11} /> {tr("Omów w czacie")}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            disabled={isBusy}
                            onClick={() => void onRunNow(bot)}
                          >
                            <RefreshCw size={11} /> {tr("Ponów")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="bots-insp-card bots-routine-empty">
              {tr("Kliknij „Teraz”, aby przetestować uruchomienie bota w tle i zobaczyć pełny log.")}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
