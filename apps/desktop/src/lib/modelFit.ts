import type { BotModelOption } from "@/routes/automationsModel";
import type { RoutingSize } from "./routing";
import { matchModelBenchmark, type ModelBenchmark, type ModelBenchmarksSnapshot } from "./modelBenchmarks";

const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
/**
 * How good a model has to be next to the best one of its agent, by the size of the task: among those the cheapest is
 * taken. A rule of thumb, like the weights of Auto.
 */
const ENOUGH: Record<RoutingSize, number> = { small: 0.75, medium: 0.85, large: 1 };

/** What is known of a model, with where it comes from. Null: not known, never a guess. */
export interface ModelRate {
  model: string;
  name: string;
  effort: string | null;
  intelligence: number | null;
  window: number | null;
  priceIn: number | null;
  priceOut: number | null;
  source: string;
  /** When the data was read, in ms. Null: the data that came with Desk. */
  at: number | null;
}

/** The wanted level, or the nearest one that the model has: a higher one first. */
export function nearestEffort(efforts: readonly string[], wanted: string): string | null {
  if (efforts.includes(wanted)) return wanted;
  return efforts.find((e) => EFFORTS.indexOf(e) >= EFFORTS.indexOf(wanted)) ?? efforts.at(-1) ?? null;
}

export function rateOf(model: BotModelOption, effort: string, known: ModelBenchmarksSnapshot): ModelRate {
  const level = nearestEffort(model.efforts, effort);
  const bench = matchModelBenchmark(model, level, known.models);
  return {
    model: model.id, name: model.name, effort: level, intelligence: bench?.intelligenceIndex ?? null,
    window: bench?.contextWindowTokens ?? null, priceIn: bench?.price1mInput ?? null, priceOut: bench?.price1mOutput ?? null,
    source: "Artificial Analysis", at: known.fetchedAtMs || null,
  };
}

/** A rule of Auto may name only the agent. Its model is then the cheapest that is good enough for the size of the task. */
export function pickModel(models: readonly BotModelOption[], effort: string, size: RoutingSize, known: readonly ModelBenchmark[]): BotModelOption | undefined {
  const rows = models.flatMap((model) => {
    const bench = matchModelBenchmark(model, nearestEffort(model.efforts, effort), known);
    return bench?.intelligenceIndex != null && bench.costPerTaskUsd != null ? [{ model, good: bench.intelligenceIndex, cost: bench.costPerTaskUsd }] : [];
  });
  const best = Math.max(...rows.map((r) => r.good));
  return rows.filter((r) => r.good >= best * ENOUGH[size]).sort((a, b) => a.cost - b.cost)[0]?.model;
}
