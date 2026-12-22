import type { Bot, BotTrigger } from "@desk2/protocol";
import { cleanTask, describeCron, findInterval } from "./routineParser";

/** What the owner asked Desk to do with a bot's routines in a chat message. */
export type RoutineRequest =
  | { kind: "add"; cron: string; task: string }
  | { kind: "change"; cron: string; task: string; from: string | null }
  | { kind: "remove"; from: string | null; all: boolean }
  | { kind: "pause" }
  /** Speaks about a routine, but asks for nothing Desk can do by itself. */
  | { kind: "talk" };

export interface RoutineResult {
  kind: "added" | "changed" | "removed" | "paused" | "which" | "talk";
  /** The routine this is about, as people read it: "Co 10 min". */
  label: string;
  /** The routine before a change. */
  previous?: string;
  /** What to save in the bot; missing when nothing changes. */
  patch?: Pick<Bot, "prompt" | "triggers" | "paused">;
}

type RoutineBot = Pick<Bot, "name" | "prompt" | "triggers" | "paused">;
type Schedule = Extract<BotTrigger, { kind: "schedule" }>;

const word = (alternatives: string) => new RegExp(`(?<!\\p{L})(?:${alternatives})(?!\\p{L})`, "iu");
const TOPIC = word("rutyn\\p{L}*|harmonogram\\p{L}*|routines?|schedules?");
const EDIT = word("zmie[nń]|zmieni[ćc]|podmie[nń]|podmieni[ćc]|zamie[nń]|zamieni[ćc]|przestaw|edytuj|change|switch|replace|update");
const REMOVE = /^(?:prosz[ęe]\s+)?(?:usu[nń]|skasuj|delete|remove)\s+(?:\p{L}+\s+){0,2}?(?:rutyn|harmonogram|routine|schedule)/iu;
const PAUSE = /^(?:prosz[ęe]\s+)?(?:wy[lł][aą]cz|zatrzymaj|wstrzymaj|stop|pause|disable)\s+(?:\p{L}+\s+){0,2}?(?:rutyn|harmonogram|routine|schedule)/iu;
/** "… na co 5 min", "… na 5 min", "… to every hour": the new interval follows. */
const NEW_INTERVAL = /\s(?:na|to)\s+(?=co\s|every\s|codziennie|daily|ka[żz]d|w\s+dni|dni\s+rob|weekday|\d{1,2}\s*(?:min|godz|h(?!\p{L})))/giu;

export function routineRequest(message: string): RoutineRequest | null {
  const text = message.trim();
  if (!text || text.length > 1000) return null;
  const topic = TOPIC.test(text);
  if (REMOVE.test(text)) {
    return { kind: "remove", from: findInterval(text)?.cron ?? null, all: word("wszystkie|all").test(text) };
  }
  if (PAUSE.test(text)) return { kind: "pause" };

  const edit = EDIT.exec(text);
  if (edit) {
    const split = [...text.matchAll(NEW_INTERVAL)].pop();
    // "zmień X co 10 min" without "na" and without a routine in it is a task, not a change.
    if (split && split.index > edit.index) {
      const before = text.slice(0, split.index);
      const after = text.slice(split.index + split[0].length).replace(/^(?=\d)/, "co ");
      const next = findInterval(after);
      if (next) return { kind: "change", cron: next.cron, task: cleanTask(after.replace(next.found, " ")), from: findInterval(before)?.cron ?? null };
    }
    const only = topic ? findInterval(text) : null;
    if (only && text.indexOf(only.found) > edit.index) return { kind: "change", cron: only.cron, task: "", from: null };
    if (topic) return { kind: "talk" };
  }
  const found = findInterval(text);
  if (found) return { kind: "add", cron: found.cron, task: cleanTask(text.replace(found.found, " ")) };
  return topic ? { kind: "talk" } : null;
}

const schedules = (triggers: BotTrigger[]) => triggers.filter((t): t is Schedule => t.kind === "schedule");
const heading = (cron: string) => `Rutyna (${describeCron(cron)})`;
const paragraphs = (prompt: string) => prompt.split(/\n{2,}/).filter((p) => p.trim());
/** The bot must have a prompt: its name when nothing else is left. */
const joined = (parts: string[], bot: RoutineBot) => parts.join("\n\n") || bot.name;

export function addRoutine(bot: RoutineBot, cron: string, task: string): RoutineResult {
  const others = bot.triggers.filter((t) => t.kind !== "manual");
  const known = schedules(others).some((t) => t.cron === cron);
  const own = bot.prompt === bot.name ? [] : paragraphs(bot.prompt);
  const text = task.trim();
  if (text && !bot.prompt.toLowerCase().includes(text.toLowerCase())) own.push(`${heading(cron)}: ${text}`);
  return {
    kind: "added",
    label: describeCron(cron),
    patch: { prompt: joined(own, bot), triggers: known ? others : [...others, { kind: "schedule", cron }], paused: false },
  };
}

