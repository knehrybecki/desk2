import { type AvatarState, type Bot, type BotPermissionMode, type BotReply, type BotSpec, type BotTemplate, type McpActionLogEntry, type Project } from "@desk2/protocol";
import { DCLogic } from "@/dc/logic";
import {
  AGENTS, EVENTS, FULL_ACCESS, REPLIES, SCHEDULES, botAttentionReason, draftFromSpec, isJob, specFromDraft, triggerLabel, trimMemory, validLimit,
  canReadGitHub, isGitHub, READER_HINT, READER_REQUIRED,
  type BotView, type JobDraft, type JobView,
} from "../automationsModel";
import { mcpLogRows } from "../mcpModel";

interface Props {
  topTabs?: React.ReactNode;
  channelsPanel?: React.ReactNode;
  page?: "jobs" | "bots";
  loading?: boolean;
  loadError?: string;
  runErrors?: Record<string, string>;
  apiAgents?: { id: string; name: string }[];
  projects: Project[];
  jobs: JobView[];
  bots: BotView[];
  templates: BotTemplate[];
  templateError: boolean;
  paired: boolean;
  smtpReady?: boolean;
  grokReady?: boolean;
  hosts?: string[];
  running: Set<string>;
  mcpLog?: McpActionLogEntry[];
  mcpReadTotal?: number;
  actions: {
    runNow(id: string): Promise<void>;
    setPaused(id: string, paused: boolean): Promise<void>;
    memory(id: string): Promise<string>;
    saveMemory(id: string, memory: string): Promise<void>;
    setPrompt(id: string, prompt: string): Promise<void>;
    copyWebhook(id: string): Promise<void>;
    save(spec: BotSpec, id?: string): Promise<void>;
    remove(id: string): Promise<void>;
    chooseProject(): Promise<string | null>;
    retry(): void;
  };
  toast(text: string): void;
  tr(s: string): string;
}

interface Editor {
  open: boolean;
  busy: boolean;
  original: string;
  memory: string;
  soul: string;
}

interface State {
  tab: "jobs" | "bots";
  dialog: boolean;
  editing?: string;
  saving: boolean;
  draft: JobDraft;
  /** The form as it was opened: anything else is unsaved work of the person. */
  opened: JobDraft;
  /** Asks whether to close the form and lose what was typed. */
  asking?: boolean;
  error: string;
  expanded: Record<string, boolean>;
  docs: Record<string, Editor | undefined>;
  log?: JobView["history"][number];
  deleting?: { id: string; name: string };
  showProjectPick?: boolean;
  showTemplatePick?: boolean;
  showAdvanced?: boolean;
  /** The person chose what the bot may do: a template does not change it. */
  modeChosen?: boolean;
}

type Input = { target: { value: string } };

function validCron(value: string) {
  const fields = value.split(/\s+/);
  const ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
  return fields.length === 5 && fields.every((field, i) => field.split(",").every((part) => {
    const parsed = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!parsed || (parsed[3] && Number(parsed[3]) === 0)) return false;
    if (parsed[1] === "*") return !parsed[2];
    const from = Number(parsed[1]), to = Number(parsed[2] || parsed[1]);
    return from >= ranges[i][0] && to <= ranges[i][1] && from <= to;
  }));
}

/** The face of an agent or a bot: it moves only at work, and sleeps when it is paused or waits for the morning. */
const face = (item: JobView | BotView, working: boolean): AvatarState =>
  working ? "working" : item.history[0]?.failed ? "error" : !item.enabled || item.nightStatus ? "asleep" : "idle";

export class Component extends DCLogic<Props, State> {
  state: State = {
    tab: "jobs", dialog: false, saving: false, draft: draftFromSpec(""), opened: draftFromSpec(""), error: "", expanded: {}, docs: {},
  };

  componentDidMount() {
    window.addEventListener("keydown", this.strayKey);
  }

  componentWillUnmount() {
    window.removeEventListener("keydown", this.strayKey);
  }

  /** WebKit does not focus a clicked button: the focus goes to the page behind, and the window never hears its keys. */
  private strayKey = (e: KeyboardEvent) => {
    const scrim = document.querySelector(".desk-auto > .scrim");
    if (!scrim || e.defaultPrevented || !(e.target instanceof Node) || e.target === scrim || !e.target.contains(scrim)) return;
    this.renderVals().dialogKey(e);
  };

