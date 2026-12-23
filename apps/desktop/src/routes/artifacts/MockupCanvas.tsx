import type { Artifact, ArtifactVersion } from "@desk2/protocol";
import { AppWindow, Maximize2, Minimize2, PanelRight, X } from "lucide-react";
import { useCallback, useState } from "react";
import { useTr } from "@/dc/useTr";
import { isTauriRuntime } from "@/lib/api";
import { isMac } from "@/lib/platform";
import { agentName } from "@/lib/projectView";
import { cn } from "@/lib/utils";
import { fill } from "@/routes/flow/flowModel";
import { usePrefs } from "@/state/prefs";
import { StateBadge } from "./ArtifactCard";
import { ArtifactPicture } from "./ArtifactFrame";
import { Verdicts, useFullScreen } from "./ArtifactViewer";
import { STATE_LOOK, openArtifact, useGoBeside, useShowing, type Place } from "./artifactData";
import { Canvas } from "./Canvas";
import { whenSaved } from "./mockupList";

/** The project whose canvas is open, and the mockup chosen on it with the version the owner looks at. */
export interface Open {
  project: string;
  id: string | null;
  n: number;
}

interface Props {
  open: Open;
  setOpen: (open: Open | null) => void;
  /** Mockups of the project, from the oldest. */
  items: Artifact[];
  target: { id: string } | null;
  put: (a: Artifact) => void;
}

/** The mockups of one project on a canvas; about the chosen one also its versions and the owner's review. */
export function MockupCanvas({ open, setOpen, items, target, put }: Props) {
  const tr = useTr();
  const { lang } = usePrefs();
  const { beside } = useShowing();
  const goBeside = useGoBeside();
  const [inside, setInside] = useState<string | null>(null);
  const leave = useCallback(() => setInside(null), []);
  const artifact = items.find((a) => a.id === open.id);
  // The version on the screen stays when an agent saves a newer one: the decision is about this one.
  const version = artifact && (artifact.versions.find((v) => v.n === open.n) ?? artifact.versions[artifact.versions.length - 1]);
  const isInside = !!artifact && inside === artifact.id;
  const { full, setFull, root } = useFullScreen(isInside, leave);
  const choose = (id: string | null) => {
    leave();
    setOpen({ ...open, id, n: items.find((a) => a.id === id)?.version ?? 0 });
  };
  const pick = (n: number) => setOpen({ ...open, n });
  const elsewhere = (place: Place) => {
    if (!artifact || !version) return;
    leave();
    setFull(false);
    openArtifact(artifact.id, place, version.n);
    if (place === "panel" && !beside) goBeside(artifact);
  };
  const by = (v: ArtifactVersion) => (v.author.via === "owner" ? tr("Ty") : v.author.agent ? agentName(v.author.agent) : tr("z pliku"));
  const projectName = items[0]?.projectName || tr("Bez projektu");
  const tool = (name: string, icon: React.ReactNode, run: () => void, pressed?: boolean) => (
    <button type="button" className="icon-btn" aria-label={tr(name)} title={tr(name)} aria-pressed={pressed} onClick={run}>
      {icon}
    </button>
  );
  return (
    <div ref={root} className={cn("mk-one", full && "art-full", full && isTauriRuntime() && isMac() && "art-full--lights")} role="region" aria-label={artifact?.name ?? projectName}>
      <div className="between mk-name">
        <span className="row">
          <span className="section">{artifact?.name ?? projectName}</span>
          {artifact && <span className="caption muted">{projectName}</span>}
          {artifact && version && (version.n === artifact.version ? <StateBadge state={artifact.state ?? "review"} /> : version.decision && <StateBadge state={version.decision.verdict} />)}
        </span>
        <span className="row art-tools">
          {artifact && !full && tool("Otwórz w panelu obok rozmowy", <PanelRight size={16} aria-hidden="true" />, () => elsewhere("panel"))}
          {artifact && !full && tool("Otwórz w dużym oknie", <AppWindow size={16} aria-hidden="true" />, () => elsewhere("window"))}
          {tool(full ? "Zakończ pełny ekran" : "Pełny ekran", full ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />, () => setFull(!full), full)}
          {!full && tool("Wróć do wszystkich makiet", <X size={16} aria-hidden="true" />, () => setOpen(null))}
        </span>
      </div>
      {artifact && version && (
        <div className="mk-versions" role="group" aria-label={tr("Wersje")}>
          {[...artifact.versions].reverse().map((v) => (
            <button key={v.n} type="button" aria-pressed={v.n === version.n} onClick={() => pick(v.n)}>
              <ArtifactPicture id={artifact.id} version={v.n} />
              <span className="stack">
                <span className="row">
                  {fill(tr("Wersja {n}"), v.n)}
                  {v.decision && <span className={`dot ${STATE_LOOK[v.decision.verdict][1]}`} title={tr(STATE_LOOK[v.decision.verdict][2])} />}
                </span>
                <span className="caption muted">
                  {by(v)}, {whenSaved(v.atMs, lang, tr)}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      {version && (version.note || version.restoredFrom || version.masked) && (
        <p className="caption mk-news">
          {[version.restoredFrom && fill(tr("Przywrócona wersja {n}"), version.restoredFrom), version.note, version.masked && tr("Coś, co wyglądało na hasło albo klucz, zostało zakryte.")]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      <Canvas
        key={open.project}
        project={open.project}
        items={items}
        selected={artifact?.id ?? null}
        version={version?.n ?? null}
        inside={isInside}
        target={target}
        full={full}
        onSelect={choose}
        onEnter={setInside}
        onLeave={leave}
      />
      {artifact && version && (
        <Verdicts key={`${artifact.id}-${version.n}-${version.decision?.atMs}`} artifact={artifact} version={version} newest={version.n === artifact.version} put={put} pick={pick} />
      )}
    </div>
  );
}
