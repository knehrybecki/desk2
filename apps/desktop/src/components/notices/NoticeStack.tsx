import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Bell, Check, X } from "lucide-react";
import type { Notice } from "@desk2/protocol";
import { awayText, moreText, nameOf, NARROW, placeOf, stackOf, waitsForYou } from "@/lib/notices";
import { useTr } from "@/dc/useTr";
import { useNotices } from "@/state/notices";
import { Age, Body, Face, NoticeMenu } from "./parts";
import "./notices.css";

/** A click meant for a card that has just gone cannot answer the one that took its place. */
const SETTLE_MS = 700;

const onResize = (cb: () => void) => {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
};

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
  const whole = hidden ? "" : s.waiting.map((n) => n.id).join("\n");
  const [ready, setReady] = useState("");
  useEffect(() => {
    if (!whole) return;
    const id = window.setTimeout(() => setReady(whole), SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [whole]);
  if (hidden) return null;

  const showBox = () => setBoxOpen(true);
  const names = (list: Notice[]) => list.map((n) => nameOf(n, tr)).join(", ");
  if (s.back) {
    return (
      <article className="surface nz" data-waits={s.back.waiting > 0 || undefined} role="status">
        <div className="nz-head">
          <span className="nz-face" aria-hidden="true"><Bell size={16} /></span>
          <div className="nz-who"><strong>{tr("Gdy Cię nie było")}</strong><span className="muted">{awayText(s.back.away, tr)}</span></div>
          <button type="button" className="icon-btn" aria-label={tr("Zamknij podsumowanie")} title={tr("Zamknij")} onClick={() => act({ act: "back" })}><X size={14} aria-hidden="true" /></button>
        </div>
        <div className="nz-body">
          <p>{[s.back.waiting ? waitsForYou(s.back.waiting, tr) : "", tr("Skończonych prac: {n}.").replace("{n}", String(s.back.finished))].filter(Boolean).join(" ")}</p>
          <div className="row nz-acts"><button type="button" className="btn-primary btn-sm" onClick={() => { act({ act: "back" }); showBox(); }}>{tr("Zobacz wszystko")}</button></div>
        </div>
      </article>
    );
  }
  const doneText = (n: number) => tr("Skończone: {n}").replace("{n}", String(n));
  const row = (waits: boolean, title: string, rest = "") => (
    <button type="button" className="surface nz nz-row" data-waits={waits || undefined} onClick={showBox}>
      {waits ? <i aria-hidden="true" /> : <span className="nz-ok"><Check size={14} aria-hidden="true" /></span>}
      <span className="cut"><strong>{title}</strong> {rest}</span>
      <span className="nz-show">{tr("Pokaż")}</span>
    </button>
  );
  const { finished } = s;
  return (
    <section className="nz-cards" aria-label={tr("Powiadomienia")}>
      {s.waiting.map((n) => <Card key={n.id} n={n} ready={ready === whole} onSettings={onSettings} />)}
      {s.more.length > 0 && row(true, moreText(s.more.length, tr), names(s.more))}
      {s.finishedRow ? row(false, doneText(finished.length), names(finished))
        : finished.length === 1 ? <Card key={finished[0].id} n={finished[0]} ready onSettings={onSettings} />
          : finished.length > 1 && <Finished list={finished} title={doneText(finished.length)} onMore={showBox} />}
      {s.folded && row(s.folded.waiting > 0, [
        s.folded.waiting ? tr("Czeka: {n}").replace("{n}", String(s.folded.waiting)) : "",
        s.folded.finished ? (s.folded.waiting ? tr("skończone: {n}").replace("{n}", String(s.folded.finished)) : doneText(s.folded.finished)) : "",
      ].filter(Boolean).join(", "))}
      {/* Said once, when the number changes: a card that is there already is not read out again. */}
      <span className="sr-only" aria-live="polite">{parts.waiting.length ? tr("Czeka: {n}").replace("{n}", String(parts.waiting.length)) : ""}</span>
    </section>
  );
}

function Card({ n, ready, onSettings }: { n: Notice; ready: boolean; onSettings: () => void }) {
  const tr = useTr();
  const { act } = useNotices();
  const waits = n.part === "waiting";
  const close = waits ? tr("Odłóż do skrzynki") : tr("Zamknij");
  const name = nameOf(n, tr);
  return (
    <article className="surface nz" data-waits={waits || undefined} data-kind={n.kind} data-id={n.id} role={waits ? "alert" : "status"}>
      <div className="nz-head">
        <Face n={n} />
        <div className="nz-who"><strong className="cut">{name}</strong><span className="muted cut">{placeOf(n, tr)}</span></div>
        <Age at={n.at} />
        <span className="nz-tools">
          <NoticeMenu n={n} onSettings={onSettings} />
          <button type="button" className="icon-btn" aria-label={`${close}: ${name}`} title={close} onClick={() => act({ act: "close", ids: [n.id] })}><X size={14} aria-hidden="true" /></button>
        </span>
      </div>
      <div className="nz-body"><Body n={n} ready={ready} /></div>
      {/* How long the card of a short answer still stays. */}
      {n.kind === "short" && <i className="nz-clock" aria-hidden="true" />}
    </article>
  );
}

function Finished({ list, title, onMore }: { list: Notice[]; title: string; onMore: () => void }) {
  const tr = useTr();
  const { act, open } = useNotices();
  return (
    <article className="surface nz" role="status" data-kind="finished-list">
      <div className="nz-head">
        <span className="nz-face nz-face-ok" aria-hidden="true"><Check size={16} /></span>
        <div className="nz-who"><strong>{title}</strong></div>
        <button type="button" className="icon-btn" aria-label={tr("Zamknij skończone")} title={tr("Zamknij")} onClick={() => act({ act: "close", ids: list.map((n) => n.id) })}><X size={14} aria-hidden="true" /></button>
      </div>
      <div className="nz-list">
        {list.slice(0, 3).map((n) => (
          <button key={n.id} type="button" onClick={() => open(n.chat)}><Face n={n} /><span className="cut"><strong>{nameOf(n, tr)}</strong> {n.text}</span></button>
        ))}
        {list.length > 3 && <button type="button" className="muted" onClick={onMore}><span className="nz-list-gap" aria-hidden="true" />{tr("Jeszcze {n} w skrzynce").replace("{n}", String(list.length - 3))}</button>}
      </div>
    </article>
  );
}
