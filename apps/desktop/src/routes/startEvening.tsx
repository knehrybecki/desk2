import { useEffect, useRef, useState, type ReactNode } from "react";
import { BatteryLow, CircleCheck, Clock, Coffee, Moon, X } from "lucide-react";
import type { EveningView, Notice } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Dialog } from "@/components/ui/dialog";
import { Face } from "@/components/notices/parts";
import { useTr } from "@/dc/useTr";
import { nameOf, placeOf } from "@/lib/notices";
import type { Evening } from "@/state/evening";
import type { Limit, StartSnapshot, WorkRow } from "./startModel";
import { clock, collected, fill, waitTill } from "./startText";

const HOURS = [5, 6, 7, 8, 9], USUAL = 7;
/** Accounts named in the window. */
const LIMITS = 3;

/** Work that the computer must stay awake for, and work that stands until the owner answers. */
function planOf(work: WorkRow[], waits: Notice[], { bots, runs }: StartSnapshot) {
  const asks = waits.filter((n) => n.kind === "approval" || n.kind === "question");
  const stands = asks.filter((n, i) => asks.findIndex((x) => x.chat === n.chat) === i);
  return {
    works: work.filter((r) => !stands.some((n) => n.chat === r.slug)),
    stands,
    bots: bots.filter((b) => runs.some((r) => r.botId === b.id && r.status === "running")),
  };
}

const limitsText = (limits: Limit[]) => limits.slice(0, LIMITS).map((l) => `${l.name} ${l.left}%`).join(", ");

/** What will go on until the morning, and the hour until which everything is silent. */
export function EveningWindow({ evening, work, waits, snapshot, onClose }: { evening: Evening; work: WorkRow[]; waits: Notice[]; snapshot: StartSnapshot; onClose: () => void }) {
  const tr = useTr();
  const { view } = evening;
  const [hour, setHour] = useState(() => (view.night ? new Date(view.night.until * 1000).getHours() : USUAL));
  const [lid, setLid] = useState(view.lid);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const main = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    main.current?.focus({ preventScroll: true });
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true }); };
  }, []);

  const { works, stands, bots } = planOf(work, waits, snapshot);
  const going = works.length + bots.length > 0;
  const any = going || stands.length > 0;
  const drains = going && view.battery !== null && !view.battery.charging;
  const start = async () => {
    setBusy(true);
    setFailed("");
    try {
      await evening.start(hour, lid);
      onClose();
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog onClose={busy ? () => {} : onClose} className="desk-landing kd-window" label={tr("Kończę na dziś")} modal>
      <header>
        <div className="st-grow">
          <h1>{tr("Kończę na dziś")}</h1>
          <p className="st-dim">{view.phone ? tr("Telefon i Mac milczą do rana. Wyjątki są na dole.") : tr("Mac milczy do rana. Wyjątki są na dole.")}</p>
        </div>
        <label className="kd-hour">
          {tr("Cisza do")}
          <select aria-label={tr("Cisza do godziny")} value={hour} disabled={busy} onChange={(e) => setHour(Number(e.target.value))}>
            {HOURS.map((h) => <option key={h} value={h}>{h}:00</option>)}
          </select>
        </label>
        <button type="button" className="kd-x" aria-label={tr("Zamknij")} disabled={busy} onClick={onClose}><X size={16} aria-hidden="true" /></button>
      </header>
      <div className="kd-body">
        {drains && (
          <section className="kd-warn">
            <h2><BatteryLow size={20} aria-hidden="true" />{fill(tr("Mac działa na baterii: {n}%"), { n: view.battery!.percent })}</h2>
            <p>{tr("Podłącz zasilanie. Przy 15% Mac zaśnie, a praca stanie.")}</p>
            <label className="kd-switch">
              <span className="st-grow">{tr("Pracuj też z zamkniętą klapą")}<small>{lid ? tr("Po zamknięciu klapy praca trwa dalej.") : tr("Teraz zamknięcie klapy usypia Maca.")}</small></span>
              <input type="checkbox" role="switch" checked={lid} disabled={busy} onChange={(e) => setLid(e.target.checked)} />
            </label>
          </section>
        )}
        <section>
          <h2>{tr("Do rana")}</h2>
          {any ? (
            <ul className="kd-plan">
              {works.map((r) => <Row key={r.slug} face={<AgentAvatar id={r.agent} size={28} />} name={r.title} place={r.place} is="work" says={tr("pracuje")} />)}
              {stands.map((n) => <Row key={n.id} face={<Face n={n} size={28} />} name={nameOf(n, tr)} place={placeOf(n, tr)} is="wait" says={n.kind === "approval" ? tr("czeka na zgodę") : tr("czeka na odpowiedź")} />)}
              {bots.map((b) => <Row key={b.id} face={<AgentAvatar id={b.avatar || "bot-blob-yellow"} size={28} />} name={b.name} place={tr("bot")} is="work" says={tr("pracuje")} />)}
            </ul>
          ) : <p className="kd-none">{tr("Nic nie jest w toku. Żaden agent teraz nie pracuje.")}</p>}
        </section>
        {going && !stands.length && <p className="kd-line is-ok"><CircleCheck size={16} aria-hidden="true" /><span>{tr("Brak pytań. Nikt nie czeka na odpowiedź.")}</span></p>}
        <section className="kd-info">
          <p className="kd-line"><Moon size={16} aria-hidden="true" /><span>{view.phone ? tr("Telefon i Mac odezwą się tylko wtedy, gdy stanie cała praca albo Mac będzie zaraz zasypiał.") : tr("Mac odezwie się tylko wtedy, gdy stanie cała praca albo będzie zaraz zasypiał.")}</span></p>
          {!drains && <p className="kd-line"><Coffee size={16} aria-hidden="true" /><span>{awakeText(view, going, lid, tr)}</span></p>}
          {going && snapshot.limits.length > 0 && <p className="kd-line"><Clock size={16} aria-hidden="true" /><span>{fill(tr("Limity na teraz: {list}."), { list: limitsText(snapshot.limits) })}</span></p>}
        </section>
      </div>
      <footer>
        {failed ? <p className="st-grow kd-failed" role="alert">{failed}</p> : (
          <p className="st-dim st-grow">{stands.length ? waitTill(stands.length, tr) : drains ? tr("Możesz skończyć mimo baterii.") : going ? tr("Wszystkie sesje mają to, czego potrzebują.") : tr("Włączy się sama cisza.")}</p>
        )}
        <div className="st-acts">
          <button type="button" className="st-b is-big" disabled={busy} onClick={onClose}>{tr("Anuluj")}</button>
          <button ref={main} type="button" className="st-b is-big is-main" disabled={busy} onClick={() => void start()}>{tr("Kończę na dziś")}</button>
        </div>
      </footer>
    </Dialog>
  );
}

