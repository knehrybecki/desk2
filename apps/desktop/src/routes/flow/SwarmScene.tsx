import { swarmFill as fill, type Swarm, type SwarmAgent, type SwarmTone } from "@desk2/protocol";
import { Check, Play, Square } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { agentName } from "@/lib/projectView";
import { swarmReady } from "@/lib/swarmReady";
import { linesOf, sceneOf, type Box } from "./swarmLayout";

const DOT: Record<SwarmTone, string> = { work: "dot--accent is-work", done: "dot--emerald", wait: "dot--amber", bad: "dot--rose is-bad", idle: "" };
/** The sign of a state (motion.css). `asks`: it waits for the owner, not for a limit or for another agent. */
export const dotOf = (tone: SwarmTone, asks = false) => `dot ${DOT[tone]}${tone === "wait" && asks ? " is-ask" : ""}`;

/** What the face of an agent does: it works, or it asks the owner. Waiting for a limit or for another agent is rest. */
export const swarmFace = (a: SwarmAgent) => (a.tone === "work" ? "working" : a.tone === "wait" && a.asks ? "waiting-for-approval" : "idle");

export function SwarmStatus({ tone, text, asks }: { tone: SwarmTone; text: string; asks?: boolean }) {
  return (
    <span className="fl-status" data-tone={tone}>
      <span className={dotOf(tone, asks)} aria-hidden="true" />
      <span className="rj-cut">{text}</span>
    </span>
  );
}

/** How much of the account is gone, and in it what went to this agent. */
export function SwarmLimit({ agent: a }: { agent: SwarmAgent }) {
  const tr = useTr();
  if (a.limit == null) {
    const known = a.used != null && fill(tr("Konto {n}: zajęte {m}%, udziału tego agenta nie wiadomo"), a.account, a.used);
    return (
      <span className="rj-limit" title={known || tr("To konto nie podaje, ile limitu zostało")}>
        {tr("limit: nie wiadomo")}
      </span>
    );
  }
  const used = a.used ?? a.limit;
  const own = Math.min(a.limit, used);
  const title = a.used == null ? fill(tr("Ten agent zużył {n}% limitu konta {m}"), a.limit, a.account) : `${fill(tr("Konto {n}: zajęte {m}%"), a.account, used)}, ${fill(tr("z tego ten agent {n}%"), a.limit)}`;
  return (
    <span className="rj-limit" title={title}>
      <i className="rj-miara" aria-hidden="true">
        <i style={{ width: `${used - own}%` }} />
        <i style={{ width: `${Math.max(own, a.limit ? 3 : 0)}%` }} />
      </i>
      <span>{fill(tr("{n}% limitu"), a.limit)}</span>
    </span>
  );
}

interface CardProps {
  agent: SwarmAgent;
  box: Box;
  picked: boolean;
  /** Can it be stopped and resumed now? Not in a replay and not after the end. */
  live: boolean;
  held: boolean;
  busy: boolean;
  onPick: (id: string) => void;
  onStop: (agent: SwarmAgent, stop: boolean) => void;
}
const same = (a: CardProps, b: CardProps) =>
  a.picked === b.picked && a.live === b.live && a.held === b.held && a.busy === b.busy && a.onPick === b.onPick && a.onStop === b.onStop &&
  a.box.x === b.box.x && a.box.y === b.box.y && a.box.w === b.box.w &&
  (["name", "agent", "tone", "text", "doing", "limit", "used", "account", "role", "stopped", "asks"] as const).every((k) => a.agent[k] === b.agent[k]);

/** The same size for three agents and for twelve. Drawn again only when something on it has changed. */
const Card = memo(function Card({ agent: a, box, picked, live, held, busy, onPick, onStop }: CardProps) {
  const tr = useTr();
  const can = swarmReady().stopOne;
  return (
    <div className="rj-karta surface" data-agent={a.id} data-tone={a.tone} data-wybrany={picked} style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
      <button type="button" className="rj-pick" aria-pressed={picked} aria-label={[a.name, agentName(a.agent), a.text].filter(Boolean).join(", ")} title={a.doing} onClick={() => onPick(a.id)} />
      <span className="rj-gora">
        <AgentAvatar id={a.agent} size="sm" state={live ? swarmFace(a) : "idle"} />
        <span className="rj-nazwa">{a.name}</span>
        {a.tone === "done" ? (
          <span className="rj-ok" aria-hidden="true">
            <Check size={14} strokeWidth={2.5} />
          </span>
        ) : (
          live &&
          a.role &&
          (a.stopped ? (
            <button type="button" className="rj-x" title={can ? tr("Wznów tego agenta") : tr("Ta wersja Deska jeszcze tego nie umie.")} aria-label={fill(tr("Wznów: {n}"), a.name)} disabled={held || busy || !can} onClick={() => onStop(a, false)}>
              <Play size={12} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className="rj-x" title={can ? tr("Zatrzymaj tego agenta") : tr("Ta wersja Deska jeszcze tego nie umie.")} aria-label={fill(tr("Zatrzymaj: {n}"), a.name)} disabled={busy || !can} onClick={() => onStop(a, true)}>
              <Square size={12} aria-hidden="true" />
            </button>
          ))
        )}
      </span>
      <SwarmStatus tone={a.tone} text={a.text} asks={a.asks} />
      <SwarmLimit agent={a} />
    </div>
  );
}, same);

