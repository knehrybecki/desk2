import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Layout, SessionInfo } from "@desk2/protocol";
import { ChevronDown, Terminal } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import {
  BACKGROUND_KEY, NOBODY, backgroundApi, backgroundPlaces, canStop, clockText, countText, helperModel, isBehind, isOpen, kindText, lastedText, refused, sessionBackground, stageText, wakesIn,
  type BackgroundPlace, type BackgroundTask, type SessionBackground,
} from "@/lib/background";
import { sessionTileViews } from "@/lib/chatUi";
import { isCloudActive } from "@/lib/cloud";
import { ownerOf } from "@/lib/cpu";
import { SCREEN_ROUTE } from "@/lib/nav";
import { modelTitle } from "@/lib/modelPrice";
import { isTauriRuntime } from "@/lib/runtime";
import { fill } from "@/lib/work";
import { sessionsHere } from "@/peer/sessionsHere";
import { useChats } from "@/state/chats";
import { ChatsCoreContext } from "@/state/chatsCoreContext";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { AgentAvatar } from "./AgentAvatar";
import { AskFirst } from "./AskFirst";
import { BarPanel } from "./CpuPanel";
import { PriceMark } from "./PriceMark";
import { useCloudRuns } from "./cloudStatus";
import "./cpu.css";
import "./work.css";
import "./background.css";

/** `fresh`: for an open panel. */
const useViews = (enabled: boolean, fresh = false) =>
  useQuery({ queryKey: BACKGROUND_KEY, queryFn: backgroundApi.view, enabled, refetchInterval: fresh ? 2_000 : 3_000, retry: false });

/** The core knows whether a terminal runs, not what its tile shows. */
const asShown = (sessions: SessionInfo[], layout: Layout | null): SessionInfo[] =>
  sessions.map((s) => ({ ...s, view: s.orphan ? "chat" : sessionTileViews.peek(s.slug, s.agent, layout ?? {}) }));

/** Everything that works in the background, by session. `enabled` false: nothing is known and nothing is said. */
function usePlaces(enabled: boolean, fresh = false): BackgroundPlace[] {
  const { sessions, hiddenSessions, layout } = useDesk();
  const core = useContext(ChatsCoreContext);
  const fallback = core ? null : useChats().threads;
  const views = useViews(enabled, fresh);
  const { data: clouds } = useCloudRuns(enabled);
  // Read at each look at the background, not at each word of an agent.
  if (!enabled || !views.dataUpdatedAt) return [];
  const threads = core ? core.store.getSnapshot() : fallback ?? [];
  return backgroundPlaces(views.data ?? [], asShown([...sessions, ...hiddenSessions], layout), threads.map((t) => t.meta), (clouds ?? []).filter(isCloudActive));
}

/** What the header of each session and its row in the tree say, by slug, and the panel one of them opened. */
export function useSessionBackground(enabled: boolean, now: number): { rows: Record<string, SessionBackground>; wakes: Record<string, number>; panel: ReactNode } {
  const tr = useTr();
  const { sessions, layout } = useDesk();
  const core = useContext(ChatsCoreContext);
  const fallback = core ? null : useChats().threads;
  const { data } = useViews(enabled);
  const { data: clouds } = useCloudRuns(enabled);
  const [open, setOpen] = useState<{ slug: string; anchor: HTMLElement } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const rows: Record<string, SessionBackground> = {};
  if (enabled && data) {
    // Read when the screen is drawn, not at each word of an agent.
    const threads = core ? core.store.getSnapshot() : fallback ?? [];
    for (const place of backgroundPlaces(data, asShown(sessions, layout), threads.map((t) => t.meta), (clouds ?? []).filter(isCloudActive))) {
      const { slug } = place;
      if (!slug) continue;
      rows[slug] = sessionBackground(place, Math.max(now, Date.now()), tr, open?.slug === slug, (e) => {
        const anchor = e.currentTarget as HTMLElement;
        setOpen((was) => (was?.slug === slug && was.anchor === anchor ? null : { slug, anchor }));
      });
    }
  }
  return { rows, wakes: wakesIn((enabled && data) || []), panel: enabled && open && createPortal(<BackgroundPanel key={open.slug} anchor={open.anchor} slug={open.slug} below onClose={close} />, document.body) };
}

