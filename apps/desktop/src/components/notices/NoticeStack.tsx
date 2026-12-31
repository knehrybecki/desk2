import { NoticeCard } from "@desk2/ui";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FocusEvent, type ReactNode } from "react";
import { Check, MoreHorizontal, X } from "lucide-react";
import type { Notice } from "@desk2/protocol";
import { hasCssTransition, MOTION_MS, prefersReducedMotion } from "@/lib/chatMotion";
import { awayText, moreText, nameOf, NARROW, noticeTone, openNotice, placeOf, SHORT_MS, stackOf, waitsForYou } from "@/lib/notices";
import { useTr } from "@/dc/useTr";
import { useNotices } from "@/state/notices";
import { AgentAvatar } from "../AgentAvatar";
import { Age, Body, Face, NoticeMenu, useSettled } from "./parts";
import "./notices.css";

const onResize = (cb: () => void) => {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
};

interface LeavingCard {
  notice: Notice;
  index: number;
}

/**
 * The one top-right column: what waits for the owner, what has finished, and under them the notices of Desk itself.
 * `behind`: under the window the person has just opened to choose something, which it would cover.
 */
export function TopRightStack({ behind = false, children }: { behind?: boolean; children: ReactNode }) {
  return <div className="nz-stack" data-behind={behind || undefined} data-top-right-stack="">{children}</div>;
}

