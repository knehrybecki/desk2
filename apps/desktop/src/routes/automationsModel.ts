import { splitRun, type AgentInfo, type Bot, type BotReply, type BotRun, type BotSpec, type BotTrigger, type BotWake, type ChatAgent } from "@desk2/protocol";
import { isNoActionRun } from "@/lib/botMemory";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import { effortLabel, type Catalog, type DiscoveredModel, type SelectedModel } from "@/lib/chatChoices";

export const SCHEDULES = [
  { name: "Codziennie 8:30", label: "Codziennie o 8:30", cron: "30 8 * * *" },
  { name: "Dni robocze 9:00", label: "Dni robocze o 9:00", cron: "0 9 * * 1-5" },
  { name: "Co godzinę", label: "Co godzinę", cron: "0 * * * *" },
  { name: "Co 15 min", label: "Co 15 minut", cron: "*/15 * * * *" },
  { name: "Własny cron", label: "Własny cron", cron: "" },
] as const;

export const EVENTS = {
  gitPr: "Nowy lub zmieniony PR",
  gitPush: "Git push",
  webhook: "Webhook",
  fileChange: "Zmiana plików",
  testResult: "Wynik testów",
  gitIssue: "Zgłoszenie",
} as const;

export type GitHubTrigger = Extract<BotTrigger, { kind: "gitPr" | "gitIssue" | "testResult" }>;
export const isGitHub = (t: BotTrigger): t is GitHubTrigger => t.kind === "gitPr" || t.kind === "gitIssue" || t.kind === "testResult";
export const canReadGitHub = (agent: string) => agent === "auto" || agent === "claude" || agent.startsWith("api:");
export const READER_HINT = "Desk sprawdza GitHuba przez gh co 2 minuty. Bot czyta bez narzędzi i zapisuje raport tylko w Desku.";
export const READER_REQUIRED = "Do raportów z GitHuba wybierz Claude, Auto lub profil API.";

export function cleanGitHub(t: GitHubTrigger): GitHubTrigger {
  switch (t.kind) {
    case "gitPr": return t;
    case "gitIssue": return { kind: t.kind, ...(t.label?.trim() ? { label: t.label.trim() } : {}) };
    case "testResult": return { kind: t.kind, ...(t.branch?.trim() ? { branch: t.branch.trim() } : {}), failuresOnly: t.failuresOnly !== false };
  }
}

export const AGENTS = { auto: "Auto", agy: "Antigravity (agy)", claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", "mistral-vibe": "Mistral Vibe" } as const;
/** Where a new bot says that it is done, as `usual_replies` in automations.rs. */
export const USUAL_REPLIES: BotReply[] = ["inApp", "notification", "phonePush"];
export const REPLIES = { inApp: "Desk", notification: "Powiadomienie systemowe", phonePush: "Telefon", email: "E-mail", call: "Dzwoni" } as const;
export const MEMORY_MAX_BYTES = 64 * 1024;
const ACCESS = {
  read: ["Tylko odczyt", "badge--emerald"],
  ask: ["Bez automatycznej zgody", "badge--accent"],
  yolo: ["Działa bez pytania", ""],
} as const;

export const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
type Tr = (s: string) => string;
const identity = (s: string) => s;

/** Personal chat bots created in the Boty workspace always carry a `bot-*` avatar. */
export function isPersonalBot(bot: Pick<BotSpec, "avatar">): boolean {
  return Boolean(bot.avatar && bot.avatar.startsWith("bot-"));
}

// Manual is an additional trigger on the repair bot. Keep its webhook accessible.
export function isJob(bot: BotSpec): boolean {
  return bot.triggers.every((t) => t.kind === "schedule" || t.kind === "manual");
}

export function primaryTrigger(spec: BotSpec): BotTrigger {
  return spec.triggers.find((t) => t.kind in EVENTS)
    ?? spec.triggers.find((t) => t.kind === "schedule")
    ?? { kind: "manual" };
}

export function triggerLabel(t: BotTrigger, tr: Tr = identity): string {
  if (t.kind === "manual") return tr("Ręcznie");
  if (t.kind === "schedule") return tr(SCHEDULES.find((s) => s.cron === t.cron)?.label ?? `Cron ${t.cron}`);
  if (t.kind === "testResult") return [tr(t.failuresOnly === false ? "Wynik testów" : "Nieudane testy"), t.branch].filter(Boolean).join(" · ");
  if (t.kind === "gitIssue") return [tr(EVENTS.gitIssue), t.label].filter(Boolean).join(" · ");
  const detail = t.kind === "gitPush" ? t.branch : t.kind === "webhook" ? t.path : t.kind === "fileChange" ? [t.folder && baseName(t.folder), t.glob].filter(Boolean).join(" · ") : "";
  return [tr(EVENTS[t.kind]), detail].filter(Boolean).join(" · ");
}

export function scheduleLabel(bot: BotSpec, tr: Tr = identity): string {
  return triggerLabel(primaryTrigger(bot), tr);
}

export function trimMemory(memory: string, maxBytes = MEMORY_MAX_BYTES): { text: string; trimmed: boolean } {
  const bytes = new TextEncoder().encode(memory);
  if (bytes.length <= maxBytes) return { text: memory, trimmed: false };
  let start = bytes.length - maxBytes;
  while (start < bytes.length && (bytes[start] & 0b1100_0000) === 0b1000_0000) start += 1;
  const nl = bytes.indexOf(0x0a, start);
  const cut = nl >= 0 && nl + 1 < bytes.length ? nl + 1 : start;
  return { text: new TextDecoder("utf-8").decode(bytes.subarray(cut)), trimmed: true };
}

export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 10) return `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

export function fmtRunTime(ms: number, now: number, tr: Tr = identity): string {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date(now)) - day(d)) / 86_400_000);
  if (diff === 0) return `${tr("Dziś")} ${hm}`;
  if (diff === 1) return `${tr("Wczoraj")} ${hm}`;
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")} ${hm}`;
}

