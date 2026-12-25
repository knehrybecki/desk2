import { useEffect, useId, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AudioLines, Check, MessageSquare, Moon, Play, Plus, X } from "lucide-react";
import type { HistorySession, Notice } from "@desk2/protocol";
import { useNotices } from "@/state/notices";
import { Face, useCutText, useNoticeButtons, useSettled, type NoticeButton } from "@/components/notices/parts";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useTr } from "@/dc/useTr";
import { startGreeting } from "@/lib/greeting";
import { displayCombo, type KeyMap } from "@/lib/keys";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { nameOf, placeOf } from "@/lib/notices";
import { ONBOARDING_ROUTE, type OnboardingStep } from "@/lib/onboarding";
import { agentName } from "@/lib/projectView";
import type { Evening } from "@/state/evening";
import { useT } from "@/state/prefs";
import { EveningHero, EveningWindow } from "./startEvening";
import { StartFunctions, type StartFeatureToggle } from "./startFunctions";
import { botsToday, buildStartSnapshot, emptyStartInput, LOW, type Limit, type StartSnapshot, type WorkRow } from "./startModel";
import { agoText, called, clock, durationText, fill, headline, summary, whenText, type Tr } from "./startText";

const HOUR = 3_600_000;
/** Rows shown at once; the rest comes with one click. */
const WAITS = 4, WORKS = 6, DONE = 3, TASKS = 4, LIMITS = 4;
const emptySnapshot = buildStartSnapshot(emptyStartInput());

type State = "wait" | "work" | "bad" | "done" | "miss" | "idle";
/** The state is a shape and a sign as well as a colour; its word stands beside it. */
function Mark({ is }: { is: State }) {
  const Icon = is === "work" ? Play : is === "done" ? Check : is === "bad" || is === "miss" ? X : null;
  return <span className={`st-i is-${is}`} aria-hidden="true">{Icon ? <Icon size={12} strokeWidth={3} /> : is === "wait" ? "!" : null}</span>;
}

function Head({ children, link, onLink }: { children: ReactNode; link?: string; onLink?: () => void }) {
  return (
    <div className="st-head">
      <h2>{children}</h2>
      {link && <button type="button" className="st-b is-text" onClick={onLink}>{link}</button>}
    </div>
  );
}

/** In the first field its answers are the main buttons; below they are quiet. Opening is main only where nothing else can be done. */
function Buttons({ list, big }: { list: NoticeButton[]; big?: boolean }) {
  const main = (b: NoticeButton) => big && (b.does === "allow" || b.does === "ready" || b.does === "run" || list.length === 1);
  return (
    <div className="st-acts">
      {list.map((b) => (
        <button key={b.does + b.text} type="button" className={`st-b${main(b) ? " is-main" : b.does === "open" && list.length > 1 ? " is-text" : ""}${big ? " is-big" : ""}`} disabled={b.disabled} onClick={b.press}>{b.text}</button>
      ))}
    </div>
  );
}

const waited = (n: Notice, now: number, tr: Tr) => fill(tr("czeka {time}"), { time: durationText(now - n.at * 1000, tr) });

/** Whether it can be agreed to right here: then nothing of it may be hidden. */
const agrees = (list: NoticeButton[]) => list.some((b) => b.does === "allow" || b.does === "ready");

