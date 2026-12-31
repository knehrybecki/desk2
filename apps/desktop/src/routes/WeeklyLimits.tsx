import { useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Seg, type SegOption } from "@/components/ui/seg";
import type { UsageSample } from "@/lib/accountDataApi";
import { about, WINDOWS, type WindowLabel } from "@/lib/limitForecast";
import { fmtReset, quotaColor } from "./accountsModel";
import {
  accountLimits, chartWindow, commonReset, firstToEnd, forecastEnd, fullHours, limitSpan, limitsView, midnights, percentAt, spread,
  type AccountLimit, type LimitRow, type LimitsView,
} from "./limitsModel";
import { clock, fill, whenText, type Tr } from "./startText";

const DAY = 86_400;
const small = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const one = (n: number) => String(Math.round(n * 10) / 10);
const share = (at: number, [from, to]: [number, number]) => ((at - from) / (to - from)) * 100;

/** The words of one limit, the same in every view. */
function words(l: AccountLimit, now: number, tr: Tr) {
  const at = (seconds: number) => whenText(seconds * 1000, now * 1000, tr);
  const name = l.group ? (l.group === "Claude and GPT" ? tr("Claude i GPT") : l.group) : l.window === "5h" ? tr("Okno 5 h") : tr("Tydzień");
  const hourly = l.window === "5h";
  const reset = fill(tr("reset {when}"), { when: at(l.resetsAt) });
  const resetIn = `${reset}, ${fill(tr("za {t}"), { t: fmtReset(l.resetsAt, now) })}`;
  const out = l.pace.runsOutAt ?? now;
  const days = (out - now) / DAY;
  const until = at(about(out * 1000) / 1000);
  const gap = fmtReset(l.resetsAt, Math.max(out, now));
  const forecast = {
    spent: tr("Limit wyczerpany"),
    past: tr("Mógł się już skończyć"),
    ends: fill(tr("Skończy się {when}"), { when: until }),
    lasts: fill(tr("Starczy na ok. {t}"), { t: days >= 2 ? `${Math.round(days)} d` : fmtReset(out, now) }),
    new: tr("Za wcześnie na prognozę"),
    unused: tr("Jeszcze bez zużycia"),
  }[l.state];
  const color = { spent: "var(--rose)", past: "var(--amber)", ends: "var(--amber)", lasts: "var(--emerald)", new: "var(--fg-subtle)", unused: "var(--emerald)" }[l.state];
  const atReset = l.pace.atReset === null ? "" : fill(tr("na koniec okna ok. {n}%"), { n: Math.round(l.pace.atReset) });
  return {
    name, reset, resetIn, forecast, color, atReset, until, gap,
    in: fill(tr("za {t}"), { t: fmtReset(out, now) }),
    before: fill(tr("{t} przed resetem"), { t: gap }),
    without: l.group ? fill(tr("{t} bez {name}"), { t: gap, name }) : fill(tr("{t} przerwy"), { t: gap }),
    elapsed: fill(tr("minęło {n}% okna"), { n: Math.round(l.pace.elapsed) }),
    pace: l.state !== "spent" && l.pace.rate ? fill(hourly ? tr("{n}% na godzinę") : tr("{n}% dziennie"), { n: one(l.pace.rate) }) : "",
    keep: hourly ? tr("do resetu: {budget} na godzinę") : tr("do resetu: {budget} dziennie"),
    budget: l.state !== "spent" && l.pace.budget !== null ? fill(tr("najwyżej {n}%"), { n: one(l.pace.budget) }) : "",
  };
}

const Dot = ({ color }: { color: string }) => <i className="lim-dot" style={{ background: color }} />;
function Name({ l, name }: { l: AccountLimit; name: string }) {
  return <div className="lim-name"><AgentAvatar id={l.avatar} size="xs" />
    <div><div className="ui-strong">{name}</div><div className="muted caption">{l.account}{l.from && ` · ${l.from}`}</div></div></div>;
}
interface ViewProps { limits: AccountLimit[]; now: number; tr: Tr }

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
/** A choice that the arrow keys change too: they choose the next one, go round at the end and take the focus along. */
function Choice<T extends string>(props: { label: string; options: SegOption<T>[]; value: T; onChange: (id: T) => void }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[e.key];
    if (!step || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const buttons = [...e.currentTarget.querySelectorAll("button")];
    const from = buttons.indexOf((e.target as HTMLElement).closest("button")!);
    if (from < 0) return;
    e.preventDefault();
    const to = (from + step + buttons.length) % buttons.length;
    buttons[to].focus();
    props.onChange(props.options[to].id);
  };
  return <div className="lim-choice" role="presentation" onKeyDown={move}><Seg {...props} /></div>;
}

