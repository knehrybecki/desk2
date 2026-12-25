import type { EveningMove, EveningView } from "@desk2/protocol";
import type { UsageSample } from "./accountDataApi";
import { morningFixture } from "./morningFixture";

let view: EveningView | undefined;

const asks = (hash = typeof window === "undefined" ? "" : window.location.hash) => new URLSearchParams(hash.split("?")[1] ?? "").get("evening") ?? "";

/** "Done for today" of the browser preview. `#/…?evening=on|battery|lone|limit` picks how it begins: silent, on battery, with no phone, with an account that runs out; `morning…`: see `morningFixture`. */
export function eveningFixture(change?: { hour: number; lid: boolean; moves?: EveningMove[] } | "end", hash?: string): EveningView {
  const which = asks(hash);
  const until = (hour: number) => {
    const at = new Date();
    if (at.getHours() >= hour) at.setDate(at.getDate() + 1);
    return Math.floor(at.setHours(hour, 0, 0, 0) / 1000);
  };
  const since = Math.floor(Date.now() / 1000);
  view ??= {
    night: /^on\b/.test(which) && which !== "lone" ? { since, until: until(7), moves: [] } : null,
    battery: { percent: 64, charging: !which.includes("battery") },
    lid: false,
    phone: which !== "lone",
    morning: morningFixture(which),
  };
  if (change === "end") view = { ...view, night: null, lid: false };
  else if (change) view = { ...view, morning: undefined, night: { since: view.night?.since ?? since, until: until(change.hour), moves: [...(view.night?.moves ?? []), ...(change.moves ?? [])] }, lid: change.lid };
  return view;
}

/** With `limit` the first account of Claude is used up in about three hours, and renews three hours later. */
export function usageFixture(hash?: string): UsageSample[] {
  if (asks(hash) !== "limit") return [];
  const now = Math.floor(Date.now() / 1000);
  return [[120, 10], [60, 32], [0, 55]].map(([ago, usedPercent]) => ({ accountId: "claude-default", agent: "claude", label: "5h", recordedAt: now - ago * 60, usedPercent, resetsAt: now + 5 * 3600 }));
}
