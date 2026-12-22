import type { Artifact, ArtifactEvent, ArtifactVerdict, ArtifactVersion } from "@desk2/protocol";

/** Artifacts for the browser preview and the tests; the app has its own. */
export const ARTIFACT_NOW = new Date(2026, 11, 22, 21, 30).getTime();
const MIN = 60_000;

export const artifactVersion = (n: number, more: Partial<ArtifactVersion> = {}): ArtifactVersion => ({
  n,
  atMs: ARTIFACT_NOW - (10 - n) * MIN,
  author: { agent: "claude", session: "seschat:sklep-claude-1", tile: "sklep-claude-1", via: "tool" },
  size: 2_400,
  sha: `sha-${n}`,
  note: "",
  restoredFrom: null,
  masked: false,
  decision: null,
  ...more,
});

/** Puts the fields that follow from the versions in place, like the app does. */
export function artifactOf(versions: ArtifactVersion[], more: Partial<Artifact> = {}): Artifact {
  const latest = versions[versions.length - 1];
  const kind = more.kind ?? "mockup";
  return {
    id: "koszyk-na-telefonie-1a2b3c",
    name: "Koszyk na telefonie",
    kind,
    format: "html",
    project: "/Users/fixture/projects/sklep",
    projectName: "sklep",
    createdMs: versions[0].atMs,
    updatedMs: latest.atMs,
    version: latest.n,
    state: kind === "mockup" ? (latest.decision?.verdict ?? "review") : null,
    decision: latest.decision,
    versions,
    ...more,
  };
}

const PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:16px system-ui;padding:40px}</style><h1>Koszyk</h1><p>Dwa produkty, dostawa jutro.</p>`;

let all: Artifact[] = [
  artifactOf([
    artifactVersion(1, { decision: { verdict: "changes", note: "Większy przycisk zapłaty.", atMs: ARTIFACT_NOW - 5 * MIN } }),
    artifactVersion(2, { author: { agent: "codex", session: "sklep-codex-1", tile: "sklep-codex-1", via: "tool" }, note: "Większy przycisk zapłaty." }),
  ]),
  artifactOf([artifactVersion(1)], { id: "plan-wdrozenia-4d5e6f", name: "Plan wdrożenia", kind: "document", format: "markdown" }),
];
const listeners = new Set<(e: ArtifactEvent) => void>();

function change(id: string, saved: boolean, next: (a: Artifact) => ArtifactVersion[]): Artifact {
  const old = all.find((a) => a.id === id);
  if (!old) throw new Error("Nie ma takiego artefaktu.");
  const { name, kind, format, project, projectName } = old;
  const artifact = artifactOf(next(old), { id, name, kind, format, project, projectName });
  all = all.map((a) => (a.id === id ? artifact : a));
  listeners.forEach((fn) => fn({ ...artifact, saved }));
  return artifact;
}

export const artifactFixture = {
  page: PAGE,
  list: () => all,
  decide: (id: string, verdict: ArtifactVerdict | null, note: string) =>
    change(id, false, ({ versions }) => versions.map((v, i) => (i === versions.length - 1 ? { ...v, decision: verdict && { verdict, note, atMs: Date.now() } } : v))),
  restore: (id: string, n: number) =>
    change(id, false, ({ versions, version }) => [
      ...versions,
      artifactVersion(version + 1, { atMs: Date.now(), restoredFrom: n, author: { agent: "", session: "", tile: null, via: "owner" } }),
    ]),
  onChange: async (cb: (e: ArtifactEvent) => void) => {
    listeners.add(cb);
    return () => void listeners.delete(cb);
  },
};
