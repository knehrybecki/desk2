import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Runs `job` now and again `ms` after each answer, never two at a time. `key` starts it afresh.
 * The returned function asks for an extra run at once.
 */
export function usePoll(job: () => Promise<unknown>, ms: number, on: boolean, key = ''): () => void {
  const run = useRef(job);
  run.current = job;
  const [extra, setExtra] = useState(0);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = async () => {
      await run.current().catch(() => {});
      if (alive) timer = setTimeout(() => { void next(); }, ms);
    };
    void next();
    return () => { alive = false; clearTimeout(timer); };
  }, [extra, key, ms, on]);
  return useCallback(() => setExtra((n) => n + 1), []);
}

/** The time for "5 min" and "Pracuje 12 s". */
export function useClock(fast: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), fast ? 1000 : 20_000);
    return () => clearInterval(timer);
  }, [fast]);
  return now;
}
