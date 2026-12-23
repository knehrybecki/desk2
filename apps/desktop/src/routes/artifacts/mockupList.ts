import type { Artifact, ArtifactKind, ArtifactState } from "@desk2/protocol";
import type { Lang } from "@/i18n";

/** What the screen Makiety shows. `project`: null is every one, "" the loose conversations. */
export interface Filter {
  kind: ArtifactKind;
  state: ArtifactState | null;
  project: string | null;
}

export const inProject = (a: Artifact, { kind, project }: Pick<Filter, "kind" | "project">) => a.kind === kind && (project === null || a.project === project);
export const matches = (a: Artifact, filter: Filter) => inProject(a, filter) && (filter.kind !== "mockup" || !filter.state || a.state === filter.state);

/** The projects that have something of this kind, by name. */
export function projectsOf(all: Artifact[], kind: ArtifactKind): { id: string; name: string }[] {
  const found = new Map<string, string>();
  for (const a of all) if (a.kind === kind && !found.has(a.project)) found.set(a.project, a.projectName);
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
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