/** One dash for every part: in, at work, waiting. */
export function SwarmDashes({ swarm }: { swarm: Swarm }) {
  return (
    <span className="rj-kreski" aria-hidden="true">
      {swarm.parts.map((p) => (
        <i key={p.id} data-tone={p.joined ? "done" : p.tone === "done" ? "work" : p.tone} />
      ))}
    </span>
  );
}

/** Who does what and who waits for whom. */
export function SwarmScene({ swarm, picked, live, busy, onPick, onStop, onChange }: { swarm: Swarm; picked: string; live: boolean; busy: boolean; onPick: (id: string) => void; onStop: (agent: SwarmAgent, stop: boolean) => void; onChange?: () => void }) {
  const tr = useTr();
  const holder = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = holder.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      setRoom(el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const shape = JSON.stringify(swarm.lanes);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `shape` says whether the lanes are the same ones
  const scene = useMemo(() => sceneOf(swarm.lanes, room || 1000), [shape, room]);
  const lines = linesOf(scene, swarm);
  const { change } = scene.boxes;
  const done = swarm.change.tone === "done";
  return (
    <div className="fl-scroll rj-scroll" ref={holder}>
      <div className="fl-plane" style={{ width: scene.w, height: scene.h }}>
        {scene.legend != null && (
          <p className="rj-legenda" style={{ left: scene.legend }}>
            <i aria-hidden="true" />
            {tr("W jednej ramce: te same pliki, więc części idą po kolei")}
          </p>
        )}
        {scene.frames.map((f) => (
          <span key={f.key} className="rj-ramka" aria-hidden="true" style={{ left: f.x, top: f.y, width: f.w, height: f.h }} />
        ))}
        <svg width={scene.w} height={scene.h} viewBox={`0 0 ${scene.w} ${scene.h}`} aria-hidden="true">
          {lines.map((l) => (
            <g key={l.key} className="fl-line" data-live={l.live}>
              <path d={l.d} />
              {l.live && <path d={l.d} className="edge-flow" />}
              <circle cx={l.start[0]} cy={l.start[1]} r="3" />
              {l.head ? <path d={l.head} className="fl-head" /> : <circle cx={l.end[0]} cy={l.end[1]} r="3" />}
            </g>
          ))}
        </svg>
        {!swarm.lead && (
          <div className="rj-karta rj-zmiana surface" data-tone="done" style={{ left: scene.boxes.lead.x, top: scene.boxes.lead.y, width: scene.boxes.lead.w, height: scene.boxes.lead.h }}>
            <span className="rj-gora">
              <span className="rj-nazwa">{tr("Zadanie")}</span>
            </span>
            <span className="caption muted">{tr("podzielone w rozmowie")}</span>
          </div>
        )}
        {swarm.agents.map((a) => (
          <Card key={a.id} agent={a} box={scene.boxes[a.id]} picked={picked === a.id} live={live} held={swarm.stopped} busy={busy} onPick={onPick} onStop={onStop} />
        ))}
        <div className="rj-karta rj-zmiana surface" data-tone={done ? "done" : "idle"} style={{ left: change.x, top: change.y, width: change.w, height: change.h }}>
          {done && onChange && <button type="button" className="rj-pick" aria-label={tr("Pokaż gotową zmianę")} onClick={onChange} />}
          <span className="rj-gora">
            <span className="rj-nazwa">{tr("Jedna zmiana")}</span>
            {done && (
              <span className="rj-ok" aria-hidden="true">
                <Check size={14} strokeWidth={2.5} />
              </span>
            )}
          </span>
          <SwarmDashes swarm={swarm} />
          <span className="caption muted">{swarm.total ? fill(tr("{n} z {m} części w środku"), swarm.joined, swarm.total) : tr("części jeszcze nie ma")}</span>
          <SwarmStatus tone={swarm.change.tone} text={swarm.change.text} />
        </div>
      </div>
    </div>
  );
}
