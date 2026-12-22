import { Unplug } from "lucide-react";
import { useT } from "@/state/prefs";
import "./links.css";

const LOCAL = /^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i;

/** In place of the blank view the engine leaves when an address does not answer. */
export function PageFailed({ url, onRetry }: { url: string; onRetry: () => void }) {
  const t = useT();
  return (
    <div className="page-failed" role="alert">
      <Unplug size={22} aria-hidden="true" />
      <h2>{t("link.pageFailed")}</h2>
      <p className="mono">{url}</p>
      <p>{t(LOCAL.test(url) ? "link.pageFailedLocal" : "link.pageFailedHint")}</p>
      <button type="button" className="btn-ghost btn-sm" onClick={onRetry}>{t("link.retry")}</button>
    </div>
  );
}