export const SKIPS: Record<string, string> = {
  "daily run limit reached": "Osiągnięto dzienny limit uruchomień",
  "already running": "Uruchomienie już trwa",
  paused: "Wstrzymano",
};

export const TRIGGER_LABELS: Record<string, string> = {
  schedule: "Harmonogram",
  "catch-up": "Zaległe",
  manual: "Ręcznie",
  webhook: "Webhook",
  "git-push": "Git push",
  "git-pr": EVENTS.gitPr,
  "git-issue": EVENTS.gitIssue,
  "test-result": EVENTS.testResult,
  "file-change": "Zmiana plików",
};

/** How many runs the conversation of a bot shows. */
const CHAT_RUNS = 20;

/**
 * The runs shown in the conversation of a bot, oldest first: those since it began (`since`), and always the newest.
 * A quiet run stays quiet, a skipped event says nothing, and a skip that repeats is shown once.
 */
export function chatRuns(runs: readonly BotRun[], quiet: boolean, since: number | undefined): BotRun[] {
  const told = runs
    .filter((r) => !(quiet && r.status === "ok" && isNoActionRun(r.summary)))
    .filter((r) => r.status !== "skipped" || ["schedule", "catch-up", "manual"].includes(r.trigger))
    .sort((a, b) => a.startedMs - b.startedMs);
  const once = told.filter((r, i) => !(r.status === "skipped" && told[i + 1]?.status === "skipped" && told[i + 1].summary === r.summary));
  return once.filter((r, i) => since === undefined || r.startedMs >= since || i === once.length - 1).slice(-CHAT_RUNS);
}

/** What a run said, without the lines Desk writes first ("claude / / : …"), and those lines for the log. */
function runText(run: BotRun, tr: Tr): { result: string; head: string } {
  if (run.status === "skipped") return { result: tr(SKIPS[run.summary] ?? run.summary), head: "" };
  const { head, denied, answer } = splitRun(run.summary, run.status);
  return {
    result: [denied && `${tr("Brak uprawnień")}: ${denied}`, answer].filter(Boolean).join("\n") || run.summary,
    // The chosen model, without the parts nobody chose.
    head: head.replace(/(?: +\/)+(?= |$)/gm, " ·").replace(/ · *:/g, ":"),
  };
}

