import { useEffect, useRef, type ReactNode } from "react";
import { EverySecond } from "./EverySecond";
import { prefersReducedMotion } from "./reducedMotion";

/** What the overlay of the dictation shows, with every word ready. */
export type DictationState =
  | "start" | "listen" | "pause" | "work"
  | "done" | "copied" | "unheard" | "nomic" | "nodev" | "pass" | "failed";

export type DictationAct = "retry" | "access" | "sound" | "close";

export interface DictationLook {
  state: DictationState;
  title: string;
  /** Words that are in their place already, and the ones that are being said. */
  typed?: string;
  heard?: string;
  /** Stands where the words will be. */
  ghost?: string;
  /** `{x}` in the hint or in the line is `chord`, drawn as a key. */
  hint?: string;
  line?: string;
  chord?: string;
  /** Where the words go. */
  target?: string;
  /** What comes after the words: a key and a copy. */
  enter?: string;
  copy?: string;
  /** Since when somebody is heard (ms since 1970); the clock counts from there. */
  since?: number | null;
  /** The clock stands at this many ms. */
  took?: number;
  acts?: { id: DictationAct; label: string }[];
}

const BARS = 56;
/** As often as the level of the microphone comes. */
const STEP_MS = 62;
const LEAST = 0.1;

export const dictationClock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** While somebody may still speak, or what they said is being written down. */
export const isTalking = (state: DictationState): boolean => state === "start" || state === "listen" || state === "pause" || state === "work";

const PATHS: Partial<Record<DictationState, string>> = {
  done: "m4.5 12.8 4.7 4.7L19.5 7",
  copied: "M9 3h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2",
  pass: "M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM8 11V8a4 4 0 0 1 8 0v3",
  nomic: "M3 3l18 18M9 9v3a3 3 0 0 0 4.5 2.6M15 10V6a3 3 0 0 0-5.7-1.3M6 11v1a6 6 0 0 0 9 5.2M18 11v1c0 .7-.1 1.3-.3 1.9M12 18v3",
};
const CROSS = "M6 6l12 12M18 6 6 18";

const Icon = ({ state, size = 16 }: { state: DictationState; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PATHS[state === "nodev" ? "nomic" : state] ?? CROSS} />
  </svg>
);

/** A sentence with its key drawn as a key. */
function withKey(text: string, chord: string | undefined): ReactNode {
  const [before, after] = text.split("{x}");
  return after === undefined ? text : <>{before}<kbd>{chord}</kbd>{after}</>;
}

/** The voice, the newest on the right. Written straight to the bars: fifteen times a second is too often to draw a page. */
function Wave({ live, levels }: { live: boolean; levels: (hear: (level: number) => void) => () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!live || !el) return;
    const overlay = el.closest<HTMLElement>(".dov");
    const bars = [...el.children] as HTMLElement[];
    const heard = bars.map(() => LEAST);
    let loudest = 0;
    const off = levels((level) => void (loudest = Math.max(loudest, Math.min(1, level))));
    const timer = window.setInterval(() => {
      const now = Math.max(LEAST, loudest ** 0.72);
      loudest *= 0.5;
      overlay?.style.setProperty("--lvl", now.toFixed(2));
      if (prefersReducedMotion()) return;
      heard.push(now);
      heard.shift();
      bars.forEach((bar, i) => void (bar.style.transform = `scaleY(${heard[i]!.toFixed(2)})`));
    }, STEP_MS);
    return () => {
      off();
      window.clearInterval(timer);
      overlay?.style.removeProperty("--lvl");
    };
  }, [live, levels]);
  return (
    <div className="dov-wave" aria-hidden="true" ref={box}>
      {Array.from({ length: BARS }, (_, i) => <i key={i} style={{ transform: `scaleY(${LEAST})` }} />)}
    </div>
  );
}

/**
 * The overlay of the dictation (mockup "Własny UI 10"). `host`: the bar over the system is black in every theme, the
 * pill in Desk's window takes the theme. It never takes the keyboard.
 */
export function DictationOverlay({ look, host, levels, onAct }: {
  look: DictationLook;
  host: "bar" | "pill";
  /** Tells how loud the person is, 0 to 1, until it is taken off. */
  levels: (hear: (level: number) => void) => () => void;
  onAct: (act: DictationAct) => void;
}) {
  const { state, title, typed, heard, ghost, hint, line, chord, target, enter, copy, since, took, acts } = look;
  const light = <span className="dov-light" aria-hidden="true"><i /><i /><i /></span>;
  const trouble = state === "unheard" || state === "nomic" || state === "nodev" || state === "failed";
  if (!isTalking(state)) {
    return (
      <div className="dov" data-host={host} data-state={state} role={trouble ? "alert" : "status"} key="told">
        {light}
        <div className="dov-msg">
          <span className="dov-ico"><Icon state={state} /></span>
          <div><b>{title}</b>{line && <p>{withKey(line, chord)}</p>}</div>
        </div>
        {!!acts?.length && (
          <div className="dov-acts">
            {acts.map(({ id, label }, i) => (
              <button key={id} type="button" className={i ? "dov-b" : "dov-b is-main"} onMouseDown={(e) => e.preventDefault()} onClick={() => onAct(id)}>{label}</button>
            ))}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="dov" data-host={host} data-state={state} key="talk">
      {light}
      <div className="dov-top">
        <span className="dov-who" role="status"><span className="dov-sign" aria-hidden="true" /><b>{title}</b></span>
        <span className="dov-clock">
          {took !== undefined ? dictationClock(took) : since ? <EverySecond>{() => dictationClock(Date.now() - since)}</EverySecond> : null}
        </span>
      </div>
      <Wave live={state === "listen" || state === "pause"} levels={levels} />
      <div className="dov-words">
        <p>{typed || heard
          ? <>{typed && <span className="dov-was">{typed}</span>}{typed && heard ? " " : ""}{heard}</>
          : <span className="dov-ghost">{ghost}</span>}</p>
      </div>
      <div className="dov-foot">
        <span>{hint && withKey(hint, chord)}</span>
        <span className="dov-to">
          {target && <span className="dov-app">{target}</span>}
          {enter && <kbd>{enter}</kbd>}
          {copy && <span className="dov-copy"><Icon state="copied" size={12} />{copy}</span>}
        </span>
      </div>
    </div>
  );
}
