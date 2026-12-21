import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Clock, LayoutGrid, Pencil, Play, Plus, Settings, Trash2, X } from "lucide-react";
import type { Bot, BotSpec, BotTrigger } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useDesk } from "@/state/deskContext";
import { useChats } from "@/state/chats";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ChatPane } from "@/components/chat/ChatPane";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import { emptyChat } from "@/lib/chatModel";
import { describeCron, parseRoutineFromMessage } from "@/lib/routineParser";
import { AGENTS, baseName, draftFromSpec, fmtRunTime, isPersonalBot, specFromDraft, specOf } from "./automationsModel";
import "./bots.css";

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

function agentModelIdx(agent: string): number {
  const idx = CHAT_MODELS.findIndex((m) => m.agent === agent);
  return idx >= 0 ? idx : 0;
}

/** Clean Rozmowa-style Bot workspace: left list of your bots + "+" quick-create modal + live bot chat on the right. */
export function BotsView() {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { store, threads } = useChats();
  const { projects, layout, home } = useDesk();
  const native = isTauriRuntime();

  const { data: rawAutomations = [], isPending: loading } = useQuery({ queryKey: ["automations"], queryFn: api.automationsList });
  // Only show personal bots (not scheduled Automatyzacje jobs) so Boty and Automatyzacje never duplicate.
  const bots = useMemo(() => rawAutomations.filter(isPersonalBot), [rawAutomations]);
  const { data: templates = [] } = useQuery({ queryKey: ["automation-templates"], queryFn: api.automationsTemplates });
  const { data: channels } = useQuery({ queryKey: ["automation-channels"], queryFn: api.automationsChannels });
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });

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
  const [projectPath, setProjectPath] = useState("");
  const [showAvatars, setShowAvatars] = useState(false);
  const [showProject, setShowProject] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (bots.length && !bots.some((b) => b.id === selectedId)) {
      setSelectedId(bots[0].id);
    } else if (!bots.length && selectedId) {
      setSelectedId("");
    }
  }, [bots, selectedId]);

  const activeBot = bots.find((b) => b.id === selectedId) ?? null;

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

  const saveRoutine = async (bot: Bot, cron: string, task?: string) => {
    const existing = bot.triggers.filter((t) => t.kind !== "manual");
    const hasCron = existing.some((t) => t.kind === "schedule" && t.cron === cron);
    const triggers: BotTrigger[] = hasCron ? existing : [...existing, { kind: "schedule", cron }];
    const cleanTask = task?.trim();
    const nextPrompt =
      cleanTask && !bot.prompt.toLowerCase().includes(cleanTask.toLowerCase())
        ? bot.prompt && bot.prompt !== bot.name
          ? `${bot.prompt}\n\nRutyna (${describeCron(cron)}): ${cleanTask}`
          : cleanTask
        : bot.prompt || cleanTask || bot.name;
    const spec: BotSpec = {
      ...specOf(bot),
      prompt: nextPrompt,
      triggers,
      paused: false,
    };
    await api.automationsUpdate(bot.id, spec);
    await qc.invalidateQueries({ queryKey: ["automations"] });
  };

  const handleBotUserMessage = (text: string) => {
    if (!activeBot) return;
    const parsed = parseRoutineFromMessage(text);
    if (!parsed) return;
    void saveRoutine(activeBot, parsed.cron, parsed.task)
      .then(() => {
        setInspectorOpen(true);
        toast(tr("Dodano rutynę · {label}").replace("{label}", parsed.label));
      })
      .catch((e) => toast(String(e)));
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
      const rest = bot.triggers.filter((t) => !(t.kind === "schedule" && t.cron === cron));
      const triggers: BotTrigger[] = rest.length ? rest : [{ kind: "manual" }];
      await api.automationsUpdate(bot.id, { ...specOf(bot), triggers });
      await qc.invalidateQueries({ queryKey: ["automations"] });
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
  useEffect(() => {
    if (!activeBot || !activeThread) return;
    const key = `desk2.bot.chat.${activeBot.id}`;
    try {
      const payload = {
        sessionId: activeThread.chat.sessionId,
        turns: activeThread.chat.turns.slice(-60),
      };
      localStorage.setItem(key, JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  }, [activeBot, activeThread]);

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
    if (savedTurns.length > 0) {
      store.seed(
        {
          id,
          title: activeBot.name,
          cwd,
          projectPath: proj ? proj.path : activeBot.projectPath || null,
          projectName: proj ? proj.name : activeBot.projectPath ? baseName(activeBot.projectPath) : "",
          modelIdx: agentModelIdx(activeBot.agent),
          effort: 2,
          perm: layout?.permDefault === "yolo" ? "yolo" : "ask",
          started: false,
          createdAt: Date.now(),
          tile: null,
          mirror: false,
          disabledMcp: [],
        },
        {
          ...emptyChat(),
          turns: savedTurns,
          sessionId: savedSessionId,
        },
      );
    } else {
      store.create({
        id,
        title: activeBot.name,
        cwd,
        projectPath: proj ? proj.path : activeBot.projectPath || null,
        projectName: proj ? proj.name : activeBot.projectPath ? baseName(activeBot.projectPath) : "",
        modelIdx: agentModelIdx(activeBot.agent),
        perm: layout?.permDefault === "yolo" ? "yolo" : "ask",
        sessionId: savedSessionId ?? undefined,
        mirror: false,
      });
    }
  }, [activeBot, activeThread, cleanDir, home, layout?.permDefault, roots, store]);

  const openCreate = () => {
    setEditing(null);
    setName("");
    setPrompt("");
    setAvatar(BOT_AVATARS[bots.length % BOT_AVATARS.length]);
    setHost("local");
    setAgent("claude");
    setProjectPath("");
    setShowAvatars(false);
    setShowProject(false);
    setShowTemplates(false);
    setError("");
    setModalOpen(true);
  };

  const openEdit = (bot: Bot) => {
    setEditing(bot);
    setName(bot.name);
    setPrompt(bot.prompt);
    setAvatar(bot.avatar || BOT_AVATARS[0]);
    setHost(bot.host || "local");
    setAgent(bot.agent || "claude");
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
    const baseSpec: BotSpec = editing
      ? {
          ...specOf(editing),
          name: name.trim(),
          prompt: prompt.trim() || name.trim(),
          avatar,
          host,
          agent,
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
        void store.configure(`bot:${editing.id}`, {
          cwd: targetProject || cleanDir || "/tmp/desk-chat",
          projectPath: targetProject || null,
          projectName: proj ? proj.name : targetProject ? baseName(targetProject) : "",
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
    if (tpl.spec.agent) setAgent(tpl.spec.agent);
    setShowTemplates(false);
  };

  const remoteHosts = channels?.hosts ?? [];

  return (
    <div className="scr stage-bg dc-talk bots-workspace" style={{ flexDirection: "row", overflow: "hidden" }}>
      <aside className="threads rail-bg bots-side" aria-label={tr("Boty")}>
        <header className="bots-side-head between">
          <div className="row" style={{ gap: 8 }}>
            <span className="bots-side-title">{tr("Boty")}</span>
            <span className="badge mono">{bots.length}</span>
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
          {loading && <p className="muted bots-hint">{tr("Wczytuję boty…")}</p>}
          {!loading && !bots.length && (
            <p className="muted bots-hint">{tr("Kliknij +, aby dodać pierwszego bota.")}</p>
          )}
          {bots.map((bot) => {
            const active = bot.id === selectedId;
            const hasRoutine = !bot.paused && bot.triggers.some((t) => t.kind === "schedule");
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
                      {AGENTS[bot.agent as keyof typeof AGENTS] ?? bot.agent}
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

      <section className="sheet grow bots-main" aria-label={activeBot ? activeBot.name : tr("Boty")}>
        {activeBot ? (
          <>
            <header className="pane-bar row between bots-main-head">
              <div className="row" style={{ gap: 10, minWidth: 0 }}>
                <AgentAvatar id={activeBot.avatar || "bot-blob-yellow"} size="sm" />
                <div className="stack" style={{ gap: 1, minWidth: 0 }}>
                  <span className="ui-strong clip">{activeBot.name}</span>
                  <span className="muted clip" style={{ fontSize: 11.5 }}>
                    {AGENTS[activeBot.agent as keyof typeof AGENTS] ?? activeBot.agent}
                    {activeBot.projectPath ? ` · ${baseName(activeBot.projectPath)}` : ""}
                  </span>
                </div>
              </div>
              <div className="row" style={{ gap: 4, flex: "none" }}>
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
                      {AGENTS[activeBot.agent as keyof typeof AGENTS] ?? activeBot.agent}
                      {activeBot.projectPath ? ` · ${baseName(activeBot.projectPath)}` : ""}
                    </span>
                  </div>

                  <div className="bots-insp-section">
                    <span className="bots-insp-lbl">{tr("Informacje")}</span>
                    <div className="bots-insp-card">
                      <p className="bots-insp-bio">{activeBot.prompt || tr("Brak opisu. Kliknij ustawienia, aby dodać instrukcję.")}</p>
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
                <div className="nb-lab">{tr("Host")}</div>
                <select className="nb-select" value={host} onChange={(e) => setHost(e.target.value)} aria-label={tr("Host")}>
                  <option value="local">{tr("Ten Mac")}</option>
                  {remoteHosts.map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
              </div>
              <div>
                <div className="nb-lab">{tr("Agent")}</div>
                <select className="nb-select" value={agent} onChange={(e) => setAgent(e.target.value)} aria-label={tr("Agent")}>
                  {Object.entries(AGENTS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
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
              <button type="button" className="btn-primary" disabled={saving || !native && false} onClick={() => void submit()}>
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