  private controls(item: JobView) {
    const { actions, toast, running } = this.props;
    const { id, enabled, name } = item;
    const doc = this.state.docs[id];
    const dirty = doc && (doc.memory !== doc.original || doc.soul !== item.prompt);
    const setDoc = (value?: Editor) => this.setState((s) => ({ docs: { ...s.docs, [id]: value } }));
    const patch = (change: Partial<Editor>) => {
      const current = this.state.docs[id];
      if (current) setDoc({ ...current, ...change });
    };
    return {
      busy: !!doc?.busy,
      running: running.has(id),
      disabled: !item.supported,
      cannotRun: running.has(id) || !item.supported,
      editDisabled: !item.supported || dirty || doc?.busy,
      removeDisabled: running.has(id) || !!dirty || !!doc?.busy,
      remove: () => {
        if (running.has(id) || dirty || doc?.busy) return;
        this.setState({ deleting: { id, name }, error: "" });
      },
      edit: () => {
        setDoc();
        const draft = draftFromSpec(item.projectHint, item.spec);
        this.setState({ dialog: true, draft, opened: draft, asking: false, modeChosen: true, editing: id, error: "" });
      },
      run: async () => {
        try { await actions.runNow(id); } catch (e) { toast(String(e)); }
      },
      copyWebhook: async () => {
        try {
          await actions.copyWebhook(id);
          toast(this.tr("Skopiowano polecenie curl z poufnym tokenem webhooka."));
        } catch (e) { toast(String(e)); }
      },
      toggleHint: this.tr(enabled ? "Wstrzymaj automatyzację" : "Włącz automatyzację"),
      toggle: async () => {
        try {
          await actions.setPaused(id, enabled);
          toast(this.tr(enabled ? "Wstrzymano · {name}" : "Włączono · {name}", { name }));
        } catch (e) { toast(String(e)); }
      },
      open: !!doc?.open,
      soul: doc?.soul ?? item.prompt,
      memory: doc?.memory ?? "",
      memoryLabel: this.tr(doc?.open ? "Ukryj pamięć" : "Pokaż pamięć"),
      saveState: this.tr(dirty ? "Niezapisane zmiany" : "2 pliki"),
      cannotSave: !dirty || doc?.busy || !doc?.soul.trim(),
      toggleMemory: async () => {
        if (doc?.open || dirty) return patch({ open: !doc?.open });
        setDoc({ open: false, busy: true, original: "", memory: "", soul: item.prompt });
        try {
          const memory = await actions.memory(id);
          patch({ open: true, busy: false, original: memory, memory });
        } catch (e) { setDoc(); toast(String(e)); }
      },
      typeSoul: (e: Input) => patch({ soul: e.target.value }),
      typeMemory: (e: Input) => patch({ memory: e.target.value }),
      cancel: () => setDoc(),
      save: async () => {
        if (!doc || doc.busy) return;
        patch({ busy: true });
        try {
          if (doc.memory !== doc.original) {
            const { text, trimmed } = trimMemory(doc.memory);
            await actions.saveMemory(id, text);
            patch({ original: text, memory: text });
            if (trimmed) toast(this.tr("MEMORY.md przycięto do 64 KB (usunięto najstarszą część)."));
          }
          if (doc.soul !== item.prompt) await actions.setPrompt(id, doc.soul);
          toast(this.tr("Zapisano SOUL.md i MEMORY.md · {name}", { name }));
        } catch (e) { toast(String(e)); }
        finally { patch({ busy: false }); }
      },
    };
  }

