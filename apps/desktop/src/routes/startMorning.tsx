import { useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Check, ChevronDown, Lock, Undo2 } from "lucide-react";
import type { EveningMorning, MorningMeasureReport, Notice } from "@desk2/protocol";
import { Face, useCutText, useNoticeButtons, useSettled, type NoticeButton } from "@/components/notices/parts";
import { useTr } from "@/dc/useTr";
import { roomiest } from "@/lib/limitForecast";
import { nameOf, openNotice, placeOf } from "@/lib/notices";
import { agentName } from "@/lib/projectView";
import { useNotices } from "@/state/notices";
import { autoDecisionsOf, bestMeasureRounds, countOf, decisionsOf, doneOf, keepSent, measureCounts, measureDeltaPercent, measureOutcomeLabel, minutesOf, readSent, stoppedOf, wentOn, withSent, type Apart, type AutoDecisionStep, type Batch, type Decisions, type Moved, type Result, type Sent, type WentOn } from "./morningModel";
import { accountText } from "./startEveningCards";
import type { StartSnapshot } from "./startModel";
import { Buttons, Head } from "./startParts";
import type { QuestionCard } from "./startQuestions";
import { autoDecisionCount, called, clock, fill, morningTitle, spokeUp, testsNow, type Tr } from "./startText";

/** Finished work shown at once, and ordinary questions that are still whole. */
const DONE = 5, WHOLE = 4;
/** A press that has moved the focus away is this long ago at most. */
const RECENT_MS = 10_000;

/** What the page does beside answering. */
export interface MorningActs {
  /** The account whose limit a session stands at; null: something else has stopped it. */
  spent: (slug: string) => Promise<string | null>;
  /** The session goes on at this account. False: it does not stand there any more. */
  finish: (slug: string, account: string) => Promise<boolean>;
  /** Tells the agent to stop and to ask again. False: its conversation is gone. */
  undo: (s: Sent) => boolean;
  /** Sends a replacement choice for a reversible default decision taken while the owner was away. */
  changeDecision?: (d: AutoDecisionStep, nextChoice: string) => boolean;
  /** Asks the agent to revert a reversible default decision and ask again. */
  undoDecision?: (d: AutoDecisionStep) => boolean;
}
const NONE: MorningActs = { spent: async () => null, finish: async () => false, undo: () => false };

