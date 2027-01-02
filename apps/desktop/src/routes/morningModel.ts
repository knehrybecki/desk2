import type { EveningMorning, EveningStep, FlowMeasureOutcome, FlowMeasureRound, MorningMeasureReport, Notice } from "@desk2/protocol";
import { answersOf } from "@/lib/notices";
import { cardOf, picksOf, type ApprovalCard, type Asked, type QuestionCard } from "./startQuestions";

/** An ordinary question with one recommended answer. `pick`: which of its options. */
export interface Usual { card: QuestionCard; pick: number }
/** A consent: never answered together with others. */
export interface Apart { n: Notice; card: ApprovalCard | QuestionCard | null }

export interface Decisions {
  usual: Usual[];
  apart: Apart[];
  /** The agent recommends nothing. */
  open: QuestionCard[];
  /** Desk cannot answer it here: a terminal, several questions at once, a mockup, a workflow. */
  inside: Notice[];
}

/** What waits for the owner, by how it is answered. */
export function decisionsOf(waits: readonly Notice[], asked: Asked): Decisions {
  const out: Decisions = { usual: [], apart: [], open: [], inside: [] };
  for (const n of waits) {
    const card = cardOf(n, asked);
    if (card?.kind === "question" && !card.consent) {
      const pick = picksOf([card])[card.id];
      if (pick === undefined) out.open.push(card);
      else out.usual.push({ card, pick: Number(pick) });
    } else if (card || (answersOf(n).deny && !(n.via === "chat" && asked(n)))) out.apart.push({ n, card });
    else out.inside.push(n);
  }
  return out;
}
export const countOf = (d: Decisions) => d.usual.length + d.apart.length + d.open.length + d.inside.length;

/** Work that stands: what nobody has read yet, and what was read this morning and still stands. The oldest first. */
export function stoppedOf(rows: readonly Notice[], since: number): Notice[] {
  return rows.filter((n) => n.kind === "failed" && (n.part === "waiting" || (n.stands && n.at >= since))).sort((a, b) => a.at - b.at);
}

export type Result = EveningMorning["results"][number];
/** What has finished, one row for each conversation, the newest first. Reading it takes nothing away. */
export function doneOf(results: readonly Result[], finished: readonly Notice[]): Result[] {
  const all = [...finished, ...results].sort((a, b) => b.at - a.at);
  return all.filter((n, i) => all.findIndex((x) => x.chat === n.chat) === i);
}

export type AutoDecisionStep = Extract<EveningStep, { is: "autoDecision" }>;
export function autoDecisionsOf(steps: readonly EveningStep[]): AutoDecisionStep[] {
  return steps.filter((s): s is AutoDecisionStep => s.is === "autoDecision");
}

export type Moved = Exclude<EveningStep, { is: "said" } | { is: "autoDecision" }>;
export interface WentOn { chat: string; name: string; agent: string; project: string; steps: Moved[] }
/** What Desk did by itself, by conversation. Tests that wait for the owner stand among what has stopped, not here. */
export function wentOn(steps: readonly EveningStep[], stopped: readonly Notice[]): WentOn[] {
  const out = new Map<string, WentOn>();
  for (const s of steps) {
    if (s.is === "said" || s.is === "autoDecision" || (s.is === "tests" && stopped.some((n) => n.chat === s.chat && n.request.split("\n").at(-1) === s.branch))) continue;
    const { chat, name, agent, project } = s;
    out.set(chat, { chat, name, agent, project, steps: [...(out.get(chat)?.steps ?? []), s] });
  }
  return [...out.values()];
}

/** About how long it takes, in minutes: the ordinary ones go with one press, and so do all that have stopped. */
export const minutesOf = (d: Decisions, stopped: number) =>
  Number(d.usual.length > 0) + d.apart.length + d.open.length + d.inside.length + Number(stopped > 0);

/** An answer that has left this page. `undone`: its agent was told to stop and to ask again. */
export interface Sent { id: string; chat: string; name: string; question: string; answer: string; undone?: boolean }
/** Taken together with one press (`all`), or one by one. */
export interface Batch { all: boolean; items: Sent[] }

const KEY = "desk2.morning.sent";
type Kept = Pick<Storage, "getItem" | "setItem">;

/** The answers of this morning, kept so that they can be taken back after a restart too. */
export function readSent(since: number, store: Kept | null): Batch[] {
  try {
    const kept = JSON.parse(store?.getItem(KEY) ?? "null") as { since: number; batches: Batch[] } | null;
    return kept?.since === since && Array.isArray(kept.batches) ? kept.batches : [];
  } catch {
    return [];
  }
}
export function keepSent(since: number, batches: readonly Batch[], store: Kept | null) {
  try { store?.setItem(KEY, JSON.stringify({ since, batches })); } catch { /* It is there until the page goes. */ }
}

/** Answers given one by one make one group. */
export const withSent = (batches: readonly Batch[], all: boolean, items: Sent[]): Batch[] => {
  if (!items.length) return [...batches];
  const own = all ? -1 : batches.findIndex((b) => !b.all && b.items.every((x) => !x.undone));
  return own < 0 ? [...batches, { all, items }] : batches.map((b, i) => (i === own ? { ...b, items: [...b.items, ...items] } : b));
};

/** Top N kept rounds ordered by largest positive improvement delta. */
export function bestMeasureRounds(report: MorningMeasureReport, limit = 3): FlowMeasureRound[] {
  return report.rounds
    .filter((r) => r.outcome === "kept")
    .sort((a, b) => (b.delta ?? 0) - (a.delta ?? 0))
    .slice(0, limit);
}

/** Counts of kept vs rejected rounds in a measured nightly report. */
export function measureCounts(report: MorningMeasureReport): { total: number; kept: number; rejected: number } {
  const kept = report.rounds.filter((r) => r.outcome === "kept").length;
  return { total: report.rounds.length, kept, rejected: report.rounds.length - kept };
}

/** Percentage improvement from base to final (positive = improved in configured direction). */
export function measureDeltaPercent(report: MorningMeasureReport): number | null {
  if (report.base === 0) return null;
  const diff = report.direction === "less" ? report.base - report.final : report.final - report.base;
  return (diff / Math.abs(report.base)) * 100;
}

/** Human-readable Polish label for each round outcome (pass through `tr`). */
export function measureOutcomeLabel(outcome: FlowMeasureOutcome): string {
  switch (outcome) {
    case "kept": return "Zostawiona";
    case "worse": return "gorszy wynik";
    case "noise": return "w granicy szumu";
    case "tests_failed": return "testy nie przeszły";
    case "touched_measure_file": return "agent dotknął pliku pomiaru";
    case "measure_error": return "błąd pomiaru";
  }
}