/** How much works in the background of all sessions, in the status bar. Nothing at all: no button. */
export function BackgroundChip() {
  const tr = useTr();
  const { locked } = useDesk();
  const chip = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const places = usePlaces(isTauriRuntime() && !locked);
  const live = places.filter((place) => place.blind || place.lost.length || place.tasks.some(isBehind));
  const unseen = live.filter((place) => place.blind || place.lost.length).length;
  if (!live.length && !open) return null;
  const text = countText(live, tr);
  const tip = [tr("Co działa w tle we wszystkich sesjach"), unseen > 0 && fill(tr("Sesje, w których Desk tego nie widzi: {n}"), { n: unseen })].filter(Boolean).join("\n");
  return (
    <>
      <button ref={chip} type="button" className="sbar-btn" title={tip} aria-label={text.endsWith("?") ? tr("Desk nie wie, co działa w tle") : text} aria-haspopup="dialog" aria-expanded={open}
        style={refused(live) ? { color: "var(--rose)" } : undefined} onClick={() => setOpen((on) => !on)}>
        {text}
      </button>
      {open && chip.current && createPortal(<BackgroundPanel anchor={chip.current} onClose={close} />, document.body)}
    </>
  );
}

/** `slug`: one session. Without it, all of them. */
export function BackgroundPanel({ anchor, slug, below, onClose }: { anchor: HTMLElement; slug?: string; below?: boolean; onClose: () => void }) {
  const tr = useTr();
  const navigate = useNavigate();
  const { sessions, hiddenSessions, projects, layout, setActiveSlug } = useDesk();
  const { threads } = useChats();
  const { data: clouds } = useCloudRuns();
  const [all, setAll] = useState(!slug);
  const places = usePlaces(true, true);
  const list = useRef<HTMLDivElement>(null);
  // A button that has done its work goes away. The keyboard stays in the panel.
  useEffect(() => {
    if (document.activeElement === document.body) list.current?.closest<HTMLElement>("[role='dialog']")?.focus({ preventScroll: true });
  });

  const names = { sessions: [...sessions, ...hiddenSessions], projects, titles: layout?.titles ?? {} };
  const chats = threads.map(({ meta }) => ({ id: meta.id, title: meta.title, tile: meta.tile, mirror: !!meta.mirror }));
  const labelOf = (place: BackgroundPlace) => place.id === NOBODY ? tr("Nie wiadomo, z której sesji") : place.closed ? tr("Po zamkniętej sesji")
    : ownerOf(place.slug ?? place.id, names, chats)?.label || clouds?.find((run) => run.slug === place.slug)?.task || tr("Rozmowa");

  if (!all) {
    const place = places.find((p) => p.slug === slug) ?? { id: "", slug: slug ?? null, agent: null, tasks: [], lost: [], blind: null, closed: false };
    return (
      <BarPanel anchor={anchor} below={below} label={tr("W tle w tej sesji")} className="pp-panel bt-panel" onClose={onClose}>
        <header><h2>{tr("W tle")}</h2><span className="cpu-cores bt-cut">{labelOf(place)}</span></header>
        <Session key="one" place={place} listRef={list} onAll={() => setAll(true)} />
      </BarPanel>
    );
  }
  const shown = places.filter((p) => p.blind || p.lost.length || p.tasks.some(isOpen));
  const open = shown.reduce((n, p) => n + p.tasks.filter(isBehind).length, 0);
  const unsure = shown.some((p) => p.blind || p.lost.length);
  return (
    <BarPanel anchor={anchor} below={below} label={tr("W tle we wszystkich sesjach")} className="pp-panel bt-panel" onClose={onClose}>
      <header><h2>{tr("W tle")}</h2><span className="cpu-cores">{tr("Wszystkie sesje")}: {open || (unsure ? "?" : 0)}</span></header>
      <div className="bt-list" ref={list}>
        {shown.length === 0 && <section><p>{tr("Nic już nie działa w tle.")}</p></section>}
        {/* What Desk knows comes before what it does not. */}
        {[...shown].sort((a, b) => Number(!a.tasks.some(isOpen)) - Number(!b.tasks.some(isOpen))).map((place) => (
          <Group key={place.id} place={place} label={labelOf(place)} onGo={place.slug ? () => {
            onClose();
            setActiveSlug(place.slug!);
            sessionsHere();
            void navigate({ to: SCREEN_ROUTE.sesje });
          } : undefined} />
        ))}
      </div>
      <footer><span>{tr("Odczyt co 2 s")}</span></footer>
    </BarPanel>
  );
}

/** Stops what is on the list; how it went is in the next look at it. */
function useStop() {
  const qc = useQueryClient();
  const toast = useToast();
  return async (work: Promise<void>) => {
    try {
      await work;
    } catch (e) {
      toast(String(e));
    }
    await qc.invalidateQueries({ queryKey: BACKGROUND_KEY });
  };
}