const at = (seconds: number) => clock(seconds * 1000);
const storage = () => (typeof localStorage === "undefined" ? null : localStorage);
/** Where a result comes from. */
const placeText = (n: Result, tr: Tr) => placeOf({ ...n, part: "finished", card: false, muted: false }, tr) || (n.chat.startsWith("bot:") ? tr("bot") : "");
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Everything of the page that its three places (the title, the column, the side) share. Null: no page of the morning now. */
export function useMorning(morning: EveningMorning | undefined, snapshot: StartSnapshot, acts: MorningActs = NONE) {
  const tr = useTr();
  const { view, parts, asked, answer, open } = useNotices();
  const since = morning?.since ?? 0;
  const [batches, setBatches] = useState<Batch[]>([]);
  useEffect(() => { setBatches(readSent(since, storage())); }, [since]);
  /** Sent already, although the list may not know it yet. */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [news, setNews] = useState("");
  const [decisionState, setDecisionState] = useState<Record<string, { status: "changed" | "undone" | "missing"; chosen?: string }>>({});

  const waits = morning ? parts.waiting.filter((n) => n.kind !== "failed" && !gone.has(n.id)) : [];
  const stopped = morning ? stoppedOf(view.rows.filter((n) => !gone.has(n.id)), since) : [];
  const ready = useSettled([...waits, ...stopped]) && !busy;
  const decisions = decisionsOf(waits, asked);
  const autoDecisions = morning ? autoDecisionsOf(morning.steps) : [];
  const done = morning ? doneOf(morning.results, parts.finished) : [];
  const on = morning ? wentOn(morning.steps, stopped) : [];

  const keep = (next: Batch[]) => { setBatches(next); keepSent(since, next, storage()); };
  const send = async (c: QuestionCard, pick: number): Promise<Sent | null> => {
    const { text, name } = c.options[pick];
    setErrors(({ [c.id]: _, ...rest }) => rest);
    const how = await answer(c.n, { text }, true).catch((e: unknown) => ({ failed: said(e) }));
    if (typeof how === "object") {
      setErrors((old) => ({ ...old, [c.id]: how.failed || tr("Nie udało się wysłać odpowiedzi. Spróbuj jeszcze raz.") }));
      return null;
    }
    setGone((old) => new Set(old).add(c.id));
    return how === "sent" ? { id: c.id, chat: c.n.chat, name: nameOf(c.n, tr), question: c.text, answer: name } : null;
  };
  const pick = async (c: QuestionCard, choice: number) => {
    setBusy(true);
    const sent = await send(c, choice);
    if (sent) {
      // A consent and an answer without a recommendation leave the page as they came: only ordinary ones can be taken back.
      if (decisions.usual.some((u) => u.card.id === c.id)) keep(withSent(batches, false, [sent]));
      setNews(fill(tr("Wysłano: {answer}"), { answer: sent.answer }));
    }
    setBusy(false);
  };
  const takeAll = async () => {
    setBusy(true);
    const sent: Sent[] = [];
    for (const { card, pick: choice } of decisions.usual) sent.push(...[await send(card, choice)].flatMap((s) => s ?? []));
    keep(withSent(batches, true, sent));
    if (sent.length) setNews(fill(tr("Przyjęte zalecenia: {n}"), { n: sent.length }));
    setBusy(false);
  };
  const undo = (batch: Batch) => {
    const items = batch.items.map((s) => (s.undone ? s : { ...s, undone: acts.undo(s) }));
    keep(batches.map((b) => (b === batch ? { ...b, items } : b)));
    setNews(fill(tr("Cofnięte: {n}"), { n: items.filter((s) => s.undone).length }));
  };
  const finish = async (n: Notice, account: string, name: string) => {
    setBusy(true);
    try {
      if (await acts.finish(n.chat, account)) {
        setGone((old) => new Set(old).add(n.id));
        setNews(fill(tr("Praca idzie dalej na koncie {name}."), { name }));
      } else setErrors((old) => ({ ...old, [n.id]: tr("Ta sesja nie stoi już przez limit konta. Otwórz ją, żeby zobaczyć, co się dzieje.") }));
    } catch (e) {
      setErrors((old) => ({ ...old, [n.id]: said(e) }));
    }
    setBusy(false);
  };
  const changeAutoDecision = (d: AutoDecisionStep, nextChoice: string) => {
    const ok = acts.changeDecision ? acts.changeDecision(d, nextChoice) : false;
    setDecisionState((old) => ({ ...old, [d.id]: ok ? { status: "changed", chosen: nextChoice } : { status: "missing" } }));
    if (ok) setNews(fill(tr("Wysłano zmianę decyzji: {answer}"), { answer: nextChoice }));
  };
  const undoAutoDecision = (d: AutoDecisionStep) => {
    const ok = acts.undoDecision
      ? acts.undoDecision(d)
      : acts.undo({ id: d.id, chat: d.chat, name: d.name, question: d.question, answer: d.chosen });
    setDecisionState((old) => ({ ...old, [d.id]: ok ? { status: "undone" } : { status: "missing" } }));
    if (ok) setNews(tr("Wysłano prośbę o cofnięcie decyzji."));
  };
  if (!morning) return null;
  return {
    morning, snapshot, acts, decisions, autoDecisions, decisionState, changeAutoDecision, undoAutoDecision, stopped, done, on, batches, errors, ready, busy, news, pick, takeAll, undo, finish, open,
    /** What was read this morning is known already. */
    unread: stopped.filter((n) => n.part === "waiting").length,
  };
}
export type Morning = NonNullable<ReturnType<typeof useMorning>>;

const quiet = (m: Morning) => !m.stopped.length && !countOf(m.decisions) && !m.batches.length && !m.autoDecisions.length;

export function morningHeadline(m: Morning, owner: string | undefined, tr: Tr): string {
  const n = countOf(m.decisions) + m.unread;
  const isShort = m.morning.mode === "hour" || m.morning.mode === "hours";
  if (isShort && !n && m.autoDecisions.length > 0) {
    return called(owner, fill(tr("po powrocie: {what}"), { what: autoDecisionCount(m.autoDecisions.length, tr) }));
  }
  if (isShort && !n) return called(owner, tr("po powrocie: nic na Ciebie nie czeka"));
  return called(owner, n ? morningTitle(n, minutesOf(m.decisions, m.unread), tr) : tr("nic na Ciebie nie czeka"));
}

