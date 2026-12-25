/** The runs of a bot as an index: what came of each. The words themselves are read in the reader. */
import type { BotRun } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { fmtRunTime } from "@/routes/automationsModel";
import { StateIcon } from "./reportParts";
import { readRun, runLead, runTitle, type RunView } from "./runView";

interface Row {
  run: BotRun;
  view: RunView;
  day: "Dziś" | "Wczoraj" | "Wcześniej";
  /** How many runs with nothing new this row stands for. */
  count: number;
}

const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

function rows(runs: readonly BotRun[], now: number): Row[] {
  const out: Row[] = [];
  for (const run of [...runs].sort((a, b) => b.startedMs - a.startedMs)) {
    const ago = Math.round((startOfDay(now) - startOfDay(run.startedMs)) / 86_400_000);
    const day = ago <= 0 ? "Dziś" : ago === 1 ? "Wczoraj" : "Wcześniej";
    const view = readRun(run);
    const last = out[out.length - 1];
    if (view.state === "quiet" && last?.view.state === "quiet" && last.day === day) last.count++;
    else out.push({ run, view, day, count: 1 });
  }
  return out;
}

export function RunList({ runs, now, current, onOpen }: { runs: readonly BotRun[]; now: number; current?: string; onOpen: (run: BotRun) => void }) {
  const tr = useTr();
  const list = rows(runs, now);
  return (
    <div className="br-list">
      {list.map(({ run, view, day, count }, i) => {
        const lead = count > 1 ? "" : runLead(view);
        const time = fmtRunTime(run.startedMs, now, tr);
        return (
          <div key={run.id} className="br-list-row">
            {list[i - 1]?.day !== day && <h4>{tr(day)}</h4>}
            <button type="button" className="br-item" data-state={view.state} aria-current={current === run.id || undefined} onClick={() => onOpen(run)}>
              <span className="br-sign" data-state={view.state}><StateIcon state={view.state} size={16} /></span>
              <span className="br-item-text">
                <span className="br-item-head">
                  <span className="br-item-title">{count > 1 ? tr("{n} razy nic nowego").replace("{n}", String(count)) : runTitle(run, view, now, tr)}</span>
                  {/* Under "Dziś" and "Wczoraj" the hour is enough. */}
                  <span className="br-item-time">{day === "Wcześniej" ? time : time.slice(-5)}</span>
                </span>
                {lead && <span className="br-item-lead">{lead}</span>}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
