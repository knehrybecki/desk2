import { useCallback, useEffect, useRef, useState } from "react";
import type { Update, UpdateCheckResult } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { useT } from "@/state/prefs";

const FIRST_MS = 15_000;
const EVERY_MS = 6 * 60 * 60_000;
const LATER_KEY = "desk.update-later";

const later = () => { try { return localStorage.getItem(LATER_KEY); } catch { return null; } };

/**
 * Looks for a new version by itself: soon after the start, then every six hours, also after the computer slept.
 * It only tells; nothing is downloaded before the person asks. No network or no answer is not worth a word here.
 */
export function useUpdateNotice(
  check: () => Promise<UpdateCheckResult> = api.updateCheck,
  on = isTauriRuntime(),
): { update: Update | null; notice: Update | null; dismiss: () => void } {
  const [update, setUpdate] = useState<Update | null>(null);
  const [put, setPut] = useState(later);
  const last = useRef(0);
  useEffect(() => {
    if (!on) return;
    let gone = false;
    const look = async () => {
      if (Date.now() - last.current < EVERY_MS) return;
      last.current = Date.now();
      const found = await check().catch(() => null);
      if (gone || !found) return;
      if (found.status === "available") setUpdate(found);
      else if (found.status === "upToDate") setUpdate(null);
      // Tried again at the next chance, e.g. when the network is back.
      else last.current = Date.now() - EVERY_MS + 30 * 60_000;
    };
    const first = window.setTimeout(() => void look(), FIRST_MS);
    const again = window.setInterval(() => void look(), 10 * 60_000);
    return () => { gone = true; window.clearTimeout(first); window.clearInterval(again); };
  }, [check, on]);
  const version = update?.version;
  const dismiss = useCallback(() => {
    if (!version) return;
    setPut(version);
    try { localStorage.setItem(LATER_KEY, version); } catch { /* it comes back after a restart */ }
  }, [version]);
  return { update, notice: update && update.version !== put ? update : null, dismiss };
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