/** Under the title: how much there is of each, and what was said although it was silent. */
export function MorningCounts({ m }: { m: Morning }) {
  const tr = useTr();
  const go = (id: string) => {
    const part = document.getElementById(id);
    part?.scrollIntoView?.({ block: "start" });
    part?.focus({ preventScroll: true });
  };
  const counts = [
    ...(m.stopped.length ? [{ id: "kd-stopped", text: tr("Stanęło"), n: m.stopped.length }] : []),
    { id: "kd-done", text: tr("Gotowe"), n: m.done.length },
    { id: "kd-decide", text: tr("Do decyzji"), n: countOf(m.decisions) },
    ...(m.autoDecisions.length ? [{ id: "kd-auto", text: tr("Podjęte za Ciebie"), n: m.autoDecisions.length }] : []),
  ];
  const lines = [
    ...spokeUp(m.morning.steps, tr),
    ...(quiet(m) ? [m.done.length || m.on.length ? tr("Nic nie stoi i nikt o nic nie pyta.") : tr("Przez noc nic się nie zebrało.")] : []),
  ];
  return (
    <>
      <nav className="kd-counts" aria-label={tr("Na tej stronie")}>
        {counts.map((c) => <button key={c.id} type="button" disabled={!c.n} onClick={() => go(c.id)}>{c.text}: <b>{c.n}</b></button>)}
      </nav>
      {lines.length > 0 && <p className="st-dim">{lines.join(" ")}</p>}
      <p className="sr-only" role="status">{m.news}</p>
    </>
  );
}

/** After a press has taken away the button that had the focus, the next one gets it. */
function useKeptFocus(box: RefObject<HTMLElement | null>, state: string) {
  const from = useRef<{ el: Element; index: number; at: number } | null>(null);
  useEffect(() => {
    const was = from.current;
    if (!was || !box.current || Date.now() - was.at > RECENT_MS || (document.activeElement && document.activeElement !== document.body)) return;
    const cards = [...box.current.querySelectorAll<HTMLElement>("[data-card]")];
    const own = was.el.isConnected ? was.el as HTMLElement : cards[Math.min(was.index, cards.length - 1)];
    const next = own?.matches("button, summary") ? own : own?.querySelector<HTMLElement>("button:not(:disabled), summary") ?? own;
    next?.focus({ preventScroll: true });
    if (next && document.activeElement === next) from.current = null;
  }, [box, state]);
  return (e: MouseEvent<HTMLElement>) => {
    const el = document.activeElement;
    if (!el || !e.currentTarget.contains(el)) return;
    const card = el.closest("[data-card]");
    from.current = { el, index: card ? [...e.currentTarget.querySelectorAll("[data-card]")].indexOf(card) : 0, at: Date.now() };
  };
}

/** The name of a conversation, which opens it. */
function Who({ n, m }: { n: Pick<Notice, "name" | "agent" | "chat">; m: Morning }) {
  const tr = useTr();
  const name = nameOf(n, tr);
  return <button type="button" className="kd-open" aria-label={fill(tr("Otwórz rozmowę: {name}"), { name })} onClick={() => m.open(n.chat)}>{name}</button>;
}

const Failed = ({ text }: { text?: string }) => (text ? <p className="kd-failed" role="alert">{text}</p> : null);

