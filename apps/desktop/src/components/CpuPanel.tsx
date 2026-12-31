import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, Cpu, Gpu, SlidersHorizontal } from "lucide-react";
import { HISTORY, average, busy, cpuApi, ownerOf, sorted, type Busy, type CpuDetails } from "@/lib/cpu";
import { CPU_PARTS, LEVEL_COLOR, actionText, cardText, colorsOf, fill, heatOf, heatSource, levelOf, stateLines, type HeatSource, type ThermalStatus } from "@/lib/thermal";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useTr } from "@/dc/useTr";
import { sessionsHere } from "@/peer/sessionsHere";
import { useChats } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { ResumeButton, useHeatSettings } from "./thermalStatus";
import "./cpu.css";
import "./heat.css";

const EDGE = 8;
/** As in cpu.css. */
const WIDTH = 380;
/** Below this nobody needs to be named. */
const NOTABLE = 10;
const percent = (n: number) => `${Math.round(n)}%`;

const degrees = (celsius: number | null) => (celsius === null ? "—" : `${celsius}°`);

/** The temperature of the processor in the status bar and what Desk does about it. A click opens the panel above it. */
export function CpuChip({ status }: { status: ThermalStatus }) {
  const tr = useTr();
  const { layout } = useDesk();
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const doing = actionText(status, tr);
  const colors = colorsOf(heatOf(layout));
  const color = LEVEL_COLOR[status.halted ? "hot" : levelOf(status.celsius, colors)];
  const card = cardText(status, colors, tr);
  const text = [`${tr("Temperatura procesora")}: ${degrees(status.celsius)}C`, card, doing].filter(Boolean).join(" · ");
  return (
    <>
      <button ref={chip} type="button" className="sbar-btn cpu-chip" title={[text, ...stateLines(status, tr)].join("\n")} aria-label={text} aria-haspopup="dialog" aria-expanded={open}
        style={{ color }} onClick={() => setOpen((on) => !on)}>
        {degrees(status.celsius)}{(card || doing) && ` ${[card, doing].filter(Boolean).join(" · ")}`}
      </button>
      {status.halted && <ResumeButton />}
      {open && chip.current && createPortal(<CpuPanel anchor={chip.current} status={status} onClose={close} />, document.body)}
    </>
  );
}