export function removeRoutine(bot: RoutineBot, cron: string): RoutineResult {
  const rest = bot.triggers.filter((t) => !(t.kind === "schedule" && t.cron === cron));
  return {
    kind: "removed",
    label: describeCron(cron),
    patch: {
      prompt: joined(paragraphs(bot.prompt).filter((p) => !p.startsWith(`${heading(cron)}:`)), bot),
      triggers: rest.length ? rest : [{ kind: "manual" }],
      paused: bot.paused,
    },
  };
}

function changeRoutine(bot: RoutineBot, old: string, cron: string, task: string): RoutineResult {
  let described = false;
  const own = paragraphs(bot.prompt).map((p) => {
    if (described || !p.startsWith(`${heading(old)}:`)) return p;
    described = true;
    return `${heading(cron)}: ${task || p.slice(heading(old).length + 1).trim()}`;
  });
  if (task && !described) own.push(`${heading(cron)}: ${task}`);
  // In the old one's place; a second trigger with the same time would run the bot twice.
  const triggers = bot.triggers
    .map((t): BotTrigger => (t.kind === "schedule" && t.cron === old ? { kind: "schedule", cron } : t))
    .filter((t, i, all) => t.kind !== "schedule" || all.findIndex((x) => x.kind === "schedule" && x.cron === t.cron) === i);
  return { kind: "changed", label: describeCron(cron), previous: describeCron(old), patch: { prompt: joined(own, bot), triggers, paused: bot.paused } };
}

/** Carries out a request on the bot's settings. Nothing is guessed when it could mean several routines. */
export function applyRoutineRequest(bot: RoutineBot, request: RoutineRequest): RoutineResult {
  const crons = schedules(bot.triggers).map((t) => t.cron);
  const labels = crons.map(describeCron).join(", ");
  if (request.kind === "add") return addRoutine(bot, request.cron, request.task);
  if (request.kind === "talk") return { kind: "talk", label: labels };
  if (request.kind === "pause") {
    return crons.length ? { kind: "paused", label: labels, patch: { prompt: bot.prompt, triggers: bot.triggers, paused: true } } : { kind: "talk", label: "" };
  }
  if (request.kind === "remove") {
    if (!crons.length) return { kind: "talk", label: "" };
    if (request.all) {
      const patch = crons.reduce<RoutineBot>((b, cron) => ({ ...b, ...removeRoutine(b, cron).patch }), bot);
      return { kind: "removed", label: labels, patch: { prompt: patch.prompt, triggers: patch.triggers, paused: patch.paused } };
    }
    const cron = request.from ? crons.find((c) => c === request.from) : crons.length === 1 ? crons[0] : undefined;
    return cron ? removeRoutine(bot, cron) : { kind: "which", label: labels };
  }
  if (!crons.length) return addRoutine(bot, request.cron, request.task);
  const named = request.from ? crons.filter((c) => c === request.from) : [];
  const others = crons.filter((c) => c !== request.cron);
  const old = named[0] ?? (others.length === 1 ? others[0] : crons.length === 1 ? crons[0] : undefined);
  return old ? changeRoutine(bot, old, request.cron, request.task) : { kind: "which", label: labels };
}

/**
 * What the agent has to know with the owner's message. Without it the agent answers "done" and starts a second
 * loop inside its own session, next to the routine Desk runs.
 */
export function routineNote(result: RoutineResult): string {
  const did = {
    added: `Desk właśnie dodał rutynę „${result.label}”. Potwierdź to jednym krótkim zdaniem.`,
    changed: `Desk właśnie zmienił rutynę „${result.previous}” na „${result.label}”. Potwierdź to jednym krótkim zdaniem.`,
    removed: `Desk właśnie usunął rutynę „${result.label}”. Potwierdź to jednym krótkim zdaniem.`,
    paused: `Desk właśnie wstrzymał rutyny tego bota (${result.label}). Potwierdź to jednym krótkim zdaniem.`,
    which: `Rutyny tego bota: ${result.label}. Desk nic nie zmienił, bo nie wiadomo, o którą chodzi. Zapytaj właściciela, którą, i podaj wzór: „zmień rutynę co 10 min na co 5 min”.`,
    talk: `Rutyny tego bota: ${result.label || "brak"}. Desk nic nie zmienił. Właściciel zmienia je zdaniem „zmień rutynę na co 5 min”, „usuń rutynę co 5 min” albo w panelu Rutyny.`,
  }[result.kind];
  return `[Desk: rutyny tego bota uruchamia Desk, nie Ty. ${did} Nie twórz własnych pętli, cronów ani harmonogramów; jeśli masz w tej sesji własną pętlę dla tej rutyny, usuń ją.]`;
}