export function MorningColumn({ m, recent, onChat }: { m: Morning; recent?: ReactNode; onChat: () => void }) {
  const tr = useTr();
  const box = useRef<HTMLDivElement>(null);
  const { decisions: d, stopped } = m;
  const cards = [...stopped, ...d.usual.map((u) => u.card), ...d.apart.map((a) => a.n), ...d.open, ...d.inside].map((x) => x.id).join("\n");
  const onClick = useKeptFocus(box, `${cards} ${m.batches.length} ${m.ready} ${m.busy}`);
  const count = countOf(d);
  const [first] = m.done;
  const noNews = quiet(m);
  return (
    <div className="kd-morning" ref={box} onClickCapture={onClick}>
      {m.morning.measures?.map((report) => <MorningMeasureCard key={report.id} report={report} m={m} />)}
      {noNews && first && <Result n={first} m={m} onChat={onChat} />}
      {noNews && !first && recent}
      {stopped.length > 0 && (
        <section className="kd-group" id="kd-stopped" tabIndex={-1} aria-label={tr("Stanęło")}>
          <Head dot="bad">{stopped.every((n) => n.at <= m.morning.ended) ? tr("Stanęło w nocy") : tr("Stanęło")}: {stopped.length}</Head>
          <div className="st-queue">
            {stopped.map((n) => <Stopped key={n.id} n={n} m={m} />)}
          </div>
        </section>
      )}
      {(count > 0 || m.batches.length > 0) && (
        <section className="kd-group" id="kd-decide" tabIndex={-1} aria-label={tr("Do decyzji")}>
          <Head dot={count ? "wait" : "done"}>{tr("Do decyzji")}: {count}</Head>
          {m.batches.map((b, i) => <Accepted key={i} batch={b} m={m} />)}
          {d.usual.length > 0 && <UsualQuestions list={d.usual} m={m} />}
          {d.apart.length > 0 && (
            <Field lit icon={<Lock size={18} strokeWidth={1.8} />} title={`${tr("Zawsze osobno")}: ${d.apart.length}`} says={tr("Zgody, na przykład na publikację, płatność, wysłanie albo kasowanie.")}>
              {d.apart.map((a) => (a.card?.kind === "question" ? <Question key={a.n.id} c={a.card} m={m} /> : <Approval key={a.n.id} a={a} m={m} />))}
            </Field>
          )}
          {d.open.length > 0 && <Field title={`${tr("Bez zalecenia")}: ${d.open.length}`}>{d.open.map((c) => <Question key={c.id} c={c} m={m} />)}</Field>}
          {d.inside.length > 0 && (
            <Field title={`${tr("Odpowiesz po otwarciu")}: ${d.inside.length}`} says={tr("Na te sprawy nie da się odpowiedzieć stąd.")}>
              {d.inside.map((n) => <Inside key={n.id} n={n} m={m} />)}
            </Field>
          )}
        </section>
      )}
      {m.autoDecisions.length > 0 && (
        <section className="kd-group" id="kd-auto" tabIndex={-1} aria-label={tr("Decyzje podjęte za Ciebie")}>
          <Head dot="done">{tr("Decyzje podjęte za Ciebie")}: {m.autoDecisions.length}</Head>
          <Field title={tr("Odwracalne wybory domyślne")} says={tr("Te pytania zostały pominięte przed wyjściem. Każdą decyzję możesz tu szybko zmienić albo cofnąć.")}>
            {m.autoDecisions.map((item) => <AutoDecisionRow key={item.id} item={item} m={m} />)}
          </Field>
        </section>
      )}
      {m.on.length > 0 && (
        <section className="kd-group" aria-label={tr("Ruszyło dalej")}>
          <Head dot="done">{tr("Ruszyło dalej w nocy")}: {m.on.length}</Head>
          <div className="st-list">{m.on.map((w) => <GoneOn key={w.chat} w={w} m={m} />)}</div>
        </section>
      )}
    </div>
  );
}

function Field({ title, says, lit, icon, children }: { title: ReactNode; says?: string; lit?: boolean; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className={`kd-field${lit ? " s-lit" : ""}`}>
      {lit && <i className="s-lamp" aria-hidden="true" />}
      <div className="kd-lead">
        {icon && <span className="s-sign" aria-hidden="true">{icon}</span>}
        <div className="st-grow"><h2>{title}</h2>{says && <p className="st-dim">{says}</p>}</div>
      </div>
      {children}
    </section>
  );
}

/** Nothing waits: the newest result, large. */
function Result({ n, m, onChat }: { n: Result; m: Morning; onChat: () => void }) {
  const tr = useTr();
  const place = placeText(n, tr);
  const who = n.agent && n.project && !n.chat.includes(":") ? fill(tr("{agent} w projekcie {name}"), { agent: agentName(n.agent), name: place }) : place;
  return (
    <section className="st-hero s-plain" aria-label={nameOf(n, tr)}>
      <i className="s-lamp" aria-hidden="true" />
      <div className="st-who">
        <span className="st-big"><Face n={n} size={40} state="done" /></span>
        <div className="st-grow"><h2>{nameOf(n, tr)}</h2><span className="st-dim">{[who, fill(tr("skończone o {time}"), { time: at(n.at) })].filter(Boolean).join(", ")}</span></div>
      </div>
      <p className="st-ask">{n.text}</p>
      <div className="st-acts">
        <button type="button" className="st-b is-big is-main" onClick={() => openNotice(m.open, n)}>{n.chat.includes(":") && !/^(talk|bot):/.test(n.chat) ? tr("Otwórz") : tr("Otwórz rozmowę")}</button>
        <button type="button" className="st-b is-big" onClick={onChat}>{tr("Nowa rozmowa")}</button>
      </div>
    </section>
  );
}

