import type { Artifact, ArtifactVersion } from "@desk2/protocol";
import { Check, RotateCcw, X } from "lucide-react";
import { useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Dialog } from "@/components/ui/dialog";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { agentName } from "@/lib/projectView";
import { usePrefs } from "@/state/prefs";
import { useCommand } from "@/routes/flow/flowData";
import { fill } from "@/routes/flow/flowModel";
import { KindIcon, StateBadge } from "./ArtifactCard";
import { ArtifactPage } from "./ArtifactFrame";
import { STATE_LOOK, closeArtifact, useArtifactNotice, useArtifacts, useShownArtifact } from "./artifactData";

/** The artifact opened from a card or a notice, over any screen; also tells about new ones. */
export function ArtifactViewer({ locked }: { locked: boolean }) {
  useArtifactNotice(locked);
  const id = useShownArtifact();
  return id && !locked ? <Opened key={id} id={id} /> : null;
}

function Opened({ id }: { id: string }) {
  const tr = useTr();
  const { artifacts, ready, error, put } = useArtifacts();
  const artifact = artifacts.find((a) => a.id === id);
  return (
    <Dialog onClose={closeArtifact} className="art-view" label={artifact?.name ?? tr("Artefakt")}>
      {artifact ? (
        <View artifact={artifact} put={put} />
      ) : (
        <div className="between">
          <p className="muted">{error || (ready ? tr("Tego artefaktu nie ma już w Desku.") : tr("Wczytuję artefakt…"))}</p>
          <Close />
        </div>
      )}
    </Dialog>
  );
}

function Close() {
  const tr = useTr();
  return (
    <button type="button" className="icon-btn" onClick={closeArtifact} aria-label={tr("Zamknij")} title={tr("Zamknij")}>
      <X size={16} aria-hidden="true" />
    </button>
  );
}

function View({ artifact, put }: { artifact: Artifact; put: (a: Artifact) => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  // The version the owner looks at stays, also when an agent saves a newer one: the decision is about this one.
  const [picked, setPicked] = useState(artifact.version);
  const version = artifact.versions.find((v) => v.n === picked) ?? artifact.versions[artifact.versions.length - 1];
  const newest = version.n === artifact.version;
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const by = (v: ArtifactVersion) => (v.author.via === "owner" ? tr("Ty") : v.author.agent ? agentName(v.author.agent) : tr("z pliku"));
  return (
    <>
      <header className="between">
        <span className="row art-view-name">
          <KindIcon kind={artifact.kind} />
          <span className="section">{artifact.name}</span>
          {artifact.projectName && <span className="caption muted">{artifact.projectName}</span>}
          {artifact.kind === "mockup" && (newest ? <StateBadge state={artifact.state ?? "review"} /> : version.decision && <StateBadge state={version.decision.verdict} />)}
        </span>
        <span className="row">
          <select className="field art-versions" value={version.n} onChange={(e) => setPicked(Number(e.target.value))} aria-label={tr("Wersja")}>
            {[...artifact.versions].reverse().map((v) => (
              <option key={v.n} value={v.n}>
                {[fill(tr("Wersja {n}"), v.n), when(v.atMs), by(v), v.decision && tr(STATE_LOOK[v.decision.verdict][2])].filter(Boolean).join(" · ")}
              </option>
            ))}
          </select>
          <Close />
        </span>
      </header>
      <p className="row wrap caption muted art-about">
        {version.author.agent && <AgentAvatar id={version.author.agent} size="xs" />}
        <span>
          {by(version)}, {when(version.atMs)}
        </span>
        {version.restoredFrom && <span>{fill(tr("Przywrócona wersja {n}"), version.restoredFrom)}</span>}
        {version.note && <span className="art-note">{version.note}</span>}
        {version.masked && <span>{tr("Coś, co wyglądało na hasło albo klucz, zostało zakryte.")}</span>}
      </p>
      <ArtifactPage key={version.n} artifact={artifact} version={version.n} />
      <Verdicts key={`${version.n}-${version.decision?.atMs}`} artifact={artifact} version={version} newest={newest} put={put} pick={setPicked} />
    </>
  );
}

/** What the owner may do with the version on the screen. Agents have no way to do any of it. */
function Verdicts({ artifact, version, newest, put, pick }: { artifact: Artifact; version: ArtifactVersion; newest: boolean; put: (a: Artifact) => void; pick: (n: number) => void }) {
  const tr = useTr();
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState("");
  const [refused, setRefused] = useState("");
  const { busy, run } = useCommand(setRefused);
  const act = (work: () => Promise<Artifact>, then?: (a: Artifact) => void) => {
    setRefused("");
    void run(async () => {
      const next = await work();
      put(next);
      then?.(next);
    });
  };
  const decide = (verdict: "accepted" | "changes" | null, text = "") => act(() => api.artifactDecide(artifact.id, version.n, verdict, text));
  const { decision } = version;
  const mockup = artifact.kind === "mockup";
  const error = refused && (
    <p className="art-error" role="alert">
      {refused}
    </p>
  );
  if (!newest) {
    return (
      <footer className="art-verdict">
        {decision?.note && <p className="art-said">{decision.note}</p>}
        {error}
        <div className="row wrap">
          <span className="caption muted">{fill(tr("Najnowsza jest wersja {n}."), artifact.version)}</span>
          <button type="button" className="btn-primary" onClick={() => pick(artifact.version)}>
            {tr("Pokaż najnowszą")}
          </button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => act(() => api.artifactRestore(artifact.id, version.n), (a) => pick(a.version))}>
            <RotateCcw size={14} aria-hidden="true" />
            {tr("Przywróć tę wersję")}
          </button>
        </div>
      </footer>
    );
  }
  if (!mockup) return error ? <footer className="art-verdict">{error}</footer> : null;
  if (writing) {
    return (
      <form
        className="art-verdict"
        onSubmit={(e) => {
          e.preventDefault();
          if (note.trim()) decide("changes", note.trim());
        }}
      >
        <label className="caption muted" htmlFor="art-note">
          {tr("Co poprawić?")}
        </label>
        <textarea id="art-note" className="field" autoFocus rows={3} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} />
        {error}
        <div className="row wrap">
          <button type="submit" className="btn-primary" disabled={busy || !note.trim()}>
            {tr("Zapisz uwagę")}
          </button>
          <button type="button" className="btn-ghost" onClick={() => setWriting(false)}>
            {tr("Anuluj")}
          </button>
        </div>
      </form>
    );
  }
  return (
    <footer className="art-verdict">
      {decision?.note && <p className="art-said">{decision.note}</p>}
      {error}
      <div className="row wrap">
        {decision?.verdict !== "accepted" && (
          <button type="button" className="btn-primary" disabled={busy} onClick={() => decide("accepted")}>
            <Check size={14} aria-hidden="true" />
            {tr("Akceptuję")}
          </button>
        )}
        {decision?.verdict !== "changes" && (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => setWriting(true)}>
            {tr("Do poprawy")}
          </button>
        )}
        {decision && (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => decide(null)}>
            {tr("Cofnij decyzję")}
          </button>
        )}
        <span className="caption muted">
          {decision?.verdict === "changes"
            ? tr("Napisz agentowi, żeby poprawił makietę. Twoją uwagę przeczyta sam.")
            : decision
              ? tr("Agent może budować według tej wersji.")
              : tr("Agent czeka z budową na Twoją decyzję.")}
        </span>
      </div>
    </footer>
  );
}