export function jobView(bot: Bot, runs: BotRun[], now: number, tr: Tr = identity) {
  const history = runs
    .filter((r) => r.status !== "running")
    .sort((a, b) => b.startedMs - a.startedMs)
    .map((r) => ({
      id: r.id,
      trigger: r.trigger,
      time: fmtRunTime(r.startedMs, now, tr),
      duration: r.endedMs ? fmtDuration(r.endedMs - r.startedMs) : "—",
      ...runText(r, tr),
      failed: r.status === "failed",
      skipped: r.status === "skipped",
    }));
  const trigger = primaryTrigger(bot);
  const remoteReport = !!bot.remoteReport && bot.agent === "claude" && bot.permissions.mode === "read";
  const supported = (!bot.host || bot.host === "local" || remoteReport) && (Object.hasOwn(AGENTS, bot.agent) || /^api:[a-zA-Z0-9_-]+$/.test(bot.agent));
  const [access, accessClass] = ACCESS[bot.permissions.mode];
  const webhook = bot.triggers.some((t) => t.kind === "webhook");
  const webhookUrl = (webhook && bot.webhookUrl) || "";
  // At night Desk collects what wakes this one and starts it in the morning.
  const until = !bot.paused && bot.wakes?.hold === "night" && bot.wakes.untilMs
    ? new Date(bot.wakes.untilMs).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" }) : "";
  return {
    id: bot.id,
    spec: specOf(bot),
    name: bot.name,
    project: baseName(bot.projectPath),
    projectHint: bot.projectPath,
    prompt: bot.prompt,
    agent: bot.agent,
    schedule: scheduleLabel(bot, tr),
    cron: trigger.kind === "schedule" ? trigger.cron : "",
    enabled: !bot.paused && supported,
    supported,
    access: tr(access),
    accessClass,
    channels: bot.replies.map((r) => tr(REPLIES[r])),
    webhook,
    webhookUrl,
    webhookOffline: webhook && !webhookUrl,
    nightStatus: until && bot.wakes?.waiting ? tr("Czeka do rana, do {time}").replace("{time}", until) : "",
    nightNote: until ? tr("Jest nocna cisza: wywołania czekają, a praca ruszy o {time}. „Uruchom” zaczyna od razu.").replace("{time}", until) : "",
    history,
  };
}

export function botView(bot: Bot, runs: BotRun[], now: number, tr: Tr = identity) {
  const view = jobView(bot, runs, now, tr);
  const last = view.history[0];
  return {
    ...view,
    avatar: /^[a-z][a-z-]+$/.test(bot.avatar) ? bot.avatar : "bot-fix",
    time: last?.time ?? "",
    last: last ? last.result : tr("Jeszcze nie uruchamiany"),
    request: view.schedule,
    result: last?.result ?? "—",
  };
}

export type JobView = ReturnType<typeof jobView>;
export type BotView = ReturnType<typeof botView>;

export interface JobDraft {
  accountId: string;
  model: string;
  effort: string;
  autoFailover: boolean;
  fallbackAgent: string;
  fallbackModel: string;
  fallbackEffort: string;
  quietWhenNoAction: boolean;
  tokenBudget: string;
  templateId: string;
  name: string;
  avatar: string;
  prompt: string;
  project: string;
  agent: string;
  kind: BotTrigger["kind"];
  preset: number;
  cron: string;
  branch: string;
  failuresOnly: boolean;
  issueLabel: string;
  path: string;
  glob: string;
  /** What this form does not show of a trigger on files, and how such things wake the bot. */
  files: { folder?: string; added?: boolean; task?: string };
  wake: BotWake | undefined;
  additional: BotTrigger[];
  permissions: BotSpec["permissions"];
  replies: BotReply[];
  dailyLimit: string;
  minLimitReservePct: number;
  stopAfterEmptyRuns: boolean;
  host: string;
  emailTo: string;
  reviewWithGrok: boolean;
  remoteReport: boolean;
  paused: boolean;
}

/** What a new bot or automation may do until the person chooses something else: nobody is there to answer its questions. */
export const FULL_ACCESS: BotSpec["permissions"] = { mode: "yolo", allowedTools: [] };