/** A panel over the status bar, above the button that opened it. `below`: under a button at the top, by its right edge. Escape and a click outside close it. */
export function BarPanel({ anchor, label, className = "", below = false, onClose, children }: { anchor: HTMLElement; label: string; className?: string; below?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties>();

  useLayoutEffect(() => {
    const place = () => {
      // The screen may have drawn its button again: the panel stays where it is.
      if (!anchor.isConnected) return;
      const box = anchor.getBoundingClientRect();
      const room = window.innerHeight - box.bottom - 2 * EDGE;
      if (below && room >= box.top - 2 * EDGE) {
        setAt({ left: Math.max(EDGE, Math.min(box.right, window.innerWidth - EDGE) - WIDTH), top: box.bottom + EDGE, maxHeight: room });
        return;
      }
      setAt({ left: Math.max(EDGE, Math.min(box.left, window.innerWidth - WIDTH - EDGE)), bottom: window.innerHeight - box.top + EDGE, maxHeight: box.top - 2 * EDGE });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, below]);

  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const onDown = (e: PointerEvent) => {
      const on = e.target as Node;
      if (!ref.current?.contains(on) && !anchor.contains(on)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      // A question in the panel takes its own Escape.
      if (e.key !== "Escape" || (e.target instanceof Element && e.target.closest("[role='alertdialog']"))) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      anchor.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchor, onClose]);

  return <div ref={ref} role="dialog" aria-label={label} tabIndex={-1} className={`cpu-panel ${className}`.trim()} style={at}>{children}</div>;
}

export function CpuPanel({ anchor, status, onClose }: { anchor: HTMLElement; status: ThermalStatus; onClose: () => void }) {
  const tr = useTr();
  const { layout } = useDesk();
  const openSettings = useHeatSettings();
  const { hidden } = heatOf(layout);
  const processes = !hidden.includes("top");
  const { data, error } = useQuery({ queryKey: ["cpu-details", processes], queryFn: () => cpuApi.details(processes), refetchInterval: 2_000, retry: false });
  const few = data && new Intl.PluralRules("pl").select(data.cores) === "few";
  return (
    <BarPanel anchor={anchor} label={tr("Procesor i karta graficzna")} className="cpu-main" onClose={onClose}>
      <header>
        <h2>{tr("Procesor i karta graficzna")}</h2>
        {data && <span className="cpu-cores">{tr(few ? "{n} rdzenie" : "{n} rdzeni").replace("{n}", String(data.cores))}</span>}
        <button type="button" className="btn-quiet btn-sm cpu-settings" onClick={() => { onClose(); openSettings(); }}>
          <SlidersHorizontal size={14} aria-hidden="true" />{tr("Ustawienia temperatury")} →
        </button>
      </header>
      {data && !hidden.includes("why") && <Why data={data} celsius={status.celsius} onClose={onClose} />}
      {(status.halted || !hidden.includes("state")) && (
        <section className="cpu-state" data-halted={status.halted || undefined}>
          {stateLines(status, tr).map((line) => <p key={line}>{line}</p>)}
          {status.halted && <ResumeButton />}
        </section>
      )}
      {data ? <Reading data={data} celsius={status.celsius} hidden={hidden} onClose={onClose} />
        : <p className="cpu-wait" role={error ? "alert" : "status"}>{error ? String(error) : tr("Odczytuję…")}</p>}
      <footer>{tr("Odczyt co 2 s")}</footer>
    </BarPanel>
  );
}

/** The name of the tile or the chat a process works for; a click brings the tile up and closes the panel. */
export function useOwner(onClose: () => void): (id: string | null) => ReactNode {
  const navigate = useNavigate();
  const { sessions, hiddenSessions, projects, layout, setActiveSlug } = useDesk();
  const { threads } = useChats();
  const chats = threads.map(({ meta }) => ({ id: meta.id, title: meta.title, tile: meta.tile, mirror: !!meta.mirror }));
  const names = { sessions: [...sessions, ...hiddenSessions], projects, titles: layout?.titles ?? {} };
  return (id) => {
    const who = id && ownerOf(id, names, chats);
    if (!who) return null;
    const { label, slug } = who;
    if (!sessions.some((s) => s.slug === slug)) return <span className="cpu-owner" title={label}>{label}</span>;
    const go = () => {
      onClose();
      setActiveSlug(slug);
      sessionsHere();
      void navigate({ to: SCREEN_ROUTE.sesje });
    };
    return <button type="button" className="cpu-owner" title={label} onClick={go}>{label}</button>;
  };
}

const WHY: Record<Exclude<HeatSource, "unknown">, { title: string; text: string; icon: typeof Cpu }> = {
  calm: { title: "Spokojnie", text: "Nic nie grzeje komputera.", icon: Check },
  cpu: { title: "Grzeje procesor", text: "Zajęty w {cpu}%, karta graficzna tylko w {gpu}%.", icon: Cpu },
  gpu: { title: "Grzeje karta graficzna", text: "Zajęta w {gpu}%, procesor tylko w {cpu}%.", icon: Gpu },
  both: { title: "Grzeje procesor i karta graficzna", text: "Procesor zajęty w {cpu}%, karta graficzna w {gpu}%.", icon: Gpu },
  idle: { title: "Gorąco, ale nic mocno nie pracuje", text: "Komputer może dopiero stygnąć.", icon: Check },
};

/** The answer first: what heats the computer, and which program keeps it busy. */
function Why({ data, celsius, onClose }: { data: CpuDetails; celsius: number | null; onClose: () => void }) {
  const tr = useTr();
  const { layout } = useDesk();
  const owner = useOwner(onClose);
  const last = data.history.at(-1);
  const cpu = last ? busy(last) : null;
  const source = heatSource(celsius, colorsOf(heatOf(layout)), cpu, data.gpu);
  if (source === null || source === "unknown") return null;
  const { title, text, icon: Icon } = WHY[source];
  const alone = source === "cpu" && data.gpu === null ? "Zajęty w {cpu}%." : source === "gpu" && cpu === null ? "Zajęta w {gpu}%." : text;
  const guilty = (source === "both" ? (["cpu", "gpu"] as const) : source === "cpu" || source === "gpu" ? [source] : [])
    .map((by) => ({ by, p: sorted(data.top, by)[0] }))
    .filter(({ by, p }) => p && (by === "gpu" ? p.gpu ?? 0 : p.percent) >= NOTABLE)
    // One program may keep both busy.
    .filter(({ p }, i, all) => all.findIndex((other) => other.p === p) === i);
  return (
    <section className="cpu-why" data-heat={source}>
      <span className="cpu-why-node" aria-hidden="true"><Icon size={14} /></span>
      <div>
        <strong>{tr(title)}</strong>
        <p>{fill(tr(alone), { cpu: Math.round(cpu ?? 0), gpu: Math.round(data.gpu ?? 0) })}</p>
        {guilty.length > 0 && (
          <div className="cpu-why-who">{tr("Najwięcej:")}{guilty.map(({ by, p }) => <span key={by} className="cpu-why-one"><span className="cpu-why-chip">{p.name}</span>{owner(p.owner)}</span>)}</div>
        )}
      </div>
    </section>
  );
}

function Reading({ data, celsius, hidden, onClose }: { data: CpuDetails; celsius: number | null; hidden: string[]; onClose: () => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const { layout } = useDesk();
  const load = (n: number) => n.toLocaleString(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const now = data.history.at(-1) ?? { at: 0, user: 0, system: 0, gpu: null };
  const colors = colorsOf(heatOf(layout));
  // The column that fits the reason, until the person chooses the other one.
  const [by, setBy] = useState<Busy>(() => (heatSource(celsius, colors, data.history.length ? busy(now) : null, data.gpu) === "gpu" ? "gpu" : "cpu"));
  const card = data.gpu !== null;
  const line = data.history.flatMap((s, i) => (s.gpu === null ? [] : [{ x: HISTORY - data.history.length + i + 0.5, n: s.gpu }]));

  /** The column for the card: a driver may count the programs and not say how busy the whole card is. */
  const column = data.top.some((p) => p.gpu !== null);
  const owner = useOwner(onClose);
  const most = data.busiest && data.busiest.percent >= NOTABLE ? data.busiest : null;
  const mostOwner = most && owner(most.owner);
  // Functions, because a program chooses its name: "$&" in it must stay plain text.
  const [before, after] = most
    ? tr(column ? "Procesor najbardziej obciąża {owner}: {n}%, głównie {program}" : "Najbardziej obciąża {owner}: {n}%, głównie {program}").replace("{n}", String(Math.round(most.percent))).split("{owner}")
    : [];

  // Where Desk cannot tell how busy the processor is, the temperature is all there is.
  const measured = data.history.length > 0;
  const shows = (part: string) => !hidden.includes(part) && (part === "gauges" || (part === "load" ? !!data.load : part === "top" ? data.top.length > 0 : measured));
  const color = LEVEL_COLOR[levelOf(celsius, colors)] ?? "var(--accent)";

  return (
    <>
      {shows("gauges") && <div className="cpu-rings">
        <Ring label={tr("Temperatura")} value={celsius === null ? "—" : `${celsius}°C`} arcs={[[celsius ?? 0, color]]} />
        {measured && <Ring label={tr("Procesor")} value={percent(busy(now))} arcs={[[now.user, "var(--accent)"], [now.system, "var(--cpu-system)"]]} />}
        <Ring label={tr("Karta graficzna")} value={card ? percent(data.gpu!) : <small>{tr("brak odczytu")}</small>} arcs={card ? [[data.gpu!, "var(--cpu-card)"]] : []} />
        {data.load && <Ring label={tr("Obciążenie")} value={load(data.load[0])} arcs={[[(data.load[0] / data.cores) * 100, "var(--accent)"]]} />}
      </div>}

      {!hidden.includes("why") && data.gpu === null && heatSource(celsius, colors, data.history.length ? busy(now) : null, null) === "unknown" && (
        <section className="cpu-blind"><p>{tr("Desk nie odczytuje karty graficznej na tym komputerze, więc nie wie, czy to ona grzeje.")}</p></section>
      )}

      {shows("history") && <section>
        <h3>{tr("Historia użycia")}</h3>
        {line.length > 0 ? (
          <p className="cpu-key">
            <span>{tr("Ostatnie 10 minut, średnio:")}</span>
            <span><i style={{ background: "var(--accent)" }} />{tr("procesor {n}%").replace("{n}", String(Math.round(average(data.history))))}</span>
            <span><i style={{ background: "var(--cpu-card)" }} />{tr("karta {n}%").replace("{n}", String(Math.round(line.reduce((sum, s) => sum + s.n, 0) / line.length)))}</span>
          </p>
        ) : <p>{tr("Ostatnie 10 minut, średnio {n}%").replace("{n}", String(Math.round(average(data.history))))}</p>}
        <svg className="cpu-chart" viewBox={`0 0 ${HISTORY} 100`} preserveAspectRatio="none" aria-hidden="true">
          <line x1="0" x2={HISTORY} y1="50" y2="50" vectorEffect="non-scaling-stroke" />
          {data.history.map((s, i) => {
            const height = Math.max(2, busy(s));
            return <rect key={s.at} x={HISTORY - data.history.length + i + 0.15} width="0.7" y={100 - height} height={height} />;
          })}
          {line.length > 1 && <polyline points={line.map(({ x, n }) => `${x},${100 - Math.max(2, Math.min(98, n))}`).join(" ")} vectorEffect="non-scaling-stroke" />}
        </svg>
        <div className="cpu-row cpu-quiet"><span>{tr("10 min temu")}</span><span>{tr("teraz")}</span></div>
      </section>}

      {(shows("details") || shows("load")) && <div className="cpu-columns">
        {shows("details") && <section>
          <h3>{tr("Szczegóły")}</h3>
          <div className="cpu-row"><span><i style={{ background: "var(--accent)" }} />{tr("Użytkownik")}</span><b>{percent(now.user)}</b></div>
          <div className="cpu-row"><span><i style={{ background: "var(--cpu-system)" }} />{tr("System")}</span><b>{percent(now.system)}</b></div>
          <div className="cpu-row"><span><i />{tr("Bezczynny")}</span><b>{percent(100 - busy(now))}</b></div>
        </section>}
        {shows("load") && <section>
          <h3>{tr("Średnie obciążenie")}</h3>
          {["1 minuta", "5 minut", "15 minut"].map((time, i) => (
            <div key={time} className="cpu-row"><span>{tr(time)}</span><b>{load(data.load![i])}</b></div>
          ))}
        </section>}
      </div>}

      {shows("top") && <section>
        <h3>{tr("Top procesy")}</h3>
        {mostOwner && <p className="cpu-most">{before}{mostOwner}{after.replace("{program}", () => most!.program)}</p>}
        <div className="cpu-row cpu-quiet"><span>{tr("Proces")}</span>{column ? (
          <span className="cpu-heads">
            {([["cpu", "% rdzenia"], ["gpu", "% karty"]] as const).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={by === id} onClick={() => setBy(id)}>{tr(label)}</button>
            ))}
          </span>
        ) : <span>{tr("% rdzenia")}</span>}</div>
        <ol className={column ? "cpu-both" : undefined} data-by={by}>
          {sorted(data.top, by).map((p, i) => (
            <li key={i} className="cpu-row"><span className="clip" title={p.name}>{p.name}</span>{owner(p.owner)}<b>{percent(p.percent)}</b>{column && <b>{p.gpu !== null && p.gpu >= 0.5 ? percent(p.gpu) : "–"}</b>}</li>
          ))}
        </ol>
      </section>}
      {CPU_PARTS.every(({ id }) => hidden.includes(id)) && <p className="cpu-wait">{tr("Wszystkie części panelu są ukryte. Włączysz je w Ustawieniach.")}</p>}
    </>
  );
}

/** `arcs`: parts of the ring in %, one after another; `word`: what the value means. */
export function Ring({ label, value, arcs, word }: { label: string; value: ReactNode; arcs: [share: number, color: string][]; word?: ReactNode }) {
  return (
    <figure className="cpu-ring">
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="28" />
        {arcs.map(([share, color], i) => {
          const from = arcs.slice(0, i).reduce((sum, [part]) => sum + part, 0);
          return <circle key={i} cx="32" cy="32" r="28" pathLength="100" style={{ stroke: color }} strokeDasharray={`${Math.max(0, Math.min(share, 100 - from))} 100`} strokeDashoffset={-from} />;
        })}
      </svg>
      <strong>{value}</strong>
      <figcaption>{label}{word}</figcaption>
    </figure>
  );
}
