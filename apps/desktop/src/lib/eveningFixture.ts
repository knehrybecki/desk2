import type { EveningView } from "@desk2/protocol";

let view: EveningView | undefined;

/** "Done for today" of the browser preview. `#/…?evening=on|battery|lone` picks how it begins: silent, on battery, with no phone. */
export function eveningFixture(change?: { hour: number; lid: boolean } | "end", hash = typeof window === "undefined" ? "" : window.location.hash): EveningView {
  const which = new URLSearchParams(hash.split("?")[1] ?? "").get("evening") ?? "";
  const until = (hour: number) => {
    const at = new Date();
    if (at.getHours() >= hour) at.setDate(at.getDate() + 1);
    return Math.floor(at.setHours(hour, 0, 0, 0) / 1000);
  };
  const since = Math.floor(Date.now() / 1000);
  view ??= {
    night: which.includes("on") && which !== "lone" ? { since, until: until(7) } : null,
    battery: { percent: 64, charging: !which.includes("battery") },
    lid: false,
    phone: which !== "lone",
  };
  if (change === "end") view = { ...view, night: null, lid: false };
  else if (change) view = { ...view, night: { since: view.night?.since ?? since, until: until(change.hour) }, lid: change.lid };
  return view;
}
