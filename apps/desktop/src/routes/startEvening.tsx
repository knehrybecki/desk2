import { useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode, type RefObject } from "react";
import { BatteryLow, CircleCheck, Clock, Coffee, Lock, Moon, Sparkles, TriangleAlert, X } from "lucide-react";
import { EVENING_AWAY_HOURS, type EveningAwayMode, type EveningView, type Notice } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Dialog } from "@/components/ui/dialog";
import { Face } from "@/components/notices/parts";
import { useTr } from "@/dc/useTr";
import { awayLabelOf, PREFLIGHT_SKIP, type PreflightController, type PreflightProgress, type PreflightSessionState } from "@/lib/eveningPreflight";
import { nameOf, placeOf } from "@/lib/notices";
import type { Evening } from "@/state/evening";
import { useNotices } from "@/state/notices";
import { EveningCard, PreflightCard } from "./startEveningCards";
import type { Limit, StartSnapshot, WorkRow } from "./startModel";
import { ALLOW, cardOf, LATER, limitCards, limitEnds, MOVE, nextHour, nightStarts, picksOf, shownCards, type Card, type LimitEnd } from "./startQuestions";
import { clock, collected, fill, limitStops, moreWait, questionsTitle, renewsAt, waitTill } from "./startText";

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

/** What the owner has chosen in the window. Nothing of it leaves the window before the last button. */
function useAnswers(cards: Card[]) {
  const { answer } = useNotices();
  const tr = useTr();
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Sent already, although the list may not know it yet. */
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const before = useRef<string[]>([]);
  const shown = shownCards(cards.filter((c) => !sent.has(c.id)), before.current);
  const ids = shown.map((c) => c.id).join("\n");
  useEffect(() => { before.current = ids.split("\n"); }, [ids]);

  const pick = (id: string, choice: string | null) => {
    setPicks(({ [id]: _, ...rest }) => (choice === null ? rest : { ...rest, [id]: choice }));
    setErrors(({ [id]: _, ...rest }) => rest);
  };
  /** False: at least one was not taken, and its card says why. */
  const send = async (): Promise<boolean> => {
    const wrong: Record<string, string> = {};
    for (const c of shown) {
      const choice = picks[c.id];
      if (c.kind === "limit" || choice === undefined || choice === LATER) continue;
      const how = c.kind === "approval" ? { allow: choice === ALLOW } : { text: c.options[Number(choice)].text };
      const done = await answer(c.n, how, true).catch((e: unknown) => ({ failed: e instanceof Error ? e.message : String(e) }));
      if (typeof done === "object") wrong[c.id] = done.failed || tr("Nie udało się wysłać odpowiedzi. Spróbuj jeszcze raz.");
      else setSent((old) => new Set(old).add(c.id));
    }
    setErrors(wrong);
    return !Object.keys(wrong).length;
  };
  return { shown, ids, picks, errors, sent, pick, recommended: picksOf(shown), pickAll: () => setPicks((old) => ({ ...old, ...picksOf(shown) })), send };
}

/** Keeps the focus in the window when the card that had it is gone. */
function useKeptFocus(box: RefObject<HTMLElement | null>, main: RefObject<HTMLElement | null>, ids: string, busy: boolean) {
  const at = useRef(0);
  useEffect(() => {
    if (busy || !box.current || (document.activeElement && document.activeElement !== document.body)) return;
    const cards = box.current.querySelectorAll<HTMLElement>(".kd-ask");
    const next = cards[Math.min(at.current, cards.length - 1)]?.querySelector<HTMLElement>("button");
    (next ?? main.current)?.focus({ preventScroll: true });
  }, [box, main, ids, busy]);
  return (e: FocusEvent<HTMLElement>) => {
    const card = e.target.closest(".kd-ask");
    if (card) at.current = [...e.currentTarget.querySelectorAll(".kd-ask")].indexOf(card);
  };
}