/** `quiet`: the screen shows the list itself, or the settings of it. */
export function NoticeCards({ locked, quiet, onSettings }: { locked: boolean; quiet: boolean; onSettings: () => void }) {
  const tr = useTr();
  const { view, parts, folded, boxOpen, setBoxOpen, act } = useNotices();
  const narrow = useSyncExternalStore(onResize, () => window.innerWidth < NARROW, () => false);
  const hidden = locked || view.locked || quiet || boxOpen;
  const s = stackOf(view, folded, narrow);
  const ready = useSettled(s.waiting, !hidden);
  const cardsRef = useRef<HTMLElement>(null);
  const [leaving, setLeaving] = useState<LeavingCard[]>([]);
  const prevCardsRef = useRef<{ hidden: boolean; list: Notice[] }>({ hidden, list: [] });
  const leaveTimersRef = useRef<Set<number>>(new Set());

  const singleFinished = !s.finishedRow && s.finished.length === 1 ? s.finished : [];
  const visibleCards = hidden || s.back ? [] : [...s.waiting, ...singleFinished];
  const visibleKey = visibleCards.map((n) => n.id).join("\n");

  useLayoutEffect(() => {
    const prev = prevCardsRef.current;
    prevCardsRef.current = { hidden, list: visibleCards };
    if (hidden) {
      setLeaving([]);
      return;
    }
    if (prev.hidden || !prev.list.length) return;
    const nextIds = new Set(visibleCards.map((n) => n.id));
    const gone: LeavingCard[] = [];
    prev.list.forEach((notice, index) => {
      if (!nextIds.has(notice.id)) gone.push({ notice, index });
    });
    if (!gone.length || !hasCssTransition(cardsRef.current)) return;
    setLeaving((cur) => [...cur.filter((e) => !gone.some((g) => g.notice.id === e.notice.id)), ...gone]);
    const goneIds = new Set(gone.map((g) => g.notice.id));
    const duration = prefersReducedMotion() ? MOTION_MS.fast : MOTION_MS.base;
    const timer = window.setTimeout(() => {
      leaveTimersRef.current.delete(timer);
      setLeaving((cur) => cur.filter((e) => !goneIds.has(e.notice.id)));
    }, duration + 10);
    leaveTimersRef.current.add(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden, visibleKey]);

  useEffect(() => {
    const timers = leaveTimersRef.current;
    return () => { for (const timer of timers) window.clearTimeout(timer); };
  }, []);

  if (hidden) return null;

  const showBox = () => setBoxOpen(true);
  const names = (list: Notice[]) => list.map((n) => nameOf(n, tr)).join(", ");
  if (s.back) {
    const backTone = s.back.waiting > 0 ? "wait" : "ok";
    return (
      <div className="nz-slot">
        <article className="surface nz" data-kind="back" data-tone={backTone} data-waits={s.back.waiting > 0 || undefined} role="status">
          <i className="nz-lamp" aria-hidden="true" />
          <div className="nz-head">
            <span className="nz-face-agent" data-once={s.back.waiting > 0 || undefined} aria-hidden="true">
              <AgentAvatar id="bot-blob-blue" size={40} state={s.back.waiting > 0 ? "waiting-for-approval" : "done"} />
            </span>
            <div className="nz-who nz-who--stack">
              <strong>{tr("Gdy Cię nie było")}</strong>
              <span className="muted">{awayText(s.back.away, tr)}</span>
            </div>
            <span className="nz-tools">
              <button type="button" className="icon-btn" aria-label={tr("Zamknij podsumowanie")} title={tr("Zamknij")} onClick={() => act({ act: "back" })}><X size={14} aria-hidden="true" /></button>
            </span>
          </div>
          <div className="nz-body">
            <p>{[s.back.waiting ? waitsForYou(s.back.waiting, tr) : "", tr("Skończonych prac: {n}.").replace("{n}", String(s.back.finished))].filter(Boolean).join(" ")}</p>
            <div className="row nz-acts"><button type="button" className="btn-primary btn-sm" onClick={() => { act({ act: "back" }); showBox(); }}>{tr("Zobacz wszystko")}</button></div>
          </div>
        </article>
      </div>
    );
  }
  const doneText = (n: number) => tr("Skończone: {n}").replace("{n}", String(n));
  const row = (waits: boolean, list: Notice[], title: string, rest = "") => (
    <div className="nz-slot">
      <button type="button" className="surface nz nz-row" data-tone={waits ? "wait" : "ok"} data-waits={waits || undefined} onClick={showBox}>
        <i className="nz-lamp" aria-hidden="true" />
        {waits ? (
          <span className="nz-faces" aria-hidden="true">
            {list.slice(0, 3).map((n) => <Face key={n.id} n={n} size={20} once />)}
          </span>
        ) : (
          <span className="nz-ok"><Check size={14} aria-hidden="true" /></span>
        )}
        <span className="cut"><strong>{title}</strong> {rest}</span>
        <span className="nz-show">{tr("Pokaż")}</span>
      </button>
    </div>
  );
  const { finished } = s;

  const waitingLeaving = leaving.filter((e) => e.notice.part === "waiting");
  const finishedLeaving = leaving.filter((e) => e.notice.part !== "waiting");
  const waitingSlots: ReactNode[] = [];
  const totalWaiting = s.waiting.length + waitingLeaving.length;
  let wi = 0;
  for (let pos = 0; pos < totalWaiting; pos++) {
    for (const entry of waitingLeaving) {
      if (entry.index === pos) waitingSlots.push(<LeavingNoticeCard key={`leave-${entry.notice.id}`} n={entry.notice} />);
    }
    if (wi < s.waiting.length) {
      const n = s.waiting[wi++];
      waitingSlots.push(<Card key={n.id} n={n} ready={ready} onSettings={onSettings} />);
    }
  }
  for (const entry of waitingLeaving) {
    if (entry.index >= totalWaiting) waitingSlots.push(<LeavingNoticeCard key={`leave-${entry.notice.id}`} n={entry.notice} />);
  }

  return (
    <section ref={cardsRef} className="nz-cards" aria-label={tr("Powiadomienia")}>
      {waitingSlots}
      {s.more.length > 0 && row(true, s.more, moreText(s.more.length, tr), names(s.more))}
      {s.finishedRow ? row(false, finished, doneText(finished.length), names(finished))
        : finished.length === 1 ? <Card key={finished[0].id} n={finished[0]} ready onSettings={onSettings} />
          : finished.length > 1 ? <Finished list={finished} title={doneText(finished.length)} onMore={showBox} />
            : null}
      {finishedLeaving.map((entry) => <LeavingNoticeCard key={`leave-${entry.notice.id}`} n={entry.notice} />)}
      {/* Said once, when the number changes: a card that is there already is not read out again. */}
      <span className="sr-only" aria-live="polite">{parts.waiting.length ? tr("Czeka: {n}").replace("{n}", String(parts.waiting.length)) : ""}</span>
    </section>
  );
}

function Card({ n, ready, onSettings }: { n: Notice; ready: boolean; onSettings: () => void }) {
  const tr = useTr();
  const { act, holdShort, shortLeft } = useNotices();
  const hoverRef = useRef(false);
  const focusRef = useRef(false);
  const heldRef = useRef(false);
  const isShort = n.kind === "short";
  const [clockElapsed] = useState(() => (isShort && shortLeft ? Math.max(0, Math.min(SHORT_MS, SHORT_MS - shortLeft(n.id))) : 0));
  const clockStyle = isShort && clockElapsed > 0 ? ({ "--nz-clock-delay": `-${clockElapsed}ms` } as CSSProperties) : undefined;

  const syncHold = () => {
    if (!isShort) return;
    const next = hoverRef.current || focusRef.current;
    if (next === heldRef.current) return;
    heldRef.current = next;
    holdShort?.(n.id, next);
  };

  useEffect(() => () => {
    if (heldRef.current) {
      heldRef.current = false;
      holdShort?.(n.id, false);
    }
  }, [holdShort, n.id]);

  const waits = n.part === "waiting";
  const tone = noticeTone(n);
  const close = waits ? tr("Odłóż do skrzynki") : tr("Zamknij");
  const name = nameOf(n, tr);

  const onBlur = (e: FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      focusRef.current = false;
      syncHold();
    }
  };

  return (
    <div className="nz-slot">
      <NoticeCard tone={tone} name={name} place={placeOf(n, tr)}
        face={<Face n={n} size={32} once />} age={<Age at={n.at} />}
        data-waits={waits || undefined}
        data-kind={n.kind}
        data-id={n.id}
        role={waits ? "alert" : "status"}
        onMouseEnter={isShort ? () => { hoverRef.current = true; syncHold(); } : undefined}
        onMouseLeave={isShort ? () => { hoverRef.current = false; syncHold(); } : undefined}
        onFocus={isShort ? () => { focusRef.current = true; syncHold(); } : undefined}
        onBlur={isShort ? onBlur : undefined}
        tools={<>
            <NoticeMenu n={n} onSettings={onSettings} />
            <button type="button" className="icon-btn" aria-label={`${close}: ${name}`} title={close} onClick={() => act({ act: "close", ids: [n.id] })}><X size={14} aria-hidden="true" /></button>
        </>}
        footer={isShort && <i className="nz-clock" style={clockStyle} aria-hidden="true" />}
      >
        <Body n={n} ready={ready} />
      </NoticeCard>
    </div>
  );
}

