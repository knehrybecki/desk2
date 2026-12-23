import { useEffect, useRef, type ReactNode } from "react";
import { Bell, SlidersHorizontal, X } from "lucide-react";
import type { Notice } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { useNotices } from "@/state/notices";
import { NoticeRow, useSettled } from "./parts";
import "./notices.css";

function Part({ title, list, onSettings, children }: { title: string; list: Notice[]; onSettings: () => void; children?: ReactNode }) {
  const ready = useSettled(list);
  if (!list.length) return null;
  return (
    <section aria-label={title}>
      <div className="ns-title"><h3>{title}</h3><span className="mono muted">{list.length}</span><span className="grow" />{children}</div>
      {list.map((n) => <NoticeRow key={n.id} n={n} ready={ready} onSettings={onSettings} />)}
    </section>
  );
}

/** Everything that came, under the bell. */
export function NoticeBox({ locked, onSettings }: { locked: boolean; onSettings: () => void }) {
  const tr = useTr();
  const { parts, boxOpen, setBoxOpen, act } = useNotices();
  const box = useRef<HTMLDivElement>(null);
  const on = boxOpen && !locked;
  useEffect(() => {
    if (!on) return;
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setBoxOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // Not when the person has gone on to a conversation.
      if (box.current === null && (document.activeElement === document.body || !document.activeElement)) before?.focus?.();
    };
  }, [on, setBoxOpen]);
  if (!on) return null;
  const settings = () => { setBoxOpen(false); onSettings(); };
  return (
    <>
      <div className="ns-back" onClick={() => setBoxOpen(false)} />
      <div ref={box} className="menu ns-box" role="dialog" aria-label={tr("Powiadomienia")} tabIndex={-1}>
        <div className="between ns-top">
          <span className="subheading">{tr("Powiadomienia")}</span>
          <span className="row" style={{ gap: 4 }}>
            <button type="button" className="icon-btn" aria-label={tr("Ustawienia powiadomień")} title={tr("Ustawienia powiadomień")} onClick={settings}><SlidersHorizontal size={14} aria-hidden="true" /></button>
            <button type="button" className="icon-btn" aria-label={tr("Zamknij")} title={tr("Zamknij")} onClick={() => setBoxOpen(false)}><X size={14} aria-hidden="true" /></button>
          </span>
        </div>
        <div className="ns-body">
          {!parts.waiting.length && !parts.finished.length && (
            <div className="ns-empty">
              <span className="nz-face" aria-hidden="true"><Bell size={20} /></span>
              <strong>{tr("Nic na Ciebie nie czeka")}</strong>
              <p className="muted">{tr("Gdy agent skończy albo będzie Cię potrzebował, zobaczysz to tutaj.")}</p>
            </div>
          )}
          <Part title={tr("Czeka na Ciebie")} list={parts.waiting} onSettings={settings} />
          <Part title={tr("Skończone")} list={parts.finished} onSettings={settings}>
            <button type="button" className="btn-ghost btn-sm" onClick={() => act({ act: "readFinished" })}>{tr("Oznacz jako przeczytane")}</button>
          </Part>
          <Part title={tr("Wcześniej")} list={parts.earlier} onSettings={settings} />
        </div>
      </div>
    </>
  );
}

/** The same list on Start. */
export function StartNotices({ onSettings }: { onSettings: () => void }) {
  const tr = useTr();
  const { parts } = useNotices();
  const ready = useSettled(parts.waiting);
  return (
    <section className="landing-card ns-start" aria-label={tr("Czeka na Ciebie")}>
      <div className="ns-title"><h3>{tr("Czeka na Ciebie")}</h3>{parts.waiting.length > 0 && <span className="mono muted">{parts.waiting.length}</span>}</div>
      {parts.waiting.length ? parts.waiting.map((n) => <NoticeRow key={n.id} n={n} ready={ready} onSettings={onSettings} />) : <p className="muted">{tr("Nic na Ciebie nie czeka.")}</p>}
      {parts.finished.length > 0 && (
        <>
          <div className="ns-title"><h3>{tr("Skończone")}</h3><span className="mono muted">{parts.finished.length}</span></div>
          {parts.finished.map((n) => <NoticeRow key={n.id} n={n} ready onSettings={onSettings} />)}
        </>
      )}
    </section>
  );
}