export function draftFromSpec(project: string, spec?: BotSpec, templateId = ""): JobDraft {
  const t: BotTrigger = spec ? primaryTrigger(spec) : { kind: "schedule", cron: SCHEDULES[0].cron };
  const cron = t.kind === "schedule" ? t.cron : SCHEDULES[0].cron;
  const preset = SCHEDULES.findIndex((s) => s.cron === cron);
  return {
    templateId,
    accountId: spec?.accountId ?? "",
    model: spec?.model ?? "",
    effort: spec?.effort ?? "",
    autoFailover: spec?.autoFailover ?? false,
    fallbackAgent: spec?.fallbackAgent ?? "",
    fallbackModel: spec?.fallbackModel ?? "",
    fallbackEffort: spec?.fallbackEffort ?? "",
    quietWhenNoAction: spec?.quietWhenNoAction ?? false,
    tokenBudget: spec?.tokenBudget ? String(spec.tokenBudget) : "",
    name: spec?.name ?? "",
    avatar: spec?.avatar ?? "#34d399",
    prompt: spec?.prompt ?? "",
    project: spec?.projectPath || project,
    agent: spec?.agent ?? "claude",
    kind: t.kind,
    preset: preset < 0 ? SCHEDULES.length - 1 : preset,
    cron,
    branch: t.kind === "gitPush" || t.kind === "testResult" ? t.branch ?? "" : "",
    failuresOnly: t.kind !== "testResult" || t.failuresOnly !== false,
    issueLabel: t.kind === "gitIssue" ? t.label ?? "" : "",
    path: t.kind === "webhook" ? t.path : "/webhook",
    glob: t.kind === "fileChange" ? t.glob : "src/**/*",
    files: t.kind === "fileChange" ? { folder: t.folder, added: t.added, task: t.task } : {},
    wake: spec?.wake,
    additional: spec?.triggers.filter((trigger) => trigger !== t) ?? [],
    permissions: spec?.permissions ?? FULL_ACCESS,
    replies: spec?.replies ?? USUAL_REPLIES,
    dailyLimit: spec?.dailyLimit?.toString() ?? "",
    minLimitReservePct: spec?.minLimitReservePct ?? 30,
    stopAfterEmptyRuns: spec?.stopAfterEmptyRuns ?? true,
    host: spec?.host || "local",
    emailTo: spec?.emailTo ?? "",
    reviewWithGrok: spec?.reviewWithGrok ?? false,
    remoteReport: spec?.remoteReport ?? false,
    paused: spec?.paused ?? false,
  };
}

export function validLimit(input: string): boolean {
  return input === "" || (/^[1-9]\d*$/.test(input) && Number(input) <= 4294967295);
}

function triggerFromDraft(d: JobDraft): BotTrigger {
  switch (d.kind) {
    case "schedule": return { kind: d.kind, cron: SCHEDULES[d.preset].cron || d.cron.trim() };
    case "gitPush": return { kind: d.kind, branch: d.branch.trim() || null };
    case "testResult": return cleanGitHub({ kind: d.kind, branch: d.branch, failuresOnly: d.failuresOnly });
    case "gitIssue": return cleanGitHub({ kind: d.kind, label: d.issueLabel });
    case "webhook": return { kind: d.kind, path: d.path.trim() };
    case "fileChange": return { kind: d.kind, glob: d.glob.trim(), ...d.files };
    default: return { kind: d.kind };
  }
}

export function specFromDraft(d: JobDraft, projectPath = d.project): BotSpec {
  if (!validLimit(d.tokenBudget)) throw new Error("Nieprawidłowy budżet tokenów.");
  if (!validLimit(d.dailyLimit)) throw new Error("Nieprawidłowy limit uruchomień.");
  return {
    name: d.name.trim(),
    avatar: d.avatar,
    prompt: d.prompt.trim(),
    host: d.host || "local",
    ...(d.emailTo ? { emailTo: d.emailTo.trim() } : {}),
    ...(d.reviewWithGrok ? { reviewWithGrok: true } : {}),
    ...(d.remoteReport ? { remoteReport: true } : {}),
    ...(d.autoFailover ? { autoFailover: true } : {}),
    ...(d.fallbackAgent ? { fallbackAgent: d.fallbackAgent } : {}),
    ...(d.fallbackModel?.trim() ? { fallbackModel: d.fallbackModel.trim() } : {}),
    ...(d.fallbackEffort?.trim() ? { fallbackEffort: d.fallbackEffort.trim() } : {}),
    ...(d.quietWhenNoAction ? { quietWhenNoAction: true } : {}),
    agent: d.agent,
    accountId: d.agent === "auto" ? "" : d.accountId,
    model: d.model.trim(),
    effort: d.effort.trim(),
    tokenBudget: d.tokenBudget ? Number(d.tokenBudget) : 0,
    projectPath,
    triggers: [triggerFromDraft(d), ...d.additional.filter((t) => t.kind !== d.kind || t.kind === "testResult" || t.kind === "gitIssue" || (t.kind === "fileChange" && !!t.folder))],
    permissions: d.permissions,
    replies: d.replies,
    dailyLimit: d.dailyLimit === "" ? null : Number(d.dailyLimit),
    minLimitReservePct: Math.max(0, Math.min(100, Math.round(d.minLimitReservePct))),
    stopAfterEmptyRuns: d.stopAfterEmptyRuns,
    ...(d.wake ? { wake: d.wake } : {}),
    paused: d.paused,
  };
}

