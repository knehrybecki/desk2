import { DayList, DayRow, DaySection, DayThread, WaitingCard } from "@desk2/ui";
import { useEffect, useId, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AudioLines, Check, MessageSquare, Moon, Plus } from "lucide-react";
import type { HistorySession, Notice } from "@desk2/protocol";
import { useNotices } from "@/state/notices";
import { Face, useCutText, useNoticeButtons, useSettled } from "@/components/notices/parts";
import { AgentAvatar, avatarToneStyle } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { startGreeting } from "@/lib/greeting";
import { displayCombo, type KeyMap } from "@/lib/keys";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { nameOf, openNotice, placeOf } from "@/lib/notices";
import { listMotion } from "@/lib/listMotion";
import { ONBOARDING_ROUTE, type OnboardingStep } from "@/lib/onboarding";
import { agentName } from "@/lib/projectView";
import type { Evening } from "@/state/evening";
import { useT } from "@/state/prefs";
import type { PreflightController } from "@/lib/eveningPreflight";
import { EveningHero, EveningWindow } from "./startEvening";
import { agrees, Buttons, Head, waited } from "./startParts";
import { MorningColumn, MorningCounts, MorningDone, morningHeadline, useMorning, type MorningActs } from "./startMorning";
import { StartFunctions, type StartFeatureToggle } from "./startFunctions";
import { botsToday, buildStartSnapshot, emptyStartInput, LOW, type Limit, type StartSnapshot, type WorkRow } from "./startModel";
import { botAttentionReason } from "./automationsModel";
import { agoText, called, clock, durationText, fill, headline, summary, whenText, type Tr } from "./startText";

const HOUR = 3_600_000;
/** Rows shown at once; the rest comes with one click. */
const WAITS = 4, WORKS = 6, DONE = 3, TASKS = 4, LIMITS = 4;
const emptySnapshot = buildStartSnapshot(emptyStartInput());

/** What matters most: one request, whole, with its answers. */
function Hero({ n, ready, now }: { n: Notice; ready: boolean; now: number }) {
  const tr = useTr();
  const buttons = useNoticeButtons(n, ready);
  const cut = useCutText(n);
  const place = placeOf(n, tr);
  const bad = n.kind === "failed";
  return (
    <WaitingCard rowId={n.id} error={bad} name={nameOf(n, tr)} face={<Face n={n} size={40} />}
      context={n.agent && n.project && !n.chat.includes(":") ? fill(tr("{agent} w projekcie {name}"), { agent: agentName(n.agent), name: place }) : place}
      since={bad ? fill(tr("stanęło {time}"), { time: agoText(now - n.at * 1000, tr) }) : waited(n, now, tr)}
      question={n.text}>
      {n.command && <pre className={`st-cmd${agrees(buttons) ? "" : " is-short"}`} tabIndex={0} aria-label={tr("Treść prośby")}>{n.command}</pre>}
      {cut && <p className="st-note" role="note">{cut}</p>}
      <Buttons list={buttons.map((b) => (b.does === "open" && b.text === tr("Otwórz") ? { ...b, text: tr("Otwórz rozmowę") } : b))} big />
    </WaitingCard>
  );
}

function Item({ n, ready, now }: { n: Notice; ready: boolean; now: number }) {
  const tr = useTr();
  const buttons = useNoticeButtons(n, ready);
  const cut = useCutText(n);
  const bad = n.kind === "failed";
  const whole = agrees(buttons);
  const who = n.agent && !n.agent.startsWith("bot-") && !n.chat.startsWith("bot:") ? `${agentName(n.agent)}, ` : "";
  return (
    <section className="st-row st-item" data-row={n.id} data-st={bad ? "err" : "wait"} aria-label={nameOf(n, tr)}>
      <Face n={n} size={28} />
      <div className="st-in">
        <div className="st-grow">
          <h3>{nameOf(n, tr)} <span className="st-s">{bad ? fill(tr("stanęło {time}"), { time: agoText(now - n.at * 1000, tr) }) : who + waited(n, now, tr)}</span></h3>
          <p className={`st-dim${whole ? "" : " is-short"}`}>{n.text}</p>
          {n.command && <pre className={`st-cmd${whole ? "" : " is-short"}`} tabIndex={0} aria-label={tr("Treść prośby")}>{n.command}</pre>}
          {cut && <p className="st-note" role="note">{cut}</p>}
        </div>
        <Buttons list={buttons} />
      </div>
    </section>
  );
}

