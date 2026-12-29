import type { Artifact, ArtifactVerdict, ArtifactVersion } from "@desk2/protocol";
import { AppWindow, Check, Maximize2, Minimize2, PanelRight, RotateCcw, Smartphone, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { PaneResizer, usePaneWidth } from "@/components/links/PaneResizer";
import { Dialog } from "@/components/ui/dialog";
import { Seg } from "@/components/ui/seg";
import { useTr } from "@/dc/useTr";
import { api, isTauriRuntime } from "@/lib/api";
import { isMac } from "@/lib/platform";
import { agentName } from "@/lib/projectView";
import { cn } from "@/lib/utils";
import { usePrefs } from "@/state/prefs";
import { useCommand } from "@/routes/flow/flowData";
import { fill } from "@/routes/flow/flowModel";
import { StateBadge } from "./ArtifactCard";
import { ArtifactPage } from "./ArtifactFrame";
import { ArtifactPicker } from "./ArtifactPicker";
import { STATE_LOOK, closeArtifact, openArtifact, useArtifact, useArtifactNotice, useArtifacts, useShowing, useShownArtifact, type Place } from "./artifactData";
import { hasPhone, hasSizes, type Look } from "./pageSize";
import "@/components/links/links.css";

/** The big window over any screen; also tells about new artifacts. */
export function ArtifactViewer({ locked }: { locked: boolean }) {
  useArtifactNotice(locked);
  const shown = useShownArtifact("window");
  return shown && !locked ? <InWindow id={shown.id} version={shown.version} /> : null;
}

function InWindow({ id, version }: { id: string; version?: number }) {
  const tr = useTr();
  const { artifact } = useArtifact(id);
  return (
    <Dialog onClose={closeArtifact} className="art-view" label={artifact?.name ?? tr("Artefakt")}>
      <Opened id={id} version={version} place="window" />
    </Dialog>
  );
}

const WIDTH = "desk2.artifact.width";
/** The conversation keeps its 440 px (links.css) and the rail of the files its own. */
const widest = () => (document.querySelector(".file-panel-layout")?.clientWidth || window.innerWidth) - 476;

/** The panel beside the conversation, on the screens Sesje and Rozmowy. */
export function ArtifactPanel({ id, version }: { id: string; version?: number }) {
  const tr = useTr();
  const [width, resize] = usePaneWidth(WIDTH, 720, widest);
  return (
    <aside className="session-browser art-panel" aria-label={tr("Artefakt")} style={{ width }}>
      <PaneResizer label={tr("Szerokość panelu artefaktu")} width={width} max={widest()} onResize={resize} />
      <Opened id={id} version={version} place="panel" />
    </aside>
  );
}

function Opened({ id, version, place }: { id: string; version?: number; place: Place }) {
  const tr = useTr();
  const { artifacts, ready, error, put } = useArtifacts();
  const artifact = artifacts.find((a) => a.id === id);
  if (artifact) return <View key={id} artifact={artifact} all={artifacts} first={version} place={place} put={put} />;
  return (
    <div className="between art-gone">
      <p className="muted">{error || (ready ? tr("Tego artefaktu nie ma już w Desku.") : tr("Wczytuję artefakt…"))}</p>
      <Close />
    </div>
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

/** What the owner set or began to write stays when the page moves between the panel and the window. */
const looks = new Map<string, Look>();
const drafts = new Map<string, string>();

function View({ artifact, all, first, place, put }: { artifact: Artifact; all: Artifact[]; first?: number; place: Place; put: (a: Artifact) => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const { beside } = useShowing();
  // The version the owner looks at stays, also when an agent saves a newer one: the decision is about this one.
  const [picked, setPicked] = useState(first ?? artifact.version);
  const [look, setLook] = useState<Look>(() => looks.get(artifact.id) ?? { zoom: "fit", phone: false });
  const [list, setList] = useState(false);
  const { full, setFull, root } = useFullScreen(list, useCallback(() => setList(false), []));
  const version = artifact.versions.find((v) => v.n === picked) ?? artifact.versions[artifact.versions.length - 1];
  const newest = version.n === artifact.version;
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const by = (v: ArtifactVersion) => (v.author.via === "owner" ? tr("Ty") : v.author.agent ? agentName(v.author.agent) : tr("z pliku"));
  const see = (next: Partial<Look>) => {
    const now = { ...look, ...next };
    looks.set(artifact.id, now);
    setLook(now);
  };
  const other: Place = place === "panel" ? "window" : "panel";
  const move = tr(other === "panel" ? "Otwórz w panelu obok rozmowy" : "Otwórz w dużym oknie");
  const screen = tr(full ? "Zakończ pełny ekran" : "Pełny ekran");
  return (
    <div ref={root} className={cn("art-in", full && "art-full", full && isTauriRuntime() && isMac() && "art-full--lights")}>
      <header className="between art-head">
        <span className="row art-view-name">
          <ArtifactPicker artifact={artifact} all={all} open={list} setOpen={setList} />
          {artifact.projectName && <span className="caption muted">{artifact.projectName}</span>}
          {artifact.kind === "mockup" && (newest ? <StateBadge state={artifact.state ?? "review"} /> : version.decision && <StateBadge state={version.decision.verdict} />)}
        </span>
        <span className="row art-tools">
          {!full && (other === "window" || beside) && (
            <button type="button" className="icon-btn" aria-label={move} title={move} onClick={() => openArtifact(artifact.id, other, version.n)}>
              {other === "panel" ? <PanelRight size={16} aria-hidden="true" /> : <AppWindow size={16} aria-hidden="true" />}
            </button>
          )}
          <button type="button" className="icon-btn" aria-label={screen} title={screen} aria-pressed={full} onClick={() => setFull(!full)}>
            {full ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
          </button>
          <Close />
        </span>
      </header>
      <div className="row art-bar">
        <select className="field art-versions" value={version.n} onChange={(e) => setPicked(Number(e.target.value))} aria-label={tr("Wersja")}>
          {[...artifact.versions].reverse().map((v) => (
            <option key={v.n} value={v.n}>
              {[fill(tr("Wersja {n}"), v.n), when(v.atMs), by(v), v.decision && tr(STATE_LOOK[v.decision.verdict][2])].filter(Boolean).join(" · ")}
            </option>
          ))}
        </select>
        {hasSizes(artifact) && (
          <Seg
            label={tr("Rozmiar podglądu")}
            value={look.zoom}
            onChange={(zoom) => see({ zoom })}
            options={[
              { id: "fit", label: <span title={tr("Dopasuj do szerokości")}>{tr("Dopasuj")}</span> },
              { id: "full", label: <span title={tr("Prawdziwy rozmiar, z przewijaniem")}>1:1</span> },
            ]}
          />
        )}
        {hasPhone(artifact) && (
          <button type="button" className="icon-btn" aria-pressed={look.phone} aria-label={tr("Pokaż jak na telefonie")} title={tr("Pokaż jak na telefonie")} onClick={() => see({ phone: !look.phone })}>
            <Smartphone size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      <p className="row wrap caption muted art-about">
        {version.author.agent && <AgentAvatar id={version.author.agent} size="xs" />}
        <span>
          {by(version)}, {when(version.atMs)}
        </span>
        {version.restoredFrom && <span>{fill(tr("Przywrócona wersja {n}"), version.restoredFrom)}</span>}
        {version.note && <span className="art-note">{version.note}</span>}
        {version.masked && <span>{tr("Coś, co wyglądało na hasło albo klucz, zostało zakryte.")}</span>}
      </p>
      <ArtifactPage key={version.n} artifact={artifact} version={version.n} look={look} />
      <Verdicts key={`${version.n}-${version.decision?.atMs}`} artifact={artifact} version={version} newest={newest} put={put} pick={setPicked} />
    </div>
  );
}

/**
 * The whole window of Desk for the artifact. It stays where it is in the document and only goes to the top layer:
 * moved elsewhere, the page would start anew. Escape first closes the list, then this.
 */
export function useFullScreen(list: boolean, closeList: () => void) {
  const [full, setFull] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!full || !el?.showPopover) return;
    el.popover = "manual";
    el.showPopover();
    return () => {
      el.hidePopover();
      el.removeAttribute("popover");
    };
  }, [full]);
  useEffect(() => {
    if (!list && !full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (list) closeList();
      else setFull(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [list, full, closeList]);
  return { full, setFull, root };
}

/** Desk sends the decision by itself (artifacts/news.rs); here is how far it got. */
function whoKnows({ telling }: Artifact, decision: ArtifactVersion["decision"]): string {
  if (telling === "now") return decision ? "Wysyłam Twoją decyzję agentowi…" : "Wysyłam agentowi, że cofasz decyzję…";
  if (telling === "closed") return "Decyzja czeka zapisana: sesja, która zrobiła makietę, i jej Kierownik są zamknięci.";
  if (telling === "busy") return "Decyzja czeka zapisana: sesja nie może jej teraz przyjąć. Desk spróbuje znowu.";
  if (decision?.told) return decision.told.lead ? "Sesja, która zrobiła makietę, jest zamknięta. Decyzję dostał jej Kierownik." : "Agent dostał Twoją decyzję.";
  if (decision?.verdict === "cancelled") return "Agent nie będzie budować według tej makiety.";
  if (decision) return decision.verdict === "accepted" ? "Agent może budować według tej wersji." : "Agent przeczyta uwagę, gdy zajrzy do makiety.";
  return "Agent czeka z budową na Twoją decyzję.";
}

/** What the owner may do with the version on the screen. Agents have no way to do any of it. */
export function Verdicts({ artifact, version, newest, put, pick }: { artifact: Artifact; version: ArtifactVersion; newest: boolean; put: (a: Artifact) => void; pick: (n: number) => void }) {
  const tr = useTr();
  const draft = `${artifact.id}/${version.n}`;
  const [writing, setWriting] = useState(drafts.has(draft));
  const [note, setNote] = useState(drafts.get(draft) ?? "");
  const [refused, setRefused] = useState("");
  const { busy, run } = useCommand(setRefused);
  const act = (work: () => Promise<Artifact>, then?: (a: Artifact) => void) => {
    setRefused("");
    void run(async () => {
      // The news of the change comes before the answer and draws this anew: the note must be gone by then.
      const kept = drafts.get(draft);
      drafts.delete(draft);
      const next = await work().catch((e: unknown) => {
        if (kept !== undefined) drafts.set(draft, kept);
        throw e;
      });
      put(next);
      then?.(next);
    });
  };
  const decide = (verdict: ArtifactVerdict | null, text = "") => act(() => api.artifactDecide(artifact.id, version.n, verdict, text));
  const { decision } = version;
  const cancelled = decision?.verdict === "cancelled";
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
          if (note.trim()) decide(cancelled ? "cancelled" : "changes", note.trim());
        }}
      >
        <label className="caption muted" htmlFor="art-note">
          {tr(cancelled ? "Dlaczego rezygnujesz?" : "Co poprawić?")}
        </label>
        <textarea
          id="art-note"
          className="field"
          autoFocus
          rows={3}
          maxLength={4000}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            drafts.set(draft, e.target.value);
          }}
        />
        {error}
        <div className="row wrap">
          <button type="submit" className="btn-primary" disabled={busy || !note.trim()}>
            {tr("Zapisz uwagę")}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              drafts.delete(draft);
              setWriting(false);
            }}
          >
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
        {decision?.verdict !== "accepted" && !cancelled && (
          <button type="button" className="btn-primary" disabled={busy} onClick={() => decide("accepted")}>
            <Check size={14} aria-hidden="true" />
            {tr("Akceptuję")}
          </button>
        )}
        {decision?.verdict !== "changes" && !cancelled && (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => setWriting(true)}>
            {tr("Do poprawy")}
          </button>
        )}
        {decision && (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => decide(null)}>
            {cancelled && <RotateCcw size={14} aria-hidden="true" />}
            {tr(cancelled ? "Przywróć makietę" : "Cofnij decyzję")}
          </button>
        )}
        {/* One click is enough; the reason may follow. */}
        {cancelled && !decision.note && (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => setWriting(true)}>
            {tr("Dodaj uwagę")}
          </button>
        )}
        {!cancelled && (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => decide("cancelled")}>
            <X size={14} aria-hidden="true" />
            {tr("Anuluj makietę")}
          </button>
        )}
        <span className="caption muted" role="status">
          {tr(whoKnows(artifact, decision))}
        </span>
      </div>
    </footer>
  );
}
