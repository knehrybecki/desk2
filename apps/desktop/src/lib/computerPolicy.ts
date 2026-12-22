import type { Layout } from "@desk2/protocol";
import type { LiveSession } from "./liveSession";
import type { ClickApprovalMode } from "./voiceDefaults";

type ComputerSettings = Pick<Layout, "computerUse" | "computerPause"> & Partial<Pick<Layout, "computerAsk">>;

/**
 * Missing settings never grant computer access. `approval` ("Zgody klikania") alone decides which actions Desk asks
 * about; computerAsk is about agents that read and scroll the screen, so it has no say here.
 */
export function computerPolicy(layout: ComputerSettings | null | undefined, approval: ClickApprovalMode) {
  return {
    enabled: layout?.computerUse === true,
    takeover: layout?.computerPause !== false,
    free: approval === "free",
    freeClicks: approval === "safe",
    preview: approval === "dry-run",
  };
}

/** Tightening policy affects the running session. */
export function syncComputerPolicy(
  session: Pick<LiveSession, "active" | "updateOptions">,
  layout: ComputerSettings | null | undefined,
  approval: ClickApprovalMode,
  stop: () => void,
) {
  const { enabled, ...options } = computerPolicy(layout, approval);
  if (!enabled) {
    if (session.active) stop();
    return;
  }
  session.updateOptions(options);
}