/** One row a limit: what is used, where the pace leads and how much of the week has passed. */
function Bars({ limits, now, tr }: ViewProps) {
  return <div className="lim-bars">
    <div className="lim-row lim-head muted caption" aria-hidden="true"><span>{tr("Limit")}</span><span>{tr("Zużycie")}</span><span /><span>{tr("Prognoza w tym tempie")}</span><span>{tr("Tempo")}</span></div>
    {limits.map((l) => {
      const w = words(l, now, tr);
      const spoken = [`${l.percent}%`, w.elapsed, w.atReset].filter(Boolean).join(", ");
      const under = l.state === "ends" ? `${w.in}, ${w.before}` : l.state === "lasts" ? `${w.atReset}, ${w.reset}` : w.resetIn;
      return <div className="lim-row" key={l.id}>
        <Name l={l} name={w.name} />
        <div className="lim-track" role="meter" aria-label={`${w.name}, ${l.account}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, l.percent)} aria-valuetext={spoken} title={spoken}>
          {l.pace.atReset !== null && l.state !== "spent" && <u style={{ width: `${Math.min(100, l.pace.atReset)}%`, background: w.color }} />}
          <b style={{ width: `${l.percent}%`, background: quotaColor(l.percent) }} />
          <s style={{ left: `${l.pace.elapsed}%` }} />
        </div>
        <div className="lim-num">{l.percent}%</div>
        <div className="lim-say" title={w.resetIn}><div className="lim-end"><Dot color={w.color} />{w.forecast}</div><div className="muted caption">{under}</div></div>
        <div className="lim-pace"><div>{w.pace || "—"}</div><div className="muted caption">{w.budget}</div></div>
      </div>;
    })}
    <div className="lim-key muted caption"><span><em className="k-used" />{tr("zużyte")}</span><span><em className="k-next" />{tr("prognoza na koniec okna")}</span><span><em className="k-now" />{tr("ile tygodnia już minęło")}</span></div>
  </div>;
}

/** The colour stays with the limit: the whole account has the first one, its models the next ones in their order. */
const colorOf = (l: AccountLimit, limits: AccountLimit[]) => {
  const n = l.group ? limits.filter((x) => x.group).indexOf(l) + 1 : 0;
  return n < 4 ? `var(--lim-${n + 1})` : "var(--fg-muted)";
};
const shortDays = (tr: Tr) => [tr("nd."), tr("pn."), tr("wt."), tr("śr."), tr("czw."), tr("pt."), tr("sob.")];
const longDays = (tr: Tr) => [tr("niedziela"), tr("poniedziałek"), tr("wtorek"), tr("środa"), tr("czwartek"), tr("piątek"), tr("sobota")];
const readFrom = (at: number) => { const d = new Date(at * 1000); return `${d.getDate()}.${String(d.getMonth() + 1).padStart(2, "0")} ${clock(at * 1000)}`; };

/** The readings of one account since its renewal, and on to the renewal at the same pace; of the week or of the 5 h window. */
function Chart({ limits: weekly, short, now, tr }: ViewProps & { short: AccountLimit[] }) {
  const [chosen, setChosen] = useState(chartWindow.read);
  const range: WindowLabel = short.length ? chosen : "7d";
  const all = range === "5h" ? short : weekly;
  const [picked, setPicked] = useState("");
  const [over, setOver] = useState<number | null>(null);
  const accounts = all.filter((l, i) => all.findIndex((x) => x.accountId === l.accountId) === i);
  const current = accounts.find((l) => l.accountId === picked) ?? accounts[0];
  const limits = all.filter((l) => l.accountId === current.accountId);
  const span = limitSpan(limits);
  const x = (at: number) => share(at, span);
  const said = limits.map((l) => ({ l, w: words(l, now, tr), color: colorOf(l, limits), end: forecastEnd(l) }));
  const path = (points: [number, number][]) => points.map(([at, v], i) => `${i ? "L" : "M"}${(x(at) * 10).toFixed(1)} ${(300 - Math.min(100, v) * 3).toFixed(1)}`).join("");
  const first = said.filter((s) => s.l.state === "ends").sort((a, b) => a.end![0] - b.end![0])[0];
  const lasting = said.filter((s) => s.l.state === "lasts");
  const tops = spread(lasting.map((s) => 100 - s.end![1]), 8);
  const reset = commonReset(limits);
  const days = shortDays(tr);
  const nowX = x(now);
  // Beside the line of now the lowest label place that no curve crosses.
  const nowHigh = limits.some((l) => l.percent < 12);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width) setOver(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)));
  };
  const at = over === null ? 0 : span[0] + over * (span[1] - span[0]);
  const day = new Date(at * 1000);
  const side = (f: number): CSSProperties => (f > 0.7 ? { right: `calc(${(1 - f) * 100}% + 12px)` } : { left: `calc(${f * 100}% + 12px)` });

  return <div className="lim-chart">
    <div className="between wrap">
      <div className="row wrap"><Seg className="lim-chips" label={tr("Konto")} value={current.accountId} onChange={setPicked} options={accounts.map((l) => ({ id: l.accountId, label: <><AgentAvatar id={l.avatar} size="xs" />{l.account}</> }))} />
        {short.length > 0 && <Choice label={tr("Zakres wykresu")} options={[{ id: "7d", label: tr("7 dni") }, { id: "5h", label: tr("5 h") }]} value={range} onChange={(next) => { setChosen(next); chartWindow.store(next); setOver(null); }} />}</div>
      <div className="lim-key muted caption"><span><em className="k-line" />{tr("odczyty")}</span><span><em className="k-line k-dash" />{tr("prognoza w tym tempie")}</span>{reset !== null && <span>{said[0].w.resetIn}</span>}</div>
    </div>
    <div className="lim-split">
      <div className="lim-plot">
        <div className="lim-y muted caption" aria-hidden="true"><span style={{ top: 0 }}>100%</span><span style={{ top: "50%" }}>50%</span><span style={{ top: "100%" }}>0%</span></div>
        <div className="lim-area" role="img" aria-label={said.map((s) => `${s.w.name} ${s.l.percent}%: ${s.w.forecast}`).join("; ")} onPointerMove={move} onPointerLeave={() => setOver(null)}>
          <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
            {[75, 150, 225, 300].map((y) => <path key={y} d={`M0 ${y}H1000`} className="grid" />)}
            <path d="M0 0H1000" className="full" />
            {first && <rect x={x(first.end![0]) * 10} y="0" width={(x(first.l.resetsAt) - x(first.end![0])) * 10} height="300" className="gone" />}
            <path d={`M${nowX * 10} 0V300`} className="now" />
            {said.map(({ l, color, end }) => <g key={l.id} stroke={color}>
              <path d={path(l.points)} className="line" />
              {end && <path d={path([[l.readAt, l.percent], end])} className="line next" />}
            </g>)}
          </svg>
          {said.map(({ l, color }) => <i key={l.id} className="lim-pt" style={{ left: `${x(l.readAt)}%`, top: `${100 - Math.min(100, l.percent)}%`, background: color }} />)}
          <span className="lim-lb muted" style={{ ...(nowX > 90 ? { right: `calc(${100 - nowX}% + 6px)` } : { left: `calc(${nowX}% + 6px)` }), ...(nowHigh ? { top: 4 } : { bottom: 4 }) }}>{tr("teraz")}</span>
          {first && <>
            <i className="lim-pt" style={{ left: `${x(first.end![0])}%`, top: 0, background: first.color }} />
            <span className="lim-lb lim-out" style={{ left: `${Math.min(84, Math.max(16, x(first.end![0])))}%` }}><Dot color="var(--amber)" />{first.w.name}: {small(first.w.forecast)}</span>
            {x(first.l.resetsAt) - x(first.end![0]) > 17 && <span className="lim-lb lim-gap muted" style={{ left: `calc(${x(first.end![0])}% + 8px)`, top: 8 }}>{first.w.without}</span>}
          </>}
          {lasting.map(({ l, w, end }, i) => <span key={l.id} className="lim-lb muted" style={{ right: `calc(${100 - x(l.resetsAt)}% + 6px)`, top: `calc(${tops[i]}% - ${end![1] > 92 ? -6 : 24}px)` }}>{fill(tr("{name} ok. {n}%"), { name: w.name, n: Math.round(end![1]) })}</span>)}
          {over !== null && <><div className="lim-cross" style={{ left: `${over * 100}%` }} />
            <div className="lim-tip caption" style={side(over)}><b>{days[day.getDay()]} {clock(at * 1000)}</b>{at > now && ` · ${tr("prognoza")}`}
              {said.map(({ l, w, color }) => { const v = percentAt(l, at); return <div key={l.id}><i style={{ background: color }} />{w.name} {v === null ? tr("brak") : `${Math.round(v)}%`}</div>; })}
            </div></>}
        </div>
        <div className="lim-x muted caption" aria-hidden="true">{(range === "5h" ? fullHours : midnights)(...span).map((d) => <span key={d.getTime()} style={{ left: `${x(d.getTime() / 1000)}%` }}>{range === "5h" ? clock(d.getTime()) : `${days[d.getDay()]} ${d.getDate()}`}</span>)}</div>
      </div>
      <div className="lim-sides">{said.map(({ l, w, color }) => <div className="lim-side" key={l.id}>
        <div className="between"><span className="row"><i style={{ background: color }} /><b className="ui-strong">{w.name}</b></span><b className="lim-num">{l.percent}%</b></div>
        <div className="lim-end" style={l.state === "lasts" || l.state === "unused" || l.state === "new" ? undefined : { color: w.color }}>{w.forecast}{l.state === "ends" && `, ${w.in}`}</div>
        <div className="muted caption">{[w.pace && fill(tr("tempo {pace}"), { pace: w.pace }), w.atReset].filter(Boolean).join(", ")}</div>
        {w.budget && <div className="muted caption">{fill(w.keep, { budget: w.budget })}</div>}
        {reset === null && <div className="muted caption">{w.resetIn}</div>}
        {/* A line that begins in the middle of the window says why. */}
        {l.points[0][0] > l.resetsAt - WINDOWS[range].length + Math.max(1800, WINDOWS[range].length / 28) && <div className="muted caption">{fill(tr("odczyty od {when}"), { when: readFrom(l.points[0][0]) })}</div>}
      </div>)}</div>
    </div>
  </div>;
}

/** From now to the renewal: how long each limit lasts, and the time without it. */
function Time({ limits, now, tr }: ViewProps) {
  const first = firstToEnd(limits);
  const to = Math.max(...limits.map((l) => l.resetsAt));
  const reset = commonReset(limits);
  const x = (at: number) => share(at, [now, to]);
  const marks = midnights(now, to);
  const names = marks.length > 4 ? shortDays(tr) : longDays(tr);
  const rows = first ? [first, ...limits.filter((l) => l !== first)] : limits;
  // With nothing that ends, the one that comes nearest to its limit.
  const tight = [...limits].sort((a, b) => (b.pace.atReset ?? b.percent) - (a.pace.atReset ?? a.percent))[0];
  const lead = first ?? tight;
  const w = words(lead, now, tr);
  const hero: { over: string; big: string; under: string } = !first
    ? { over: tr("Najbliżej końca jest"), big: lead.pace.atReset === null ? `${lead.percent}%` : `${Math.round(lead.pace.atReset)}%`, under: lead.pace.atReset === null ? w.forecast : tr("na koniec okna. Wszystko starczy do resetu.") }
    : first.state === "ends"
      ? { over: tr("Najpierw skończy się"), big: fmtReset(first.pace.runsOutAt!, now), under: `${w.until}, ${w.before}` }
      : { over: first.state === "spent" ? tr("Wyczerpany, odnowi się za") : tr("Mógł się już skończyć, reset za"), big: fmtReset(first.resetsAt, now), under: w.reset };

  return <div className="lim-time">
    <div className="lim-hero">
      <div className="muted caption">{hero.over}</div>
      <div className="lim-name"><AgentAvatar id={lead.avatar} size="xs" /><b>{w.name}</b><span className="muted">{lead.account}</span></div>
      <div className="lim-big" style={{ color: w.color }}>{hero.big}</div>
      <div>{hero.under}</div>
      {w.pace && <div className="muted caption lim-hint">{fill(tr("Tempo {pace}."), { pace: w.pace })}{w.budget && ` ${fill(tr("Żeby starczyło do resetu: {budget} dziennie."), { budget: w.budget })}`}</div>}
    </div>
    <div>
      <div className="lim-lane lim-axis muted caption" aria-hidden="true"><span /><span>{tr("zużyte")}</span>
        <div>{<span style={{ left: 0 }}>{tr("teraz")}</span>}
          {marks.filter((d) => x(d.getTime() / 1000) > 8 && x(d.getTime() / 1000) < 84).map((d) => <span key={d.getTime()} className={x(d.getTime() / 1000) > 60 ? "late" : undefined} style={{ left: `calc(${x(d.getTime() / 1000)}% + 6px)` }}>{names[d.getDay()]}</span>)}
          {reset !== null && <span style={{ right: 0 }}>{fill(tr("reset {when}"), { when: clock(reset * 1000) })}</span>}</div></div>
      {rows.map((l) => {
        const s = words(l, now, tr);
        const end = x(l.resetsAt);
        const stop = l.state === "ends" ? x(l.pace.runsOutAt!) : l.state === "spent" || l.state === "past" ? 0 : end;
        const wide = stop >= 45;
        const text = l.state === "lasts" ? fill(tr("starczy do resetu, zostanie ok. {n}%"), { n: Math.max(0, Math.round(100 - l.pace.atReset!)) }) : small(s.forecast);
        return <div className="lim-lane" key={l.id}>
          <Name l={l} name={s.name} /><div className="lim-num">{l.percent}%</div>
          <div title={`${s.forecast}, ${s.resetIn}`}>
            {marks.map((d) => <em key={d.getTime()} style={{ left: `${x(d.getTime() / 1000)}%` }} />)}
            {stop > 0 && <div className="lim-span" data-tone={l.state === "ends" ? "ends" : l.state === "new" ? "new" : "lasts"} style={{ width: `${stop}%` }}>{(wide || stop === end) && <><Dot color={s.color} /><span>{text}</span></>}</div>}
            {stop < end && <div className="lim-span" data-tone="gone" style={{ left: `calc(${stop}% + ${stop ? 4 : 0}px)`, right: `${100 - end}%` }}><span>{wide ? s.without : l.state === "ends" ? `${text}, ${s.without}` : `${text}, ${s.reset}`}</span></div>}
          </div>
        </div>;
      })}
    </div>
  </div>;
}

const icon = (path: ReactNode) => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{path}</svg>;

/** "Weekly and model limits" of the accounts: three views of the same numbers, and the one chosen last comes back. */
export function WeeklyLimits({ rows, activeId, samples, now, tr }: { rows: LimitRow[]; activeId?: string; samples: UsageSample[]; now: number; tr: Tr }) {
  const [view, setView] = useState(limitsView.read);
  const limits = accountLimits(rows, activeId, samples, now);
  if (!limits.length) return null;
  const views: { id: LimitsView; label: ReactNode }[] = [
    { id: "bars", label: <>{icon(<path d="M4 6h16M4 12h10M4 18h13" />)}{tr("Paski")}</> },
    { id: "chart", label: <>{icon(<path d="M4 4v16h16M8 15l4-5 3 3 5-7" />)}{tr("Wykres")}</> },
    { id: "time", label: <>{icon(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>)}{tr("Oś czasu")}</> },
  ];
  const shared = { limits, now, tr };
  return <section className="stack lim" aria-label={tr("Limity tygodniowe i modeli")}>
    <div className="between wrap">
      <h2 className="subheading">{tr("Limity tygodniowe i modeli")}</h2>
      <Choice label={tr("Widok limitów")} options={views} value={view} onChange={(next) => { setView(next); limitsView.store(next); }} />
    </div>
    <article className="surface card">
      {view === "bars" ? <Bars {...shared} /> : view === "time" ? <Time {...shared} /> : <Chart {...shared} short={accountLimits(rows, activeId, samples, now, "5h")} />}
    </article>
  </section>;
}
