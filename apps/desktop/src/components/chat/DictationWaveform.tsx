import { useEffect, useState } from "react";
import { api } from "@/lib/api";

/** Enough for the widest composer (6 px each); what does not fit is cut off on the left. */
const BAR_COUNT = 200;

/** Live scrolling dot/bar waveform for chat dictation (isolated so 20fps updates never re-render chat history). */
export function DictationWaveform() {
  const [bars, setBars] = useState<number[]>(() => new Array(BAR_COUNT).fill(0));

  useEffect(() => {
    let alive = true;
    let latest = 0;
    let off: (() => void) | undefined;

    void api
      .onVoiceLevel((ev) => {
        if (!alive) return;
        const lv = ev.muted ? 0 : Math.max(0, Math.min(1, ev.level));
        latest = Math.max(latest * 0.55, lv);
      })
      .then((fn) => {
        if (alive) off = fn;
        else fn();
      })
      .catch(() => {});

    const timer = window.setInterval(() => {
      if (!alive) return;
      const sample = latest;
      latest *= 0.62;
      setBars((prev) => {
        const next = prev.slice(1);
        next.push(sample);
        return next;
      });
    }, 60);

    return () => {
      alive = false;
      window.clearInterval(timer);
      off?.();
    };
  }, []);

  return (
    <div className="dict-wave" role="status" aria-label="Nagrywanie głosu">
      {bars.map((v, idx) => {
        const height = Math.round(2 + Math.pow(v, 0.72) * 20);
        const opacity = v > 0.04 ? Math.min(1, 0.45 + v * 0.65) : 0.34;
        return (
          <span
            key={idx}
            className="dict-wave-bar"
            style={{ height: `${height}px`, opacity }}
          />
        );
      })}
    </div>
  );
}