function Stopped({ n, m }: { n: Notice; m: Morning }) {
  const tr = useTr();
  const buttons = useNoticeButtons(n, m.ready);
  const { accounts, limits } = m.snapshot;
  const [from, setFrom] = useState<string | null>(null);
  const { spent } = m.acts;
  useEffect(() => {
    let left = false;
    if (n.agent === "claude" && !n.chat.includes(":")) void spent(n.chat).then((id) => { if (!left) setFrom(id); }).catch(() => {});
    return () => { left = true; };
  }, [n.id, n.chat, n.agent, spent]);
  const to = from ? roomiest(accounts, limits, from, new Set()) : null;
  const name = to && accountText(to.id, accounts);
  const own: NoticeButton[] = to && name ? [{ text: fill(tr("Dokończ na {name}"), { name }), does: "run", disabled: !m.ready, press: () => void m.finish(n, to.id, name) }] : [];
  return (
    <section className="st-row st-item" data-card={n.id} data-st="err" aria-label={nameOf(n, tr)}>
      <Face n={n} size={28} state="error" />
      <div className="st-in">
        <div className="st-grow">
          <h3>{nameOf(n, tr)} <span className="st-s">{fill(tr("stanęło o {time}"), { time: at(n.at) })}</span></h3>
          <p className="st-dim is-short">{n.text}</p>
          {from && <p className="st-dim">{fill(to ? tr("Skończył się limit konta {name}.") : tr("Skończył się limit konta {name}, a żadne inne konto nie ma teraz znanego wolnego miejsca."), { name: accountText(from, accounts) })}</p>}
          <Failed text={m.errors[n.id]} />
        </div>
        <Buttons list={[...own, ...buttons.map((b) => (b.does === "open" ? { ...b, text: tr("Otwórz") } : b))]} />
      </div>
    </section>
  );
}

function UsualQuestions({ list, m }: { list: Decisions["usual"]; m: Morning }) {
  const tr = useTr();
  const folded = list.length > WHOLE;
  return (
    <section className={`kd-field${folded ? " is-folded" : ""}`}>
      <div className="kd-lead">
        <div className="st-grow">
          <h2>{tr("Zwykłe decyzje")}: {list.length}</h2>
          <p className="st-dim">{folded ? tr("Przycisk przyjmie odpowiedzi widoczne po prawej.") : tr("Przycisk przyjmie odpowiedzi oznaczone „zalecane”.")}</p>
        </div>
        <button type="button" className="st-b is-big is-main" disabled={!m.ready} onClick={() => void m.takeAll()}>{fill(tr("Przyjmij zalecane: {n}"), { n: list.length })}</button>
      </div>
      {list.map(({ card: c, pick }) => (folded ? (
        <details key={c.id} className="kd-fold" data-card={c.id} open={m.errors[c.id] ? true : undefined}>
          <summary><Face n={c.n} size={24} state="waiting-for-approval" /><span className="st-name st-grow">{c.text}</span><span className="kd-said">{c.options[pick].name}</span><ChevronDown size={16} aria-hidden="true" /></summary>
          <Question c={c} m={m} bare />
        </details>
      ) : <Question key={c.id} c={c} m={m} />))}
    </section>
  );
}

