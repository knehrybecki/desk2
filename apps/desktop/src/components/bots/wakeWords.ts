/** The words for what wakes a bot: its form, its row in the panel, its card in the conversation and the runs it had. */
import type { Bot, BotHappening, BotRun, BotSleep, BotTrigger, BotWake } from "@desk2/protocol";
import { plural } from "@/lib/answerParts";
import { baseName, fmtRunTime, triggerLabel } from "@/routes/automationsModel";

type Tr = (text: string) => string;
export type EventTrigger = Exclude<BotTrigger, { kind: "schedule" } | { kind: "manual" }>;
type FileTrigger = Extract<BotTrigger, { kind: "fileChange" }>;

export const USUAL_WAKE: BotWake = { pace: "now", limit: 10, night: true };
export const LIMITS = [5, 10, 20];
export const PACES: Record<BotWake["pace"], string> = { now: "Od razu", hourly: "Raz na godzinę", daily: "Raz dziennie rano" };

/** What a file has to do to wake the bot. Another pattern, from the phone or an agent, is `pattern`. */
export const FILE_WHENS = {
  pdf: { name: "przybędzie plik PDF", glob: "**/*.pdf", added: true },
  any: { name: "przybędzie dowolny plik", glob: "**/*", added: true },
  change: { name: "zmieni się dowolny plik", glob: "**/*", added: false },
} as const;
export type FileWhen = keyof typeof FILE_WHENS | "pattern";
export const PATTERN_NAME = "zmieni się plik według wzorca";

export const isEvent = (t: BotTrigger): t is EventTrigger => t.kind !== "schedule" && t.kind !== "manual";

export function fileWhen(t: Pick<FileTrigger, "glob" | "added">): FileWhen {
  const known = (Object.keys(FILE_WHENS) as (keyof typeof FILE_WHENS)[]).find((k) => FILE_WHENS[k].glob === t.glob && FILE_WHENS[k].added === !!t.added);
  return known ?? "pattern";
}

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, key: string) => String(values[key] ?? all));

export const times = (n: number, tr: Tr) => `${n} ${plural(n, tr("raz"), tr("razy"), tr("razy"))}`;

/** The folder of a trigger on files; without one of its own it is the project. */
export const folderOf = (t: FileTrigger, project: string) => t.folder || project;

/** One plain sentence: what comes out of the choices in the form. */
export function wakeSentence(t: BotTrigger, project: string, tr: Tr): string {
  const at = baseName(project);
  switch (t.kind) {
    case "schedule": case "manual": return "";
    case "fileChange": {
      const when = fileWhen(t);
      const folder = baseName(folderOf(t, project));
      if (when !== "pattern") return fill(tr("Obudzi się, gdy w folderze {folder} {when}."), { folder, when: tr(FILE_WHENS[when].name) });
      return fill(tr(t.added ? "Obudzi się, gdy w folderze {folder} przybędzie plik pasujący do {glob}." : "Obudzi się, gdy w folderze {folder} zmieni się plik pasujący do {glob}."), { folder, glob: t.glob });
    }
    case "gitPush": return t.branch
      ? fill(tr("Obudzi się, gdy wypchniesz zmiany z {project} na gałąź {branch}."), { project: at, branch: t.branch })
      : fill(tr("Obudzi się, gdy wypchniesz zmiany z {project} na dowolną gałąź."), { project: at });
    case "gitPr": return fill(tr("Obudzi się, gdy w {project} pojawi się lub zmieni PR."), { project: at });
    case "gitIssue": return fill(tr(t.label ? "Obudzi się, gdy w {project} pojawi się lub zmieni zgłoszenie z etykietą {label}." : "Obudzi się, gdy w {project} pojawi się lub zmieni zgłoszenie."), { project: at, label: t.label ?? "" });
    case "testResult": return fill(tr("Obudzi się, gdy w {project} na gałęzi {branch} {when}."), {
      project: at, branch: t.branch || tr("dowolnej"), when: tr(t.failuresOnly === false ? "testy się skończą" : "testy się nie udadzą"),
    });
    case "webhook": return fill(tr("Obudzi się, gdy inny program wywoła adres {path}."), { path: t.path });
  }
}