function preflightStatusLabel(s: PreflightSessionState, tr: (text: string) => string): { is: "work" | "wait" | "idle"; text: string } {
  if (s.status === "asking" || s.status === "pending") return { is: "work", text: tr("sprawdza plan…") };
  if (s.status === "done") return { is: "work", text: s.count ? fill(tr("pytania: {n}"), { n: s.count }) : tr("brak pytań") };
  if (s.status === "timeout") return { is: "idle", text: tr("przekroczono czas") };
  if (s.status === "unsupported") return { is: "idle", text: tr("nie obsługuje zapytań w trakcie") };
  return { is: "idle", text: tr("pracuje bez zmian") };
}

/** What will go on until the return, what stops it, preflight decisions, and the silence duration. */
export function EveningWindow({ evening, work, waits, snapshot, preflight, onClose }: {
  evening: Evening; work: WorkRow[]; waits: Notice[]; snapshot: StartSnapshot; preflight?: PreflightController; onClose: () => void;
}) {
  const tr = useTr();
  const { view } = evening;
  const { asked } = useNotices();
  const [mode, setMode] = useState<EveningAwayMode>(() => view.night?.mode ?? "night");
  const [hoursAway, setHoursAway] = useState<number>(3);
  const [hour, setHour] = useState(() => (view.night ? new Date(view.night.until * 1000).getHours() : USUAL));
  const [lid, setLid] = useState(view.lid);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [gathering, setGathering] = useState(false);
  const [preflightState, setPreflightState] = useState<PreflightProgress | null>(null);
  const [preflightPicks, setPreflightPicks] = useState<Record<string, string>>({});
  const abortRef = useRef<AbortController | null>(null);
  const main = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    main.current?.focus({ preventScroll: true });
    return () => {
      abortRef.current?.abort();
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const minute = Math.floor(Date.now() / 60_000);
  const now = minute * 60_000;
  const durationMin = mode === "hour" ? 60 : mode === "hours" ? hoursAway * 60 : undefined;
  const until = durationMin !== undefined ? now + durationMin * 60_000 : nextHour(hour, now);
  const { bots: allBots, runs, flows, accounts, limits, samples, autoSwitch } = snapshot;
  const starts = useMemo(() => nightStarts(allBots, runs, flows, minute * 60_000, until), [allBots, runs, flows, minute, until]);
  const { works, stands, bots } = planOf(work, waits, snapshot);
  const ends = limitEnds({ work: works, accounts, limits, samples, moves: view.night?.moves ?? [], auto: autoSwitch, now, until });
  const cards = [...waits.flatMap((n) => cardOf(n, asked) ?? []), ...limitCards(ends)];
  const { shown, ids, picks, errors, sent, pick, pickAll, recommended, send } = useAnswers(cards);
  const onFocus = useKeptFocus(box, main, ids, busy);

  const preflightQuestions = preflightState?.questions ?? [];
  const ordinaryPreflight = preflightQuestions.filter((q) => !q.brakeBlocked && q.defaultIndex >= 0);

  const gatherPreflight = async () => {
    if (!preflight || !works.length || gathering) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setGathering(true);
    setPreflightPicks({});
    try {
      await preflight.gather(works, awayLabelOf(mode, durationMin ?? 60, hour), (p) => setPreflightState(p), ac.signal);
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setGathering(false);
    }
  };
  const stopGathering = () => {
    abortRef.current?.abort();
    setGathering(false);
  };
  const pickPreflight = (id: string, choice: string | null) => {
    setPreflightPicks(({ [id]: _, ...rest }) => (choice === null ? rest : { ...rest, [id]: choice }));
  };
  const useDefaultsForRest = () => {
    setPreflightPicks((old) => {
      const next = { ...old };
      for (const q of ordinaryPreflight) {
        if (!next[q.id]) next[q.id] = PREFLIGHT_SKIP;
      }
      return next;
    });
  };

  const requests = waits.filter((n) => n.kind === "approval" || n.kind === "question");
  /** The answers that let a session go on; nothing chosen is as good as "in the morning". */
  const answered = (id: string) => sent.has(id) || (shown.some((c) => c.id === id) && picks[id] !== undefined && picks[id] !== LATER);
  const goesOn = (chat: string) => requests.every((n) => n.chat !== chat || answered(n.id));
  const left = stands.filter((n) => !goesOn(n.chat)).length;
  const unseen = requests.filter((n) => !sent.has(n.id) && !shown.some((c) => c.id === n.id)).length;
  const stops = ends.filter((e) => e.then.is === "none" || (e.then.is === "ask" && picks[`limit:${e.from}`] !== MOVE));
  const said = ends.filter((e) => !shown.some((c) => c.id === `limit:${e.from}`));

  const going = works.length + bots.length > 0 || left < stands.length;
  const any = going || stands.length > 0 || starts.length > 0;
  const drains = going && view.battery !== null && !view.battery.charging;
  const start = async () => {
    abortRef.current?.abort();
    setGathering(false);
    setBusy(true);
    setFailed("");
    try {
      if (!(await send())) {
        setFailed(tr("Nie wszystkie odpowiedzi zostały wysłane. Powód stoi przy pytaniu."));
        setBusy(false);
        return;
      }
      const moves = shown.flatMap((c) => (c.kind === "limit" && picks[c.id] === MOVE ? [{ from: c.from, to: c.to.id }] : []));
      const autoDecisions = preflight && preflightQuestions.length
        ? preflight.deliver(preflightQuestions, preflightPicks, awayLabelOf(mode, durationMin ?? 60, hour))
        : [];
      if (mode === "night" && !autoDecisions.length) {
        await (moves.length ? evening.start(hour, lid, moves) : evening.start(hour, lid));
      } else {
        await evening.start(hour, lid, moves, {
          mode,
          ...(durationMin !== undefined ? { durationMin } : {}),
          ...(autoDecisions.length ? { decisions: autoDecisions } : {}),
        });
      }
      onClose();
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const waiting = (n: Notice) => {
    const own = requests.filter((x) => x.chat === n.chat && !answered(x.id));
    if (!own.length) return { is: "work" as const, avatar: "background" as const, says: tr("pracuje") };
    if (own.some((x) => picks[x.id] === LATER)) return { is: "wait" as const, avatar: "asleep" as const, says: tr("czeka do rana") };
    const consent = (x: Notice) => x.kind === "approval" || cards.some((c) => c.id === x.id && c.kind === "question" && c.consent);
    return { is: "wait" as const, avatar: "waiting-for-approval" as const, says: own.some(consent) ? tr("czeka na zgodę") : tr("czeka na odpowiedź") };
  };
  const working = (r: WorkRow) => {
    const end = stops.find((e) => e.slugs.includes(r.slug));
    return end ? fill(tr("pracuje do około {time}"), { time: clock(end.out.at) }) : tr("pracuje");
  };
  const asksConsent = shown.some((c) => c.kind === "approval" || (c.kind === "question" && c.consent));
  const asksAccount = shown.some((c) => c.kind === "limit");
  const note = [
    Object.keys(recommended).length > 0 && (asksConsent && asksAccount ? tr("„Przyjmij zalecane” nie obejmuje zgody ani zmiany konta.")
      : asksConsent ? tr("„Przyjmij zalecane” nie obejmuje zgody.") : asksAccount && tr("„Przyjmij zalecane” nie obejmuje zmiany konta.")),
    unseen > 0 && moreWait(unseen, tr),
  ].filter(Boolean).join(" ");
  const summary = [
    left > 0 && waitTill(left, tr),
    ...stops.map((e) => limitStops(e.slugs.length, e.out.at, tr)),
  ].filter(Boolean).join(" ");

  const subText = mode === "hour"
    ? fill(tr("Wyjście na godzinę (do {time}). Zgody hamulca czekają na powrót."), { time: clock(until) })
    : mode === "hours"
      ? fill(tr("Wyjście na {n} h (do {time}). Zgody hamulca czekają na powrót."), { n: hoursAway, time: clock(until) })
      : (view.phone ? tr("Telefon i Mac milczą do rana. Wyjątki są na dole.") : tr("Mac milczy do rana. Wyjątki są na dole."));
  const ctaLabel = mode === "hour"
    ? tr("Wychodzę na godzinę")
    : mode === "hours"
      ? fill(tr("Wychodzę na {n} h"), { n: hoursAway })
      : tr("Kończę na dziś");
  const planHeading = mode === "night" ? tr("Do rana") : tr("Podczas wyjścia");
  const allClear = preflightState?.done && !preflightQuestions.length && !stands.length && !shown.length;

  return (
    <Dialog onClose={busy ? () => {} : onClose} className="desk-landing kd-window" label={tr("Kończę na dziś")} tone="plain" modal>
      <header className="dlg-head">
        <AgentAvatar id="bot-blob-blue" size={52} state="asleep" />
        <div className="dlg-head-copy">
          <h1 className="dlg-title">{tr("Kończę na dziś")}</h1>
          <p className="dlg-sub">{subText}</p>
        </div>
        {mode === "night" ? (
          <label className="kd-hour">
            <span className="kd-hour-label">{tr("Cisza do")}</span>
            <select className="field" aria-label={tr("Cisza do godziny")} value={hour} disabled={busy} onChange={(e) => setHour(Number(e.target.value))}>
              {HOURS.map((h) => <option key={h} value={h}>{h}:00</option>)}
            </select>
          </label>
        ) : mode === "hours" ? (
          <label className="kd-hour">
            <span className="kd-hour-label">{tr("Na ile")}</span>
            <select className="field" aria-label={tr("Liczba godzin")} value={hoursAway} disabled={busy} onChange={(e) => setHoursAway(Number(e.target.value))}>
              {EVENING_AWAY_HOURS.map((h) => <option key={h} value={h}>{h} h</option>)}
            </select>
          </label>
        ) : (
          <span className="kd-hour num">{fill(tr("do {time}"), { time: clock(until) })}</span>
        )}
        <button type="button" className="icon-btn kd-x" aria-label={tr("Zamknij")} title={tr("Zamknij")} disabled={busy} onClick={onClose}><X size={16} aria-hidden="true" /></button>
      </header>
      <div className="kd-mode-bar" role="group" aria-label={tr("Długość wyjścia")}>
        <div className="kd-seg">
          <button type="button" aria-pressed={mode === "hour"} disabled={busy} onClick={() => setMode("hour")}>{tr("Na godzinę")}</button>
          <button type="button" aria-pressed={mode === "hours"} disabled={busy} onClick={() => setMode("hours")}>{tr("Na dłużej (2–4 h)")}</button>
          <button type="button" aria-pressed={mode === "night"} disabled={busy} onClick={() => setMode("night")}>{tr("Na noc")}</button>
        </div>
        {preflight && works.length > 0 && !gathering && (
          <button type="button" className="st-b" disabled={busy} onClick={() => void gatherPreflight()}>
            <Sparkles size={14} aria-hidden="true" />
            <span>{preflightState ? tr("Zapytaj ponownie") : tr("Zapytaj sesje z góry")}</span>
          </button>
        )}
      </div>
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
        {gathering && preflightState && (
          <section className="kd-gather" aria-live="polite">
            <div className="kd-asks">
              <h2 className="st-grow">{tr("Zbieram przewidywane decyzje z pracujących sesji…")}</h2>
              <button type="button" className="st-b is-text" onClick={stopGathering}>{tr("Pomiń czekanie")}</button>
            </div>
            <p className="st-dim">{tr("Kopia boczna sprawdza plan bez przerywania trwających tur (maks. 3 pytania na sesję).")}</p>
            <ul className="kd-plan">
              {preflightState.sessions.map((s) => {
                const st = preflightStatusLabel(s, tr);
                return <Row key={s.slug} face={<AgentAvatar id={s.agent} size={28} state={s.status === "asking" ? "working" : "background"} />} name={s.title} place={s.place} is={st.is} says={st.text} />;
              })}
            </ul>
          </section>
        )}
        {allClear && (
          <section className="kd-clear" role="status">
            <CircleCheck size={18} aria-hidden="true" />
            <div>
              <h2>{tr("Wszystko jasne — żadna sesja nie potrzebuje decyzji")}</h2>
              <p className="st-dim">{tr("Pracujące sesje sprawdziły swój plan i mogą iść dalej bez blokad.")}</p>
            </div>
          </section>
        )}
        <section>
          <h2>{planHeading}</h2>
          {any ? (
            <ul className="kd-plan">
              {works.map((r) => <WorkEveningRow key={r.slug} r={r} says={working(r)} />)}
              {stands.map((n) => {
                const { avatar, is, says } = waiting(n);
                return <Row key={n.id} face={<Face n={n} size={28} state={avatar} />} name={nameOf(n, tr)} place={placeOf(n, tr)} is={is} says={says} />;
              })}
              {bots.map((b) => <Row key={b.id} face={<AgentAvatar id={b.avatar || "bot-blob-yellow"} size={28} state="background" />} name={b.name} place={tr("bot")} is="work" says={tr("pracuje")} />)}
              {starts.map((s) => (
                <Row key={s.id} face={s.bot ? <AgentAvatar id={s.bot.avatar || "bot-blob-yellow"} size={28} state="asleep" /> : <Face n={{ chat: s.id, agent: "" }} size={28} />} name={s.name} place={s.bot ? tr("bot") : tr("workflow")}
                  is="idle" says={fill(tr("start o {time}"), { time: clock(s.at) })} />
              ))}
            </ul>
          ) : <p className="kd-none">{tr("Nic nie jest w toku. Żaden agent teraz nie pracuje.")}</p>}
        </section>
        {(shown.length > 0 || note || preflightQuestions.length > 0) && (
          <section ref={box as RefObject<HTMLElement>} onFocus={onFocus} aria-label={shown.length ? questionsTitle(shown.length, tr) : tr("Przewidywane decyzje")}>
            {preflightQuestions.length > 0 && (
              <p className="kd-brake-note">
                <Lock size={14} aria-hidden="true" />
                <span>{tr("Zgody hamulca (wysłanie, płatność, publikacja, usunięcie, zakazy projektu) nigdy nie są zatwierdzane z góry — zawsze zatrzymują sesję.")}</span>
              </p>
            )}
            {shown.length > 0 && (
              <div className="kd-asks">
                <h2 className="st-grow">{questionsTitle(shown.length, tr)}</h2>
                {Object.keys(recommended).length > 0 && <button type="button" className="st-b is-text" disabled={busy} onClick={pickAll}>{tr("Przyjmij zalecane")}</button>}
              </div>
            )}
            {note && <p className="st-s">{note}</p>}
            {shown.map((c) => (
              <EveningCard key={c.id} card={c} pick={picks[c.id]} failed={errors[c.id]} busy={busy} now={now} until={until} accounts={accounts} onPick={(x) => pick(c.id, x)} />
            ))}
            {preflightQuestions.length > 0 && (
              <>
                <div className="kd-asks">
                  <h2 className="st-grow">{fill(tr("Przewidywane decyzje: {n}"), { n: preflightQuestions.length })}</h2>
                  {ordinaryPreflight.length > 0 && (
                    <button type="button" className="st-b is-text" disabled={busy} onClick={useDefaultsForRest}>{tr("Użyj domyślnych dla reszty")}</button>
                  )}
                </div>
                {preflightQuestions.map((q) => (
                  <PreflightCard key={q.id} question={q} pick={preflightPicks[q.id]} busy={busy} onPick={(x) => pickPreflight(q.id, x)} />
                ))}
              </>
            )}
          </section>
        )}
        {going && !stands.length && !shown.length && !allClear && !preflightQuestions.length && <p className="kd-line is-ok"><CircleCheck size={16} aria-hidden="true" /><span>{tr("Brak pytań. Nikt nie czeka na odpowiedź.")}</span></p>}
        <section className="kd-info">
          <p className="kd-line"><Moon size={16} aria-hidden="true" /><span>{view.phone ? tr("Telefon i Mac odezwą się tylko wtedy, gdy stanie cała praca albo Mac będzie zaraz zasypiał.") : tr("Mac odezwie się tylko wtedy, gdy stanie cała praca albo będzie zaraz zasypiał.")}</span></p>
          {!drains && <p className="kd-line"><Coffee size={16} aria-hidden="true" /><span>{awakeText(view, going, lid, tr)}</span></p>}
          {going && snapshot.limits.length > 0 && <p className="kd-line"><Clock size={16} aria-hidden="true" /><span>{fill(tr("Limity na teraz: {list}."), { list: limitsText(snapshot.limits) })}</span></p>}
          {said.map((e) => <p key={e.from} className="kd-line"><TriangleAlert size={16} aria-hidden="true" /><span>{endText(e, now, (id) => accounts.find((a) => a.id === id)?.name ?? id, tr)}</span></p>)}
        </section>
      </div>
      <footer className="dlg-foot">
        {failed ? <p className="st-grow kd-failed" role="alert">{failed}</p> : (
          <p className="st-dim st-grow">{summary ? summary : drains ? tr("Możesz skończyć mimo baterii.") : going ? tr("Wszystkie sesje mają to, czego potrzebują.") : tr("Włączy się sama cisza.")}</p>
        )}
        <div className="st-acts">
          <button type="button" className="st-b is-text" disabled={busy} onClick={onClose}>{tr("Anuluj")}</button>
          <button ref={main} type="button" className="st-b is-main" disabled={busy} onClick={() => void start()}>{ctaLabel}</button>
        </div>
      </footer>
    </Dialog>
  );
}

/** An account that runs out this night, when the window has no question about it. */
function endText({ from, out, then }: LimitEnd, now: number, nameOf: (id: string) => string, tr: (text: string) => string): string {
  const at = { name: nameOf(from), time: clock(out.at) };
  if (then.is === "auto") return fill(tr("Limit konta {name} skończy się około {time}. Desk sam przejdzie wtedy na inne konto."), at);
  if (then.is === "agreed") return fill(tr("Limit konta {name} skończy się około {time}. Praca przejdzie wtedy na konto {to}."), { ...at, to: nameOf(then.to.id) });
  return fill(tr("Limit konta {name} skończy się około {time}, a odnowi {when}."), { ...at, when: renewsAt(out.renews, now, tr) });
}

function awakeText(view: EveningView, going: boolean, lid: boolean, tr: (text: string) => string): string {
  if (!going) return tr("Mac może zasnąć, bo nikt nie pracuje.");
  // Only a computer with a battery has a lid.
  return view.battery && !lid ? tr("Mac nie zaśnie, dopóki trwa praca i klapa jest otwarta.") : tr("Mac nie zaśnie, dopóki trwa praca.");
}

function WorkEveningRow({ r, says }: { r: WorkRow; says: string }) {
  return <Row face={<AgentAvatar id={r.agent} size={28} state="background" />} name={r.title} place={r.place} is="work" says={says} />;
}

function Row({ face, name, place, is, says }: { face: ReactNode; name: string; place: string; is: "work" | "wait" | "idle"; says: string }) {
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
    <section className="st-hero s-plain s-calm" aria-label={title}>
      <i className="s-lamp" aria-hidden="true" />
      <div className="st-who">
        <AgentAvatar id="bot-blob-blue" size={48} state="asleep" />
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