export function specOf(bot: Bot): BotSpec {
  const {
    id: _id, createdMs: _c, webhookUrl: _w, wakes: _s, folderNote: _f,
    consecutiveEmptyRuns: _e, pauseReason: _p, waitingLimit: _l,
    ...spec
  } = bot;
  return spec;
}

/** Human-readable reason when a bot is auto-paused or waiting for limit reserve. */
export function botAttentionReason(bot: Bot): { tone: "rose" | "amber"; text: string; canResume: boolean } | null {
  if (bot.paused && bot.pauseReason?.kind === "emptyRuns") {
    return {
      tone: "rose",
      text: `Wstrzymany: ${bot.pauseReason.count} puste przebiegi z rzędu`,
      canResume: true,
    };
  }
  if (!bot.paused && bot.waitingLimit) {
    return {
      tone: "amber",
      text: `Czeka na zapas limitu: zostało ${bot.waitingLimit.leftPct}%, wymagane ${bot.waitingLimit.requiredPct}%`,
      canResume: false,
    };
  }
  return null;
}

// ── Per-bot model, effort, installed agents & BrowserOS route helpers ────────

export interface BotModelOption {
  id: string;
  name: string;
  agent: ChatAgent;
  efforts: string[];
  program?: string;
  /** Maps effort level -> exact CLI variant model ID when effort is encoded in the model ID (e.g. Antigravity). */
  variantIds?: Record<string, string>;
  /** The full name behind a short id, "claude-haiku-5-5" of "haiku". */
  full?: string;
}

const DEFAULT_AGENT_EFFORTS: Record<string, string[]> = {
  claude: ["low", "medium", "high", "max"],
  codex: ["low", "medium", "high", "xhigh"],
  gemini: ["low", "medium", "high", "xhigh"],
  agy: ["low", "medium", "high", "xhigh"],
};

const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const ID_EFFORT_RE = /-(minimal|low|medium|high|xhigh|max)$/i;
const NAME_EFFORT_RE = /\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i;

/** Returns `"auto"` followed by only the locally installed bot agents. */
export function installedBotAgentIds(agents: readonly AgentInfo[]): string[] {
  if (!agents.length) {
    return ["auto", "claude", "codex", "agy", "gemini"];
  }
  const installed = agents.filter((a) => a.installed);
  const out: string[] = ["auto"];
  const push = (id: string) => {
    if (!out.includes(id)) out.push(id);
  };
  if (installed.some((a) => a.id === "claude")) push("claude");
  if (installed.some((a) => a.id === "codex")) push("codex");
  if (installed.some((a) => a.id === "antigravity" || a.id === "agy" || a.command === "agy")) {
    push("agy");
  }
  if (installed.some((a) => a.id === "gemini" && a.command !== "agy")) push("gemini");
  if (installed.some((a) => a.id === "opencode")) push("opencode");
  if (installed.some((a) => a.id === "mistral-vibe")) push("mistral-vibe");
  return out;
}

export function detectGeminiProgram(agents: readonly AgentInfo[], catalog?: Catalog): string | undefined {
  if (catalog?.programs?.gemini) return catalog.programs.gemini;
  if (agents.some((a) => a.installed && (a.id === "antigravity" || a.id === "agy" || a.command === "agy"))) {
    return "agy";
  }
  return undefined;
}