/** The name of an event routine in the panel, and what it is about below. */
export function routineName(t: EventTrigger, project: string, tr: Tr): { title: string; at: string } {
  switch (t.kind) {
    case "fileChange": {
      const when = fileWhen(t);
      const title = when === "pdf" ? tr("Nowy plik PDF") : when === "any" ? tr("Nowy plik") : when === "change" ? tr("Zmiana w plikach") : `${tr(t.added ? "Nowy plik" : "Zmiana w plikach")} · ${t.glob}`;
      return { title, at: baseName(folderOf(t, project)) };
    }
    case "gitPush": return { title: t.branch ? fill(tr("Push na gałąź {branch}"), { branch: t.branch }) : tr("Push na dowolną gałąź"), at: baseName(project) };
    case "gitPr": case "gitIssue": case "testResult": return { title: triggerLabel(t, tr), at: baseName(project) };
    case "webhook": return { title: triggerLabel(t, tr), at: "" };
  }
}

/** The name that `trouble.source` has for this trigger. */
const sourceOf = (t: EventTrigger, project: string) =>
  t.kind === "fileChange" ? `folder|${folderOf(t, project)}` : ({ gitPush: "git", gitPr: "github", gitIssue: "issues", testResult: "ci", webhook: "webhook" })[t.kind];

/** The trigger that cannot be read now. */
export const troubled = (bot: Bot): EventTrigger | undefined => {
  const source = bot.wakes?.trouble?.source;
  return bot.triggers.filter(isEvent).find((t) => sourceOf(t, bot.projectPath) === source);
};

const clock = (ms: number) => new Date(ms).toLocaleTimeString("pl", { hour: "2-digit", minute: "2-digit" });

/** How many things wait, in the words of what this bot listens to. */
export function things(bot: Bot, n: number, tr: Tr): string {
  const files = bot.triggers.filter(isEvent).every((t) => t.kind === "fileChange");
  return `${n} ${files ? plural(n, tr("plik"), tr("pliki"), tr("plików")) : plural(n, tr("zdarzenie"), tr("zdarzenia"), tr("zdarzeń"))}`;
}

/** "3 pliki czekają". */
export const thingsWait = (bot: Bot, n: number, tr: Tr) => `${things(bot, n, tr)} ${plural(n, tr("czeka"), tr("czekają"), tr("czeka"))}`;

const waits = (n: number, tr: Tr) => `${n} ${plural(n, tr("czeka"), tr("czekają"), tr("czeka"))}`;

export interface WakeLine {
  text: string;
  tone: "" | "amber" | "rose";
}

/** The state of one routine, in a few words. */
export function wakeLine(bot: Bot, t: EventTrigger, now: number, tr: Tr): WakeLine {
  const s = bot.wakes;
  if (bot.paused) return { text: tr("Wyłączone"), tone: "" };
  if (!s) return { text: "", tone: "" };
  const and = (text: string) => (s.waiting ? `${text}, ${waits(s.waiting, tr)}` : text);
  if (s.trouble && s.trouble.source === sourceOf(t, bot.projectPath)) {
    const since = fmtRunTime(s.trouble.sinceMs, now, tr);
    return { text: fill(tr("Brak dostępu od {time}"), { time: since.startsWith(tr("Dziś")) ? clock(s.trouble.sinceMs) : since }), tone: "amber" };
  }
  switch (s.hold) {
    case "stopped": return { text: and(tr("Wstrzymane")), tone: "rose" };
    case "limit": return { text: and(tr("Limit na dziś")), tone: "amber" };
    case "working": return { text: and(tr("Pracuje")), tone: "" };
    case "ready": case "merging": return { text: and(tr("Zaraz się obudzi")), tone: "" };
    case "pace": return { text: and(s.untilMs ? fill(tr("Obudzi się o {time}"), { time: clock(s.untilMs) }) : tr("Zaraz się obudzi")), tone: "" };
    case "own": return { text: fill(tr("{waits} na następne obudzenie"), { waits: waits(s.waiting, tr) }), tone: "" };
    case "night": if (s.waiting) return { text: and(tr("Zbiera do rana")), tone: "" };
  }
  if (t.kind === "webhook") return { text: tr("Czeka na wywołanie"), tone: "" };
  if (!s.checkedMs) return { text: tr("Jeszcze nie sprawdzone"), tone: "" };
  const minutes = Math.floor((now - s.checkedMs) / 60_000);
  return { text: minutes < 1 ? tr("Sprawdzone przed chwilą") : minutes < 60 ? fill(tr("Sprawdzone {n} min temu"), { n: minutes }) : fill(tr("Sprawdzone o {time}"), { time: clock(s.checkedMs) }), tone: "" };
}

