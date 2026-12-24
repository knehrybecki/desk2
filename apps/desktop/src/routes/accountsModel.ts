import type { Account, AccountUsage, AccountUsageProblem } from "@desk2/protocol";
import { deciding } from "../lib/limits";
import type { UsageSample, ApiProvider } from "@/lib/accountDataApi";

export interface QuotaWindow {
  label: "5h" | "7d";
  percent: number;
  resetsAt: number;
  group?: string;
}

export interface AccountRow {
  id: string;
  agent: Account["agent"];
  name: string;
  dir: string;
  builtin: boolean;
  isDefault: boolean;
  apiProvider?: ApiProvider;
  apiModel?: string;
  windows: QuotaWindow[];
  checkedAt?: number;
  problem?: AccountUsageProblem;
  loginCommand?: string;
}

/** "1 h 42 min", "3 d 4 h", "12 min": time left until a unix-seconds reset. */
export function fmtReset(resetsAt: number, nowSec: number): string {
  const left = Math.max(0, Math.round(resetsAt - nowSec));
  const min = Math.floor(left / 60);
  if (min < 1) return "< 1 min";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ${String(min % 60).padStart(2, "0")} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

export function buildAccountRows(accounts: Account[], usage: AccountUsage[]): AccountRow[] {
  const byId = new Map(usage.map((u) => [u.accountId, u]));
  return accounts.map((a) => {
    const read = byId.get(a.id);
    return {
    id: a.id,
    agent: a.agent,
    name: a.name,
    dir: a.dir,
    builtin: a.builtin,
    isDefault: a.isDefault,
    apiProvider: a.apiProvider,
    apiModel: a.apiModel,
    windows: (read?.windows ?? []).map((w) => ({ label: w.label, percent: Math.round(w.usedPercent), resetsAt: w.resetsAt, ...(w.group && { group: w.group }) })),
    ...(read?.checkedAt && { checkedAt: read.checkedAt }),
    ...(read?.problem && { problem: read.problem }),
    ...(read?.loginCommand && { loginCommand: read.loginCommand }),
  };
  });
}

/** The windows that decide whether the account can work, see `deciding`. */
export const decidingOf = (a: Pick<AccountRow, "windows">): QuotaWindow[] => deciding(a.windows, (w) => w.percent);

/** Highest 5h/7d usage of an account (0 without readings). */
export const peak = (a: AccountRow): number => decidingOf(a).reduce((m, w) => Math.max(m, w.percent), 0);

/** Suggest switching new sessions when the default account is >= 70% and a sibling of the same agent has room. */
export function switchAdvice(rows: AccountRow[]): { from: AccountRow; to: AccountRow } | null {
  for (const from of rows.filter((r) => r.isDefault && peak(r) >= 70)) {
    const to = rows
      .filter((r) => r.agent === from.agent && r.id !== from.id && r.windows.length > 0 && peak(r) < peak(from) - 20)
      .sort((a, b) => peak(a) - peak(b))[0];
    if (to) return { from, to };
  }
  return null;
}

export const quotaColor = (percent: number): string =>
  percent >= 90 ? "var(--rose)" : percent >= 70 ? "var(--amber)" : "var(--emerald)";

/**
 * Daily maxima of observed 5h quota only. Missing observations stay missing. `current`: what the card shows now, which
 * the history may not have yet; today's bar never says less.
 */
export function accountWeek(samples: UsageSample[], accountId: string | undefined, now: Date, current?: number) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  const names = [["Pn", "Poniedziałek"], ["Wt", "Wtorek"], ["Śr", "Środa"], ["Cz", "Czwartek"], ["Pt", "Piątek"], ["Sb", "Sobota"], ["Nd", "Niedziela"]];
  return names.map(([label, day], index) => {
    const date = new Date(start); date.setDate(start.getDate() + index);
    const end = new Date(date); end.setDate(date.getDate() + 1);
    const values = samples.filter(s => s.accountId === accountId && s.label === "5h"
      && s.recordedAt >= date.getTime() / 1000 && s.recordedAt < end.getTime() / 1000
      && s.recordedAt <= now.getTime() / 1000 && Number.isFinite(s.usedPercent) && s.usedPercent >= 0 && s.usedPercent <= 100)
      .map(s => s.usedPercent);
    if (current !== undefined && date <= now && now < end) values.push(current);
    return { label, day, value: values.length ? Math.round(Math.max(...values)) : null };
  });
}
