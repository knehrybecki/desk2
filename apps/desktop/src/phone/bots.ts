import type { AgentInfo, Bot, BotReply, BotRun, BotSpec, BotTemplate, BotTrigger, PhoneAgent, PhoneBot, PhoneBotForm, RemoteSession } from "@desk2/protocol";
import { BOT_AVATARS, OPENBOT_QUICK_PRESETS } from "@/lib/botPresets";
import type { Catalog } from "@/lib/chatChoices";
import { formatCostPerTask, formatIntelligence, matchModelBenchmark, type ModelBenchmark } from "@/lib/modelBenchmarks";
import {
  AGENTS, botModelsForAgent, draftFromSpec, effortsForBotModel, findBotModelOption, installedBotAgentIds,
  primaryTrigger, resolveBotModelIdForEffort, scheduleLabel, specFromDraft, specOf, triggerLabel,
} from "@/routes/automationsModel";

// The bot form of the phone. It has the fields of the form on the Boty screen; what it does not show stays as it was.

type Tr = (text: string) => string;

/** Agents with their models, by the names that a bot has for them. `benchmarks`: as in the list of models on the desktop. */
export function phoneAgents(
  agents: readonly AgentInfo[], catalog: Catalog | undefined, geminiProgram: string | undefined, benchmarks: readonly ModelBenchmark[],
): PhoneAgent[] {
  return installedBotAgentIds(agents).map((id) => {
    const models = botModelsForAgent(id, catalog, geminiProgram);
    return {
      id,
      name: AGENTS[id as keyof typeof AGENTS] ?? id,
      models: models.map((m) => {
        const efforts = effortsForBotModel(id, m.id, models);
        const rates = Object.fromEntries((efforts.length ? efforts : [""]).flatMap((effort) => {
          const bench = matchModelBenchmark(m, effort || null, benchmarks);
          const text = [formatIntelligence(bench?.intelligenceIndex), formatCostPerTask(bench?.costPerTaskUsd)].filter(Boolean).join(" · ");
          return text ? [[effort, text]] : [];
        }));
        return { id: m.id, name: m.name, efforts, ...(Object.keys(rates).length && { rates }) };
      }),
    };
  });
}

const replyKind = (replies: readonly BotReply[]): PhoneBotForm["replies"] =>
  replies.includes("call") ? "call" : replies.includes("email") ? "email" : replies.includes("phonePush") ? "phone" : "desk";
const REPLIES: Record<PhoneBotForm["replies"], BotReply[]> = {
  phone: ["inApp", "phonePush"],
  desk: ["inApp"],
  email: ["inApp", "email"],
  call: ["inApp", "call"],
};

export function formOf(spec: BotSpec, catalog?: Catalog, geminiProgram?: string): PhoneBotForm {
  const model = findBotModelOption(botModelsForAgent(spec.agent, catalog, geminiProgram), spec.model);
  return {
    name: spec.name,
    prompt: spec.prompt,
    avatar: spec.avatar,
    agent: spec.agent,
    model: model?.id ?? spec.model ?? "",
    effort: spec.effort ?? "",
    accountId: spec.accountId ?? "",
    permission: spec.permissions.mode,
    projectPath: spec.projectPath,
    when: primaryTrigger(spec),
    replies: replyKind(spec.replies),
    emailTo: spec.emailTo ?? "",
    fallback: spec.autoFailover === false ? "off" : spec.fallbackAgent ?? "",
  };
}

const same = (a: BotTrigger, b: BotTrigger) => JSON.stringify(a) === JSON.stringify(b);

/** Only the trigger that the form shows changes; the bot's other routines stay. */
function triggersWith(when: BotTrigger, before: BotSpec | undefined): BotTrigger[] {
  if (!before) return [when];
  const shown = primaryTrigger(before);
  if (same(shown, when)) return before.triggers;
  if (when.kind === "manual") return [when];
  const rest = before.triggers.filter((t) => t !== shown && t.kind !== "manual" && !same(t, when));
  return [when, ...rest];
}

export function specFromForm(form: PhoneBotForm, before: Bot | undefined, catalog?: Catalog, geminiProgram?: string): BotSpec {
  const auto = form.agent === "auto";
  const name = form.name.trim();
  const option = findBotModelOption(botModelsForAgent(form.agent, catalog, geminiProgram), form.model);
  const base = before ? specOf(before) : specFromDraft(draftFromSpec(""));
  return {
    ...base,
    name,
    prompt: form.prompt.trim() || name,
    avatar: BOT_AVATARS.includes(form.avatar) ? form.avatar : before?.avatar ?? BOT_AVATARS[0],
    agent: form.agent,
    model: auto ? "" : option ? resolveBotModelIdForEffort(option, form.effort) : form.model.trim(),
    effort: auto ? "" : form.effort,
    accountId: auto ? "" : form.accountId,
    permissions: { ...base.permissions, mode: form.permission },
    projectPath: form.projectPath,
    triggers: triggersWith(form.when, before),
    replies: before && replyKind(before.replies) === form.replies ? before.replies : REPLIES[form.replies],
    emailTo: form.replies === "email" ? form.emailTo.trim() : base.emailTo,
    autoFailover: !auto && form.fallback !== "off",
    fallbackAgent: auto || form.fallback === "off" || form.fallback === form.agent ? "" : form.fallback,
  };
}

export function phoneBot(bot: Bot, runs: readonly BotRun[], state: RemoteSession["state"], tr: Tr, catalog?: Catalog, geminiProgram?: string): PhoneBot {
  const last = runs.reduce<BotRun | null>((a, b) => (a && a.startedMs >= b.startedMs ? a : b), null);
  return {
    id: bot.id,
    name: bot.name,
    avatar: bot.avatar,
    agent: bot.agent,
    last: last && { status: last.status, started: last.startedMs, ended: last.endedMs, summary: last.summary.slice(0, 4000) },
    schedule: scheduleLabel(bot, tr),
    paused: bot.paused,
    state,
    routines: bot.triggers.filter((t) => t.kind !== "manual").map((t) => triggerLabel(t, tr)),
    form: formOf(bot, catalog, geminiProgram),
  };
}

export function phoneTemplates(templates: readonly BotTemplate[], installed: readonly string[], tr: Tr) {
  const blank = formOf(specFromForm({
    name: "", prompt: "", avatar: BOT_AVATARS[0], agent: installed.includes("claude") ? "claude" : installed[1] ?? "auto", model: "", effort: "", accountId: "",
    permission: "yolo", projectPath: "", when: { kind: "manual" }, replies: "phone", emailTo: "", fallback: "",
  }, undefined));
  const quick = OPENBOT_QUICK_PRESETS.map((p) => ({
    id: p.id,
    note: tr(p.role),
    form: { ...blank, name: p.name, prompt: p.prompt, avatar: p.avatar, permission: p.perm, when: p.cron ? { kind: "schedule" as const, cron: p.cron } : blank.when },
  }));
  const own = templates.map(({ id, description, spec }) => {
    const form = formOf(spec);
    return {
      id,
      note: tr(description),
      form: {
        ...form,
        avatar: BOT_AVATARS.includes(form.avatar) ? form.avatar : blank.avatar,
        // A bot works on its own: only a template that just reads keeps its limit.
        permission: form.permission === "read" ? "read" as const : "yolo" as const,
        ...(installed.includes(form.agent) ? {} : { agent: blank.agent, model: "", effort: "" }),
        projectPath: "",
        replies: blank.replies,
        fallback: "",
      },
    };
  });
  return [...quick, ...own];
}
