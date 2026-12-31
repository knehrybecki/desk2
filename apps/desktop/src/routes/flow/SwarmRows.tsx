import { spanText, swarmOf, swarmRow, type FlowRun, type SwarmAgent, type SwarmWords } from "@desk2/protocol";
import { restOutOfView } from "@/lib/restOutOfView";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { AgentAvatar, avatarToneStyle } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { showSwarm, useShownSwarm } from "@/lib/shownSwarm";
import { treeStatusMeta } from "@/routes/dc/sessions.logic";
import { useNow } from "./flowData";
import { dotOf, swarmFace } from "./SwarmScene";
import { useSwarmWords } from "./swarmOpen";

/** Unfolded rows stay unfolded as the screen changes. */
const unfolded = new Set<string>();

function short(a: SwarmAgent, w: SwarmWords, now: number): string {
  const { tr } = w;
  if (a.tone === "work") return a.since == null ? tr("pracuje") : spanText(now - a.since, tr);
  if (a.tone === "done") return tr("gotowe");
  if (a.tone === "bad") return "test";
  if (a.tone === "wait") return a.asks ? tr("pyta") : a.text.startsWith(tr("pyta o zgodę")) ? tr("zgoda") : "limit";
  return a.stopped ? tr("stoi") : tr("czeka");
}

/** A swarm is one row of the list; its agents unfold under it. `depth`: it stands under the Manager that started it. */
export function SwarmRow({ run, shortcut, keyOn, onOpen, depth = 0, rails = [] }: { run: FlowRun; shortcut: string; keyOn: boolean; onOpen: () => void; depth?: number; rails?: number[] }) {
  const tr = useTr();
  const words = useSwarmWords();
  const now = useNow();
  const shown = useShownSwarm();
  const [open, setOpen] = useState(() => unfolded.has(run.id));
  const swarm = useMemo(() => swarmOf(run, words, now), [run, words, now]);
  const row = swarmRow(run, swarm, words, now);
  const here = shown?.run === run.id;
  const marks = [...new Set(swarm.agents.map((a) => a.agent))].slice(0, 4);
  const tone = avatarToneStyle(marks[0] ?? "claude");
  const hasKids = open && swarm.agents.length > 0;
  const rowMore = depth === 0 && (rails.includes(0) || hasKids);
  const rowRails = depth > 0 && rails.length ? rails.join(" ") : undefined;
  const fold = () => {
    if (open) unfolded.delete(run.id);
    else unfolded.add(run.id);
    setOpen(!open);
  };
  const label = open ? tr("Zwiń agentów roju") : tr("Rozwiń agentów roju");
  const show = (agent: string | null) => {
    showSwarm(run.id, agent);
    onOpen();
  };
  return (
    <>
      <div className="se-item-row rj-wiersz" data-depth={depth} data-status={row.status} data-more={rowMore ? "true" : undefined} data-rails={rowRails} data-kids={depth > 0 && hasKids ? "true" : undefined} data-swarm-row={run.id} style={tone}>
        <button type="button" className="se-item" aria-current={here} title={`${tr("Rój")}: ${run.name}${keyOn && shortcut ? ` (${shortcut})` : ""}`} onClick={() => show(here ? shown.agent : null)}>
          <span className="se-face">
            <span className="rj-znak" aria-hidden="true">
              {marks.map((id) => (
                <AgentAvatar key={id} id={id} size={9} status={row.status} />
              ))}
            </span>
          </span>
          <span className="grow">
            <span className="se-line">
              <span className="se-task cut">{run.name}</span>
              <span ref={restOutOfView} className="se-state" data-status={row.status} role="img" aria-label={row.state} title={row.state}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={treeStatusMeta(row.status).icon} />
                </svg>
              </span>
            </span>
            <span className="se-fit">
              <span className="se-meta mono">
                <span className="cut">
                  {tr("Rój")} · {row.meta}
                </span>
              </span>
              <span className="se-key" data-on={keyOn} aria-hidden="true">
                {shortcut}
              </span>
            </span>
          </span>
        </button>
        <button type="button" className="icon-btn se-fold" aria-expanded={open} aria-label={label} title={label} onClick={fold}>
          <ChevronDown className="chev" data-open={open} aria-hidden="true" />
        </button>
      </div>
      {open &&
        swarm.agents.map((a, idx) => {
          const agentDepth = Math.min(depth + 1, 4);
          const ownRail = agentDepth - 1;
          const agentRails = idx < swarm.agents.length - 1 && !rails.includes(ownRail)
            ? [...rails, ownRail].sort((x, y) => x - y)
            : rails;
          return (
            <button key={a.id} type="button" className="se-helper row rj-pomocnik" data-depth={agentDepth} data-rails={agentRails.length ? agentRails.join(" ") : undefined} aria-current={here && shown.agent === a.id} title={`${a.name}: ${a.doing}`} onClick={() => show(a.id)}>
              <AgentAvatar id={a.agent} size={16} state={swarmFace(a)} />
              <span className="se-hname cut grow">{a.name}</span>
              <span className="fl-status" data-tone={a.tone}>
                {short(a, words, now)}
                <span className={dotOf(a.tone, a.asks)} aria-hidden="true" />
              </span>
            </button>
          );
        })}
    </>
  );
}