function groupBotEffortVariants(list: DiscoveredModel[]): BotModelOption[] {
  const buckets = new Map<
    string,
    { order: number; baseName: string; agent: ChatAgent; program?: string; variants: Map<string, DiscoveredModel> }
  >();
  const singles: { order: number; model: BotModelOption }[] = [];

  list.forEach((m, order) => {
    if (m.efforts.length > 0) {
      singles.push({ order, model: { ...m } });
      return;
    }
    const idMatch = ID_EFFORT_RE.exec(m.id);
    const nameMatch = NAME_EFFORT_RE.exec(m.name);
    const level = (idMatch?.[1] ?? nameMatch?.[1])?.toLowerCase();
    if (!level) {
      singles.push({ order, model: { ...m } });
      return;
    }
    const baseId = idMatch ? m.id.slice(0, -idMatch[0].length) : m.id;
    const baseName = nameMatch ? m.name.slice(0, -nameMatch[0].length).trim() : m.name;
    const key = `${m.agent}:${baseId.toLowerCase()}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { order, baseName, agent: m.agent, program: m.program, variants: new Map() };
      buckets.set(key, bucket);
    }
    if (!bucket.variants.has(level)) bucket.variants.set(level, m);
  });

  const combined: { order: number; model: BotModelOption }[] = [...singles];
  for (const bucket of buckets.values()) {
    if (bucket.variants.size < 2) {
      const only = [...bucket.variants.values()][0];
      combined.push({ order: bucket.order, model: { ...only } });
      continue;
    }
    const efforts = EFFORT_ORDER.filter((lv) => bucket.variants.has(lv));
    const variantIds: Record<string, string> = {};
    for (const lv of efforts) {
      variantIds[lv] = bucket.variants.get(lv)!.id;
    }
    const preferred = efforts.includes("high")
      ? "high"
      : efforts.includes("medium")
        ? "medium"
        : efforts[efforts.length - 1];
    combined.push({
      order: bucket.order,
      model: {
        agent: bucket.agent,
        id: variantIds[preferred],
        name: bucket.baseName,
        efforts: [...efforts],
        program: bucket.program,
        variantIds,
      },
    });
  }

  combined.sort((a, b) => a.order - b.order);
  return combined.map((c) => c.model);
}

/** Real catalog models for a bot agent, falling back cleanly to `CHAT_MODELS`. */
export function botModelsForAgent(
  agent: string,
  catalog?: Catalog,
  geminiProgram?: string,
): BotModelOption[] {
  if (!agent || agent === "auto") return [];
  const catalogAgent: ChatAgent = agent === "agy" ? "gemini" : (agent as ChatAgent);
  const discovered = (catalog?.models ?? []).filter((m) => {
    if (m.agent !== catalogAgent) return false;
    if (agent === "agy") return !m.program || m.program === "agy";
    if (agent === "gemini") return !m.program || m.program === "gemini" || geminiProgram === "agy";
    return true;
  });

  if (discovered.length > 0) {
    return groupBotEffortVariants(discovered);
  }

  return CHAT_MODELS.filter((m) => m.agent === catalogAgent && Boolean(m.id)).map((m) => ({
    id: m.id,
    name: m.name,
    agent: m.agent,
    efforts: DEFAULT_AGENT_EFFORTS[agent] ?? DEFAULT_AGENT_EFFORTS[m.agent] ?? [],
    program: agent === "agy" ? "agy" : undefined,
  }));
}

export function findBotModelOption(
  models: readonly BotModelOption[],
  modelId: string | undefined,
): BotModelOption | undefined {
  const clean = (modelId ?? "").trim();
  if (!clean) return undefined;
  return models.find(
    (m) => m.id === clean || Boolean(m.variantIds && Object.values(m.variantIds).includes(clean)),
  ) // The full name of a model listed under a short one. "default" stands for whatever is recommended now, so it goes last.
    ?? models.find((m) => m.full === clean && m.id !== "default") ?? models.find((m) => m.full === clean);
}

export function inferEffortFromModelId(modelId: string | undefined): string {
  const hit = modelId ? ID_EFFORT_RE.exec(modelId.trim())?.[1]?.toLowerCase() : undefined;
  return hit ?? "";
}

export function effortsForBotModel(
  agent: string,
  modelId: string,
  models: readonly BotModelOption[],
): string[] {
  if (!agent || agent === "auto" || agent === "opencode") return [];
  const hit = findBotModelOption(models, modelId);
  if (hit && hit.efforts.length > 0) return hit.efforts;
  return DEFAULT_AGENT_EFFORTS[agent] ?? [];
}

/** Resolves the exact CLI model id to persist/launch when a model encodes effort in variant IDs. */
export function resolveBotModelIdForEffort(
  option: BotModelOption | undefined,
  effort: string,
): string {
  if (!option) return "";
  if (effort && option.variantIds?.[effort]) return option.variantIds[effort];
  return option.id;
}

function effortToIndex(effort: string | null | undefined): number {
  switch ((effort ?? "").trim().toLowerCase()) {
    case "minimal":
    case "low":
      return 0;
    case "medium":
      return 1;
    case "xhigh":
    case "max":
      return 3;
    case "high":
    default:
      return 2;
  }
}

/** Computes ChatStore thread configuration (`modelIdx`, `effort`, `autoModel`, `selectedModel`) from a `BotSpec`. */
export function resolveBotThreadModel(
  bot: Pick<BotSpec, "agent" | "model" | "effort">,
  catalog?: Catalog,
  geminiProgram?: string,
): {
  autoModel: boolean;
  modelIdx: number;
  effort: number;
  selectedModel: SelectedModel | undefined;
} {
  const rawAgent = bot.agent || "claude";
  if (rawAgent === "auto") {
    return {
      autoModel: true,
      modelIdx: 0,
      effort: effortToIndex(bot.effort),
      selectedModel: undefined,
    };
  }

  const chatAgent: ChatAgent = rawAgent === "agy" ? "gemini" : (rawAgent as ChatAgent);
  const program =
    rawAgent === "agy" ? "agy" : rawAgent === "gemini" ? (geminiProgram ?? "gemini") : undefined;
  const models = botModelsForAgent(rawAgent, catalog, geminiProgram);
  const cleanModel = (bot.model ?? "").trim();
  const matched = findBotModelOption(models, cleanModel);
  const cleanEffort = (bot.effort ?? "").trim() || inferEffortFromModelId(cleanModel);
  const availableEfforts = effortsForBotModel(rawAgent, cleanModel, models);
  const normalizedEffort = cleanEffort && (!availableEfforts.length || availableEfforts.includes(cleanEffort))
    ? cleanEffort
    : availableEfforts.includes("high")
      ? "high"
      : availableEfforts.at(-1) ?? null;

  const fallbackIdx = CHAT_MODELS.findIndex((m) => m.agent === chatAgent);
  const exactIdx = cleanModel
    ? CHAT_MODELS.findIndex((m) => m.agent === chatAgent && m.id === cleanModel)
    : -1;
  const modelIdx = exactIdx >= 0 ? exactIdx : fallbackIdx >= 0 ? fallbackIdx : 0;

  const resolvedId = matched
    ? resolveBotModelIdForEffort(matched, normalizedEffort ?? "")
    : cleanModel;

  // An agent outside the built-in list has no index of its own: without this its chat would open with the first one.
  const shouldAttachSelected = Boolean(resolvedId || normalizedEffort || rawAgent === "agy" || fallbackIdx < 0);
  const selectedModel: SelectedModel | undefined = shouldAttachSelected
    ? {
        agent: chatAgent,
        id: resolvedId,
        name: matched?.name || resolvedId || (AGENTS[rawAgent as keyof typeof AGENTS] ?? rawAgent),
        efforts: availableEfforts,
        effort: chatAgent === "opencode" ? null : normalizedEffort,
        ...(program ? { program } : {}),
      }
    : undefined;

  return {
    autoModel: false,
    modelIdx,
    effort: effortToIndex(normalizedEffort),
    selectedModel,
  };
}

/** Formats a concise badge string like `"Opus 5.6 · Wysoki"` or `"Auto"` for bot lists & headers. */
export function formatBotModelBadge(
  bot: Pick<BotSpec, "agent" | "model" | "effort">,
  catalog?: Catalog,
  geminiProgram?: string,
): string {
  const rawAgent = bot.agent || "claude";
  if (rawAgent === "auto") return "Auto";
  const agentName = AGENTS[rawAgent as keyof typeof AGENTS] ?? rawAgent;
  const cleanModel = (bot.model ?? "").trim();
  const models = botModelsForAgent(rawAgent, catalog, geminiProgram);
  const matched = findBotModelOption(models, cleanModel);
  const modelLabel = matched?.name || cleanModel;
  const eff = (bot.effort ?? "").trim() || inferEffortFromModelId(cleanModel);
  const effText = eff ? effortLabel(eff) : "";
  if (modelLabel) {
    return effText ? `${modelLabel} · ${effText}` : modelLabel;
  }
  return effText ? `${agentName} · ${effText}` : agentName;
}
