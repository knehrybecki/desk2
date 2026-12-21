import type { Layout } from "@desk2/protocol";
import type { LiveSession } from "./liveSession";

type ComputerSettings = Pick<Layout, "computerUse" | "computerAsk" | "computerPause">;

/** Missing settings never grant computer access. Tightening policy affects the running session. */
export function computerPolicy(layout: ComputerSettings | null | undefined) {
  return {
    enabled: layout?.computerUse === true,
    ask: layout?.computerAsk !== false,
    takeover: layout?.computerPause !== false,
  };
}

export function syncComputerPolicy(
  session: Pick<LiveSession, "active" | "updateOptions">,
  layout: ComputerSettings | null | undefined,
  stop: () => void,
) {
  const policy = computerPolicy(layout);
  if (!policy.enabled) {
    if (session.active) stop();
    return;
  }
  session.updateOptions({ ask: policy.ask, takeover: policy.takeover });
}
