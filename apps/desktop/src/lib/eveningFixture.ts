import type { EveningMove, EveningStartOptions, EveningView } from "@desk2/protocol";
import type { UsageSample } from "./accountDataApi";
import { morningFixture } from "./morningFixture";

let view: EveningView | undefined;

const asks = (hash = typeof window === "undefined" ? "" : window.location.hash) => new URLSearchParams(hash.split("?")[1] ?? "").get("evening") ?? "";

/** "Done for today" of the browser preview. `#/…?evening=on|battery|lone|limit` picks how it begins: silent, on battery, with no phone, with an account that runs out; `morning…`: see `morningFixture`. */
export function eveningFixture(change?: ({ hour: number; lid: boolean; moves?: EveningMove[] } & EveningStartOptions) | "end", hash?: string): EveningView {
  const which = asks(hash);
  const until = (hour: number) => {
    const at = new Date();
    if (at.getHours() >= hour) at.setDate(at.getDate() + 1);
    return Math.floor(at.setHours(hour, 0, 0, 0) / 1000);
  };
  const since = Math.floor(Date.now() / 1000);
  view ??= {
    night: /^on\b/.test(which) && which !== "lone" ? { since, until: until(7), mode: "night", moves: [] } : null,
    battery: { percent: 64, charging: !which.includes("battery") },
    lid: false,
    phone: which !== "lone",
    morning: morningFixture(which),
  };
  if (change === "end") view = { ...view, night: null, lid: false };
  else if (change) {
    const mode = change.mode ?? (change.durationMin ? (change.durationMin === 60 ? "hour" : "hours") : "night");
    const endAt = change.durationMin ? since + change.durationMin * 60 : until(change.hour);
    view = {
      ...view,
      morning: undefined,
      night: { since: view.night?.since ?? since, until: endAt, mode, moves: [...(view.night?.moves ?? []), ...(change.moves ?? [])] },
      lid: change.lid,
    };
  }
  return view;
}

/** With `limit` the first account of Claude is used up in about three hours, and renews three hours later. */
export function usageFixture(hash?: string): UsageSample[] {
  if (asks(hash) !== "limit") return [];
  const now = Math.floor(Date.now() / 1000);
  return [[120, 10], [60, 32], [0, 55]].map(([ago, usedPercent]) => ({ accountId: "claude-default", agent: "claude", label: "5h", recordedAt: now - ago * 60, usedPercent, resetsAt: now + 5 * 3600 }));
}

/** The windows of the accounts in the browser preview, up to the numbers of `accountsUsage`. */
export function windowsFixture(): UsageSample[] {
  const now = Math.floor(Date.now() / 1000);
  const week = { label: "7d", length: 7 * 86_400, left: 259_200 }, five = { label: "5h", length: 5 * 3600 };
  const windows: { account: string; group?: string; label: string; length: number; left: number; used: number[] }[] = [
    { account: "claude-default", ...week, used: [0, 2, 4, 4, 11, 11, 19, 20, 26] },
    { account: "claude-default", group: "Fable", ...week, used: [0, 8, 11, 11, 30, 30, 50, 51, 68] },
    { account: "claude-2", ...week, used: [0, 0, 1, 2, 3, 3, 3, 4, 6] },
    { account: "claude-default", ...five, left: 6120, used: [0, 12, 30, 44, 58, 62, 66, 69, 72] },
    { account: "claude-2", ...five, left: 11_880, used: [0, 2, 2, 5, 9] },
    { account: "codex-default", ...five, left: 8100, used: [0, 4, 9, 9, 17, 26] },
  ];
  return windows.flatMap(({ account, group, label, length, left, used }) => used.map((usedPercent, i) => ({
    accountId: account, agent: account.split("-")[0], label, usedPercent, resetsAt: now + left, ...(group && { group }),
    recordedAt: Math.floor(now + left - length + 60 + (i * (length - left)) / used.length),
  })));
}
