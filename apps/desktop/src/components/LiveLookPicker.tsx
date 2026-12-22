import { useEffect, useRef } from "react";
import { useTr } from "@/dc/useTr";
import { paintLive } from "@/lib/livePaint";
import { prefersStill } from "@/lib/liveStage";
import { LIVE_LOOK_OPTIONS, setLiveLook, useLiveLook, type LiveLook } from "@/lib/voiceDefaults";
import "@/styles/live-voice.css";

const W = 220;
const H = 96;

/** The look itself, small: it moves only under the pointer or with the focus, so the settings stay calm. */
function Preview({ look }: { look: LiveLook }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const c = el?.getContext("2d");
    const card = el?.closest("button");
    if (!el || !c || !card) return;
    const paint = (t: number) => {
      const level = 0.25 + 0.35 * Math.abs(Math.sin(t * 3.1) * Math.sin(t * 1.3));
      c.setTransform(2, 0, 0, 2, 0, 0);
      paintLive(c, look, { t, on: 1, level: look === "zorza" ? level * 0.3 : level, thinking: false, w: W, h: H, from: { x: W - 12, y: H - 4 } }, true);
    };
    let raf = 0;
    let began = 0;
    const tick = (at: number) => {
      began ||= at;
      paint(4 + (at - began) / 1000);
      raf = requestAnimationFrame(tick);
    };
    const play = () => {
      if (raf || prefersStill()) return;
      began = 0;
      raf = requestAnimationFrame(tick);
    };
    const rest = () => { cancelAnimationFrame(raf); raf = 0; };
    paint(4);
    const on = ["pointerenter", "focus"];
    const off = ["pointerleave", "blur"];
    on.forEach((e) => card.addEventListener(e, play));
    off.forEach((e) => card.addEventListener(e, rest));
    return () => {
      rest();
      on.forEach((e) => card.removeEventListener(e, play));
      off.forEach((e) => card.removeEventListener(e, rest));
    };
  }, [look]);
  return <canvas ref={canvas} width={W * 2} height={H * 2} aria-hidden="true" />;
}

export function LiveLookPicker() {
  const tr = useTr();
  const chosen = useLiveLook();
  return (
    <div className="live-look-picker" role="group" aria-label={tr("Wygląd rozmowy na żywo")}>
      {LIVE_LOOK_OPTIONS.map((o) => (
        <button key={o.id} type="button" className="live-look" aria-pressed={chosen === o.id} onClick={() => setLiveLook(o.id)}>
          <Preview look={o.id} />
          <strong>{tr(o.label)}</strong>
          <span className="opt-hint">{tr(o.hint)}</span>
        </button>
      ))}
    </div>
  );
}
