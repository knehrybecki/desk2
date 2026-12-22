import type { FlowDef, FlowRun } from "@desk2/protocol";
import { useQuery } from "@tanstack/react-query";
import { MessageSquare, SquareTerminal } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { agentName } from "@/lib/projectView";
import { doing, fill, isOver, roleStatus, seatOf, workingFor } from "./flowModel";

/** What the picked session is for, what it has in hand and the end of its terminal. */
export function FlowPanel({ def, run, role: id, git, now, onWrite, onOpen }: { def: FlowDef; run?: FlowRun; role: string; git: boolean; now: number; onWrite: () => void; onOpen: (slug: string) => void }) {
  const tr = useTr();
  const role = def.roles.find((r) => r.id === id);
  const own = run?.roles[id];
  const works = Boolean(run && own && roleStatus(run, id).tone === "work");
  const { data: screen = "" } = useQuery({
    queryKey: ["flow-peek", run?.id, id, own?.slug],
    queryFn: () => api.flowPeek(run!.id, id),
    enabled: Boolean(own?.slug),
    refetchInterval: works ? 2_000 : 15_000,
    retry: false,
  });
  if (!role) return null;
  const inHand = run ? doing(run, id, tr) : "";
  const seat = seatOf(role, run);
  const copy = own?.copy ?? role.copy;
  // The name Desk itself gives to the copy of sessions that did not ask for their own.
  const place = copy === "wspolna" ? tr("wspólna kopia kodu") : fill(tr("kopia kodu: {n}"), copy);
  const tags = [
    git ? place : tr("pracuje w folderze projektu"),
    role.access === "czyta" ? tr("tylko czyta") : tr("zmienia pliki"),
    ...(own && own.done > 0 ? [fill(tr("oddane wyniki: {n}"), own.done)] : []),
  ];
  return (
    <section className="fl-panel surface" aria-label={tr("Wybrana sesja")}>
      <div className="between wrap">
        <div className="row fl-title">
          <AgentAvatar id={seat.agent} size="sm" live={works} />
          <span className="section">{role.name}</span>
          <span className="muted">{[agentName(seat.agent), seat.model, seat.account].filter(Boolean).join(", ")}</span>
          {run && (
            <>
              <span className="subtle">·</span>
              <span className="caption muted">{workingFor(run, id, now, tr)}</span>
            </>
          )}
        </div>
        {own?.slug && (
          <div className="row">
            {run && !isOver(run) && (
              <button type="button" className="btn-ghost btn-sm" onClick={onWrite}>
                <MessageSquare size={14} aria-hidden="true" />
                {tr("Dopisz tej sesji")}
              </button>
            )}
            <button type="button" className="btn-ghost btn-sm" onClick={() => onOpen(own.slug!)}>
              <SquareTerminal size={14} aria-hidden="true" />
              {tr("Otwórz sesję")}
            </button>
          </div>
        )}
      </div>
      <div className="fl-panel-body" data-screen={Boolean(own?.slug)}>
        <div className="stack fl-now">
          {inHand && !tags.includes(inHand) && <div className="fl-case">{inHand}</div>}
          <p className="fl-task muted">{role.task}</p>
          <div className="row wrap fl-tags">
            {tags.map((t) => (
              <span key={t} className="chip surface-2">
                {t}
              </span>
            ))}
          </div>
        </div>
        {own?.slug && (
          <pre className="mono fl-terminal" aria-label={tr("Koniec terminala tej sesji")}>
            {screen.trimEnd() || tr("Terminal jest jeszcze pusty.")}
          </pre>
        )}
      </div>
    </section>
  );
}
