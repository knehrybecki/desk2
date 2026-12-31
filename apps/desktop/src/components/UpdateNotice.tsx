import { useCallback, useEffect, useRef, useState } from "react";
import type { Update, UpdateCheckResult } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { useT } from "@/state/prefs";

const FIRST_MS = 15_000;
const TICK_MS = 5 * 60_000;
const EVERY_MS = 30 * 60_000;
/** The shortest wait before asking again when the person comes back to the window, or after a failure. */
const SOON_MS = 10 * 60_000;
const LATER_KEY = "desk.update-later";
const SKIP_KEY = "desk.update-skip";

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, version: string) => { try { localStorage.setItem(key, version); } catch { /* it comes back after a restart */ } };

/**
 * Looks for a new version by itself: soon after the start, then every half an hour and when the person comes back to
 * the window. It only tells; nothing is downloaded before the person asks. No network is not worth a word here.
 *
 * `update` is what the rail shows until the person installs or skips that version. `notice` is the card, which also
 * goes away with „Później”.
 */
export function useUpdateNotice(
  check: () => Promise<UpdateCheckResult> = api.updateCheck,
  on = isTauriRuntime(),
): { update: Update | null; notice: Update | null; dismiss: () => void; skip: (version: string) => void; refresh: () => void } {
  const [found, setFound] = useState<Update | null>(null);
  const [put, setPut] = useState(() => read(LATER_KEY));
  const [skipped, setSkipped] = useState(() => read(SKIP_KEY));
  const last = useRef(0);
  const failed = useRef(false);
  const lookRef = useRef<(gap: number) => void>(() => {});
  useEffect(() => {
    if (!on) return;
    let gone = false;
    const look = async (gap: number) => {
      if (Date.now() - last.current < gap) return;
      last.current = Date.now();
      const result = await check().catch(() => null);
      if (gone) return;
      failed.current = !result || result.status === "unavailable";
      if (result?.status === "available") setFound(result);
      else if (result?.status === "upToDate") setFound(null);
    };
    lookRef.current = (gap) => void look(gap);
    // Coming back does not hurry the first look, which waits for the start of Desk to end.
    const back = () => { if (last.current && !document.hidden) void look(SOON_MS); };
    const first = window.setTimeout(() => void look(0), FIRST_MS);
    const again = window.setInterval(() => void look(failed.current ? SOON_MS : EVERY_MS), TICK_MS);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      gone = true;
      window.clearTimeout(first);
      window.clearInterval(again);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [check, on]);
  const version = found?.version;
  const dismiss = useCallback(() => {
    if (!version) return;
    setPut(version);
    write(LATER_KEY, version);
  }, [version]);
  const skip = useCallback((which: string) => {
    setSkipped(which);
    write(SKIP_KEY, which);
  }, []);
  /** Before the person installs: a version found half an hour ago may already have a newer one. */
  const refresh = useCallback(() => lookRef.current(60_000), []);
  const update = found && found.version !== skipped ? found : null;
  return { update, notice: update && update.version !== put ? update : null, dismiss, skip, refresh };
}

export function UpdateNotice({ update, locked, onOpen, onLater }: { update: Update | null; locked: boolean; onOpen: () => void; onLater: () => void }) {
  const t = useT();
  if (!update || locked) return null;
  return (
    <article className="surface" role="status" style={{ padding: "10px 12px", borderRadius: 12, background: "var(--elevated)", border: "1px solid var(--hairline-strong)", boxShadow: "var(--shadow-2xl)", pointerEvents: "auto" }}>
      <strong className="cut">{t("upd.title", { v: update.version })}</strong>
      <div className="muted" style={{ fontSize: 12 }}>{t("upd.notice")}</div>
      <div className="row" style={{ gap: 6, marginTop: 6 }}>
        <button type="button" className="btn-primary btn-sm" onClick={onOpen}>{t("upd.show")}</button>
        <button type="button" className="btn-ghost btn-sm" onClick={onLater}>{t("upd.later")}</button>
      </div>
    </article>
  );
}
