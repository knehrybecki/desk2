import type { Ref } from "react";

/** What the bar shows while Desk draws in another program, with every word ready. */
export type DrawingState = "ask" | "draw" | "hold" | "lost";
export type DrawingAct = "yes" | "no" | "hold" | "go" | "stop";

export interface DrawingLook {
  state: DrawingState;
  title: string;
  /** Above the title: who asks, or that Desk draws. */
  who?: string;
  /** "9 z 15", and the same as a share, 0 to 1. */
  at?: string;
  part?: number;
  line?: string;
  /** The first one is the main one when `state` waits for the person. `keys` stand in the button. */
  acts: { id: DrawingAct; label: string; keys?: string[] }[];
}

const PATHS = { hold: "M9 6v12M15 6v12", lost: "M12 8v5M12 16.5v.1M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18" };

/** Desk draws with the mouse (mockup "Własny UI 11"). It never takes the keyboard. */
export function DrawingOverlay({ look, actsRef, onAct }: {
  look: DrawingLook;
  /** The row of the answers, for whoever has to know since when the person sees them. */
  actsRef?: Ref<HTMLDivElement>;
  onAct: (act: DrawingAct) => void;
}) {
  const { state, title, who, at, part, line, acts } = look;
  const row = (
    <div className="dov-acts" ref={actsRef}>
      {acts.map(({ id, label, keys }, i) => (
        <button key={id} type="button" className={i || state === "draw" ? "dov-b" : "dov-b is-main"} onMouseDown={(e) => e.preventDefault()} onClick={() => onAct(id)}>
          {label}{keys?.map((key, n) => <kbd key={n}>{key}</kbd>)}
        </button>
      ))}
    </div>
  );
  return (
    <div className="dov dov-draw" data-host="bar" data-state={state} role={state === "lost" ? "alert" : undefined}>
      <span className="dov-light" aria-hidden="true"><i /><i /><i /></span>
      {state === "ask" || state === "draw" ? (
        <>
          <div className="dov-top"><span className="dov-who"><span className="dov-sign" aria-hidden="true" />{who}</span><span className="dov-clock">{at}</span></div>
          <div className="dov-row"><div><b role="status">{title}</b>{line && <p>{line}</p>}</div>{row}</div>
          {part !== undefined && <span className="dov-bar" aria-hidden="true"><i style={{ transform: `scaleX(${part})` }} /></span>}
        </>
      ) : (
        <>
          <div className="dov-msg">
            <span className="dov-ico"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[state]} /></svg></span>
            <div><b role="status">{title}</b>{line && <p>{line}</p>}</div>
          </div>
          {row}
        </>
      )}
    </div>
  );
}