/** The last lines of `tasks`, held only as long as they are on the screen. */
function useLines(place: BackgroundPlace, tasks: BackgroundTask[]): (task: BackgroundTask) => string[] | undefined {
  const ids = tasks.filter((task) => task.kind !== "helper" && !task.process).map((task) => task.id);
  const { data } = useQuery({
    queryKey: ["background-lines", place.id, ids], queryFn: () => backgroundApi.lines(place.id, ids),
    enabled: ids.length > 0, refetchInterval: 2_000, gcTime: 0, retry: false, placeholderData: keepPreviousData,
  });
  return (task) => data?.[task.id];
}

/** Which rows show more. */
function useOpened(): [ReadonlySet<string>, (id: string) => void] {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  return [opened, (id) => setOpened((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  })];
}

function Session({ place, listRef, onAll }: { place: BackgroundPlace; listRef: React.Ref<HTMLDivElement>; onAll: () => void }) {
  const tr = useTr();
  const stop = useStop();
  const [asks, setAsks] = useState(false);
  const [opened, toggle] = useOpened();
  const button = useRef<HTMLButtonElement>(null);
  const works = place.tasks.filter(isOpen);
  const ended = place.tasks.filter((task) => !isOpen(task));
  const lines = useLines(place, place.tasks.slice(0, 30));
  const stoppable = works.filter(canStop);
  const row = (task: BackgroundTask) => (
    <Row key={task.id} task={task} lines={lines(task)} open={opened.has(task.id)} onToggle={() => toggle(task.id)} onStop={() => void stop(backgroundApi.stop(place.id, [task.id]))} />
  );
  return (
    <>
      <div className="bt-list" ref={listRef}>
        <Unknown place={place} onForget={() => void stop(backgroundApi.forget(place.id))} />
        {works.length > 0 && <section><h3>{tr("Działa")}: {works.length}</h3><ol>{works.map(row)}</ol></section>}
        {ended.length > 0 && <section className={works.length || place.blind || place.lost.length ? "bt-more" : undefined}><h3>{tr("Skończone")}</h3><ol>{ended.map(row)}</ol></section>}
        {!place.tasks.length && !place.blind && !place.lost.length && <section><p>{tr("Nic już nie działa w tle.")}</p></section>}
      </div>
      <footer>
        {asks && stoppable.length > 0
          ? <StopAll tasks={stoppable} onYes={() => { setAsks(false); void stop(backgroundApi.stop(place.id, stoppable.map((task) => task.id))); }}
              onNo={() => { setAsks(false); requestAnimationFrame(() => button.current?.focus()); }} />
          : <>
              <button type="button" className="pp-link" onClick={onAll}>{tr("Wszystkie sesje")}</button>
              {stoppable.length > 1 && <button ref={button} type="button" className="btn-ghost btn-sm" onClick={() => setAsks(true)}>{tr("Zatrzymaj wszystkie")}</button>}
            </>}
      </footer>
    </>
  );
}

function Group({ place, label, onGo }: { place: BackgroundPlace; label: string; onGo?: () => void }) {
  const tr = useTr();
  const stop = useStop();
  const [asks, setAsks] = useState(false);
  const [opened, toggle] = useOpened();
  const button = useRef<HTMLButtonElement>(null);
  const works = place.tasks.filter(isOpen);
  const lines = useLines(place, works.filter((task) => opened.has(task.id)));
  const stoppable = works.filter(canStop);
  return (
    <section className="bt-group">
      <div className="bt-session">
        {place.agent ? <AgentAvatar id={place.agent} size="xs" /> : <Terminal size={14} strokeWidth={1.75} aria-hidden="true" />}
        {onGo ? <button type="button" className="bt-cut" title={label} onClick={onGo}>{label}</button> : <h3 className="bt-cut" title={label}>{label}</h3>}
        {stoppable.length > 1 && !asks && <button ref={button} type="button" className="pp-link" onClick={() => setAsks(true)}>{tr("Zatrzymaj wszystkie")}</button>}
      </div>
      {asks && stoppable.length > 0 && (
        <StopAll tasks={stoppable} onYes={() => { setAsks(false); void stop(backgroundApi.stop(place.id, stoppable.map((task) => task.id))); }}
          onNo={() => { setAsks(false); requestAnimationFrame(() => button.current?.focus()); }} />
      )}
      <Unknown place={place} small onForget={() => void stop(backgroundApi.forget(place.id))} />
      {works.length > 0 && (
        <ol>
          {works.map((task) => (
            <Row key={task.id} small task={task} lines={lines(task)} open={opened.has(task.id)} onToggle={() => toggle(task.id)} onStop={() => void stop(backgroundApi.stop(place.id, [task.id]))} />
          ))}
        </ol>
      )}
    </section>
  );
}