/** What matters most: one request, whole, with its answers. */
function Hero({ n, ready, now }: { n: Notice; ready: boolean; now: number }) {
  const tr = useTr();
  const buttons = useNoticeButtons(n, ready);
  const cut = useCutText(n);
  const place = placeOf(n, tr);
  const bad = n.kind === "failed";
  return (
    <section className="st-hero" aria-label={nameOf(n, tr)}>
      <div className="st-who">
        <span className="st-big"><Face n={n} size={40} /></span>
        <div className="st-grow">
          <h2>{nameOf(n, tr)}</h2>
          <span className="st-dim">{n.agent && n.project && !n.chat.includes(":") ? fill(tr("{agent} w projekcie {name}"), { agent: agentName(n.agent), name: place }) : place}</span>
        </div>
        <span className="st-state"><Mark is={bad ? "bad" : "wait"} />{bad ? fill(tr("stanęło {time}"), { time: agoText(now - n.at * 1000, tr) }) : waited(n, now, tr)}</span>
      </div>
      <p className="st-ask">{n.text}</p>
      {n.command && <pre className={`st-cmd${agrees(buttons) ? "" : " is-short"}`} tabIndex={0} aria-label={tr("Treść prośby")}>{n.command}</pre>}
      {cut && <p className="st-note" role="note">{cut}</p>}
      <Buttons list={buttons.map((b) => (b.does === "open" && b.text === tr("Otwórz") ? { ...b, text: tr("Otwórz rozmowę") } : b))} big />
    </section>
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
    <section className="st-item" aria-label={nameOf(n, tr)}>
      <Mark is={bad ? "bad" : "wait"} />
      <div className="st-grow">
        <h3>{nameOf(n, tr)} <span className="st-s">{bad ? fill(tr("stanęło {time}"), { time: agoText(now - n.at * 1000, tr) }) : who + waited(n, now, tr)}</span></h3>
        <p className={`st-dim${whole ? "" : " is-short"}`}>{n.text}</p>
        {n.command && <pre className={`st-cmd${whole ? "" : " is-short"}`}tabIndex={0} aria-label={tr("Treść prośby")}>{n.command}</pre>}
        {cut && <p className="st-note" role="note">{cut}</p>}
      </div>
      <Buttons list={buttons} />
    </section>
  );
}

