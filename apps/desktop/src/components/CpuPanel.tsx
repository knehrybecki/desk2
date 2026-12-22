import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { HISTORY, average, busy, cpuApi, heat, ownerOf, type CpuDetails } from "@/lib/cpu";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useTr } from "@/dc/useTr";
import { useChats } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import "./cpu.css";

const EDGE = 8;
/** Below this nobody needs to be named. */
const NOTABLE = 10;
const percent = (n: number) => `${Math.round(n)}%`;

/** The temperature of the processor in the status bar. A click opens the panel above it. */
export function CpuChip({ celsius }: { celsius: number }) {
  const tr = useTr();
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const text = `${tr("Temperatura procesora")}: ${Math.round(celsius)}°C`;
  return (
    <>
      <button ref={chip} type="button" className="sbar-btn cpu-chip" title={text} aria-label={text} aria-haspopup="dialog" aria-expanded={open}
        style={{ color: heat(celsius) }} onClick={() => setOpen((on) => !on)}>
        {Math.round(celsius)}°
      </button>
      {open && chip.current && createPortal(<CpuPanel anchor={chip.current} celsius={celsius} onClose={close} />, document.body)}
    </>
  );
}

function CpuPanel({ anchor, celsius, onClose }: { anchor: HTMLElement; celsius: number; onClose: () => void }) {
  const tr = useTr();
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties>();
  const { data, error } = useQuery({ queryKey: ["cpu-details"], queryFn: cpuApi.details, refetchInterval: 2_000, retry: false });

  useLayoutEffect(() => {
    const place = () => {
      const box = anchor.getBoundingClientRect();
      setAt({ right: Math.max(EDGE, window.innerWidth - box.right), bottom: window.innerHeight - box.top + EDGE, maxHeight: box.top - 2 * EDGE });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);

  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const onDown = (e: PointerEvent) => {
      const on = e.target as Node;
      if (!ref.current?.contains(on) && !anchor.contains(on)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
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

  const few = data && new Intl.PluralRules("pl").select(data.cores) === "few";
  return (
    <div ref={ref} role="dialog" aria-label={tr("Procesor")} tabIndex={-1} className="cpu-panel" style={at}>
      <header>
        <h2>{tr("Procesor")}</h2>
        {data && <span>{tr(few ? "{n} rdzenie" : "{n} rdzeni").replace("{n}", String(data.cores))}</span>}
      </header>
      {data ? <Reading data={data} celsius={data.celsius ?? celsius} onClose={onClose} />
        : <p className="cpu-wait" role={error ? "alert" : "status"}>{error ? String(error) : tr("Odczytuję…")}</p>}
      <footer>{tr("Odczyt co 2 s")}</footer>
    </div>
  );
}

function Reading({ data, celsius, onClose }: { data: CpuDetails; celsius: number; onClose: () => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const navigate = useNavigate();
  const { sessions, hiddenSessions, projects, layout, setActiveSlug } = useDesk();
  const { threads } = useChats();
  const load = (n: number) => n.toLocaleString(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const now = data.history.at(-1) ?? { at: 0, user: 0, system: 0 };

  const chats = threads.map(({ meta }) => ({ id: meta.id, title: meta.title, tile: meta.tile, mirror: !!meta.mirror }));
  const names = { sessions: [...sessions, ...hiddenSessions], projects, titles: layout?.titles ?? {} };
  /** The name of the tile or the chat; a click brings the tile up. */
  const owner = (id: string | null): ReactNode => {
    const who = id && ownerOf(id, names, chats);
    if (!who) return null;
    const { label, slug } = who;
    if (!sessions.some((s) => s.slug === slug)) return <span className="cpu-owner" title={label}>{label}</span>;
    const go = () => {
      onClose();
      setActiveSlug(slug);
      void navigate({ to: SCREEN_ROUTE.sesje });
    };
    return <button type="button" className="cpu-owner" title={label} onClick={go}>{label}</button>;
  };
  const most = data.busiest && data.busiest.percent >= NOTABLE ? data.busiest : null;
  const mostOwner = most && owner(most.owner);
  // Functions, because a program chooses its name: "$&" in it must stay plain text.
  const [before, after] = most
    ? tr("Najbardziej obciąża {owner}: {n}%, głównie {program}").replace("{n}", String(Math.round(most.percent))).split("{owner}")
    : [];

  return (
    <>
      <div className="cpu-rings">
        <Ring label={tr("Temperatura")} value={`${Math.round(celsius)}°C`} arcs={[[celsius, heat(celsius) ?? "var(--accent)"]]} />
        <Ring label={tr("Użycie")} value={percent(busy(now))} arcs={[[now.user, "var(--accent)"], [now.system, "var(--cpu-system)"]]} />
        <Ring label={tr("Obciążenie")} value={load(data.load[0])} arcs={[[(data.load[0] / data.cores) * 100, "var(--accent)"]]} />
      </div>

      <section>
        <h3>{tr("Historia użycia")}</h3>
        <p>{tr("Ostatnie 10 minut, średnio {n}%").replace("{n}", String(Math.round(average(data.history))))}</p>
        <svg className="cpu-chart" viewBox={`0 0 ${HISTORY} 100`} preserveAspectRatio="none" aria-hidden="true">
          <line x1="0" x2={HISTORY} y1="50" y2="50" vectorEffect="non-scaling-stroke" />
          {data.history.map((s, i) => {
            const height = Math.max(2, busy(s));
            return <rect key={s.at} x={HISTORY - data.history.length + i + 0.15} width="0.7" y={100 - height} height={height} />;
          })}
        </svg>
        <div className="cpu-row cpu-quiet"><span>{tr("10 min temu")}</span><span>{tr("teraz")}</span></div>
      </section>

      <div className="cpu-columns">
        <section>
          <h3>{tr("Szczegóły")}</h3>
          <div className="cpu-row"><span><i style={{ background: "var(--accent)" }} />{tr("Użytkownik")}</span><b>{percent(now.user)}</b></div>
          <div className="cpu-row"><span><i style={{ background: "var(--cpu-system)" }} />{tr("System")}</span><b>{percent(now.system)}</b></div>
          <div className="cpu-row"><span><i />{tr("Bezczynny")}</span><b>{percent(100 - busy(now))}</b></div>
        </section>
        <section>
          <h3>{tr("Średnie obciążenie")}</h3>
          {["1 minuta", "5 minut", "15 minut"].map((time, i) => (
            <div key={time} className="cpu-row"><span>{tr(time)}</span><b>{load(data.load[i])}</b></div>
          ))}
        </section>
      </div>

      <section>
        <h3>{tr("Top procesy")}</h3>
        {mostOwner && <p className="cpu-most">{before}{mostOwner}{after.replace("{program}", () => most!.program)}</p>}
        <div className="cpu-row cpu-quiet"><span>{tr("Proces")}</span><span>{tr("% rdzenia")}</span></div>
        <ol>
          {data.top.map((p, i) => (
            <li key={i} className="cpu-row"><span className="clip" title={p.name}>{p.name}</span>{owner(p.owner)}<b>{percent(p.percent)}</b></li>
          ))}
        </ol>
      </section>
    </>
  );
}

/** `arcs`: parts of the ring in %, one after another. */
function Ring({ label, value, arcs }: { label: string; value: string; arcs: [share: number, color: string][] }) {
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
      <figcaption>{label}</figcaption>
    </figure>
  );
}
