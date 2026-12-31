import { Fragment, useState, type ReactNode } from "react";
import { Fold, Toggle } from "./fold";
import { Chevron, D, Icon } from "./icons";
import { identity, type Translate } from "../translate";
import { restOutOfView } from "../restOutOfView";
import { HELPERS_SHOWN, HelperBranch, type Helper } from "./HelperBranch";
import { Sign, useArrived, type SignState } from "./bits";

/** Something a step dealt with: a file, a command. With `detail` it is a button that opens it under the step. */
export interface TrailItem {
  key: string;
  face: ReactNode;
  /** In words, for the hint. */
  name: string;
  detail?: ReactNode;
  open?: boolean;
  /** Too long to open with a motion. */
  instant?: boolean;
}

export interface TrailStep {
  key: string;
  /** What kind of step it is, for its icon and its colour. */
  kind: keyof typeof D;
  text: ReactNode;
  state: "run" | "done" | "bad";
  /** Files, addresses or phrases the step looked at. */
  sources?: string[];
  items?: TrailItem[];
  /** Those the agent called to help: they are branches of the thread, without a knot of their own. */
  helpers?: Helper[];
  onHelper?: (id: string) => void;
  /** How long it took. */
  end?: ReactNode;
}

/** Sources of one step shown at once; the rest is behind a button that says how many there are. */
const SHOWN = 4;
/** A longer trail shows its last steps; the ones before are behind a button. */
const LAST = 5;
const KINDS = 5;

const ItemButton = ({ item, open, toggle }: { item: TrailItem; open: boolean; toggle: () => void }) => (
  <button type="button" className="kw-chip kw-item" title={item.name} aria-expanded={open} onClick={toggle}>{item.face}<Chevron size={12} /></button>
);

function Chips({ tr, list, items, opened, toggle }: { tr: Translate; list: string[]; items: TrailItem[]; opened: (item: TrailItem) => boolean; toggle: (item: TrailItem) => void }) {
  const [all, setAll] = useState(false);
  const rest = list.length - SHOWN;
  return (
    <ul className="kw-sources">
      {(all ? list : list.slice(0, SHOWN)).map((source, i) => <li key={i} className="kw-chip" title={source}>{source}</li>)}
      {rest > 0 && !all && <li><button type="button" className="kw-chip kw-more" onClick={() => setAll(true)}>{tr("Jeszcze {n}").replace("{n}", String(rest))}</button></li>}
      {items.map((item) => (
        <li key={item.key}>
          {item.detail
            ? <ItemButton item={item} open={opened(item)} toggle={() => toggle(item)} />
            : <span className="kw-chip kw-item" title={item.name}>{item.face}</span>}
        </li>
      ))}
    </ul>
  );
}

function Step({ tr, step, fresh, animate, alone }: { tr: Translate; step: TrailStep; fresh?: true; animate: boolean; alone: boolean }) {
  const [chosen, choose] = useState<Record<string, boolean>>({});
  const { sources = [], items = [] } = step;
  const opened = (item: TrailItem) => chosen[item.key] ?? (item.open || alone);
  const toggle = (item: TrailItem) => choose({ ...chosen, [item.key]: !opened(item) });
  // What is open from the start has its name right over it; the rest are chips in one row.
  const own = items.filter((item) => item.open && item.detail);
  const chips = items.filter((item) => !own.includes(item));
  const inside = (item: TrailItem) => <Fold open={opened(item)} animate={animate && !item.instant}><div className="kw-inside">{item.detail}</div></Fold>;
  const breathes = step.state === "run" && typeof step.text === "string" && step.text.length < 80;
  return (
    <li data-state={step.state} data-kind={step.kind} data-new={fresh}>
      <span className="kw-knot"><Icon d={step.state === "bad" ? D.close : D[step.kind]} size={14} width={2} /></span>
      <div className="kw-step">
        <span className="kw-said">
          {breathes ? <span className="kw-now" data-text={step.text as string}>{step.text}</span> : step.text}
          {step.state === "bad" && <b className="kw-bad"> · {tr("błąd")}</b>}
          {step.state === "run" && <span className="sr-only"> · {tr("w toku")}</span>}
        </span>
        {own.map((item) => <div key={item.key} className="kw-own"><ItemButton item={item} open={opened(item)} toggle={() => toggle(item)} />{inside(item)}</div>)}
        {(sources.length > 0 || chips.length > 0) && <Chips tr={tr} list={sources} items={chips} opened={opened} toggle={toggle} />}
        {chips.map((item) => item.detail && <Fragment key={item.key}>{inside(item)}</Fragment>)}
      </div>
      {step.end && <span className="kw-num kw-took">{step.end}</span>}
    </li>
  );
}