/** What waits, and after it what has stopped. */
function Queue({ list, empty, now, onAccounts }: { list: Notice[]; empty: { spent: Limit; other?: Limit }[]; now: number; onAccounts: () => void }) {
  const tr = useTr();
  const [all, setAll] = useState(false);
  const ready = useSettled(list);
  const rest = list.slice(1);
  const shown = all ? rest : rest.slice(0, WAITS);
  return (
    <div className="st-queue">
      {list[0] && <Hero key={list[0].id} n={list[0]} ready={ready} now={now} />}
      {empty.map(({ spent, other }) => (
        <section key={spent.id} className="st-item" aria-label={spent.name}>
          <Mark is="bad" />
          <div className="st-grow">
            <h3>{spent.name}{spent.resetsAt * 1000 > now && <> <span className="st-s">{fill(tr("odnowi się {when}"), { when: whenText(spent.resetsAt * 1000, now, tr) })}</span></>}</h3>
            <p className="st-dim">{tr("Limit tego konta jest pusty.")}{other && ` ${fill(tr("Na koncie {name} zostało {n}%."), { name: other.name, n: other.left })}`}</p>
          </div>
          <div className="st-acts"><button type="button" className="st-b" onClick={onAccounts}>{tr("Zmień konto")}</button></div>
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
  const shown = all ? rows : rows.filter((r) => !r.helper).slice(0, WORKS);
  return (
    <section aria-label={tr("Pracuje")}>
      <Head link={tr("Wszystkie sesje")} onLink={onAll}><Mark is="work" />{tr("Pracuje")}: {rows.length}</Head>
      <div className="st-work">
        <span className="st-scale st-s" aria-hidden="true"><span>{tr("godzinę temu")}</span><span>{tr("teraz")}</span></span>
        {shown.map((r) => (
          <button key={r.slug} type="button" className="st-row" title={r.title} onClick={() => open(r.slug)}>
            <AgentAvatar id={r.agent} size={28} />
            <span className="st-grow">
              <span className="st-name st-cut">{r.title}</span>
              <span className="st-s st-cut">{r.place}{r.helpers > 0 && `, ${fill(tr("pomocnicy: {n}"), { n: r.helpers })}`}{r.helper && `, ${tr("pomocnik")}`}</span>
            </span>
            <span className="st-line"><i style={{ width: `${Math.min(100, Math.max(0, ((now - r.since) / HOUR) * 100)).toFixed(0)}%` }} /></span>
            <span className="st-time">{durationText(now - r.since, tr)}</span>
          </button>
        ))}
        {shown.length < rows.length && <button type="button" className="st-b is-text st-more" onClick={() => setAll(true)}>{fill(tr("Pokaż pozostałe {n}"), { n: rows.length - shown.length })}</button>}
      </div>
    </section>
  );
}

/** Nothing waits and nothing works: the conversation to go back to, and the ones before it. */
function Recent({ list, now, resume, onChat, onAll }: { list: HistorySession[]; now: number; resume: (s: HistorySession) => void; onChat: () => void; onAll: () => void }) {
  const tr = useTr();
  const [first, ...rest] = list;
  const base = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  return (
    <>
      <section className="st-hero" aria-label={first.title}>
        <div className="st-who">
          <span className="st-big"><AgentAvatar id={first.agent} size={40} /></span>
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
        <section aria-label={tr("Ostatnie rozmowy")}>
          <Head link={tr("Wszystkie sesje")} onLink={onAll}>{tr("Ostatnie rozmowy")}</Head>
          <div className="st-list">
            {rest.map((s) => (
              <button key={s.id} type="button" title={s.title} onClick={() => resume(s)}>
                <AgentAvatar id={s.agent} size={28} />
                <span className="st-grow"><span className="st-name st-cut">{s.title}</span><span className="st-s st-cut">{base(s.path)}</span></span>
                <span className="st-dim">{agoText(now - s.modifiedMs, tr)}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function First({ steps, onNew, onChat, onSteps }: { steps?: { id: OnboardingStep; done: boolean }[]; onNew: () => void; onChat: () => void; onSteps: () => void }) {
  const tr = useTr();
  const t = useT();
  return (
    <>
      <section className="st-hero" aria-label={tr("Zacznij od pierwszego projektu")}>
        <h2>{tr("Zacznij od pierwszego projektu")}</h2>
        <p className="st-ask">{tr("Wskaż folder, w którym agent ma pracować.")}</p>
        <div className="st-acts">
          <button type="button" className="st-b is-big is-main" onClick={onNew}>{t("start.newProject")}</button>
          <button type="button" className="st-b is-big" onClick={onChat}>{tr("Porozmawiaj bez projektu")}</button>
        </div>
      </section>
      {steps && steps.some((s) => !s.done) && (
        <section aria-label={tr("Pierwsze kroki")}>
          <Head link={tr("Pokaż wszystkie")} onLink={onSteps}>{fill(tr("Pierwsze kroki: {n} z {all}"), { n: steps.filter((s) => s.done).length, all: steps.length })}</Head>
          <div className="st-list">
            {steps.slice(0, 4).map((s) => (
              <button key={s.id} type="button" onClick={onSteps}>
                <Mark is={s.done ? "done" : "idle"} />
                <span className="st-name st-grow">{t(`onboard.${s.id}`)}</span>
                <span className="st-dim">{s.done ? tr("zrobione") : tr("do zrobienia")}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </>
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
  return (
    <section aria-label={tr("Limity")}>
      <Head link={tr("Konta i limity")} onLink={onLink}>{tr("Limity")}</Head>
      {first ? (
        <>
          <div className="st-lim">
            <div className="st-who">
              <AgentAvatar id={first.agent} size={28} />
              <span className="st-name st-cut st-grow" title={first.name}>{first.name}</span>
              {low && <span className="st-state"><Mark is={first.left ? "wait" : "bad"} />{first.left ? tr("kończy się") : tr("pusto")}</span>}
            </div>
            <div className="st-left"><span className="st-num">{first.left}%</span><span>{leftText(first.label, tr)}</span></div>
            <span className={`st-meter ${!first.left ? "is-bad" : low ? "is-wait" : "is-ok"}`} aria-hidden="true"><i style={{ width: `${first.left}%` }} /></span>
            <span className="st-s">
              {first.resetsAt * 1000 > now && `${fill(tr("Odnowi się {when}."), { when: whenText(first.resetsAt * 1000, now, tr) })} `}
              {first.other && otherText(first.other, tr)}
            </span>
          </div>
          {rest.length > 0 && (
            <div className="st-pairs">
              {rest.slice(0, LIMITS).map((l) => (
                <button key={l.id} type="button" title={l.name} onClick={onLink}><span className="st-t st-cut">{l.name}</span><span className="st-s">{l.left}% {windowText(l.label, tr)}</span></button>
              ))}
            </div>
          )}
        </>
      ) : <Failed text={tr("Nie udało się odczytać limitów.")} retry={retry} />}
    </section>
  );
}

function Bots({ snapshot, now, failed, loading, retry, go, open }: { snapshot: StartSnapshot; now: number; failed: boolean; loading: boolean; retry?: () => void; go: (s: Screen) => void; open: (chat: string) => void }) {
  const tr = useTr();
  const today = botsToday(snapshot.bots, snapshot.runs, now);
  if (!snapshot.bots.length) {
    if (loading) return null;
    return (
      <section aria-label={tr("Boty")}>
        <Head>{tr("Boty")}</Head>
        {failed ? <Failed text={tr("Nie udało się odczytać botów.")} retry={retry} /> : (
          <div className="st-failed">
            <p className="st-dim">{tr("Bot robi stałą pracę o wybranej godzinie, na przykład co noc sprawdza testy.")}</p>
            <button type="button" className="st-b" onClick={() => go("boty")}>{tr("Utwórz bota")}</button>
          </div>
        )}
      </section>
    );
  }
  const said = { ok: tr("zrobione"), failed: tr("nie udało się"), skipped: tr("pominięty"), running: tr("pracuje") };
  const mark = { ok: "done", failed: "miss", skipped: "miss", running: "work" } as const;
  return (
    <section aria-label={tr("Boty dzisiaj")}>
      <Head link={tr("Automatyzacje")} onLink={() => go("automaty")}>{tr("Boty dzisiaj")}</Head>
      {failed && !today.length ? <Failed text={tr("Nie udało się odczytać botów.")} retry={retry} /> : today.length ? (
        <div className="st-pairs">
          {today.map(({ bot, run }) => (
            <button key={bot.id} type="button" title={run.summary || bot.name} onClick={() => open(`bot:${bot.id}`)}><Mark is={mark[run.status]} /><span className="st-t st-cut">{bot.name}</span><span className="st-s">{said[run.status]}, {clock(run.startedMs)}</span></button>
          ))}
        </div>
      ) : <p className="st-dim st-after">{tr("Dzisiaj żaden bot jeszcze nie pracował.")}</p>}
    </section>
  );
}

export interface StartContentProps {
  onNewProject: () => void;
  ownerName?: string;
  keys?: KeyMap;
  features?: StartFeatureToggle[];
  onEnableAllFeatures?: () => void;
  bar?: { keys: string; open: () => void };
  /** "Done for today". */
  evening?: Evening;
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
export function NativeStartContent({ onNewProject, ownerName, keys, features = [], onEnableAllFeatures, bar, evening, onError = () => {}, snapshot = emptySnapshot, work = [], recent = [], steps, loading = false, failed = {}, refresh, openProject, resume }: StartContentProps) {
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
  const first = !snapshot.projects.length && !snapshot.totalSessions && !queue.length && !recent.length;
  const line = headline(waits.length, stopped.length, tr);
  const quiet = !queue.length && !work.length;
  const tasks = allTasks ? snapshot.tasks : snapshot.tasks.slice(0, TASKS);
  const hint = (text: string, combo: string) => (combo ? `${text} (${combo})` : text);
  const night = evening?.view.night;
  const silent = evening?.view.phone ? tr("Telefon i Mac milczą.") : tr("Mac milczy.");
  const title = () => {
    if (night) return fill(tr("Cisza do {time}"), { time: clock(night.until * 1000) });
    return first ? startGreeting(t, ownerName) : called(ownerName, line ?? (work.length ? tr("nic na Ciebie nie czeka, agenci pracują") : tr("nic na Ciebie nie czeka")));
  };
  const under = () => {
    if (night) return `${work.length ? summary(work.length, 0, 0, tr) : tr("Nikt nie pracuje.")} ${silent}`;
    return first ? t(loading ? "data.loading" : "native.summary") : summary(work.length, waits.length ? stopped.length : 0, parts.finished.length, tr);
  };

  return (
    <>
    <div className="scr desk-landing" inert={ending}>
      <div className="st-page">
        <header className="st-top">
          <div>
            <h1>{title()}</h1>
            <p className="st-dim" aria-live="polite">{under()}</p>
          </div>
          <div className="st-acts">
            {evening && !night && !first && <button type="button" className="st-b is-end" onClick={() => setEnding(true)}><Moon size={14} aria-hidden="true" /><span>{tr("Kończę na dziś")}</span></button>}
            {!first && <button type="button" className="st-b" title={hint(t("start.newProject"), displayCombo("newProject", keys))} onClick={onNewProject}><Plus size={14} aria-hidden="true" /><span>{t("start.newProject")}</span></button>}
            <button type="button" className="st-b" title={hint(t("start.chat"), displayCombo("chat", keys))} onClick={() => go("rozmowa")}><MessageSquare size={14} aria-hidden="true" /><span>{t("start.chat")}</span></button>
            {bar && <button type="button" className="st-b" title={hint(t("start.barHint"), bar.keys)} onClick={bar.open}><AudioLines size={14} aria-hidden="true" /><span>{t("nav.bar")}</span></button>}
          </div>
        </header>

        <main className="st-col">
          {evening && night && <EveningHero evening={evening} waits={waits.length} stopped={stopped.length} finished={parts.finished.length} works={work.length > 0} onHour={() => setEnding(true)} onFailed={onError} />}
          {!night && (queue.length > 0 || spent.length > 0) && <Queue list={queue} empty={spent} now={now} onAccounts={() => go("konta")} />}
          {first && !night && !loading && <First steps={steps} onNew={onNewProject} onChat={() => go("rozmowa")} onSteps={() => void navigate({ to: ONBOARDING_ROUTE })} />}
          {quiet && !night && recent.length > 0 && resume && <Recent list={recent} now={now} resume={resume} onChat={() => go("rozmowa")} onAll={() => go("sesje")} />}
          {work.length > 0 && <Work rows={work} now={now} open={open} onAll={() => go("sesje")} />}
          {(tasks.length > 0 || failed.tasks) && (
            <section aria-label={t("start.tasks")}>
              <Head link={tasks.length < snapshot.tasks.length ? t("start.tasksAll", { n: snapshot.tasks.length }) : undefined} onLink={() => setAllTasks(true)}>{t("start.tasks")}</Head>
              {tasks.length > 0 ? (
                <div className="st-list">
                  {tasks.map((task) => (
                    <button key={task.id} type="button" title={task.title} onClick={() => (openProject ? openProject(task.projectPath) : go("sesje"))}>
                      <Mark is="idle" /><span className="st-name st-cut st-grow">{task.title}</span><span className="st-dim">{task.createdBy || "MCP"}</span>
                    </button>
                  ))}
                </div>
              ) : <Failed text={t("data.failed")} retry={refresh} />}
            </section>
          )}
        </main>

        <aside className="st-side" aria-label={tr("Limity, boty i skończone")}>
          <Limits list={snapshot.limits} now={now} failed={Boolean(failed.limits)} retry={refresh} onLink={() => go("konta")} />
          <Bots snapshot={snapshot} now={now} failed={Boolean(failed.bots)} loading={loading} retry={refresh} go={go} open={open} />
          {parts.finished.length > 0 && (
            <section aria-label={tr("Skończone")}>
              <Head link={parts.finished.length > DONE ? fill(tr("Pokaż pozostałe {n}"), { n: parts.finished.length - DONE }) : undefined} onLink={() => setBoxOpen(true)}>{tr("Skończone")}</Head>
              <div className="st-pairs">
                {parts.finished.slice(0, DONE).map((n) => <button key={n.id} type="button" title={n.text} onClick={() => open(n.chat)}><Mark is="done" /><span className="st-t st-cut">{nameOf(n, tr)}</span><span className="st-s">{agoText(now - n.at * 1000, tr)}</span></button>)}
              </div>
            </section>
          )}
          {features.length > 0 && <button type="button" className="st-b is-text st-foot" aria-expanded={functions} aria-controls={functionsId} onClick={() => setFunctions(!functions)}>{fill(tr("Funkcje i głos: {n} z {all} włączone"), { n: features.filter((f) => f.on).length, all: features.length })}</button>}
        </aside>
        {functions && <StartFunctions id={functionsId} features={features} onEnableAll={onEnableAllFeatures} />}
      </div>
    </div>
    {evening && ending && <EveningWindow evening={evening} work={work} waits={waits} snapshot={snapshot} onClose={() => setEnding(false)} />}
    </>
  );
}
