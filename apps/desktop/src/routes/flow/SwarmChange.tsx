import { agentsText, clockAt, filesText, foundText, partsText, spanText, swarmFill as fill, type FlowMain, type FlowRun, type Swarm, type SwarmChange as Change } from "@desk2/protocol";
import { useQuery } from "@tanstack/react-query";
import { Check, FileDiff, GitMerge, MessageSquare, Play, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { swarmReady } from "@/lib/swarmReady";
import { SwarmTrack, useBars } from "./SwarmReplay";

const Count = ({ added, removed }: { added: number; removed: number }) => (
  <>
    <span className="rj-plus">+{added}</span> <span className="rj-minus">−{removed}</span>
  </>
);

/** What one file looks like after the work: plain text, coloured by line. */
function Diff({ run, path }: { run: string; path: string }) {
  const tr = useTr();
  const { data, error, isPending } = useQuery({ queryKey: ["flow-diff", run, path], queryFn: () => api.flowDiff(run, path), retry: false });
  if (isPending) return <p className="caption muted">{tr("Wczytuję…")}</p>;
  if (error) return <p className="fl-error">{String(error)}</p>;
  // Only the lines themselves: git's own headers say nothing new here.
  const from = data.indexOf("\n@@");
  const lines = (from < 0 ? data : data.slice(from + 1)).split("\n");
  return (
    <pre className="mono rj-diff" tabIndex={0}>
      {lines.slice(0, 2_000).map((line, i) => (
        <span key={i} data-line={line[0] === "+" ? "added" : line[0] === "-" ? "removed" : line[0] === "@" ? "place" : undefined}>
          {line || " "}
        </span>
      ))}
      {lines.length > 2_000 && <span data-line="place">{fill(tr("Dalej jest jeszcze {n} linii."), lines.length - 2_000)}</span>}
    </pre>
  );
}

function Files({ run, files }: { run: string; files: Change["files"] }) {
  const [open, setOpen] = useState<string | null>(null);
  const tr = useTr();
  const can = swarmReady().diff;
  return (
    <ul className="rj-pliki">
      {files.map((f) => (
        <li key={f.path}>
          <button type="button" aria-expanded={open === f.path} disabled={!can} title={can ? undefined : tr("Ta wersja Deska jeszcze tego nie umie.")} onClick={() => setOpen(open === f.path ? null : f.path)}>
            <span className="mono rj-cut">{f.path}</span>
            <span className="mono">
              <Count added={f.added} removed={f.removed} />
            </span>
          </button>
          {open === f.path && <Diff run={run} path={f.path} />}
        </li>
      ))}
    </ul>
  );
}

function mainNote(main: FlowMain, tr: (text: string) => string): string {
  if (main.reason) return main.reason;
  switch (main.state) {
    case "merged":
      return fill(tr("Zmiana jest w {n}. Cofnięcie przywraca stan sprzed scalenia."), main.branch);
    case "testing":
      return tr("Desk łączy zmianę z najnowszym kodem i uruchamia testy.");
    case "undone":
      return fill(tr("Cofnięte. W {n} jest znów tak, jak przed scaleniem."), main.branch);
    case "refused":
      return main.reason || tr("Nie udało się scalić.");
    default:
      return fill(tr("W {n} nic się nie zmieni, dopóki nie scalisz."), main.branch);
  }
}

/** One finished change: what was done, how the tests went, who checked it, and the merge. */
export function SwarmChange({ run, swarm, change, busy, perform, onFix, onReplay, onAgent }: {
  run: FlowRun; swarm: Swarm; change: Change; busy: boolean; perform: (work: () => Promise<unknown>) => Promise<boolean>; onFix: () => void; onReplay: (() => void) | null; onAgent: (id: string) => void;
}) {
  const tr = useTr();
  const [files, setFiles] = useState(false);
  const { main } = run;
  const ready = swarmReady();
  const later = (can: boolean) => (can ? undefined : tr("Ta wersja Deska jeszcze tego nie umie."));
  const end = run.endedMs ?? run.startedMs;
  const bars = useBars(run, swarm, end);
  const working = main?.state === "testing";
  const kinds = new Set(Object.values(bars).flatMap((all) => all.map((b) => b.kind)));
  const leader = swarm.agents[0]?.agent || "claude";
  const freshEnd = Boolean(run.endedMs && Date.now() - run.endedMs < 15_000);
  // One short hop when a big swarm has just finished; opening an older result mounts calm in `done`.
  const [joyReady, setJoyReady] = useState(!freshEnd);
  useEffect(() => {
    if (!freshEnd) { setJoyReady(true); return; }
    setJoyReady(false);
    const id = window.requestAnimationFrame(() => setJoyReady(true));
    return () => window.cancelAnimationFrame(id);
  }, [run.id, freshEnd]);
  const leaderState = main?.state === "refused" ? "error" : working ? "working" : joyReady ? "done" : "working";
  return (
    <div className="rj-wynik">
      <section className="rj-gotowa surface" aria-label={tr("Gotowa zmiana")}>
        <div className="rj-gotowa-head">
          <AgentAvatar id={leader} size="lg" state={leaderState} />
          <div className="rj-zdanie">
            <h2>{change.title}</h2>
            <p className="muted">
              {agentsText(swarm.agents.length, tr)}, {partsText(swarm.total, tr)}, {tr("jedna zmiana")}. {fill(tr("Od {n} do {m}"), clockAt(run.startedMs), clockAt(end))}, {fill(tr("razem {n}"), spanText(end - run.startedMs, tr))}.
            </p>
          </div>
        </div>
        <div className="rj-akcje">
          {main &&
            (main.state === "merged" ? (
              <>
                <span className="rj-scalone" role="status">
                  <Check size={16} strokeWidth={2.5} aria-hidden="true" />
                  {fill(tr("Scalone do {n}"), main.branch)}
                </span>
                <button type="button" className="btn-ghost" title={later(ready.merge)} disabled={busy || !ready.merge} onClick={() => void perform(() => api.flowUnmerge(run.id))}>
                  <Undo2 size={14} aria-hidden="true" />
                  {tr("Cofnij")}
                </button>
              </>
            ) : (
              <button type="button" className="btn-primary rj-scal" title={later(ready.merge)} disabled={busy || working || !ready.merge} onClick={() => void perform(() => api.flowMerge(run.id))}>
                <GitMerge size={15} aria-hidden="true" />
                {working ? tr("Scalam…") : fill(tr("Scal do {n}"), main.branch)}
              </button>
            ))}
          <button type="button" className="btn-ghost" aria-expanded={files} disabled={!change.files.length} onClick={() => setFiles(!files)}>
            <FileDiff size={14} aria-hidden="true" />
            {files ? tr("Schowaj pliki") : tr("Zobacz pliki")}
          </button>
          {main?.state !== "merged" && (
            <button type="button" className="btn-ghost" title={later(ready.fix)} disabled={busy || working || !ready.fix} onClick={onFix}>
              <MessageSquare size={14} aria-hidden="true" />
              {tr("Zleć poprawkę")}
            </button>
          )}
          <span className={main?.reason ? "caption t-rose" : "caption muted"} role={main?.reason ? "alert" : undefined}>
            {main ? mainNote(main, tr) : tr("Zmiany są już w folderze projektu.")}
          </span>
        </div>
        {change.done.length > 0 && (
          <ul className="rj-lista">
            {change.done.map((text, i) => (
              <li key={i}>
                <Check size={14} strokeWidth={2.5} aria-hidden="true" />
                <span>{text}</span>
              </li>
            ))}
          </ul>
        )}
        <dl className="rj-fakty">
          <div>
            <dt>{tr("Testy")}</dt>
            <dd className={change.tests.good ? "rj-dobrze" : undefined}>{change.tests.text}</dd>
          </div>
          <div>
            <dt>{tr("Sprawdził")}</dt>
            <dd className="row">
              {change.checked ? (
                <>
                  <AgentAvatar id={change.checked.agent} size={20} />
                  <span className="rj-cut">{change.checked.names}</span>
                </>
              ) : (
                tr("nikt osobno")
              )}
            </dd>
            {change.checked?.partial ? (
              <dd className="caption muted">{tr("Tylko części (całość niesprawdzona)")}</dd>
            ) : (
              change.found != null && <dd className="caption muted">{foundText(change.found, tr)}</dd>
            )}
          </div>
          <div>
            <dt>{tr("Pliki")}</dt>
            <dd>{filesText(change.files.length, tr)}</dd>
            <dd className="caption mono">
              <Count added={change.added} removed={change.removed} />
            </dd>
          </div>
        </dl>
        {files && <Files run={run.id} files={change.files} />}
      </section>
      <section className="rj-kto" aria-label={tr("Kto co zrobił")}>
        <div className="between">
          <h2 className="section">{tr("Kto co zrobił")}</h2>
          <button type="button" className="btn-ghost btn-sm" disabled={!onReplay} onClick={() => onReplay?.()}>
            <Play size={13} aria-hidden="true" />
            {tr("Odtwórz przebieg")}
          </button>
        </div>
        <ul>
          {swarm.agents.map((a) => {
            const limit = a.limit == null || (a.before && a.before.limit == null) ? null : a.limit + (a.before?.limit ?? 0);
            return (
              <li key={a.id}>
                <button type="button" title={tr("Pokaż w przebiegu")} onClick={() => onAgent(a.id)}>
                  <AgentAvatar id={a.agent} size={20} />
                  <span className="rj-cut">{a.name}</span>
                  <span aria-hidden="true">
                    <SwarmTrack bars={bars[a.id] ?? []} start={run.startedMs} end={end} />
                  </span>
                  <span className="mono">{a.worked == null ? "" : spanText(a.worked, tr)}</span>
                  <span className="muted">{limit == null ? tr("limit: nie wiadomo") : fill(tr("{n}% limitu"), limit)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {kinds.size > 0 && (
          <p className="rj-klucz caption muted">
            <span>
              <i data-r="work" />
              {tr("praca")}
            </span>
            {kinds.has("wait") && (
              <span>
                <i data-r="wait" />
                {tr("czekanie na inną część")}
              </span>
            )}
            {kinds.has("ask") && (
              <span>
                <i data-r="ask" />
                {tr("pytanie albo limit")}
              </span>
            )}
            {kinds.has("test") && (
              <span>
                <i data-r="test" />
                {tr("test nie przeszedł")}
              </span>
            )}
          </p>
        )}
      </section>
    </div>
  );
}