function awakeText(view: EveningView, going: boolean, lid: boolean, tr: (text: string) => string): string {
  if (!going) return tr("Mac może zasnąć, bo nikt nie pracuje.");
  // Only a computer with a battery has a lid.
  return view.battery && !lid ? tr("Mac nie zaśnie, dopóki trwa praca i klapa jest otwarta.") : tr("Mac nie zaśnie, dopóki trwa praca.");
}

function Row({ face, name, place, is, says }: { face: ReactNode; name: string; place: string; is: "work" | "wait"; says: string }) {
  return (
    <li>
      {face}
      <span className="st-grow"><span className="st-name st-cut" title={name}>{name}</span><span className="st-s st-cut">{place}</span></span>
      <span className={`kd-state is-${is}`}>{says}</span>
    </li>
  );
}

/** The field of the silence, in the place of what waits. */
export function EveningHero({ evening, waits, stopped, finished, works, onHour, onFailed }: { evening: Evening; waits: number; stopped: number; finished: number; works: boolean; onHour: () => void; onFailed: (text: string) => void }) {
  const tr = useTr();
  const [busy, setBusy] = useState(false);
  const { night, battery, phone } = evening.view;
  if (!night) return null;
  const counts = [fill(tr("Do decyzji: {n}."), { n: waits }), stopped > 0 && fill(tr("Stanęło: {n}."), { n: stopped })].filter(Boolean).join(" ");
  const title = collected(finished, tr);
  const back = () => {
    setBusy(true);
    evening.end().catch((e: unknown) => onFailed(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
  };
  return (
    <section className="st-hero" aria-label={title}>
      <div className="st-who">
        <span className="kd-moon"><Moon size={20} aria-hidden="true" /></span>
        <div className="st-grow"><h2>{title}</h2><span className="st-dim">{counts}</span></div>
        <span className="st-state">{fill(tr("od {time}"), { time: clock(night.since * 1000) })}</span>
      </div>
      <p className="st-ask">{works && battery && !battery.charging ? (phone ? tr("Mac działa na baterii. Przy 20% telefon się odezwie.") : tr("Mac działa na baterii. Przy 20% się odezwie.")) : tr("Wyniki i nowe pytania zbierają się tutaj.")}</p>
      <div className="st-acts">
        <button type="button" className="st-b is-big is-main" disabled={busy} onClick={back}>{tr("Wracam")}</button>
        <button type="button" className="st-b is-big" disabled={busy} onClick={onHour}>{tr("Zmień godzinę")}</button>
      </div>
    </section>
  );
}