/** Inert copy drawn beside the list while an answered or closed card slides out, matching its full height. */
function LeavingNoticeCard({ n }: { n: Notice }) {
  const tr = useTr();
  const tone = noticeTone(n);
  const name = nameOf(n, tr);
  return (
    <div className="nz-slot" data-leave="" aria-hidden="true" inert>
      <NoticeCard leaving tone={tone} name={name} place={placeOf(n, tr)} data-kind={n.kind}
        face={<Face n={n} size={32} once />} age={<Age at={n.at} />}
        tools={<>
            <span className="icon-btn" aria-hidden="true"><MoreHorizontal size={14} aria-hidden="true" /></span>
            <span className="icon-btn" aria-hidden="true"><X size={14} aria-hidden="true" /></span>
        </>}
      >
        <Body n={n} ready={false} />
      </NoticeCard>
    </div>
  );
}

function Finished({ list, title, onMore }: { list: Notice[]; title: string; onMore: () => void }) {
  const tr = useTr();
  const { act, open } = useNotices();
  return (
    <div className="nz-slot">
      <article className="surface nz" role="status" data-tone="ok" data-kind="finished-list">
        <i className="nz-lamp" aria-hidden="true" />
        <div className="nz-head">
          <span className="nz-face nz-face-ok" data-tone="ok" style={{ "--nz-s": "32px" } as CSSProperties} aria-hidden="true"><Check size={16} /></span>
          <div className="nz-who"><strong>{title}</strong></div>
          <span className="nz-tools">
            <button type="button" className="icon-btn" aria-label={tr("Zamknij skończone")} title={tr("Zamknij")} onClick={() => act({ act: "close", ids: list.map((n) => n.id) })}><X size={14} aria-hidden="true" /></button>
          </span>
        </div>
        <div className="nz-list">
          {list.slice(0, 3).map((n) => (
            <button key={n.id} type="button" onClick={() => openNotice(open, n)}><Face n={n} size={24} /><span className="cut"><strong>{nameOf(n, tr)}</strong> {n.text}</span></button>
          ))}
          {list.length > 3 && <button type="button" className="nz-rest muted" onClick={onMore}>{tr("Jeszcze {n} w skrzynce").replace("{n}", String(list.length - 3))}</button>}
        </div>
      </article>
    </div>
  );
}
