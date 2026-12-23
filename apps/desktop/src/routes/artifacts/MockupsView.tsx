import type { Artifact, ArtifactKind, ArtifactState } from "@desk2/protocol";
import { LayoutTemplate } from "lucide-react";
import { useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useDeskLocked } from "@/components/lockContext";
import { useTr } from "@/dc/useTr";
import { fill } from "@/routes/flow/flowModel";
import { usePrefs } from "@/state/prefs";
import { StateBadge } from "./ArtifactCard";
import { ArtifactPicture } from "./ArtifactFrame";
import { openArtifact, useArtifacts } from "./artifactData";
import { fewWait, inProject, matches, projectsOf, whenSaved, type Filter } from "./mockupList";

const STATES: [ArtifactState | null, string][] = [
  [null, "Wszystkie"],
  ["review", "Do oceny"],
  ["changes", "Do poprawy"],
  ["accepted", "Zaakceptowane"],
];
const KINDS: [ArtifactKind, string][] = [
  ["mockup", "Makiety"],
  ["document", "Dokumenty"],
  ["other", "Inne artefakty"],
];

/** Stays when the owner goes to another screen and comes back. */
let kept: Filter = { kind: "mockup", state: null, project: null };

export function MockupsView() {
  // A locked Desk serves no pages: they would load as missing and stay so.
  return useDeskLocked() ? null : <Mockups />;
}

function Mockups() {
  const tr = useTr();
  const { artifacts, ready, error } = useArtifacts();
  const [filter, setFilter] = useState(kept);
  const see = (more: Partial<Filter>) => setFilter((kept = { ...filter, ...more }));
  const waiting = artifacts.filter((a) => a.state === "review").length;
  const kinds = KINDS.filter(([kind]) => kind === "mockup" || artifacts.some((a) => a.kind === kind));
  const projects = projectsOf(artifacts, filter.kind);
  // The last one of a kind or of a project may be gone since.
  const now: Filter = {
    ...filter,
    kind: kinds.some(([kind]) => kind === filter.kind) ? filter.kind : "mockup",
    project: projects.some(({ id }) => id === filter.project) ? filter.project : null,
  };
  const shown = artifacts.filter((a) => matches(a, now));
  const here = artifacts.filter((a) => inProject(a, now));
  return (
    <div className="scr mk">
      <header className="mk-head">
        <div>
          <h1>{tr("Makiety")}</h1>
          <p className="caption muted" role="status">
            {!ready
              ? error || tr("Wczytuję makiety…")
              : !artifacts.length
                ? tr("Tu zobaczysz ekrany, które agenci zaproponują przed budową.")
                : waiting
                  ? fill(tr(fewWait(waiting) ? "{n} czekają na Twoją ocenę" : "{n} czeka na Twoją ocenę"), waiting)
                  : tr("Nic nie czeka na Twoją ocenę")}
          </p>
        </div>
        {artifacts.length > 0 && (
          <div className="row mk-filters">
            {now.kind === "mockup" && (
              <div className="seg" role="group" aria-label={tr("Stan")}>
                {STATES.map(([state, name]) => {
                  const count = state && here.filter((a) => a.state === state).length;
                  return (
                    <button key={name} type="button" aria-pressed={now.state === state} onClick={() => see({ state })}>
                      {tr(name)}
                      {!!count && <span className="mono">{count}</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {kinds.length > 1 && (
              <select className="field" aria-label={tr("Rodzaj")} value={now.kind} onChange={(e) => see({ kind: e.target.value as ArtifactKind })}>
                {kinds.map(([kind, name]) => (
                  <option key={kind} value={kind}>
                    {tr(name)}
                  </option>
                ))}
              </select>
            )}
            <select
              className="field"
              aria-label={tr("Projekt")}
              value={now.project === null ? "all" : `p${now.project}`}
              onChange={(e) => see({ project: e.target.value === "all" ? null : e.target.value.slice(1) })}
            >
              <option value="all">{tr("Wszystkie projekty")}</option>
              {projects.map(({ id, name }) => (
                <option key={id} value={`p${id}`}>
                  {name || tr("Bez projektu")}
                </option>
              ))}
            </select>
          </div>
        )}
      </header>
      {ready && (
        <div className="mk-body">
          {!artifacts.length ? (
            <Empty />
          ) : (
            <div className="mk-list">
              {shown.length ? (
                <ul>
                  {shown.map((a) => (
                    <li key={a.id}>
                      <Card artifact={a} open={() => openArtifact(a.id)} />
                    </li>
                  ))}
                </ul>
              ) : now.kind === "mockup" && !here.length && now.project === null ? (
                <Empty />
              ) : (
                <p className="muted mk-none">{tr("Żadna makieta nie pasuje do tych filtrów.")}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Card({ artifact: a, open }: { artifact: Artifact; open: () => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const { author } = a.versions[a.versions.length - 1];
  return (
    <button type="button" className="mk-card surface" data-artifact={a.id} onClick={open}>
      <ArtifactPicture id={a.id} version={a.version} />
      <span className="between">
        <span className="section">{a.name}</span>
        {a.state && <StateBadge state={a.state} />}
      </span>
      <span className="row caption muted mk-meta">
        {author.agent && <AgentAvatar id={author.agent} size="xs" />}
        <span>{[a.projectName, fill(tr("wersja {n}"), a.version), whenSaved(a.updatedMs, lang, tr)].filter(Boolean).join(" · ")}</span>
      </span>
      {a.state === "changes" && a.decision?.note && <span className="mk-said">{a.decision.note}</span>}
    </button>
  );
}

function Empty() {
  const tr = useTr();
  const [copied, setCopied] = useState(false);
  const ask = tr("Zanim zbudujesz ten ekran, pokaż mi jego makietę w Desku.");
  return (
    <div className="muted mk-empty">
      <LayoutTemplate size={24} aria-hidden="true" />
      <h2 className="heading">{tr("Nie ma jeszcze żadnej makiety")}</h2>
      <p>{tr("Poproś agenta w rozmowie o makietę ekranu. Pojawi się tutaj, a Ty ją zaakceptujesz albo napiszesz, co poprawić.")}</p>
      <blockquote className="surface">
        <p>{ask}</p>
        <button type="button" className="btn-ghost btn-sm" onClick={() => void navigator.clipboard.writeText(ask).then(() => setCopied(true), () => {})}>
          {tr(copied ? "Skopiowano" : "Kopiuj")}
        </button>
      </blockquote>
      <p className="caption">{tr("Aider, Cursor i Antigravity w terminalu nie mają narzędzi Deska. Dopisz im: „Zapisz ją w folderze .desk/artifacts/makiety”.")}</p>
    </div>
  );
}
