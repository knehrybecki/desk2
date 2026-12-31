import { useEffect, useRef, type HTMLAttributes } from "react";
import { EverySecond } from "./EverySecond";
import { runClock, type LightState } from "./composerLight";
import { prefersReducedMotion } from "./chatMotion";
import { restOutOfView } from "./restOutOfView";

type LevelSource = (voice: "listening" | "speaking") => {
  at: (now: number) => number;
  dispose: () => void;
};

export function Composer({ state, levels, className = "", children, ...props }: HTMLAttributes<HTMLDivElement> & {
  state: LightState;
  levels?: LevelSource;
}) {
  return (
    <div className="dc-talk">
      <div className={"composer " + className} data-light={state} {...props}>
        <ComposerLight state={state} levels={levels} />
        {children}
      </div>
    </div>
  );
}

const FRAME_MS = 1000 / 30;

/**
 * The light of the message field. The colours and the slow drift are in CSS; here it only rises with the voice, so
 * nothing runs in JavaScript unless somebody speaks or is listened to.
 */
export function ComposerLight({ state, levels }: { state: LightState; levels?: LevelSource }) {
  const rise = useRef<HTMLDivElement>(null);
  const voice = state === "listening" || state === "dictating" ? "listening" : state === "speaking" ? "speaking" : null;

  useEffect(() => {
    const el = rise.current;
    if (!el || !voice || !levels || prefersReducedMotion()) return;
    const source = levels(voice);
    let level = 0;
    let last = 0;
    let raf = requestAnimationFrame(function tick(at) {
      raf = requestAnimationFrame(tick);
      if (at - last < FRAME_MS - 2) return;
      last = at;
      const goal = source.at(at);
      level += (goal - level) * (goal > level ? 0.45 : 0.18);
      el.style.transform = `scaleY(${(0.72 + Math.min(1, level) * 0.73).toFixed(3)})`;
    });
    return () => {
      cancelAnimationFrame(raf);
      source.dispose();
      el.style.transform = "";
    };
  }, [voice, levels]);

  return (
    <div className="cl-light" ref={restOutOfView} aria-hidden="true">
      <div className="cl-halo"><i /><i /><i /></div>
      <div className="cl-aura"><div ref={rise}><i /><i /><i /></div></div>
      <div className="cl-ring" />
    </div>
  );
}

/** Who works, on what and for how long, or that the prompt is being improved. Without `title` it folds and keeps its last words for that moment. */
export function ComposerWork({ title, step, since }: { title: string; step?: string; since?: number }) {
  const shown = useRef({ title, step, since });
  if (title) shown.current = { title, step, since };
  const now = shown.current;
  return (
    <div className="cl-state" data-open={!!title}>
      <div>
        <div className="cl-row">
          <span className="cl-sign" data-state={now.since === undefined ? "thinking" : "working"} aria-hidden="true" />
          <b>{now.title}</b>
          {now.step && <span className="cl-step" title={now.step}>{now.step}</span>}
          <span className="grow" />
          {title && now.since !== undefined && <span className="cl-clock"><EverySecond>{() => runClock(Date.now() - now.since!)}</EverySecond></span>}
        </div>
      </div>
    </div>
  );
}

export function ComposerCaption({ text }: { text?: string }) {
  return text ? <p className="cl-caption" aria-live="polite">{text}</p> : null;
}
