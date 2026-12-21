import type { Bot, BotReply, BotRun, BotSpec, BotTrigger } from "@desk2/protocol";

export const SCHEDULES = [
  { name: "Codziennie 8:30", label: "Codziennie o 8:30", cron: "30 8 * * *" },
  { name: "Dni robocze 9:00", label: "Dni robocze o 9:00", cron: "0 9 * * 1-5" },
  { name: "Co godzinę", label: "Co godzinę", cron: "0 * * * *" },
  { name: "Co 15 min", label: "Co 15 minut", cron: "*/15 * * * *" },
  { name: "Własny cron", label: "Własny cron", cron: "" },
] as const;

export const EVENTS = {
  gitPr: "PR otwarty",
  gitPush: "Git push",
  webhook: "Webhook",
  fileChange: "Zmiana plików",
} as const;

export const AGENTS = { auto: "Auto", agy: "Antigravity (agy)", claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode" } as const;
export const REPLIES = { inApp: "Desk", notification: "Powiadomienie systemowe", phonePush: "Telefon", email: "E-mail" } as const;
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

function primaryTrigger(spec: BotSpec): BotTrigger {
  return spec.triggers.find((t) => t.kind in EVENTS)
    ?? spec.triggers.find((t) => t.kind === "schedule")
    ?? { kind: "manual" };
}

export function triggerLabel(t: BotTrigger, tr: Tr = identity): string {
  if (t.kind === "manual") return tr("Ręcznie");
  if (t.kind === "schedule") return tr(SCHEDULES.find((s) => s.cron === t.cron)?.label ?? `Cron ${t.cron}`);
  const detail = t.kind === "gitPush" ? t.branch : t.kind === "webhook" ? t.path : t.kind === "fileChange" ? t.glob : "";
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

const SKIPS: Record<string, string> = {
  "daily run limit reached": "Osiągnięto dzienny limit uruchomień",
  "already running": "Uruchomienie już trwa",
  paused: "Wstrzymano",
};

export function jobView(bot: Bot, runs: BotRun[], now: number, tr: Tr = identity) {
  const history = runs
    .filter((r) => r.status !== "running")
    .sort((a, b) => b.startedMs - a.startedMs)
    .map((r) => ({
      id: r.id,
      trigger: r.trigger,
      time: fmtRunTime(r.startedMs, now, tr),
      duration: r.endedMs ? fmtDuration(r.endedMs - r.startedMs) : "—",
      result: r.status === "skipped" ? tr(SKIPS[r.summary] ?? r.summary) : r.summary,
      failed: r.status === "failed",
      skipped: r.status === "skipped",
    }));
  const trigger = primaryTrigger(bot);
  const remoteReport = !!bot.remoteReport && bot.agent === "claude" && bot.permissions.mode === "read";
  const supported = (!bot.host || bot.host === "local" || remoteReport) && (Object.hasOwn(AGENTS, bot.agent) || /^api:[a-zA-Z0-9_-]+$/.test(bot.agent));
  const [access, accessClass] = ACCESS[bot.permissions.mode];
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
    history,
  };
}

export function botView(bot: Bot, runs: BotRun[], now: number, tr: Tr = identity) {
  const view = jobView(bot, runs, now, tr);
  const last = view.history[0];
  const webhook = bot.triggers.some((t) => t.kind === "webhook");
  const webhookUrl = bot.webhookUrl ?? "";
  return {
    ...view,
    avatar: /^[a-z][a-z-]+$/.test(bot.avatar) ? bot.avatar : "bot-fix",
    time: last?.time ?? "",
    last: last ? last.result : tr("Jeszcze nie uruchamiany"),
    request: view.schedule,
    result: last?.result ?? "—",
    webhook,
    webhookUrl,
    webhookOffline: webhook && !webhookUrl,
  };
}

export type JobView = ReturnType<typeof jobView>;
export type BotView = ReturnType<typeof botView>;

export interface JobDraft {
  accountId: string;
  model: string;
  effort: string;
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
  path: string;
  glob: string;
  additional: BotTrigger[];
  permissions: BotSpec["permissions"];
  replies: BotReply[];
  dailyLimit: string;
  host: string;
  emailTo: string;
  reviewWithGrok: boolean;
  remoteReport: boolean;
  paused: boolean;
}

export function draftFromSpec(project: string, spec?: BotSpec, templateId = ""): JobDraft {
  const t: BotTrigger = spec ? primaryTrigger(spec) : { kind: "schedule", cron: SCHEDULES[0].cron };
  const cron = t.kind === "schedule" ? t.cron : SCHEDULES[0].cron;
  const preset = SCHEDULES.findIndex((s) => s.cron === cron);
  return {
    templateId,
    accountId: spec?.accountId ?? "",
    model: spec?.model ?? "",
    effort: spec?.effort ?? "",
    tokenBudget: spec?.tokenBudget ? String(spec.tokenBudget) : "",
    name: spec?.name ?? "",
    avatar: spec?.avatar ?? "#34d399",
    prompt: spec?.prompt ?? "",
    project: spec?.projectPath || project,
    agent: spec?.agent ?? "claude",
    kind: t.kind,
    preset: preset < 0 ? SCHEDULES.length - 1 : preset,
    cron,
    branch: t.kind === "gitPush" ? t.branch ?? "" : "",
    path: t.kind === "webhook" ? t.path : "/webhook",
    glob: t.kind === "fileChange" ? t.glob : "src/**/*",
    additional: spec?.triggers.filter((trigger) => trigger !== t) ?? [],
    permissions: spec?.permissions ?? { mode: "ask", allowedTools: [] },
    replies: spec?.replies ?? ["inApp"],
    dailyLimit: spec?.dailyLimit?.toString() ?? "",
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
    case "webhook": return { kind: d.kind, path: d.path.trim() };
    case "fileChange": return { kind: d.kind, glob: d.glob.trim() };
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
    agent: d.agent,
    accountId: d.agent === "auto" ? "" : d.accountId,
    model: d.model.trim(),
    effort: d.effort.trim(),
    tokenBudget: d.tokenBudget ? Number(d.tokenBudget) : 0,
    projectPath,
    triggers: [triggerFromDraft(d), ...d.additional.filter((t) => t.kind !== d.kind)],
    permissions: d.permissions,
    replies: d.replies,
    dailyLimit: d.dailyLimit === "" ? null : Number(d.dailyLimit),
    paused: d.paused,
  };
}

export function specOf(bot: Bot): BotSpec {
  const { id: _id, createdMs: _c, webhookUrl: _w, ...spec } = bot;
  return spec;
}
