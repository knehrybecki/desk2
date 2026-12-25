import type { Account } from "@desk2/protocol";
import type { UsageSample } from "./accountDataApi";

const MINUTE = 60_000;
/** The pace is that of the last two hours. */
const PACE_MS = 120 * MINUTE;
/** Fewer readings, or readings closer together, say nothing about a pace. */
const MIN_SAMPLES = 3, MIN_SPAN_MS = 30 * MINUTE;
/** An account that was not read for so long may be anywhere by now. */
const STALE_MS = 45 * MINUTE;
/** Two readings of one window may differ a little in when it renews, in seconds. */
const SAME_WINDOW_S = 600;

/** When an account runs out at its pace now, and when it is full again. Unix ms. */
export interface RunsOut { at: number; renews: number }

/** Null: too little is known, it does not get fuller, or it renews before it is used up. */
export function runsOut(samples: readonly UsageSample[], account: string, now: number): RunsOut | null {
  const own = samples.filter((s) => s.accountId === account && now - s.recordedAt * 1000 <= PACE_MS).sort((a, b) => a.recordedAt - b.recordedAt);
  const found = [...new Set(own.map((s) => s.label))].flatMap((label): RunsOut[] => {
    const all = own.filter((s) => s.label === label);
    const last = all.at(-1)!;
    const same = all.filter((s) => Math.abs(s.resetsAt - last.resetsAt) <= SAME_WINDOW_S);
    const span = (last.recordedAt - same[0].recordedAt) * 1000;
    const grown = last.usedPercent - same[0].usedPercent;
    if (same.length < MIN_SAMPLES || span < MIN_SPAN_MS || grown <= 0 || now - last.recordedAt * 1000 > STALE_MS) return [];
    const at = Math.max(now, last.recordedAt * 1000 + ((100 - last.usedPercent) / grown) * span);
    const renews = last.resetsAt * 1000;
    return at < renews ? [{ at, renews }] : [];
  });
  return found.sort((a, b) => a.at - b.at)[0] ?? null;
}

/** "About" is said to the nearest ten minutes. */
export const about = (at: number) => Math.round(at / (10 * MINUTE)) * 10 * MINUTE;

export interface Room { id: string; left: number }

/**
 * The account of the same agent with the most known room. The same accounts as those Desk takes by itself: signed in by
 * a plan, not paid by a key, with a reading. One that runs out this night too is no way out.
 */
export function roomiest(accounts: readonly Account[], limits: readonly Room[], from: string, spentTonight: ReadonlySet<string>): Room | null {
  const agent = accounts.find((a) => a.id === from)?.agent;
  return limits
    .filter((l) => l.id !== from && l.left >= 1 && !spentTonight.has(l.id) && accounts.some((a) => a.id === l.id && a.agent === agent && !a.apiProvider))
    .sort((a, b) => b.left - a.left)[0] ?? null;
}