/** What stays in sight when the thread folds: changed lines that are open, and a few helpers. */
const stays = (step: TrailStep) => (step.helpers ? step.helpers.length <= HELPERS_SHOWN : !!step.items?.some((item) => item.open && item.detail));

/** What an agent did, on one thread (mockup "Własny UI 2", "Nić"). While it works the thread is open; done, it is one line that opens again. */
export function WorkTrail({ tr = identity, sign, agent, title, name, end, steps, keepOpen = false, animate = true }: { tr?: Translate;
  sign: SignState;
  /** Whose light it has: "claude", "codex"… */
  agent?: string;
  title: ReactNode;
  /** The title in words, when it holds a link: a link cannot be inside a button. */
  name?: string;
  /** After the title: the time or an error. */
  end?: ReactNode;
  steps: TrailStep[];
  /** Stays open when the work is done, as in the full view. */
  keepOpen?: boolean;
  animate?: boolean;
}) {
  const live = sign !== "done" && sign !== "bad";
  const [chosen, choose] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const open = chosen ?? (live || keepOpen);
  const arrived = useArrived(steps.map((s) => s.key), animate);
  const kinds = [...new Set(steps.map((s) => s.kind))].slice(0, KINDS);
  const hidden = all || steps.length <= LAST + 1 ? 0 : steps.length - LAST;
  const early = steps.slice(0, hidden).filter((step) => !stays(step)).length;
  const kept = open || chosen === false ? [] : steps.filter(stays);
  const shown = kept.length ? kept : steps.filter((step, i) => i >= hidden || stays(step));
  // One file or one command is all there is behind the line, so it opens together with it.
  const alone = !live && steps.length === 1 && steps[0].items?.length === 1;
  return (
    <div className="kw-trail" data-live={(live && sign !== "wait") || undefined} data-waits={sign === "wait" || undefined} data-kept={kept.length > 0 || undefined} data-agent={agent} ref={live ? restOutOfView : undefined}>
      <Toggle className="kw-trail-head" name={name} open={open} toggle={() => choose(!open)}>
        <Sign is={sign} />
        <span className="kw-title">{title}</span>
        {!open && kinds.length > 1 && <span className="kw-kinds" aria-hidden="true">{kinds.map((kind) => <span key={kind} data-kind={kind}><Icon d={D[kind]} size={12} width={2} /></span>)}</span>}
        {end}
        <Chevron size={13} />
      </Toggle>
      <Fold open={open || kept.length > 0} animate={animate}>
        {/* What the person has touched does not close under their hands when the work ends. */}
        <div className="kw-thread" onClickCapture={() => { if (open && chosen === null) choose(true); }}>
          {early > 0 && !kept.length && <button type="button" className="kw-early" onClick={() => setAll(true)}>{tr("Wcześniejsze kroki: {n}").replace("{n}", String(early))}</button>}
          <ol className="kw-steps">
            {shown.map((step) => step.helpers
              ? <li key={step.key} className="kw-fork"><HelperBranch tr={tr} helpers={step.helpers} animate={animate} onOpen={step.onHelper} /></li>
              : <Step tr={tr} key={step.key} step={step} fresh={arrived(step.key)} animate={animate} alone={alone} />)}
          </ol>
        </div>
      </Fold>
    </div>
  );
}