/** What waits, and after it what has stopped. */
function Queue({ list, empty, now, onAccounts }: { list: Notice[]; empty: { spent: Limit; other?: Limit }[]; now: number; onAccounts: () => void }) {
  const tr = useTr();
  const [all, setAll] = useState(false);
  const ready = useSettled(list);
  const [cards] = useState(() => listMotion(".st-hero, .st-item"));
  const rest = list.slice(1);
  const shown = all ? rest : rest.slice(0, WAITS);
  return (
    <div className="st-queue" ref={cards}>
      {list[0] && <Hero key={list[0].id} n={list[0]} ready={ready} now={now} />}
      {empty.map(({ spent, other }) => (
        <section key={spent.id} className="st-row st-item" data-row={spent.id} data-st="err" aria-label={spent.name}>
          <AgentAvatar id={spent.agent} size={28} state="error" />
          <div className="st-in">
            <div className="st-grow">
              <h3>{spent.name}{spent.resetsAt * 1000 > now && <> <span className="st-s">{fill(tr("odnowi się {when}"), { when: whenText(spent.resetsAt * 1000, now, tr) })}</span></>}</h3>
              <p className="st-dim">{tr("Limit tego konta jest pusty.")}{other && ` ${fill(tr("Na koncie {name} zostało {n}%."), { name: other.name, n: other.left })}`}</p>
            </div>
            <div className="st-acts"><button type="button" className="st-b" onClick={onAccounts}>{tr("Zmień konto")}</button></div>
          </div>
        </section>
      ))}
      {shown.map((n) => <Item key={n.id} n={n} ready={ready} now={now} />)}
      {shown.length < rest.length && <button type="button" className="st-b is-text st-more" onClick={() => setAll(true)}>{fill(tr("Pokaż pozostałe {n}"), { n: rest.length - shown.length })}</button>}
    </div>
  );
}

