import { AppWindow, FileText, Image, PanelRight } from "lucide-react";
import type { ArtifactKind, ArtifactState } from "@desk2/protocol";
import { IconMockup } from "@/components/icons";
import { useTr } from "@/dc/useTr";
import { fill } from "@/routes/flow/flowModel";
import { KIND_NAME, PLACE_NAME, STATE_LOOK, openArtifact, otherPlace, useArtifact, useShowing } from "./artifactData";
import { ArtifactThumb } from "./ArtifactFrame";

export function KindIcon({ kind }: { kind: ArtifactKind }) {
  if (kind === "mockup") return <IconMockup width={16} height={16} />;
  const Icon = kind === "document" ? FileText : Image;
  return <Icon size={16} aria-hidden="true" />;
}

export function StateBadge({ state }: { state: ArtifactState }) {
  const tr = useTr();
  const [badge, dot, name] = STATE_LOOK[state];
  return (
    <span className={`badge ${badge}`}>
      <span className={`dot ${dot}`} aria-hidden="true" />
      {tr(name)}
    </span>
  );
}

/** An artifact saved in this conversation, as it is now; a click opens it. */
export function ArtifactCard({ id }: { id: string }) {
  const tr = useTr();
  const { artifact, ready, error } = useArtifact(id);
  const showing = useShowing();
  const place = otherPlace(showing);
  if (!artifact) {
    return (
      <section className="art-card art-card--note surface muted" aria-busy={!ready && !error}>
        <IconMockup width={16} height={16} />
        <span>{error ? `${tr("Nie udało się wczytać artefaktu:")} ${error}` : ready ? tr("Tego artefaktu nie ma już w Desku.") : tr("Wczytuję artefakt…")}</span>
      </section>
    );
  }
  const { decision, state } = artifact;
  const latest = artifact.versions[artifact.versions.length - 1];
  return (
    <section className="art-card surface" data-artifact={id} aria-label={artifact.name}>
      <button type="button" className="art-card-main" onClick={() => openArtifact(id)}>
        <ArtifactThumb id={id} version={artifact.version} />
        <span className="art-card-text">
          <span className="row art-card-name">
            <KindIcon kind={artifact.kind} />
            <span className="section">{artifact.name}</span>
          </span>
          <span className="row wrap caption muted">
            {state && <StateBadge state={state} />}
            <span>
              {tr(KIND_NAME[artifact.kind])}, {fill(tr("wersja {n}"), artifact.version)}
            </span>
          </span>
          {(decision?.note || latest.note) && <span className="caption muted art-card-more">{decision?.note || latest.note}</span>}
          <span className="art-card-open">{state === "review" ? tr("Obejrzyj i oceń") : tr("Otwórz")}</span>
        </span>
      </button>
      {/* A plain click opens it where the owner opened one last; this is the other place. */}
      {showing.beside && (
        <button type="button" className="btn-ghost btn-sm art-card-other" onClick={() => openArtifact(id, place)}>
          {place === "panel" ? <PanelRight size={13} aria-hidden="true" /> : <AppWindow size={13} aria-hidden="true" />}
          {tr(PLACE_NAME[place])}
        </button>
      )}
    </section>
  );
}