  renderVals() {
    const { actions, projects, toast, paired } = this.props;
    const templates = this.props.templates || [];
    const { draft, editing, tab, expanded, error, dialog, saving, log, deleting, showProjectPick, showTemplatePick, showAdvanced, asking } = this.state;
    const showJobs = (this.props.page ?? tab) === "jobs";
    const statusOf = (record: JobView["history"][number]) =>
      this.tr(record.skipped ? "Pominięto" : record.failed ? "Błąd" : "Gotowe");
    const jobs = (this.props.jobs || []).map((job) => {
      const controls = this.controls(job);
      const live = controls.running;
      const last = job.history[0];
      const historyError = this.props.runErrors?.[job.id] || "";
      const attention = botAttentionReason(job.spec as Bot);
      const status = !job.supported ? this.tr("Nieobsługiwane") : live ? this.tr("W toku")
        : attention ? this.tr(attention.canResume ? "Wstrzymany" : "Czeka na zapas")
        : job.nightStatus ? job.nightStatus : last ? statusOf(last) : this.tr(!job.enabled ? "Wstrzymano" : job.spec.triggers.some((t) => t.kind === "schedule") ? "W kolejce"
          : isJob(job.spec) ? "Gotowa" : "Nasłuchuje");
      return {
        ...job, ...controls, live, ready: !live, status,
        attentionText: attention ? this.tr(attention.text) : "",
        attentionClass: attention?.tone === "rose" ? "t-rose" : "muted",
        canResume: Boolean(attention?.canResume),
        resume: () => void actions.setPaused(job.id, false),
        avatarState: face(job, live),
        lastTime: live ? this.tr("Teraz") : last?.time ?? this.tr("Pierwszy start"),
        agentName: AGENTS[job.agent as keyof typeof AGENTS] ?? job.agent,
        triggerInfo: job.webhookUrl || job.cron, expanded: !!expanded[job.id], noRuns: !last && !historyError, historyError,
        // Green is work that goes on (docs/UI.md); what is finished is quiet.
        statusClass: live ? "badge--emerald" : attention?.tone === "rose" ? "badge--rose" : attention?.tone === "amber" ? "badge--amber" : !job.nightStatus && last?.failed ? "badge--rose" : "",
        dot: live ? "dot--emerald is-work" : attention?.tone === "rose" || last?.failed ? "dot--rose is-bad" : "",
        history: job.history.map((record) => ({
          ...record, status: statusOf(record), tone: record.skipped ? "muted" : record.failed ? "t-rose" : "",
          openLog: () => this.setState({ log: record }),
        })),
        toggleHistory: () => this.setState((s) => ({ expanded: { ...s.expanded, [job.id]: !s.expanded[job.id] } })),
      };
    });
    const bots = (this.props.bots || []).map((bot) => {
      const controls = this.controls(bot);
      const last = bot.history[0];
      const historyError = this.props.runErrors?.[bot.id] || "";
      const idle = !isJob(bot.spec) ? "Nasłuchuje"
        : bot.spec.triggers.some((trigger) => trigger.kind === "schedule") ? "W kolejce" : "Gotowy";
      return {
        ...bot, ...controls,
        avatarState: face(bot, controls.running),
        historyError, last: historyError ? this.tr("Nie udało się odczytać historii.") : bot.last,
        status: this.tr(!bot.supported ? "Nieobsługiwane" : controls.running ? "W toku" : bot.nightStatus ? bot.nightStatus : bot.enabled ? idle : "Wstrzymano"),
        dot: controls.running ? "dot--emerald is-work" : last?.failed ? "dot--rose is-bad" : "",
        channels: bot.channels.map((name) => ({ name })),
        openLog: () => this.setState({ log: bot.history[0] }),
        expanded: !!expanded[bot.id], noRuns: !bot.history.length && !historyError,
        history: bot.history.map((record) => ({
          ...record, status: statusOf(record),
          tone: record.skipped ? "muted" : record.failed ? "t-rose" : "",
          openLog: () => this.setState({ log: record }),
        })),
        toggleHistory: () => this.setState((s) => ({ expanded: { ...s.expanded, [bot.id]: !s.expanded[bot.id] } })),
      };
    });
    const visible = showJobs ? jobs : bots;
    const enabled = visible.filter((item) => item.enabled).length;
    const projectList = projects || [];
    const projectOptions = projectList.map((p) => ({
      id: p.path, name: projectList.some((q) => q.path !== p.path && q.name === p.name) ? p.path : p.name,
    }));
    if (draft.project && !projectOptions.some((p) => p.id === draft.project)) {
      projectOptions.push({ id: draft.project, name: draft.project });
    }
    const change = (patch: Partial<JobDraft>) => this.setState((s) => ({ draft: { ...s.draft, ...patch }, error: "", asking: false }));
    const closeDialog = () => {
      if (!this.state.saving) {
        this.setState({ dialog: false, editing: undefined, log: undefined, deleting: undefined, asking: false, error: "", showProjectPick: false, showTemplatePick: false, showAdvanced: false });
      }
    };
    const leaveDialog = () => {
      if (dialog && JSON.stringify(draft) !== JSON.stringify(this.state.opened)) this.setState({ asking: true });
      else closeDialog();
    };
    const preset = SCHEDULES[draft.preset];
    const timed = draft.kind === "schedule";
    const github = draft.kind === "gitPr" || draft.kind === "gitIssue" || draft.kind === "testResult";
    const custom = timed && !preset.cron;
    const channels = (Object.keys(REPLIES) as BotReply[]).map((id) => {
      const disabled = id === "phonePush" && !paired;
      const checked = !disabled && draft.replies.includes(id);
      return {
        id, name: this.tr(REPLIES[id]), disabled, checked,
        toggle: () => change({ replies: checked ? draft.replies.filter((r) => r !== id) : [...draft.replies, id] }),
      };
    });
    const additionalTriggers = draft.additional
      .filter((t) => t.kind !== draft.kind || t.kind === "testResult" || t.kind === "gitIssue")
      .map((t) => ({
        label: triggerLabel(t, (s) => this.tr(s)),
        remove: () => change({ additional: draft.additional.filter((x) => x !== t) }),
      }));
    const mcpRows = mcpLogRows(this.props.mcpLog || [], (text) => this.tr(text));
    const mcpReadTotal = Number(this.props.mcpReadTotal || 0);
    return {
      jobs, bots, showJobs, showBots: !showJobs, jobCount: jobs.length, botCount: bots.length,
      topTabs: this.props.topTabs,
      channelsPanel: this.props.channelsPanel,
      pageTitle: this.tr(this.props.page ? (showJobs ? "Automatyzacje" : "Boty") : "Automatyzacje i boty"),
      addLabel: this.tr(showJobs ? "Nowa automatyzacja" : "Nowy bot"),
      legacyTabs: !this.props.page, hasItems: visible.length > 0, hasJobs: showJobs && jobs.length > 0,
      loading: !!this.props.loading, loadError: this.props.loadError || "",
      empty: !this.props.loading && !this.props.loadError && !visible.length,
      emptyText: this.tr(showJobs ? "Nie masz jeszcze automatyzacji." : "Nie masz jeszcze botów."),
      retry: () => actions.retry(),
      additionalTriggers, hasAdditional: additionalTriggers.length > 0,
      mcpRows, mcpLogCount: mcpRows.length, hasMcpLog: mcpRows.length > 0, noMcpLog: mcpRows.length === 0,
      mcpReadTotal, hasMcpReads: mcpReadTotal > 0,
      enabledCount: this.tr("{n} z {total}", { n: enabled, total: visible.length }), countDot: enabled ? "dot--emerald" : "",
      jobsTab: () => this.setState({ tab: "jobs" }), botsTab: () => this.setState({ tab: "bots" }),
      feed: bots.filter((b) => b.history.length),
      projectOptions, channels, noPhone: !paired, paired, templateError: this.props.templateError,
      newJob: () => {
        const next = draftFromSpec(projectList[0]?.path ?? "");
        if (!showJobs) next.kind = "manual";
        this.setState({ draft: next, opened: next, asking: false, modeChosen: false, dialog: true, editing: undefined, error: "", showProjectPick: false, showTemplatePick: false, showAdvanced: showJobs });
      },
      isBotDialog: !showJobs,
      isJobDialog: showJobs,
      botAvatarPreview: "bot-blob-orange",
      showProjectPick: !!showProjectPick,
      toggleProjectPick: () => this.setState((s) => ({ showProjectPick: !s.showProjectPick })),
      linkedProjectLabel: draft.project
        ? (projectOptions.find((p) => p.id === draft.project)?.name ?? draft.project.split(/[\\/]/).pop() ?? draft.project)
        : "",
      hasLinkedProject: !!draft.project,
      noLinkedProject: !draft.project,
      showTemplatePick: !!showTemplatePick,
      toggleTemplatePick: () => this.setState((s) => ({ showTemplatePick: !s.showTemplatePick })),
      showAdvanced: !!showAdvanced || showJobs,
      hideAdvanced: !(!!showAdvanced || showJobs),
      toggleAdvanced: () => this.setState((s) => ({ showAdvanced: !s.showAdvanced })),
      dialog, draft, saving, log, deleting, modal: dialog || !!log || !!deleting, error, hasError: !!error, closeDialog, leaveDialog,
      asking: !!asking, notAsking: !asking, keepEditing: () => this.setState({ asking: false }),
      title: this.tr(showJobs ? (editing ? "Edytuj automatyzację" : "Nowa automatyzacja") : (editing ? "Edytuj bota" : "Nowy bot")),
      saveBtnLabel: this.tr(editing ? "Zapisz" : "Utwórz"),
      removeTitle: this.tr(showJobs ? "Usunąć automatyzację?" : "Usunąć bota?"),
      removeText: this.tr(showJobs ? "Usuniesz też jej historię uruchomień i MEMORY.md. Tej operacji nie można cofnąć." : "Usuniesz też jego historię uruchomień i MEMORY.md. Tej operacji nie można cofnąć."),
      removeLabel: this.tr(showJobs ? "Usuń automatyzację" : "Usuń bota"),
      confirmRemove: async () => {
        if (!deleting || this.state.saving) return;
        this.setState({ saving: true, error: "" });
        try {
          await actions.remove(deleting.id);
          this.setState({ deleting: undefined });
          toast(this.tr(showJobs ? "Usunięto automatyzację · {name}" : "Usunięto bota · {name}", { name: deleting.name }));
        } catch (e) { this.setState({ error: String(e) }); }
        finally { this.setState({ saving: false }); }
      },
      stop: (e: Event) => e.stopPropagation(),
      dialogKey: (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          if (asking) this.setState({ asking: false });
          else leaveDialog();
        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && dialog && !asking) {
          e.preventDefault();
          void this.renderVals().saveJob();
        }
      },
      templates: templates.filter((t) => t.spec.host === "local").map((t) => ({ id: t.id, name: this.tr(t.spec.name) })),
      pickTemplate: (e: Input) => {
        const template = templates.find((t) => t.id === e.target.value);
        const next = draftFromSpec(draft.project, template?.spec, template?.id);
        // Full access until the person chooses something else, whatever the template says.
        const permissions = this.state.modeChosen ? draft.permissions : FULL_ACCESS;
        change({ ...next, permissions, paused: draft.paused });
      },
      agents: [...Object.entries(AGENTS).map(([id, name]) => ({ id, name })), ...(this.props.apiAgents ?? [])],
      pickProject: (e: Input) => change({ project: e.target.value }),
      chooseProject: async () => {
        try {
          const path = await actions.chooseProject();
          if (path) change({ project: path });
        } catch (e) { this.setState({ error: String(e) }); }
      },
      typeModel: (e: Input) => change({ model: e.target.value }),
      typeEffort: (e: Input) => change({ effort: e.target.value }),
      typeBudget: (e: Input) => change({ tokenBudget: e.target.value }),
      pickAgent: (e: Input) => change({ agent: e.target.value, accountId: "", reviewWithGrok: e.target.value === "claude" && draft.reviewWithGrok }),
      toggleReview: () => change({ reviewWithGrok: !draft.reviewWithGrok }),
      reviewDisabled: draft.agent !== "claude",
      typeEmail: (e: Input) => change({ emailTo: e.target.value }),
      emailSelected: draft.replies.includes("email"),
      emailNotReady: !this.props.smtpReady,
      remoteHosts: this.props.hosts || [],
      remoteSelected: draft.host !== "local", localSelected: draft.host === "local",
      pickHost: (e: Input) => change({
        host: e.target.value, remoteReport: false,
        // A server only gives a report. That is its rule and not a choice, so it ends when the work comes back here.
        ...(e.target.value !== "local" ? { agent: "claude", permissions: { mode: "read", allowedTools: [] } as const, kind: "manual", additional: [] }
          : this.state.modeChosen ? {} : { permissions: FULL_ACCESS }),
      }),
      toggleRemote: () => change({ remoteReport: !draft.remoteReport }),
      pickMode: (e: Input) => {
        this.setState({ modeChosen: true });
        change({ permissions: { ...draft.permissions, mode: e.target.value as BotPermissionMode } });
      },
      typeName: (e: Input) => change({ name: e.target.value }),
      typePrompt: (e: Input) => change({ prompt: e.target.value }),
      typeCron: (e: Input) => change({ cron: e.target.value }),
      typeLimit: (e: Input) => change({ dailyLimit: e.target.value }),
      typeReserve: (e: Input) => {
        const n = Number(e.target.value);
        change({ minLimitReservePct: Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0 });
      },
      toggleStopEmpty: () => change({ stopAfterEmptyRuns: !draft.stopAfterEmptyRuns }),
      noLimitAgent: draft.agent !== "claude" && draft.agent !== "codex" && draft.agent !== "auto",
      typeGlob: (e: Input) => change({ glob: e.target.value }),
      typePath: (e: Input) => change({ path: e.target.value }),
      typeBranch: (e: Input) => change({ branch: e.target.value }),
      typeIssueLabel: (e: Input) => change({ issueLabel: e.target.value }),
      pickResult: (e: Input) => change({ failuresOnly: e.target.value !== "all" }),
      testResult: draft.kind === "testResult", resultMode: draft.failuresOnly ? "failed" : "all",
      hasBranch: draft.kind === "gitPush" || draft.kind === "testResult",
      gitIssue: draft.kind === "gitIssue", github, readerHint: this.tr(canReadGitHub(draft.agent) ? READER_HINT : READER_REQUIRED),
      timed, manual: draft.kind === "manual", eventBased: draft.kind in EVENTS,
      fileChange: draft.kind === "fileChange", webhook: draft.kind === "webhook",
      gitPush: draft.kind === "gitPush", gitPr: draft.kind === "gitPr",
      custom, showCron: timed && !custom, presetCron: preset.cron,
      timedTrigger: () => change({
        kind: "schedule",
        additional: draft.additional.filter((t) => !(t.kind in EVENTS)),
      }),
      manualTrigger: () => change({ kind: "manual" }),
      eventTrigger: () => { if (!(draft.kind in EVENTS)) change({ kind: "gitPr" }); },
      presets: SCHEDULES.map((item, i) => ({ name: this.tr(item.name), selected: i === draft.preset, pick: () => change({ preset: i }) })),
      events: (Object.keys(EVENTS) as (keyof typeof EVENTS)[]).map((kind) => ({
        name: this.tr(EVENTS[kind]), selected: kind === draft.kind, pick: () => change({ kind }),
      })),
      saveJob: async () => {
        if (this.state.saving) return;
        const fail = (message: string) => this.setState({ error: this.tr(message) });
        if (!draft.name.trim() || !draft.prompt.trim()) return fail("Wpisz nazwę i polecenie dla agenta.");
        if (!draft.project) return fail("Wybierz folder projektu.");
        if ((github || draft.additional.some(isGitHub)) && !canReadGitHub(draft.agent)) return fail(READER_REQUIRED);
        if (custom && !validCron(draft.cron.trim())) return fail("Sprawdź pięć pól cron, np. 0 9 * * 1-5.");
        if (!validLimit(draft.dailyLimit)) return fail("Wpisz dodatnią liczbę całkowitą lub zostaw puste pole.");
        if (draft.kind === "fileChange" && !draft.glob.trim()) return fail("Podaj wzorzec względem folderu projektu.");
        if (draft.kind === "webhook" && !draft.path.trim()) return fail("Podaj ścieżkę webhooka.");
        const replies = channels.filter((c) => c.checked).map((c) => c.id);
        if (!replies.length) return fail("Wybierz co najmniej jeden kanał odpowiedzi.");
        if (replies.includes("email") && (!this.props.smtpReady || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(draft.emailTo))) return fail("Skonfiguruj SMTP i wpisz adres odbiorcy.");
        if (draft.reviewWithGrok && (!this.props.grokReady || draft.agent !== "claude")) return fail("Skonfiguruj klucz xAI i model Grok.");
        if (draft.host !== "local" && (!draft.remoteReport || draft.permissions.mode !== "read" || draft.agent !== "claude" || !this.props.hosts?.includes(draft.host) || !draft.project.startsWith("/") || (draft.kind !== "manual" && draft.kind !== "schedule"))) return fail("Potwierdź odczytowy raport SSH i wybierz Tylko odczyt.");
        const spec = specFromDraft({ ...draft, replies });
        this.setState({ saving: true });
        try {
          await actions.save(spec, editing);
          this.setState({ dialog: false, editing: undefined, error: "", tab: isJob(spec) ? "jobs" : "bots" });
          toast(this.tr(showJobs ? "Zapisano automatyzację · {name}" : "Zapisano bota · {name}", { name: spec.name }));
        } catch (e) { this.setState({ error: String(e) }); }
        finally { this.setState({ saving: false }); }
      },
    };
  }
}
