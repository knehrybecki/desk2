import { useCallback, useEffect, useState } from 'react';
import type { DeskTransport } from './transport';

/** Bounded polling of the real terminal snapshot. No invented chat roles or completions. */
export function useSessionOutput(transport: DeskTransport, slug: string | null, enabled: boolean) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState({ slug: null as string | null, text: '', error: '', loading: false });
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (!enabled || !slug) return;
    let cancelled = false;
    let inFlight = false;
    setSnapshot({ slug, text: '', error: '', loading: true });
    const read = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const text = await transport.readLines(slug, 200);
        if (!cancelled) setSnapshot({ slug, text, error: '', loading: false });
      } catch (e) {
        if (!cancelled) setSnapshot({ slug, text: '', error: e instanceof Error ? e.message : String(e), loading: false });
      } finally {
        inFlight = false;
      }
    };
    void read();
    const timer = setInterval(() => { void read(); }, 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [enabled, revision, slug, transport]);
  const current = snapshot.slug === slug ? snapshot : { text: '', error: '', loading: !!slug };
  return { ...current, refresh };
}
