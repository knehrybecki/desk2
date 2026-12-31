import type { Artifact, ArtifactKind, ArtifactState } from "@desk2/protocol";
import type { Lang } from "@/i18n";

/** What the screen Makiety shows: always one project, "" is the loose conversations. */
export interface Filter {
  kind: ArtifactKind;
  state: ArtifactState | null;
  project: string;
  /** With the cancelled ones, also when no state is chosen. */
  cancelled?: boolean;
}

export const inProject = (a: Artifact, { kind, project }: Pick<Filter, "kind" | "project">) => a.kind === kind && a.project === project;
export const matches = (a: Artifact, filter: Filter) => inProject(a, filter) && (filter.kind !== "mockup" || (filter.state ? a.state === filter.state : filter.cancelled || a.state !== "cancelled"));

/** Every project that has something, by name and with what waits in it for the owner. The loose conversations come last. */
export function projectsOf(all: Artifact[]): { id: string; name: string; waiting: number }[] {
  const found = new Map<string, { id: string; name: string; waiting: number }>();
  for (const a of all) {
    const row = found.get(a.project) ?? { id: a.project, name: a.projectName, waiting: 0 };
    if (a.state === "review") row.waiting += 1;
    found.set(a.project, row);
  }
  return [...found.values()].sort((a, b) => Number(!a.id) - Number(!b.id) || a.name.localeCompare(b.name));
}

/** A project chosen on the screen, and the one the owner worked in then. */
export interface Choice {
  project: string;
  work: string | null;
}

/**
 * The project to show: the one the owner works in, unless they chose another here since they came to it. When it has
 * nothing, the one chosen last, then one where something waits. `all`: from the one saved last.
 */
export function projectToShow(all: Artifact[], work: string | null, chosen: Choice | null): string {
  const has = (project: string | null | undefined): project is string => all.some((a) => a.project === project);
  if (chosen?.work === work && has(chosen.project)) return chosen.project;
  if (has(work)) return work;
  if (has(chosen?.project)) return chosen.project;
  return (all.find((a) => a.state === "review") ?? all[0])?.project ?? "";
}

/** "N czeka" for one, five and more; "N czekają" for 2–4, 22–24 and so on. */
export const fewWait = (n: number) => n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14);

/** "dziś, 20:47", "wczoraj, 16:05", "20 grudnia, 11:02". */
export function whenSaved(ms: number, lang: Lang, tr: (text: string) => string, now = Date.now()): string {
  const at = new Date(ms);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const ago = Math.round((day(new Date(now)) - day(at)) / 86_400_000);
  const time = at.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
  const year = at.getFullYear() === new Date(now).getFullYear() ? undefined : ("numeric" as const);
  return `${ago === 0 ? tr("dziś") : ago === 1 ? tr("wczoraj") : at.toLocaleDateString(lang, { day: "numeric", month: "long", year })}, ${time}`;
}
