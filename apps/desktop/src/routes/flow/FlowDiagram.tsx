import type { FlowDef, FlowRole, FlowRun } from "@desk2/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { agentName } from "@/lib/projectView";
import { CARD, doing, fill, isOver, layoutIn, limitOf, liveLinks, roleStatus, seatOf, type FlowEdge, type Tone } from "./flowModel";

const DOT: Record<Tone, string> = { work: "dot--accent is-work", done: "dot--emerald", wait: "dot--amber", idle: "" };

export function StatusText({ tone, text }: { tone: Tone; text: string }) {
  return (
    <span className="fl-status" data-tone={tone}>
      <span className={`dot ${DOT[tone]}`} aria-hidden="true" />
      <span className="fl-word">{text}</span>
    </span>
  );
}

/** How wide the place for the diagram is right now. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    // Without the space around it; the first answer comes before anything is painted.
    const watch = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    watch.observe(ref.current!);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

function Line({ edge, live }: { edge: FlowEdge; live: boolean }) {
  const [x, y] = edge.end;
  const head = edge.turn === "up" ? `M ${x - 5} ${y + 8} L ${x} ${y} L ${x + 5} ${y + 8}` : `M ${x - 8} ${y - 5} L ${x} ${y} L ${x - 8} ${y + 5}`;
  return (
    <g className="fl-line" data-back={edge.back} data-live={live}>
      <path d={edge.d} />
      {live && <path d={edge.d} className="edge-flow" />}
      <circle cx={edge.start[0]} cy={edge.start[1]} r="4" />
      {edge.back ? <path d={head} className="fl-head" /> : <circle cx={x} cy={y} r="4" />}
    </g>
  );
}

/** How much of the limit of its account is gone. */
function LimitBar({ name, percent, near }: { name: string; percent: number; near: boolean }) {
  const tr = useTr();
  return (
    <span className="fl-limit caption muted" data-near={near}>
      <i role="meter" aria-label={fill(tr("Limit konta {n}"), name)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <i style={{ width: `${percent}%` }} />
      </i>
      <span>
        {name}, {fill(tr("limit {n}%"), percent)}
      </span>
    </span>
  );
}

function Session({ role, no, run, now }: { role: FlowRole; no: number; run?: FlowRun; now: number }) {
  const tr = useTr();
  const status = run && roleStatus(run, role.id);
  const limit = run && !isOver(run) ? limitOf(run, role.id, now) : null;
  const { agent } = seatOf(role, run);
  const line = run ? doing(run, role.id, tr) : role.task;
  return (
    <>
      <span className="between fl-top">
        <span className="node-kind muted" title={role.name}>
          {String(no).padStart(2, "0")} · {role.name}
        </span>
        {status && <StatusText tone={status.tone} text={tr(status.text)} />}
      </span>
      <span className="fl-who">
        <AgentAvatar id={agent} size={32} live={status?.tone === "work"} />
        <span className="fl-text">
          <span className="section">{agentName(agent)}</span>
          <span className="caption muted" title={line}>
            {line}
          </span>
        </span>
      </span>
      {limit && <LimitBar {...limit} />}
    </>
  );
}

/** The sessions of a workflow and what they hand to each other; with a run also what goes on right now. */
export function FlowDiagram({ def, run, selected, onPick, now = Date.now() }: { def: FlowDef; run?: FlowRun; selected?: string; onPick?: (role: string) => void; now?: number }) {
  const [ref, width] = useWidth();
  const drawn = useMemo(() => layoutIn(def, width), [def, width]);
  const live = run ? liveLinks(run) : new Set<string>();
  // A diagram too wide to be seen whole follows the picked session, and so the one that works.
  const x = drawn.nodes.find((n) => n.id === selected)?.x;
  useEffect(() => {
    const el = ref.current;
    if (!el || x === undefined || !width) return;
    const [from, to] = [x - CARD.w / 2, x + CARD.w * 1.5];
    if (from < el.scrollLeft) el.scrollLeft = from;
    else if (to > el.scrollLeft + width) el.scrollLeft = to - width;
  }, [ref, x, width]);
  return (
    <div className="fl-scroll" ref={ref}>
      <div className="fl-plane" style={{ width: drawn.w, height: drawn.h }}>
        <svg width={drawn.w} height={drawn.h} viewBox={`0 0 ${drawn.w} ${drawn.h}`} aria-hidden="true">
          {drawn.edges.map((e) => (
            <Line key={e.key} edge={e} live={live.has(e.key)} />
          ))}
        </svg>
        {drawn.nodes.map((n) => {
          const role = def.roles.find((r) => r.id === n.id)!;
          const look = {
            className: "fl-node surface",
            style: { left: n.x, top: n.y, width: CARD.w, height: CARD.h },
            "data-tone": run ? roleStatus(run, n.id).tone : undefined,
          };
          const inside = <Session role={role} no={n.no} run={run} now={now} />;
          return onPick ? (
            <button key={n.id} type="button" {...look} aria-pressed={selected === n.id} onClick={() => onPick(n.id)}>
              {inside}
            </button>
          ) : (
            <div key={n.id} {...look}>
              {inside}
            </div>
          );
        })}
        {drawn.edges
          // Between two cards that stand close there is no room for a name.
          .filter((e) => e.label && e.lw >= 60)
          .map((e) => (
            <span key={e.key} className="fl-label" data-live={live.has(e.key)} style={{ left: e.lx, top: e.ly, maxWidth: e.lw }} title={e.label}>
              {e.label}
            </span>
          ))}
      </div>
    </div>
  );
}
