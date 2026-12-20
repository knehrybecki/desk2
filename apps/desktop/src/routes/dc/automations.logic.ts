import type { BotPermissionMode, BotReply, BotSpec, BotTemplate, McpActionLogEntry, Project } from "@desk2/protocol";
import { DCLogic } from "@/dc/logic";
import {
  AGENTS, EVENTS, REPLIES, SCHEDULES, draftFromSpec, isJob, specFromDraft, triggerLabel, trimMemory, validLimit,
  type BotView, type JobDraft, type JobView,
} from "../automationsModel";
import { mcpLogRows } from "../mcpModel";

interface Props {
  projects: Project[];
  jobs: JobView[];
  bots: BotView[];
  templates: BotTemplate[];
  templateError: boolean;
  paired: boolean;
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
  error: string;
  expanded: Record<string, boolean>;
  docs: Record<string, Editor | undefined>;
  log?: JobView["history"][number];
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

export class Component extends DCLogic<Props, State> {
  state: State = {
    tab: "jobs", dialog: false, saving: false, draft: draftFromSpec(""), error: "", expanded: {}, docs: {},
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
      edit: () => {
        setDoc();
        this.setState({ dialog: true, draft: draftFromSpec(item.projectHint, item.spec), editing: id, error: "" });
      },
      run: async () => {
        try { await actions.runNow(id); } catch (e) { toast(String(e)); }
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
    const { draft, editing, tab, expanded, error, dialog, saving, log } = this.state;
    const showJobs = tab === "jobs";
    const statusOf = (record: JobView["history"][number]) =>
      this.tr(record.skipped ? "Pominięto" : record.failed ? "Błąd" : "Gotowe");
    const jobs = (this.props.jobs || []).map((job) => {
      const controls = this.controls(job);
      const live = controls.running;
      const last = job.history[0];
      const status = !job.supported ? this.tr("Nieobsługiwane") : live ? this.tr("W toku")
        : last ? statusOf(last) : this.tr(job.enabled ? "W kolejce" : "Wstrzymano");
      return {
        ...job, ...controls, live, ready: !live, status,
        lastTime: live ? this.tr("Teraz") : last?.time ?? this.tr("Pierwszy start"),
        agentName: AGENTS[job.agent as keyof typeof AGENTS] ?? job.agent,
        triggerInfo: job.cron, expanded: !!expanded[job.id], noRuns: !last,
        classes: live ? "live-border sweep" : "",
        statusClass: live ? "badge--accent" : !last || last.skipped ? "" : last.failed ? "t-rose" : "badge--emerald",
        dot: live ? "dot--accent live-dot" : !last || last.skipped ? "" : last.failed ? "dot--rose" : "dot--emerald",
        history: job.history.map((record) => ({
          ...record, status: statusOf(record), tone: record.skipped ? "muted" : record.failed ? "t-rose" : "t-emerald",
          openLog: () => this.setState({ log: record }),
        })),
        toggleHistory: () => this.setState((s) => ({ expanded: { ...s.expanded, [job.id]: !s.expanded[job.id] } })),
      };
    });
    const bots = (this.props.bots || []).map((bot) => {
      const controls = this.controls(bot);
      return {
        ...bot, ...controls,
        status: this.tr(!bot.supported ? "Nieobsługiwane" : controls.running ? "W toku" : bot.enabled ? "Nasłuchuje" : "Wstrzymano"),
        classes: bot.enabled ? "live-border" : "",
        dot: bot.enabled ? "dot--emerald live-dot" : "",
        channels: bot.channels.map((name) => ({ name })),
        copyWebhook: async () => {
          try {
            await actions.copyWebhook(bot.id);
            toast(this.tr("Skopiowano polecenie curl z poufnym tokenem webhooka."));
          } catch (e) { toast(String(e)); }
        },
        openLog: () => this.setState({ log: bot.history[0] }),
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
    const change = (patch: Partial<JobDraft>) => this.setState((s) => ({ draft: { ...s.draft, ...patch }, error: "" }));
    const closeDialog = () => {
      if (!this.state.saving) this.setState({ dialog: false, editing: undefined, log: undefined, error: "" });
    };
    const preset = SCHEDULES[draft.preset];
    const timed = draft.kind === "schedule";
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
      .filter((t) => t.kind !== draft.kind)
      .map((t) => ({
        label: triggerLabel(t, (s) => this.tr(s)),
        remove: () => change({ additional: draft.additional.filter((x) => x !== t) }),
      }));
    const mcpRows = mcpLogRows(this.props.mcpLog || [], (text) => this.tr(text));
    const mcpReadTotal = Number(this.props.mcpReadTotal || 0);
    return {
      jobs, bots, showJobs, showBots: !showJobs, jobCount: jobs.length, botCount: bots.length,
      additionalTriggers, hasAdditional: additionalTriggers.length > 0,
      mcpRows, mcpLogCount: mcpRows.length, hasMcpLog: mcpRows.length > 0, noMcpLog: mcpRows.length === 0,
      mcpReadTotal, hasMcpReads: mcpReadTotal > 0,
      enabledCount: this.tr("{n} z {total}", { n: enabled, total: visible.length }), countDot: enabled ? "dot--emerald live-dot" : "",
      jobsTab: () => this.setState({ tab: "jobs" }), botsTab: () => this.setState({ tab: "bots" }),
      feed: bots.filter((b) => b.history.length),
      projectOptions, channels, noPhone: !paired, paired, templateError: this.props.templateError,
      newJob: () => {
        const next = draftFromSpec(projectList[0]?.path ?? "");
        if (!showJobs) next.kind = "gitPr";
        this.setState({ draft: next, dialog: true, editing: undefined, error: "" });
      },
      dialog, draft, saving, log, modal: dialog || !!log, error, hasError: !!error, closeDialog,
      title: this.tr(editing ? "Edytuj automatyzację" : "Nowa automatyzacja"),
      stop: (e: Event) => e.stopPropagation(),
      dialogKey: (e: KeyboardEvent) => { if (e.key === "Escape") closeDialog(); },
      templates: templates.filter((t) => t.spec.host === "local").map((t) => ({ id: t.id, name: this.tr(t.spec.name) })),
      pickTemplate: (e: Input) => {
        const template = templates.find((t) => t.id === e.target.value);
        const next = draftFromSpec(draft.project, template?.spec, template?.id);
        change({ ...next, paused: draft.paused });
      },
      agents: Object.entries(AGENTS).map(([id, name]) => ({ id, name })),
      pickProject: (e: Input) => change({ project: e.target.value }),
      pickAgent: (e: Input) => change({ agent: e.target.value }),
      pickMode: (e: Input) => change({ permissions: { ...draft.permissions, mode: e.target.value as BotPermissionMode } }),
      typeName: (e: Input) => change({ name: e.target.value }),
      typePrompt: (e: Input) => change({ prompt: e.target.value }),
      typeCron: (e: Input) => change({ cron: e.target.value }),
      typeLimit: (e: Input) => change({ dailyLimit: e.target.value }),
      typeGlob: (e: Input) => change({ glob: e.target.value }),
      typePath: (e: Input) => change({ path: e.target.value }),
      typeBranch: (e: Input) => change({ branch: e.target.value }),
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
        if (!draft.project) return fail("Wybierz projekt.");
        if (custom && !validCron(draft.cron.trim())) return fail("Sprawdź pięć pól cron, np. 0 9 * * 1-5.");
        if (!validLimit(draft.dailyLimit)) return fail("Wpisz dodatnią liczbę całkowitą lub zostaw puste pole.");
        if (draft.kind === "fileChange" && !draft.glob.trim()) return fail("Podaj wzorzec względem folderu projektu.");
        if (draft.kind === "webhook" && !draft.path.trim()) return fail("Podaj ścieżkę webhooka.");
        const replies = channels.filter((c) => c.checked).map((c) => c.id);
        if (!replies.length) return fail("Wybierz co najmniej jeden kanał odpowiedzi.");
        const spec = specFromDraft({ ...draft, replies });
        this.setState({ saving: true });
        try {
          await actions.save(spec, editing);
          this.setState({ dialog: false, editing: undefined, error: "", tab: isJob(spec) ? "jobs" : "bots" });
          toast(this.tr("Zapisano automatyzację · {name}", { name: spec.name }));
        } catch (e) { this.setState({ error: String(e) }); }
        finally { this.setState({ saving: false }); }
      },
    };
  }
}
