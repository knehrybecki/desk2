import type { Artifact, ArtifactKind, ArtifactState } from "@desk2/protocol";
import { useRef, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { IconMockup } from "@/components/icons";
import { useDeskLocked } from "@/components/lockContext";
import { ViewMenu } from "@/components/ViewMenu";
import { useTr } from "@/dc/useTr";
import { fill } from "@/routes/flow/flowModel";
import { normalizeProjectPath } from "@/routes/sessionsModel";
import { projectRoot } from "@/lib/sessionHistory";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { StateBadge } from "./ArtifactCard";
import { ArtifactPicture, running } from "./ArtifactFrame";
import { openArtifact, useArtifacts } from "./artifactData";
import { MockupCanvas, type Open } from "./MockupCanvas";
import { fewWait, matches, projectToShow, projectsOf, whenSaved, type Choice, type Filter } from "./mockupList";

const STATES: [ArtifactState | null, string][] = [
  [null, "Wszystkie"],
  ["review", "Do oceny"],
  ["changes", "Do poprawy"],
  ["accepted", "Zaakceptowane"],
  ["cancelled", "Anulowane"],
];
const KINDS: [ArtifactKind, string][] = [
  ["mockup", "Makiety"],
  ["document", "Dokumenty"],
  ["other", "Inne artefakty"],
];

/** Stays when the owner goes to another screen and comes back. The state is of one project: in another it could hide what waits. */
let kept: Pick<Filter, "kind" | "state"> & { of: string | null } = { kind: "mockup", state: null, of: null };
let keptOpen: Open | null = null;

const CANCELLED = "desk2.mockups.cancelled";
const CHOSEN = "desk2.mockups.project";
const lastChosen = (): Choice | null => {
  try {
    const { project, work } = JSON.parse(localStorage.getItem(CHOSEN) ?? "null") ?? {};
    return typeof project === "string" ? { project, work: typeof work === "string" ? work : null } : null;
  } catch {
    return null;
  }
};

/** The project of the chosen session, by its main folder also in a worktree. */
function useWorkProject(artifacts: Artifact[]): string | null {
  const { projects, sessions, activeSlug } = useDesk();
  const path = sessions.find((s) => s.slug === activeSlug)?.path;
  if (!path) return null;
  const root = projectRoot(path, projects);
  const known = artifacts.find((a) => normalizeProjectPath(a.project) === root)?.project;
  // Desk may not know the worktree; what the session has saved tells its project too.
  return known ?? artifacts.find((a) => a.versions.some((v) => v.author.tile === activeSlug))?.project ?? root;
}

export function MockupsView() {
  // A locked Desk serves no pages: they would load as missing and stay so.
  return useDeskLocked() ? null : <Mockups />;
}

function Mockups() {
  const tr = useTr();
  const { artifacts, ready, error, put } = useArtifacts();
  const [filter, setFilter] = useState(kept);
  const [keptOne, setOpenHere] = useState(keptOpen);
  const [target, setTarget] = useState<{ id: string } | null>(null);
  const [runs, setRuns] = useState(0);
  const [cancelled, setCancelled] = useState(() => localStorage.getItem(CANCELLED) === "1");
  const showCancelled = (on: boolean) => {
    setCancelled(on);
    try {
      localStorage.setItem(CANCELLED, on ? "1" : "0");
    } catch {
      /* The choice lasts until the screen is left. */
    }
  };
  const work = useWorkProject(artifacts);
  // What is on the screen stays there when another project gets something new.
  const chosen = useRef(useState(lastChosen)[0]);
  const project = projectToShow(artifacts, work, chosen.current);
  if (ready && artifacts.length) chosen.current = { project, work: work ?? chosen.current?.work ?? null };
  const open = keptOne?.project === project ? keptOne : null;
  const here = artifacts.filter((a) => a.project === project);
  const held = running.holds(here.filter((a) => a.kind === "mockup" && a.format === "html").map((a) => a.id));
  const setOpen = (next: Open | null) => setOpenHere((keptOpen = next));
  const see = (more: Partial<Filter>) => {
    const next = { ...now, ...more };
    setFilter((kept = { kind: next.kind, state: next.state, of: next.project }));
    if ("project" in more || "kind" in more) setOpen(null);
  };
  const toProject = (id: string) => {
    chosen.current = { project: id, work };
    try {
      localStorage.setItem(CHOSEN, JSON.stringify(chosen.current));
    } catch {
      /* The choice lasts until the screen is left. */
    }
    see({ project: id, kind: "mockup", state: null });
  };
  const show = (a: Artifact) => {
    if (a.kind !== "mockup") return openArtifact(a.id);
    setOpen({ project: a.project, id: a.id, n: a.version });
    setTarget({ id: a.id });
  };
  const waiting = artifacts.filter((a) => a.state === "review");
  const elsewhere = waiting.filter((a) => a.project !== project);
  const kinds = KINDS.filter(([kind]) => here.some((a) => a.kind === kind));
  const now: Filter = {
    kind: kinds.some(([kind]) => kind === filter.kind) ? filter.kind : (kinds[0]?.[0] ?? "mockup"),
    state: filter.of === project ? filter.state : null,
    project,
    cancelled,
  };
  const onCanvas = open ? here.filter((a) => a.kind === "mockup" && (cancelled || a.state !== "cancelled" || a.id === open.id)).sort((a, b) => a.createdMs - b.createdMs) : [];
  // The one on the canvas stays in the list, also when the review has just changed its state.
  const shown = here.filter((a) => matches(a, now) || (open && a.id === open.id));
  const board = here.find((a) => a.kind === "mockup" && matches(a, { ...now, kind: "mockup" }));
  const radio = (label: string, on: boolean, pick: () => void, disabled = false) => (
    <button type="button" role="menuitemradio" aria-checked={on} disabled={disabled} onClick={pick}>{tr(label)}</button>
  );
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
                : waiting.length
                  ? fill(tr(fewWait(waiting.length) ? "{n} czekają na Twoją ocenę" : "{n} czeka na Twoją ocenę"), waiting.length)
                  : tr("Nic nie czeka na Twoją ocenę")}
            {elsewhere.length > 0 && (
              <>
                {" · "}
                <button
                  type="button"
                  className="mk-elsewhere"
                  onClick={() => {
                    toProject(elsewhere[0].project);
                    show(elsewhere[0]);
                  }}
                >
                  {fill(tr("w innych projektach: {n}"), elsewhere.length)}
                </button>
              </>
            )}
          </p>
        </div>
        <ViewMenu className="mk-view" label={tr("Widok makiet")} link={tr("Wszystkie ustawienia")}>
          {(close) => (
            <>
              <div className="gp-head">{tr("Układ")}</div>
              {radio("Siatka kart", !open, () => { close(); setOpen(null); })}
              {radio("Plansza", !!open, () => { close(); if (!open && board) show(board); }, !board)}
              <div className="sep" />
              <div className="gp-head">{tr("Pokazuj")}</div>
              {radio("Tylko czekające i przyjęte", !cancelled, () => showCancelled(false))}
              {radio("Pokaż także odrzucone", cancelled, () => showCancelled(true))}
            </>
          )}
        </ViewMenu>
        {(now.kind === "mockup" || kinds.length > 1) && artifacts.length > 0 && (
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
          </div>
        )}
        {artifacts.length > 0 && (
          <div className="seg mk-projects" role="group" aria-label={tr("Projekt")}>
            {projectsOf(artifacts).map(({ id, name, waiting: n }) => (
              <button key={id} type="button" aria-pressed={id === project} title={id || undefined} onClick={() => id !== project && toProject(id)}>
                <span className="mk-project">{name || tr("Bez projektu")}</span>
                {n > 0 && (
                  <span className="badge badge--amber">
                    <span className="sr-only">{tr("Do oceny")}: </span>
                    {n}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </header>
      {held && (
        <div className="art-held mk-held-all" role="status">
          <span>{tr("Desk zamknął się nagle, gdy te makiety były na ekranie. Pokazuję je bez skryptów, więc część może być pusta.")}</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => {
              running.forgive();
              setRuns(runs + 1);
            }}
          >
            {tr("Uruchom skrypty")}
          </button>
        </div>
      )}
      {ready && (
        <div key={runs} className="mk-body" data-one={onCanvas.length > 0}>
          {!artifacts.length ? (
            <Empty />
          ) : (
            <div className="mk-list">
              {shown.length ? (
                <ul>
                  {shown.map((a) => (
                    <li key={a.id}>
                      <Card artifact={a} current={open?.id === a.id} open={() => show(a)} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted mk-none">{tr("Żadna makieta nie pasuje do tych filtrów.")}</p>
              )}
            </div>
          )}
          {open && onCanvas.length > 0 && <MockupCanvas open={open} setOpen={setOpen} items={onCanvas} target={target} put={put} />}
        </div>
      )}
    </div>
  );
}

function Card({ artifact: a, current, open }: { artifact: Artifact; current: boolean; open: () => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const { author } = a.versions[a.versions.length - 1];
  return (
    <button type="button" className="mk-card surface" data-artifact={a.id} aria-current={current || undefined} onClick={open}>
      <ArtifactPicture id={a.id} version={a.version} />
      <span className="between">
        <span className="section">{a.name}</span>
        {a.state && <StateBadge state={a.state} />}
      </span>
      <span className="row caption muted mk-meta">
        {author.agent && <AgentAvatar id={author.agent} size="xs" />}
        <span>{[a.projectName, fill(tr("wersja {n}"), a.version), whenSaved(a.updatedMs, lang, tr)].filter(Boolean).join(" · ")}</span>
      </span>
      {(a.state === "changes" || a.state === "cancelled") && a.decision?.note &&<span className="mk-said">{a.decision.note}</span>}
    </button>
  );
}

function Empty() {
  const tr = useTr();
  const [copied, setCopied] = useState(false);
  const ask = tr("Zanim zbudujesz ten ekran, pokaż mi jego makietę w Desku.");
  return (
    <div className="muted mk-empty">
      <IconMockup width={24} height={24} />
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