/** One press on an answer sends it. */
function Question({ c, m, bare }: { c: QuestionCard; m: Morning; bare?: boolean }) {
  const tr = useTr();
  const rec = c.consent ? undefined : c.options.find((o) => o.rec);
  const says = rec ? [rec.detail] : c.options.filter((o) => o.detail).map((o) => `${o.name}: ${o.detail}`);
  const label = `${nameOf(c.n, tr)}: ${c.text}`;
  return (
    <div className="kd-row" role="group" aria-label={label} data-card={bare ? undefined : c.id}>
      {!bare && <Face n={c.n} size={24} state="waiting-for-approval" />}
      <div className="st-grow">
        {!bare && <h3>{c.text}</h3>}
        <p className="st-s"><Who n={c.n} m={m} />{says[0] && `. ${says[0]}`}</p>
        {says.slice(1).map((s) => <p key={s} className="st-s">{s}</p>)}
        <Failed text={m.errors[c.id]} />
      </div>
      <div className="st-acts">
        {c.options.map((o, i) => <button key={o.text} type="button" className="st-b kd-pick" data-rec={o.rec && !c.consent ? "true" : undefined} disabled={!m.ready} onClick={() => void m.pick(c, i)}>{o.name}{o.rec && !c.consent && <em> {tr("zalecane")}</em>}</button>)}
      </div>
    </div>
  );
}

function Approval({ a: { n, card }, m }: { a: Apart; m: Morning }) {
  const tr = useTr();
  const buttons = useNoticeButtons(n, m.ready);
  const cut = useCutText(n);
  const command = card?.kind === "approval" ? card.command : n.command;
  return (
    <div className="kd-row" role="group" aria-label={`${nameOf(n, tr)}: ${n.text}`} data-card={n.id}>
      <Face n={n} size={24} state="waiting-for-approval" />
      <div className="st-grow">
        <h3>{n.text}</h3>
        <p className="st-s"><Who n={n} m={m} />{placeOf(n, tr) && `, ${placeOf(n, tr)}`}</p>
        {command && command !== n.text && <pre className="st-cmd" tabIndex={0} aria-label={tr("Treść prośby")}>{command}</pre>}
        {cut && <p className="st-note" role="note">{cut}</p>}
      </div>
      <Buttons list={buttons} />
    </div>
  );
}

function Inside({ n, m }: { n: Notice; m: Morning }) {
  const tr = useTr();
  const buttons = useNoticeButtons(n, m.ready);
  const place = [n.agent && agentName(n.agent), placeOf(n, tr), n.via === "terminal" && !n.chat.includes(":") && tr("w terminalu")].filter(Boolean).join(", ");
  return (
    <div className="kd-row" role="group" aria-label={nameOf(n, tr)} data-card={n.id}>
      <Face n={n} size={28} state="waiting-for-approval" />
      <div className="st-grow">
        <h3>{nameOf(n, tr)}{place && <> <span className="st-s">{place}</span></>}</h3>
        <p className="st-dim is-short">{n.text}</p>
        {n.command && <pre className="st-cmd is-short" tabIndex={0} aria-label={tr("Treść prośby")}>{n.command}</pre>}
      </div>
      <Buttons list={buttons.filter((b) => b.does === "open")} />
    </div>
  );
}

/** Answers that were sent from here, and the way back. */
function Accepted({ batch: b, m }: { batch: Batch; m: Morning }) {
  const tr = useTr();
  const undone = b.items.filter((s) => s.undone).length;
  // Taken back in part: the conversations of the others are gone.
  const lost = b.items.filter((s) => s.undone === false);
  const title = undone ? tr("Cofnięte: {n}") : b.all ? tr("Przyjęte zalecenia: {n}") : tr("Wysłane odpowiedzi: {n}");
  return (
    <section className="st-row s-took kd-accepted" data-card="sent" tabIndex={-1} aria-label={fill(title, { n: undone || b.items.length })}>
      <span className="s-okk" aria-hidden="true"><Check size={14} strokeWidth={2.4} /></span>
      <div className="st-in">
        <div className="st-grow">
          <h3>{fill(title, { n: undone || b.items.length })}</h3>
          <p className="st-dim">
            {undone ? tr("Agent dostał prośbę, żeby przerwać i zapytać jeszcze raz. Tego, co już zrobił, Desk nie cofa.")
              : b.all ? tr("Odpowiedzi są już u agentów. Publikacji, płatności, wysyłania i kasowania to nie objęło.") : tr("Odpowiedzi są już u agentów.")}
          </p>
          {lost.length > 0 && <p className="kd-failed" role="alert">{fill(tr("Nie da się cofnąć: {names}. Tej rozmowy już nie ma."), { names: lost.map((s) => s.name).join(", ") })}</p>}
          <details className="kd-rest">
            <summary>{tr("Pokaż odpowiedzi")}</summary>
            {b.items.map((s) => <p key={s.id} className="st-s"><Who n={{ name: s.name, agent: "", chat: s.chat }} m={m} />. {s.question} <b>{s.answer}</b></p>)}
          </details>
        </div>
        {b.items.some((s) => s.undone === undefined) && <div className="st-acts"><button type="button" className="st-b" disabled={m.busy} onClick={() => m.undo(b)}><Undo2 size={14} aria-hidden="true" />{tr("Cofnij")}</button></div>}
      </div>
    </section>
  );
}