/** One hour to now for all of them: a bar begins where the work did. It is time, not progress. */
function Work({ rows, now, open, onAll }: { rows: WorkRow[]; now: number; open: (slug: string) => void; onAll: () => void }) {
  const tr = useTr();
  const [all, setAll] = useState(false);
  const [lines] = useState(() => listMotion(".st-row"));
  const shown = all ? rows : rows.filter((r) => !r.helper).slice(0, WORKS);
  return (
    <DaySection className="st-work-sec" aria-label={tr("Pracuje")}>
      <Head dot="work" link={tr("Wszystkie sesje")} onLink={onAll}>{tr("Pracuje")}: {rows.length}</Head>
      <div className="st-work" ref={lines}>
        <div className="st-scale" aria-hidden="true">
          <span className="st-grow" />
          <span className="st-scale-track"><span>{tr("godzinę temu")}</span><span>{tr("teraz")}</span></span>
          <span className="st-time" />
        </div>
        {shown.map((r) => (
          <button key={r.slug} type="button" className="st-row" data-row={r.slug} data-st="work" style={avatarToneStyle(r.agent)} title={r.title} onClick={() => open(r.slug)}>
            <AgentAvatar id={r.agent} size={28} state={r.state ?? "working"} />
            <span className="st-grow">
              <span className="st-name st-cut">{r.title}</span>
              <span className="st-s st-cut">{r.place}{r.helpers > 0 && `, ${fill(tr("pomocnicy: {n}"), { n: r.helpers })}`}{r.helper && `, ${tr("pomocnik")}`}</span>
            </span>
            <span className="st-line" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(5, ((now - r.since) / HOUR) * 100)).toFixed(0)}%` }} /></span>
            <span className="st-time">{durationText(now - r.since, tr)}</span>
          </button>
        ))}
        {shown.length < rows.length && <button type="button" className="st-b is-text st-more" onClick={() => setAll(true)}>{fill(tr("Pokaż pozostałe {n}"), { n: rows.length - shown.length })}</button>}
      </div>
    </DaySection>
  );
}

/** Nothing waits and nothing works: the conversation to go back to, and the ones before it. */
function Recent({ list, now, resume, onChat, onAll }: { list: HistorySession[]; now: number; resume: (s: HistorySession) => void; onChat: () => void; onAll: () => void }) {
  const tr = useTr();
  const [first, ...rest] = list;
  const base = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  return (
    <>
      <section className="st-hero s-plain" aria-label={first.title}>
        <i className="s-lamp" aria-hidden="true" />
        <div className="st-who">
          <span className="st-big"><AgentAvatar id={first.agent} size={40} state="idle" /></span>
          <div className="st-grow">
            <h2>{first.title}</h2>
            <span className="st-dim">{fill(tr("{agent} w projekcie {name}"), { agent: agentName(first.agent), name: base(first.path) })}, {agoText(now - first.modifiedMs, tr)}</span>
          </div>
        </div>
        <p className="st-ask">{tr("To Twoja ostatnia rozmowa. Możesz do niej wrócić.")}</p>
        <div className="st-acts">
          <button type="button" className="st-b is-big is-main" onClick={() => resume(first)}>{tr("Wróć do rozmowy")}</button>
          <button type="button" className="st-b is-big" onClick={onChat}>{tr("Nowa rozmowa")}</button>
        </div>
      </section>
      {rest.length > 0 && (
        <DaySection aria-label={tr("Ostatnie rozmowy")}>
          <Head link={tr("Wszystkie sesje")} onLink={onAll}>{tr("Ostatnie rozmowy")}</Head>
          <DayList>
            {rest.map((s) => (
              <DayRow key={s.id} title={s.title} onClick={() => resume(s)}>
                <AgentAvatar id={s.agent} size={28} state="idle" />
                <span className="st-grow"><span className="st-name st-cut">{s.title}</span><span className="st-s st-cut">{base(s.path)}</span></span>
                <span className="st-em">{agoText(now - s.modifiedMs, tr)}</span>
              </DayRow>
            ))}
          </DayList>
        </DaySection>
      )}
    </>
  );
}

function First({ agent, onNew, onChat }: { agent: string; onNew: () => void; onChat: () => void }) {
  const tr = useTr();
  const t = useT();
  return (
    <section className="st-hero s-plain" aria-label={tr("Zacznij od pierwszego projektu")}>
      <i className="s-lamp" aria-hidden="true" />
      <div className="st-first">
        <AgentAvatar id={agent} size={96} state="idle" />
        <div className="st-grow">
          <h2>{tr("Zacznij od pierwszego projektu")}</h2>
          <p className="st-ask">{tr("Wskaż folder, w którym agent ma pracować.")}</p>
          <div className="st-acts">
            <button type="button" className="st-b is-big is-main" onClick={onNew}>{t("start.newProject")}</button>
            <button type="button" className="st-b is-big" onClick={onChat}>{tr("Porozmawiaj bez projektu")}</button>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Onboarding checklist: stays visible on Start until every step of the wizard is done (M-5). */
function FirstSteps({ steps, onSteps }: { steps: { id: OnboardingStep; done: boolean }[]; onSteps: () => void }) {
  const tr = useTr();
  const t = useT();
  const undone = steps.filter((s) => !s.done);
  if (!undone.length) return null;
  const shown = [...undone, ...steps.filter((s) => s.done)].slice(0, 4);
  return (
    <DaySection aria-label={tr("Pierwsze kroki")}>
      <Head link={tr("Pokaż wszystkie")} onLink={onSteps}>
        {fill(tr("Pierwsze kroki: {n} z {all}"), { n: steps.length - undone.length, all: steps.length })}
      </Head>
      <DayList>
        {shown.map((s, i) => (
          <DayRow key={s.id} className="s-step" onClick={onSteps}>
            <i className="s-num" data-done={s.done ? "true" : undefined} aria-hidden="true">{s.done ? <Check size={12} strokeWidth={2.5} /> : i + 1}</i>
            <span className="st-name st-grow">{t(`onboard.${s.id}`)}</span>
            <span className="st-em">{s.done ? tr("zrobione") : tr("do zrobienia")}</span>
          </DayRow>
        ))}
      </DayList>
    </DaySection>
  );
}

/** "71% na tydzień". */
const windowText = (label: string, tr: Tr) => (label === "7d" ? tr("na tydzień") : label === "5h" ? tr("na 5 godzin") : label);
/** Beside the large number of the first account, and its second window in a sentence. */
const leftText = (label: string, tr: Tr) => (label === "7d" ? tr("zostało na ten tydzień") : label === "5h" ? tr("zostało na 5 godzin") : label);
const otherText = ({ label, left }: { label: string; left: number }, tr: Tr) =>
  fill(label === "7d" ? tr("Na ten tydzień zostało {n}%.") : label === "5h" ? tr("Na 5 godzin zostało {n}%.") : `${label}: {n}%.`, { n: left });

function Failed({ text, retry }: { text: string; retry?: () => void }) {
  const tr = useTr();
  return (
    <div className="st-failed" role="alert">
      <p className="st-dim">{text}</p>
      <button type="button" className="st-b" onClick={retry}>{tr("Spróbuj ponownie")}</button>
    </div>
  );
}

function Limits({ list, now, failed, retry, onLink }: { list: Limit[]; now: number; failed: boolean; retry?: () => void; onLink: () => void }) {
  const tr = useTr();
  const [first, ...rest] = list;
  if (!first && !failed) return null;
  const low = first && first.left <= LOW;
  const empty = first && first.left === 0;
  return (
    <DaySection className="s-lim" aria-label={tr("Limity")}>
      <Head link={tr("Konta i limity")} onLink={onLink}>{tr("Limity")}</Head>
      {first ? (
        <>
          <button
            type="button"
            className="st-row s-l1"
            data-low={low ? "true" : undefined}
            data-bad={empty ? "true" : undefined}
            title={first.name}
            onClick={onLink}
          >
            <AgentAvatar id={first.agent} size={28} state={empty ? "error" : "idle"} />
            <span className="st-grow">
              <b className="st-cut">{first.name}</b>
              <small className="st-cut">{empty ? tr("pusto") : low ? tr("kończy się") : leftText(first.label, tr)}</small>
            </span>
            <strong className="st-num">{first.left}%</strong>
            <span className="s-bar" aria-hidden="true"><i style={{ width: `${first.left}%` }} /></span>
          </button>
          {(first.resetsAt * 1000 > now || first.other) && (
            <p className="s-note">
              {first.resetsAt * 1000 > now && `${fill(tr("Odnowi się {when}."), { when: whenText(first.resetsAt * 1000, now, tr) })} `}
              {first.other && otherText(first.other, tr)}
            </p>
          )}
          {rest.slice(0, LIMITS).map((l) => (
            <button
              key={l.id}
              type="button"
              className="st-row s-l2"
              data-low={l.left <= LOW ? "true" : undefined}
              data-bad={l.left === 0 ? "true" : undefined}
              title={l.name}
              onClick={onLink}
            >
              <AgentAvatar id={l.agent} size={20} state={l.left === 0 ? "error" : "idle"} />
              <span className="st-grow st-cut">{l.name}</span>
              <small>{l.left}% {windowText(l.label, tr)}</small>
              <span className="s-bar" aria-hidden="true"><i style={{ width: `${l.left}%` }} /></span>
            </button>
          ))}
        </>
      ) : <Failed text={tr("Nie udało się odczytać limitów.")} retry={retry} />}
    </DaySection>
  );
}

function Bots({ snapshot, now, failed, loading, retry, go, open }: { snapshot: StartSnapshot; now: number; failed: boolean; loading: boolean; retry?: () => void; go: (s: Screen) => void; open: (chat: string, runId?: string) => void }) {
  const tr = useTr();
  const today = botsToday(snapshot.bots, snapshot.runs, now);
  if (!snapshot.bots.length) {
    if (loading) return null;
    return (
      <DaySection aria-label={tr("Boty")}>
        <Head>{tr("Boty")}</Head>
        {failed ? <Failed text={tr("Nie udało się odczytać botów.")} retry={retry} /> : (
          <div className="st-failed">
            <p className="st-dim">{tr("Bot robi stałą pracę o wybranej godzinie, na przykład co noc sprawdza testy.")}</p>
            <button type="button" className="st-b" onClick={() => go("boty")}>{tr("Utwórz bota")}</button>
          </div>
        )}
      </DaySection>
    );
  }
  const said = { ok: tr("zrobione"), failed: tr("nie udało się"), skipped: tr("pominięty"), running: tr("pracuje") };
  const faceState = { ok: "done", failed: "error", skipped: "idle", running: "working" } as const;
  const attention = snapshot.bots
    .map((bot) => ({ bot, reason: botAttentionReason(bot) }))
    .filter((x): x is { bot: typeof x.bot; reason: NonNullable<typeof x.reason> } => x.reason !== null);
  return (
    <DaySection className="s-mini" aria-label={tr("Boty dzisiaj")}>
      <Head link={tr("Automatyzacje")} onLink={() => go("automaty")}>{tr("Boty dzisiaj")}</Head>
      {attention.length > 0 && (
        <div className="st-pairs">
          {attention.map(({ bot, reason }) => (
            <button key={`att-${bot.id}`} type="button" className="st-row" title={tr(reason.text)} onClick={() => go("automaty")}>
              <AgentAvatar id={bot.avatar || "bot-blob-yellow"} size={24} state={reason.tone === "rose" ? "error" : "idle"} />
              <span className="st-t st-grow st-cut">{bot.name}</span>
              <small>{tr(reason.text)}</small>
            </button>
          ))}
        </div>
      )}
      {failed && !today.length ? <Failed text={tr("Nie udało się odczytać botów.")} retry={retry} /> : today.length ? (
        <div className="st-pairs">
          {today.map(({ bot, run }) => (
            <button key={bot.id} type="button" className="st-row" title={run.summary || bot.name} onClick={() => open(`bot:${bot.id}`, run.id)}>
              <AgentAvatar id={bot.avatar || "bot-blob-yellow"} size={24} state={faceState[run.status]} />
              <span className="st-t st-grow st-cut">{bot.name}</span>
              <small>{said[run.status]}, {clock(run.startedMs)}</small>
            </button>
          ))}
        </div>
      ) : <p className="st-dim st-after">{tr("Dzisiaj żaden bot jeszcze nie pracował.")}</p>}
    </DaySection>
  );
}

function FinishedRow({ n, now, open }: { n: Notice; now: number; open: (chat: string, runId?: string) => void }) {
  const tr = useTr();
  const timeText = agoText(now - n.at * 1000, tr);
  return (
    <button type="button" className="st-row is-done" title={n.text} onClick={() => openNotice(open, n)}>
      <Face n={n} size={24} state="done" />
      <span className="st-t st-grow st-cut">{nameOf(n, tr)}</span>
      <small>{timeText}</small>
    </button>
  );
}

export interface StartContentProps {
  onNewProject: () => void;
  ownerName?: string;
  firstAgent?: string;
  keys?: KeyMap;
  features?: StartFeatureToggle[];
  onEnableAllFeatures?: () => void;
  bar?: { keys: string; open: () => void };
  /** "Done for today". */
  evening?: Evening;
  /** Optional preflight controller for asking working sessions ahead of leaving. */
  preflight?: PreflightController;
  /** What the page of the morning does beside answering. */
  morningActs?: MorningActs;
  onError?: (text: string) => void;
  snapshot?: StartSnapshot;
  work?: WorkRow[];
  recent?: HistorySession[];
  steps?: { id: OnboardingStep; done: boolean }[];
  loading?: boolean;
  failed?: { limits?: boolean; bots?: boolean; tasks?: boolean };
  refresh?: () => void;
  openProject?: (path: string) => void;
  resume?: (s: HistorySession) => void;
}

/** Start: the one thing to decide first, then the rest of what waits, who works, and beside it limits, bots and what has finished. */
export function NativeStartContent({ onNewProject, ownerName, firstAgent = "antigravity", keys, features = [], onEnableAllFeatures, bar, evening, preflight, morningActs, onError = () => {}, snapshot = emptySnapshot, work = [], recent = [], steps, loading = false, failed = {}, refresh, openProject, resume }: StartContentProps) {
  const t = useT();
  const tr = useTr();
  const navigate = useNavigate();
  const go = (screen: Screen) => void navigate({ to: SCREEN_ROUTE[screen] });
  const { parts, open, setBoxOpen } = useNotices();
  const [now, setNow] = useState(() => Date.now());
  const [allTasks, setAllTasks] = useState(false);
  const [functions, setFunctions] = useState(false);
  const functionsId = useId();
  const [ending, setEnding] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(id);
  }, []);

  const waits = parts.waiting.filter((n) => n.kind !== "failed");
  const stopped = parts.waiting.filter((n) => n.kind === "failed");
  const queue = [...waits, ...stopped];
  // A renewed limit is not spent, though the last reading still says so.
  const spent = snapshot.limits.filter((l) => l.left === 0 && l.resetsAt * 1000 > now).map((l) => ({ spent: l, other: snapshot.limits.findLast((x) => x.agent === l.agent && x.left > 0) }));
  const night = evening?.view.night;
  const morning = night ? undefined : evening?.view.morning;
  // Before the projects are read there are none, and who has had a night in Desk is not new here.
  const first = !morning && !snapshot.projects.length && !snapshot.totalSessions && !queue.length && !recent.length;
  const hasPendingSteps = Boolean(steps && steps.some((s) => !s.done));
  const line = headline(waits.length, stopped.length, tr);
  const quiet = !queue.length && !work.length;
  const tasks = allTasks ? snapshot.tasks : snapshot.tasks.slice(0, TASKS);
  const hint = (text: string, combo: string) => (combo ? `${text} (${combo})` : text);
  const silent = evening?.view.phone ? tr("Telefon i Mac milczą.") : tr("Mac milczy.");
  const page = useMorning(morning, snapshot, morningActs);
  const emptyMainAfterSetup =
    !night && !page && !loading && !first && !hasPendingSteps && !queue.length && !spent.length && !recent.length && !work.length && !tasks.length && !failed.tasks;
  const title = () => {
    if (night) return fill(tr("Cisza do {time}"), { time: clock(night.until * 1000) });
    if (page) return morningHeadline(page, ownerName, tr);
    return first ? startGreeting(t, ownerName) : called(ownerName, line ?? (work.length ? tr("nic na Ciebie nie czeka, agenci pracują") : tr("nic na Ciebie nie czeka")));
  };
  const under = () => {
    if (night) return `${work.length ? summary(work.length, 0, 0, tr) : tr("Nikt nie pracuje.")} ${silent}`;
    return first ? t(loading ? "data.loading" : "native.summary") : summary(work.length, waits.length ? stopped.length : 0, parts.finished.length, tr);
  };

  const last = quiet && recent.length > 0 && resume ? <Recent list={recent} now={now} resume={resume} onChat={() => go("rozmowa")} onAll={() => go("sesje")} /> : null;
  const sky = night ? "night" : page ? "dawn" : "day";

  return (
    <>
    <div className="scr desk-landing" data-sky={sky} inert={ending}>
      <div className="s-sky" aria-hidden="true" />
      <div className="st-page">
        <header className="st-top">
          <div className={page ? "st-top-morning" : undefined}>
            {page && <AgentAvatar id="bot-blob-blue" size={48} state={page.stopped.length > 0 ? "error" : "done"} />}
            <div className="st-top-copy">
              <h1>{title()}</h1>
              {page ? <MorningCounts m={page} /> : <p className="st-dim" aria-live="polite">{under()}</p>}
            </div>
          </div>
          <div className="st-acts">
            {evening && !night && !first && <button type="button" className="st-b is-end" onClick={() => setEnding(true)}><Moon size={14} aria-hidden="true" /><span>{tr("Kończę na dziś")}</span></button>}
            {!first && <button type="button" className="st-b" aria-label={t("start.newProject")} title={hint(t("start.newProject"), displayCombo("newProject", keys))} onClick={onNewProject}><Plus size={14} aria-hidden="true" /><span>{t("start.newProject")}</span></button>}
            <button type="button" className="st-b" aria-label={t("start.chat")} title={hint(t("start.chat"), displayCombo("chat", keys))} onClick={() => go("rozmowa")}><MessageSquare size={14} aria-hidden="true" /><span>{t("start.chat")}</span></button>
            {bar && <button type="button" className="st-b" aria-label={t("nav.bar")} title={hint(t("start.barHint"), bar.keys)} onClick={bar.open}><AudioLines size={14} aria-hidden="true" /><span>{t("nav.bar")}</span></button>}
          </div>
        </header>

        <DayThread>
          {evening && night && <EveningHero evening={evening} waits={waits.length} stopped={stopped.length} finished={parts.finished.length} works={work.length > 0} onHour={() => setEnding(true)} onFailed={onError} />}
          {page && <MorningColumn m={page} onChat={() => go("rozmowa")} recent={last} />}
          {!night && !page && (queue.length > 0 || spent.length > 0) && <Queue list={queue} empty={spent} now={now} onAccounts={() => go("konta")} />}
          {first && !night && !loading && <First agent={firstAgent} onNew={onNewProject} onChat={() => go("rozmowa")} />}
          {!night && !page && !loading && hasPendingSteps && steps && (
            <FirstSteps steps={steps} onSteps={() => void navigate({ to: ONBOARDING_ROUTE })} />
          )}
          {emptyMainAfterSetup && snapshot.projects.length > 0 && (
            <DaySection aria-label={tr("Projekty")}>
              <Head link={tr("Wszystkie sesje")} onLink={() => go("sesje")}>{tr("Projekty")}</Head>
              <DayList>
                {snapshot.projects.slice(0, 4).map((p) => (
                  <DayRow key={p.path} title={p.path} onClick={() => (openProject ? openProject(p.path) : go("sesje"))}>
                    <i className="s-dot s-node" data-st={p.state === "working" ? "work" : p.state === "waiting" ? "wait" : undefined} aria-hidden="true" />
                    <span className="st-name st-cut st-grow">{p.name}</span>
                    <span className="st-em">{p.detail || tr("Otwórz")}</span>
                  </DayRow>
                ))}
              </DayList>
            </DaySection>
          )}
          {!night && !page && last}
          {work.length > 0 && <Work rows={work} now={now} open={open} onAll={() => go("sesje")} />}
          {(tasks.length > 0 || failed.tasks) && (
            <DaySection aria-label={t("start.tasks")}>
              <Head link={tasks.length < snapshot.tasks.length ? t("start.tasksAll", { n: snapshot.tasks.length }) : undefined} onLink={() => setAllTasks(true)}>{t("start.tasks")}</Head>
              {tasks.length > 0 ? (
                <DayList>
                  {tasks.map((task) => (
                    <DayRow key={task.id} title={task.title} onClick={() => (openProject ? openProject(task.projectPath) : go("sesje"))}>
                      <i className="s-dot s-node" aria-hidden="true" />
                      <span className="st-name st-cut st-grow">{task.title}</span>
                      <span className="st-em">{task.createdBy || "MCP"}</span>
                    </DayRow>
                  ))}
                </DayList>
              ) : <Failed text={t("data.failed")} retry={refresh} />}
            </DaySection>
          )}
        </DayThread>

        <aside className="st-side" aria-label={tr("Limity, boty i skończone")}>
          {page && <MorningDone m={page} />}
          <Limits list={snapshot.limits} now={now} failed={Boolean(failed.limits)} retry={refresh} onLink={() => go("konta")} />
          <Bots snapshot={snapshot} now={now} failed={Boolean(failed.bots)} loading={loading} retry={refresh} go={go} open={open} />
          {!page && parts.finished.length > 0 && (
            <DaySection className="s-mini" aria-label={tr("Skończone")}>
              <Head link={parts.finished.length > DONE ? fill(tr("Pokaż pozostałe {n}"), { n: parts.finished.length - DONE }) : undefined} onLink={() => setBoxOpen(true)}>{tr("Skończone")}</Head>
              <div className="st-pairs">
                {parts.finished.slice(0, DONE).map((n) => <FinishedRow key={n.id} n={n} now={now} open={open} />)}
              </div>
            </DaySection>
          )}
          {features.length > 0 && <button type="button" className="st-b is-text st-foot" aria-expanded={functions} aria-controls={functionsId} onClick={() => setFunctions(!functions)}>{fill(tr("Funkcje i głos: {n} z {all} włączone"), { n: features.filter((f) => f.on).length, all: features.length })}</button>}
        </aside>
        {functions && <StartFunctions id={functionsId} features={features} onEnableAll={onEnableAllFeatures} />}
      </div>
    </div>
    {evening && ending && <EveningWindow evening={evening} work={work} waits={waits} snapshot={snapshot} preflight={preflight} onClose={() => setEnding(false)} />}
    </>
  );
}
