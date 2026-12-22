import { useEffect, useRef, type ReactNode } from "react";
import { api } from "@/lib/api";
import { paintLive } from "@/lib/livePaint";
import { GUIDE_MS, LIVE_GUIDE_EVENT, LiveLevel, stageShown, type LiveCaption, type LiveMode } from "@/lib/liveStage";
import { useLiveLook } from "@/lib/voiceDefaults";

/** Enough for a smooth light, and it leaves the processor to the agents. */
const FRAME_MS = 1000 / 45;
const WRITES = 'input, textarea, select, [contenteditable="true"]';

/** Where the light begins: the microphone in the bar at the bottom, or the corner where it would be. */
function origin(w: number, h: number): { x: number; y: number } {
  const box = document.querySelector(".desk-wake-chip")?.getBoundingClientRect();
  return box?.width ? { x: box.left + 10, y: box.top + box.height / 2 } : { x: w - 60, y: h - 14 };
}

function Light({ mode }: { mode: LiveMode }) {
  const look = useLiveLook();
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef({ mode, look });
  now.current = { mode, look };
  const repaint = useRef(() => {});

  useEffect(() => {
    const el = canvas.current;
    const c = el?.getContext("2d");
    if (!el || !c) return;
    const loudness = new LiveLevel();
    let over = false;
    const offs: (() => void)[] = [];
    const keep = (sub: Promise<() => void>) => void sub.then((off) => (over ? off() : offs.push(off))).catch(() => {});
    keep(api.onVoiceLevel((ev) => loudness.heard(ev.muted ? 0 : ev.level, performance.now())));
    keep(api.onVoiceOutputLevel((ev) => loudness.played(ev.level, performance.now())));

    let from = { x: 0, y: 0 };
    const fit = () => {
      el.width = window.innerWidth;
      el.height = window.innerHeight;
      from = origin(el.width, el.height);
    };
    fit();
    let level = 0;
    const began = performance.now();
    const paint = (at: number, still: boolean) => {
      const { mode, look } = now.current;
      const loud = loudness.at(mode, at);
      const goal = mode === "muted" ? 0.05 : 0.16 + loud * 0.84;
      level = still ? 0.4 : level + (goal - level) * (goal > level ? 0.3 : 0.12);
      const t = still ? 4 : (at - began) / 1000;
      paintLive(c, look, { t, on: Math.min(1, t / 0.7) * (mode === "muted" ? 0.45 : 1), level, thinking: mode === "thinking", w: el.width, h: el.height, from });
    };

    const media = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    let raf = 0;
    let last = 0;
    const tick = (at: number) => {
      raf = requestAnimationFrame(tick);
      if (at - last < FRAME_MS - 2) return;
      last = at;
      paint(at, false);
    };
    const begin = () => {
      cancelAnimationFrame(raf);
      if (media?.matches) paint(performance.now(), true);
      else raf = requestAnimationFrame(tick);
    };
    repaint.current = () => { if (media?.matches) paint(performance.now(), true); };
    const resized = () => { fit(); repaint.current(); };
    begin();
    media?.addEventListener("change", begin);
    window.addEventListener("resize", resized);
    return () => {
      over = true;
      cancelAnimationFrame(raf);
      media?.removeEventListener("change", begin);
      window.removeEventListener("resize", resized);
      offs.forEach((off) => off());
    };
  }, []);
  useEffect(() => repaint.current(), [mode, look]);

  return <canvas ref={canvas} className="live-stage-light" aria-hidden="true" />;
}

/** The cursor of the assistant, on its way to what it opens in Desk. */
function Guide() {
  const cursor = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const go = (e: Event) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail;
      const at = (px: number, py: number) => `translate(${Math.round(px)}px, ${Math.round(py)}px)`;
      const start = at(window.innerWidth / 2, window.innerHeight - 180);
      cursor.current?.animate?.(
        [
          { transform: start, opacity: 0 },
          { opacity: 1, offset: 0.1 },
          { transform: at(x, y), opacity: 1, offset: 0.5 },
          { transform: at(x, y), opacity: 1, offset: 0.8 },
          { transform: at(x, y), opacity: 0 },
        ],
        { duration: GUIDE_MS * 2, easing: "cubic-bezier(.5,0,.15,1)" },
      );
    };
    window.addEventListener(LIVE_GUIDE_EVENT, go);
    return () => window.removeEventListener(LIVE_GUIDE_EVENT, go);
  }, []);
  return (
    <svg ref={cursor} className="live-stage-cursor" width="26" height="28" viewBox="0 0 26 28" aria-hidden="true">
      <path d="M4 3l17 9-7.5 2.2L10 22z" />
    </svg>
  );
}

/** A live conversation over the whole window. The work underneath stays visible and can be clicked. */
export function LiveStage({ label, mode, status, caption, time, onEnd, above, actions }: {
  label: string;
  mode: LiveMode;
  status: string;
  caption: LiveCaption | null;
  time: string;
  onEnd: () => void;
  /** A field for writing or an error, over the buttons. */
  above?: ReactNode;
  actions: ReactNode;
}) {
  const look = useLiveLook();
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => stageShown(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.repeat) return;
      // Escape belongs to the terminal, to the field and to the open menu first.
      if ((e.target as Element | null)?.closest?.(WRITES) || document.querySelector('[role="dialog"], [role="menu"]')) return;
      end.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="live-stage" data-look={look} data-mode={mode} role="region" aria-label={label}>
      <div className="live-stage-veil" aria-hidden="true" />
      <Light mode={mode} />
      <div className="live-stage-words" aria-live="polite">
        <div className="live-stage-status">{status}</div>
        {caption && <div className="live-stage-caption" data-role={caption.role}>{caption.text}</div>}
      </div>
      <Guide />
      <div className="live-stage-side">
        {above}
        <div className="live-stage-actions">
          <span className="live-pill-time mono">{time}</span>
          {actions}
        </div>
      </div>
    </div>
  );
}