/** "I do not know" must not look like "nothing works". */
function Unknown({ place, small, onForget }: { place: BackgroundPlace; small?: boolean; onForget: () => void }) {
  const tr = useTr();
  if (small) {
    return (
      <>
        {place.blind && <p>{tr("Desk nie widzi, co ten agent robi w tle.")}</p>}
        {place.lost.length > 0 && <p>{tr(place.closed ? "Sesji już nie ma, a to może działać dalej" : "To może działać dalej, ale Desk już tego nie widzi")}: {place.lost.join(", ")}. <Forget onForget={onForget} /></p>}
      </>
    );
  }
  return (
    <>
      {place.blind && (
        <section className="cpu-state">
          <p className="bt-lead">{tr("Desk nie widzi, co ten agent robi w tle.")}</p>
          <p>{tr(place.blind === "cloud" ? "Agent działa na innym komputerze i sam tego nie podaje. Zapytaj go w rozmowie." : "Nie znalazł go wśród procesów tego komputera. Zapytaj agenta w rozmowie.")}</p>
        </section>
      )}
      {place.lost.length > 0 && (
        <section className="cpu-state">
          <p className="bt-lead">{tr("Desk nie wie, czy to jeszcze działa.")}</p>
          <p>{place.lost.join(", ")}</p>
          <p>{tr("Agent został zamknięty, a jego polecenia mogą działać dalej. Zapytaj go w rozmowie.")} <Forget onForget={onForget} /></p>
        </section>
      )}
    </>
  );
}

function Forget({ onForget }: { onForget: () => void }) {
  const tr = useTr();
  return <button type="button" className="pp-link" onClick={onForget}>{tr("Ukryj")}</button>;
}

function StopAll({ tasks, onYes, onNo }: { tasks: BackgroundTask[]; onYes: () => void; onNo: () => void }) {
  const tr = useTr();
  return (
    <div className="bt-ask">
      <AskFirst label={tr("Zatrzymać wszystkie?")} yes={fill(tr("Zatrzymaj {n}"), { n: tasks.length })} onYes={onYes} onNo={onNo}
        question={fill(tr(tasks.some((task) => task.deaf)
          ? "Zatrzymać wszystko, co działa w tle w tej sesji ({n})? Agent zostaje włączony, ale nie dowie się o tym od Deska."
          : "Zatrzymać wszystko, co działa w tle w tej sesji ({n})? Agent zostaje włączony i dowie się, że to Ty."), { n: tasks.length })} />
    </div>
  );
}

function Row({ task, lines, open, small, onToggle, onStop }: { task: BackgroundTask; lines?: string[]; open: boolean; small?: boolean; onToggle: () => void; onStop: () => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const stage = stageText(task, tr);
  const retry = task.stage === "refused";
  const helper = task.kind === "helper";
  const quiet = lines ? "Nic jeszcze nie wypisało." : helper ? "Podagent nie podaje ostatnich linii." : task.process ? "Desk widzi sam proces, bez tego, co wypisuje." : isOpen(task) ? "Ostatnich linii nie widać." : "Ostatnich linii już nie widać.";
  return (
    <li className="bt-row">
      <div className="bt-top">
        <button type="button" className="bt-name" aria-expanded={open} title={task.name} onClick={onToggle}>
          <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" /><span className="bt-cut">{task.name}</span>
        </button>
        <b>{task.until ? clockText(task.until, lang) : lastedText(Date.now() - task.since)}</b>
        {task.stage === "stopping" && <button type="button" className="btn-ghost btn-sm" disabled>{tr("Zatrzymuję…")}</button>}
        {canStop(task) && (
          <button type="button" className="btn-ghost btn-sm" aria-label={`${tr(retry ? "Spróbuj ponownie zatrzymać" : "Zatrzymaj")}: ${task.name}`} onClick={onStop}>
            {tr(retry ? "Spróbuj ponownie" : "Zatrzymaj")}
          </button>
        )}
      </div>
      <div className="bt-body">
        {task.model && <p className="bt-stage bt-model">{modelTitle(task.model)} <PriceMark model={helperModel(task.model)} /></p>}
        {task.command && task.command !== task.name && (!small || open) && <code className={open ? undefined : "bt-cut"}>{task.command}</code>}
        {stage && <p className="bt-stage" data-bad={stage.bad} role={stage.bad && isOpen(task) ? "alert" : "status"}>{stage.text}</p>}
        {open && task.unsure && task.reason && <p className="bt-stage">{task.reason}</p>}
        {lines && lines.length > 0 && (!small || open)
          ? <pre className="bt-out">{(open ? lines : lines.slice(-1)).join("\n")}</pre>
          : open && <p className="bt-stage">{tr(quiet)}</p>}
        {open && <p className="bt-stage">{fill(tr("{kind}, od {time}"), { kind: tr(kindText(task)), time: clockText(task.since, lang) })}</p>}
      </div>
    </li>
  );
}
