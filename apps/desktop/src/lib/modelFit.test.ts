import { expect, it } from "vitest";
import type { BotModelOption } from "@/routes/automationsModel";
import { FALLBACK_BENCHMARKS_SNAPSHOT, type ModelBenchmark } from "./modelBenchmarks";
import { nearestEffort, pickModel, rateOf } from "./modelFit";

const row = (id: string, efforts = ["low", "high"]): BotModelOption => ({ id, name: id, agent: "codex", efforts });
const bench = (name: string, effort: string, intelligenceIndex: number | null, costPerTaskUsd: number | null): ModelBenchmark => ({
  slug: `${name}-${effort}`, releaseSlug: name, releaseName: name, name: `${name} (${effort})`, shortName: `${name} (${effort})`, creator: "OpenAI",
  intelligenceIndex, costPerTaskUsd, price1mInput: 1, price1mOutput: 5, contextWindowTokens: 400_000,
});
const known = [
  bench("gpt-6-astra", "low", 40, 0.9), bench("gpt-6-astra", "high", 60, 4), bench("gpt-6-sol", "low", 35, 0.3), bench("gpt-6-sol", "high", 50, 1),
  bench("gpt-6-luna", "low", 9, 0.01), bench("gpt-6-luna", "high", 18, 0.1),
];
const models = ["gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6-secret"].map((id) => row(id));

it("takes the cheapest model that is good enough for a small task, and the strongest for a big one", () => {
  expect(pickModel(models, "low", "small", known)?.id).toBe("gpt-6-sol");
  expect(pickModel(models, "high", "large", known)?.id).toBe("gpt-6-astra");
  // Nothing is known of any: the agent's own default stays.
  expect(pickModel([row("gpt-6-secret")], "low", "small", known)).toBeUndefined();
  expect(pickModel(models, "low", "small", [])).toBeUndefined();
});

it("tells the price and the window with their source, and nothing where nothing is known", () => {
  const data = { ...FALLBACK_BENCHMARKS_SNAPSHOT, models: known, fetchedAtMs: 7 };
  expect(rateOf(row("gpt-6-sol"), "low", data)).toEqual({
    model: "gpt-6-sol", name: "gpt-6-sol", effort: "low", intelligence: 35, window: 400_000, priceIn: 1, priceOut: 5, source: "Artificial Analysis", at: 7,
  });
  expect(rateOf(row("gpt-6-secret", []), "low", { ...data, fetchedAtMs: 0 })).toMatchObject({ effort: null, intelligence: null, window: null, priceIn: null, at: null });
});

it("finds the nearest effort, a higher one first", () => {
  expect([nearestEffort(["medium", "high"], "low"), nearestEffort(["low", "medium"], "max"), nearestEffort([], "low")]).toEqual(["medium", "medium", null]);
});