function AutoDecisionRow({ item, m }: { item: AutoDecisionStep; m: Morning }) {
  const tr = useTr();
  const [editing, setEditing] = useState(false);
  const st = m.decisionState[item.id];
  const alternatives = item.alternatives ?? [];
  return (
    <div className="kd-row" data-card={`auto:${item.id}`}>
      <Face n={{ chat: item.chat, agent: item.agent }} size={24} state="done" />
      <div className="st-grow">
        <h3>{item.question}</h3>
        <p className="st-s"><Who n={{ name: item.name, agent: item.agent, chat: item.chat }} m={m} />{item.project ? ` · ${item.project}` : ""} · {at(item.at)}</p>
        <p className="kd-auto-picked">
          {st?.status === "undone"
            ? tr("Wysłano prośbę o cofnięcie — sesja zapyta ponownie.")
            : st?.status === "changed"
              ? fill(tr("Wysłano zmianę na: {answer}"), { answer: st.chosen ?? "" })
              : fill(tr("Wybrano domyślnie: {answer}"), { answer: item.chosen })}
        </p>
        {item.reversibility && <p className="st-s">{item.reversibility}</p>}
        {st?.status === "missing" && <p className="kd-failed" role="alert">{tr("Tej rozmowy nie ma już na liście.")}</p>}
        {editing && alternatives.length > 0 && (
          <div className="kd-auto-change">
            {alternatives.map((alt) => (
              <button key={alt} type="button" className="st-b" onClick={() => { m.changeAutoDecision(item, alt); setEditing(false); }}>
                {fill(tr("Zmień na: {answer}"), { answer: alt })}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="st-acts">
        {alternatives.length > 0 && st?.status !== "undone" && (
          <button type="button" className="st-b" onClick={() => setEditing(!editing)}>{tr("Zmień decyzję")}</button>
        )}
        <button type="button" className="st-b is-text" disabled={st?.status === "undone"} onClick={() => m.undoAutoDecision(item)}>
          <Undo2 size={14} aria-hidden="true" />{tr("Cofnij")}
        </button>
      </div>
    </div>
  );
}

function GoneOn({ w, m }: { w: WentOn; m: Morning }) {
  const tr = useTr();
  const { accounts } = m.snapshot;
  const text = (s: Moved) => {
    if (s.is === "moved") return fill(tr("Skończył się limit konta {from}. Praca przeszła na konto {to}."), { from: accountText(s.from, accounts), to: accountText(s.to, accounts) });
    const tests = s.tests.length ? s.tests.join(", ") : s.branch;
    return [fill(tr("Testy na GitHubie nie przeszły: {tests}. Desk odesłał je agentowi, próba {n}."), { tests, n: s.attempt }), testsNow(s.now, tr)].filter(Boolean).join(" ");
  };
  return (
    <div className="st-row s-on">
      <Face n={{ chat: w.chat, agent: w.agent }} size={28} state="idle" />
      <div className="st-grow">
        <h3><Who n={w} m={m} />{w.project && <> <span className="st-s">{w.project.split(/[\\/]/).filter(Boolean).at(-1)}</span></>}</h3>
        <ol className="s-on-steps">
          {w.steps.map((s) => <li key={`${s.is} ${s.at}`}><time>{at(s.at)}</time> <span>{text(s)}</span></li>)}
        </ol>
      </div>
    </div>
  );
}

function MorningDoneRow({ n, m }: { n: Result; m: Morning }) {
  const tr = useTr();
  const place = placeText(n, tr);
  return (
    <details className="kd-result">
      <summary className="st-row">
        <Face n={n} size={24} state="done" />
        <span className="st-grow">
          <span className="st-name st-cut">{nameOf(n, tr)}</span>
          <span className="st-s st-cut">{[place, at(n.at)].filter(Boolean).join(", ")}</span>
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div>
        <p>{n.text}</p>
        <button type="button" className="st-b" onClick={() => openNotice(m.open, n)}>{tr("Otwórz")}</button>
      </div>
    </details>
  );
}

/** Beside the column: everything that has finished. */
export function MorningDone({ m }: { m: Morning }) {
  const tr = useTr();
  const [all, setAll] = useState(false);
  if (!m.done.length) return null;
  const shown = all ? m.done : m.done.slice(0, DONE);
  return (
    <section className="st-sec s-res" aria-label={tr("Gotowe")} id="kd-done" tabIndex={-1}>
      <Head dot="done">{tr("Gotowe")}: {m.done.length}</Head>
      <div className="kd-results">
        {shown.map((n) => (
          <MorningDoneRow key={n.id} n={n} m={m} />
        ))}
        {shown.length < m.done.length && <button type="button" className="st-b is-text st-more" onClick={() => setAll(true)}>{fill(tr("Pokaż pozostałe {n}"), { n: m.done.length - shown.length })}</button>}
      </div>
    </section>
  );
}

/** Nightly improvement with measurement: base vs final, top 3 changes, round log, and owner merge action. */
function MorningMeasureCard({ report, m }: { report: MorningMeasureReport; m: Morning }) {
  const tr = useTr();
  const [filter, setFilter] = useState<"all" | "kept" | "rejected">("all");
  const counts = measureCounts(report);
  const best = bestMeasureRounds(report, 3);
  const pct = measureDeltaPercent(report);
  const diff = report.direction === "less" ? report.base - report.final : report.final - report.base;
  const sign = report.direction === "less" ? (diff >= 0 ? "−" : "+") : (diff >= 0 ? "+" : "−");
  const unit = report.unit ? ` ${report.unit}` : "";
  const visibleRounds = report.rounds.filter((r) => (filter === "all" ? true : filter === "kept" ? r.outcome === "kept" : r.outcome !== "kept"));

  return (
    <section className="kd-group" aria-label={tr("Nocne ulepszanie z pomiarem")}>
      <Head dot={counts.kept > 0 ? "done" : undefined}>{report.name}</Head>
      <div className="st-card" data-card="measure">
        <div className="st-row">
          <span className="st-name">{tr("Wynik bazowy")}: <b className="num">{report.base}{unit}</b> → {tr("Wynik końcowy")}: <b className="num">{report.final}{unit}</b></span>
          {pct !== null && <span className="st-s num">{sign}{Math.abs(diff)}{unit} ({pct >= 0 ? "+" : ""}{pct.toFixed(1)}%)</span>}
        </div>
        <p className="st-dim">
          {report.command} · {tr("mediana z")} {report.repeats} · {tr("próg")} {report.thresholdLabel} · {tr("Zostawione")}: {counts.kept}, {tr("Odrzucone")}: {counts.rejected}
        </p>

        {best.length > 0 && (
          <div>
            <p className="st-name">{tr("3 najlepsze zmiany")}</p>
            <ul>
              {best.map((r) => (
                <li key={r.round}>
                  <b className="num">#{r.round}</b> {r.title}{r.delta !== undefined ? ` (${sign}${Math.abs(r.delta)}${unit})` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="st-row" role="group" aria-label={tr("Filtr dziennika")}>
          <button type="button" className="st-b" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>{tr("Wszystkie")} ({counts.total})</button>
          <button type="button" className="st-b" aria-pressed={filter === "kept"} onClick={() => setFilter("kept")}>{tr("Zostawione")} ({counts.kept})</button>
          <button type="button" className="st-b" aria-pressed={filter === "rejected"} onClick={() => setFilter("rejected")}>{tr("Odrzucone")} ({counts.rejected})</button>
        </div>

        <ul>
          {visibleRounds.map((r) => (
            <li key={r.round}>
              <span className="num">#{r.round}</span> {r.title} — <b>{tr(measureOutcomeLabel(r.outcome))}</b>
            </li>
          ))}
        </ul>

        <p className="st-dim">{tr("Hałas pomiarów czasu: na zajętym komputerze czas może się wahać. Najpewniejsze wyniki daje praca na zasilaczu.")}</p>

        <div className="st-row">
          <button type="button" className="st-b is-primary" disabled={counts.kept === 0} onClick={() => m.open(report.chat)}>
            {tr("Przejrzyj i scal do projektu")} ({counts.kept})
          </button>
        </div>
      </div>
    </section>
  );
}