/** What the list of bots says instead of the model, when the bot cannot do its work. */
export function listLine(bot: Bot, tr: Tr): (WakeLine & { idle: boolean }) | null {
  if (bot.paused || !bot.wakes) return null;
  if (bot.wakes.trouble) return { text: tr("Brak dostępu"), tone: "amber", idle: true };
  if (bot.wakes.hold === "stopped") return { text: tr("Wstrzymany"), tone: "rose", idle: true };
  if (bot.wakes.hold === "limit") return { text: tr("Limit na dziś"), tone: "amber", idle: false };
  return null;
}

const shortName = (h: BotHappening) => (h.folder ? baseName(h.name) : h.name);

function thing(h: BotHappening, tr: Tr): string {
  switch (h.what) {
    case "added": case "changed": case "removed": return shortName(h);
    case "push": return fill(tr("Push na gałąź {branch}"), { branch: h.name });
    case "pull": return `PR #${h.name}`;
    case "issue": return `${tr("Zgłoszenie")} #${h.name}`;
    case "testResult": return h.github?.kind === "testResult" ? [h.github.name, h.github.branch, h.github.conclusion].filter(Boolean).join(" · ") : `CI #${h.name}`;
    case "call": return `Webhook ${h.name}`;
  }
}

function countOf(by: BotHappening[], tr: Tr): string {
  const n = by.length;
  if (by.every((h) => h.folder)) return `${n} ${plural(n, tr("plik"), tr("pliki"), tr("plików"))}`;
  if (by.every((h) => h.what === "pull")) return `${n} PR`;
  return `${n} ${plural(n, tr("zdarzenie"), tr("zdarzenia"), tr("zdarzeń"))}`;
}

/** A run in the list of the last wakings. */
export function wokeTitle(woke: NonNullable<BotRun["woke"]>, tr: Tr): string {
  if (woke.by.length === 1) return thing(woke.by[0], tr);
  return fill(tr(woke.night ? "{things} z nocy" : "{things} naraz"), { things: countOf(woke.by, tr) });
}

/** Why the bot woke up, as a sentence without its end. */
export function wokeBy(run: BotRun, tr: Tr): string | null {
  const by = run.woke?.by;
  if (!by?.length) return null;
  const [h] = by;
  if (by.length === 1) {
    const at = h.folder ? ` ${fill(tr("w folderze {folder}"), { folder: baseName(h.folder) })}` : "";
    switch (h.what) {
      case "added": return fill(tr("Obudził go plik {name}"), { name: shortName(h) }) + at;
      case "changed": return fill(tr("Obudziła go zmiana pliku {name}"), { name: shortName(h) }) + at;
      case "removed": return fill(tr("Obudziło go usunięcie pliku {name}"), { name: shortName(h) }) + at;
      case "push": return fill(tr("Obudził go push na gałąź {branch}"), { branch: h.name });
      case "pull": return fill(tr(h.github ? "Obudził go PR #{number}" : "Obudził go nowy PR #{number}"), { number: h.name });
      case "issue": return fill(tr("Obudziło go zgłoszenie #{number}"), { number: h.name });
      case "testResult": return fill(tr("Obudził go wynik testów {result}"), { result: thing(h, tr) });
      case "call": return tr("Obudził go webhook");
    }
  }
  const n = by.length;
  const names = n <= 3 ? `: ${by.map((x) => thing(x, tr)).join(", ")}` : "";
  // "Obudziły go 3 pliki", but "Obudziło go 12 plików".
  const text = plural(n, "", tr("Obudziły go {things} naraz"), tr("Obudziło go {things} naraz"));
  return fill(text, { things: countOf(by, tr) }) + names;
}

export type StateKind = "trouble" | "stopped" | "limit" | "night";

/** The card at the end of the conversation: only when the bot sleeps although there is something for it, or cannot see. */
export function stateOf(bot: Bot): StateKind | null {
  const s: BotSleep | undefined = bot.wakes;
  if (bot.paused || !s) return null;
  if (s.trouble) return "trouble";
  if (s.hold === "stopped") return "stopped";
  if (s.waiting && (s.hold === "limit" || s.hold === "night")) return s.hold;
  return null;
}

export const hour = clock;
export { fill };
