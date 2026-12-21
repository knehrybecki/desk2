// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  FALLBACK_BENCHMARKS,
  MODEL_SORT_STORAGE_KEY,
  benchmarkValueScore,
  formatBenchmarksFreshness,
  formatCostPerTask,
  formatIntelligence,
  loadModelSortMode,
  matchModelBenchmark,
  saveModelSortMode,
  sortCatalogRows,
  type ModelBenchmark,
} from "./modelBenchmarks";

const SAMPLE_BENCHMARKS: ModelBenchmark[] = [
  {
    slug: "claude-opus-5-6-max",
    releaseSlug: "claude-opus-5-6",
    releaseName: "Claude Opus 5.6",
    name: "Claude Opus 5.6 (Max)",
    shortName: "Claude Opus 5.6 (max)",
    creator: "Anthropic",
    intelligenceIndex: 61.8,
    costPerTaskUsd: 2.85,
    price1mInput: 4,
    price1mOutput: 20,
    contextWindowTokens: 1_000_000,
  },
  {
    slug: "claude-opus-5-6-medium",
    releaseSlug: "claude-opus-5-6",
    releaseName: "Claude Opus 5.6",
    name: "Claude Opus 5.6 (Medium, Default Fallback)",
    shortName: "Claude Opus 5.6 (medium)",
    creator: "Anthropic",
    intelligenceIndex: 58.91,
    costPerTaskUsd: 1.58,
    price1mInput: 4,
    price1mOutput: 20,
    contextWindowTokens: 1_000_000,
  },
  {
    slug: "claude-sonnet-5-5-high",
    releaseSlug: "claude-sonnet-5-5",
    releaseName: "Claude Sonnet 5.5",
    name: "Claude Sonnet 5.5 (High)",
    shortName: "Claude Sonnet 5.5 (high)",
    creator: "Anthropic",
    intelligenceIndex: 54.0,
    costPerTaskUsd: 0.60,
    price1mInput: 3,
    price1mOutput: 15,
    contextWindowTokens: 1_000_000,
  },
  {
    slug: "claude-haiku-5-5",
    releaseSlug: "claude-haiku-5-5",
    releaseName: "Claude Haiku 5.5",
    name: "Claude Haiku 5.5",
    shortName: "Claude Haiku 5.5",
    creator: "Anthropic",
    intelligenceIndex: 44.0,
    costPerTaskUsd: 0.08,
    price1mInput: 0.8,
    price1mOutput: 4,
    contextWindowTokens: 200_000,
  },
  {
    slug: "gpt-6-3-astra-xhigh",
    releaseSlug: "gpt-6-3-astra",
    releaseName: "GPT-6.3-Astra",
    name: "GPT-6.3-Astra (xhigh)",
    shortName: "GPT-6.3-Astra (xhigh)",
    creator: "OpenAI",
    intelligenceIndex: 62.4,
    costPerTaskUsd: 1.72,
    price1mInput: 2.5,
    price1mOutput: 15,
    contextWindowTokens: 400_000,
  },
  {
    slug: "gpt-6-3-astra-medium",
    releaseSlug: "gpt-6-3-astra",
    releaseName: "GPT-6.3-Astra",
    name: "GPT-6.3-Astra (Medium, Default)",
    shortName: "GPT-6.3-Astra (medium)",
    creator: "OpenAI",
    intelligenceIndex: 57.9,
    costPerTaskUsd: 0.76,
    price1mInput: 2.5,
    price1mOutput: 15,
    contextWindowTokens: 400_000,
  },
  {
    slug: "gpt-6-1-terra-high",
    releaseSlug: "gpt-6-1-terra",
    releaseName: "GPT-6.1 Terra",
    name: "GPT-6.1 Terra (High)",
    shortName: "GPT-6.1 Terra (high)",
    creator: "OpenAI",
    intelligenceIndex: 55.4,
    costPerTaskUsd: 0.58,
    price1mInput: 1.75,
    price1mOutput: 10.5,
    contextWindowTokens: 400_000,
  },
  {
    slug: "gemini-neon-high",
    releaseSlug: "gemini-neon",
    releaseName: "Gemini Neon",
    name: "Gemini Neon (High)",
    shortName: "Gemini Neon (high)",
    creator: "Google",
    intelligenceIndex: 59.5,
    costPerTaskUsd: 0.78,
    price1mInput: 2,
    price1mOutput: 12,
    contextWindowTokens: 1_000_000,
  },
  {
    slug: "gemini-neon-medium",
    releaseSlug: "gemini-neon",
    releaseName: "Gemini Neon",
    name: "Gemini Neon (Medium)",
    shortName: "Gemini Neon (medium)",
    creator: "Google",
    intelligenceIndex: 56.8,
    costPerTaskUsd: 0.45,
    price1mInput: 2,
    price1mOutput: 12,
    contextWindowTokens: 1_000_000,
  },
];

describe("modelBenchmarks", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("matches Desk models across Anthropic, OpenAI, and Gemini preferring active effort", () => {
    const opusMed = matchModelBenchmark(
      { id: "claude-opus-5-6", name: "Opus 5.6", agent: "claude" },
      "medium",
      SAMPLE_BENCHMARKS,
    );
    expect(opusMed?.slug).toBe("claude-opus-5-6-medium");

    const opusMax = matchModelBenchmark(
      { id: "claude-opus-5-6", name: "Opus 5.6", agent: "claude" },
      "max",
      SAMPLE_BENCHMARKS,
    );
    expect(opusMax?.slug).toBe("claude-opus-5-6-max");

    // Dated Anthropic IDs and 1M context tags still match cleanly
    const datedOpus = matchModelBenchmark(
      { id: "claude-opus-5-6-20260401[1m]", name: "Claude Opus 5.6 (1M context)", agent: "claude" },
      "medium",
      SAMPLE_BENCHMARKS,
    );
    expect(datedOpus?.slug).toBe("claude-opus-5-6-medium");

    // Codex models match effort variants and dot/space formatting
    const astraXhigh = matchModelBenchmark(
      { id: "gpt-6.3-astra", name: "GPT-6.3-Astra", agent: "codex" },
      "xhigh",
      SAMPLE_BENCHMARKS,
    );
    expect(astraXhigh?.slug).toBe("gpt-6-3-astra-xhigh");

    const terra = matchModelBenchmark(
      { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", agent: "codex" },
      "medium",
      SAMPLE_BENCHMARKS,
    );
    expect(terra?.slug).toBe("gpt-6-1-terra-high");

    // Gemini / Antigravity models with embedded effort honor the embedded effort
    const neonHigh = matchModelBenchmark(
      { id: "gemini-neon-high", name: "Gemini Neon (High)", agent: "gemini" },
      "medium",
      SAMPLE_BENCHMARKS,
    );
    expect(neonHigh?.slug).toBe("gemini-neon-high");

    // Live AA release names like `Gemini 4 Neon` / `Gemini 4 Carbon` / `Gemini 4 Hydrogen` match Desk's `Gemini Neon (High)` etc.
    expect(
      matchModelBenchmark({ id: "gemini-neon", name: "Gemini Neon (High)", agent: "gemini" }, null, FALLBACK_BENCHMARKS)?.slug,
    ).toBe("gemini-4-neon-high");
    expect(
      matchModelBenchmark({ id: "gemini-carbon", name: "Gemini Carbon (Medium)", agent: "gemini" }, null, FALLBACK_BENCHMARKS)?.slug,
    ).toBe("gemini-4-carbon-medium");
    expect(
      matchModelBenchmark({ id: "gemini-hydrogen", name: "Gemini Hydrogen (High)", agent: "gemini" }, null, FALLBACK_BENCHMARKS)?.slug,
    ).toBe("gemini-4-hydrogen-high");
    expect(
      matchModelBenchmark({ id: "gemini-helium", name: "Gemini Helium (High)", agent: "gemini" }, null, FALLBACK_BENCHMARKS)?.slug,
    ).toBe("gemini-helium-high");
  });

  it("never cross-matches mismatched versions or generic placeholders", () => {
    // Opus 5.5 must NOT falsely match Opus 5.6 when only 5.6 is in SAMPLE_BENCHMARKS
    const opus55 = matchModelBenchmark(
      { id: "opus", name: "Opus 5.5", agent: "claude" },
      "high",
      SAMPLE_BENCHMARKS,
    );
    expect(opus55).toBeNull();

    // Generic placeholders return null
    expect(
      matchModelBenchmark({ id: "", name: "Antigravity (domyślny)", agent: "gemini" }, null, FALLBACK_BENCHMARKS),
    ).toBeNull();
    expect(
      matchModelBenchmark({ id: "", name: "Lokalny (OpenCode)", agent: "opencode" }, null, FALLBACK_BENCHMARKS),
    ).toBeNull();

    // Strict version guard against live FALLBACK_BENCHMARKS: 5.5 never cross-matches 5.6
    expect(
      matchModelBenchmark({ id: "opus", name: "Opus 5.5", agent: "claude" }, "high", FALLBACK_BENCHMARKS),
    ).toBeNull();
    expect(
      matchModelBenchmark({ id: "sonnet", name: "Sonnet 5.5", agent: "claude" }, "high", FALLBACK_BENCHMARKS),
    ).toBeNull();
  });

  it("ships all 93 exact live Artificial Analysis fallback models and resolves effort variants accurately", () => {
    expect(FALLBACK_BENCHMARKS).toHaveLength(93);

    const opusMax = matchModelBenchmark({ id: "claude-opus-5-6", name: "Claude Opus 5.6", agent: "claude" }, "max", FALLBACK_BENCHMARKS);
    expect(opusMax?.intelligenceIndex).toBe(64.82);
    expect(formatCostPerTask(opusMax?.costPerTaskUsd)).toBe("$11.37/task");

    const opusHigh = matchModelBenchmark({ id: "claude-opus-5-6", name: "Claude Opus 5.6", agent: "claude" }, "high", FALLBACK_BENCHMARKS);
    expect(opusHigh?.intelligenceIndex).toBe(61.2);
    expect(formatCostPerTask(opusHigh?.costPerTaskUsd)).toBe("$2.12/task");

    const opusMed = matchModelBenchmark({ id: "claude-opus-5-6", name: "Claude Opus 5.6", agent: "claude" }, "medium", FALLBACK_BENCHMARKS);
    expect(opusMed?.intelligenceIndex).toBe(58.91);
    expect(formatCostPerTask(opusMed?.costPerTaskUsd)).toBe("$1.58/task");

    const opusLow = matchModelBenchmark({ id: "claude-opus-5-6", name: "Claude Opus 5.6", agent: "claude" }, "low", FALLBACK_BENCHMARKS);
    expect(opusLow?.intelligenceIndex).toBe(58.71);
    expect(formatCostPerTask(opusLow?.costPerTaskUsd)).toBe("$1.42/task");

    const fableMax = matchModelBenchmark({ id: "claude-fable-5-2", name: "Claude Fable 5.2", agent: "claude" }, "max", FALLBACK_BENCHMARKS);
    expect(fableMax?.intelligenceIndex).toBe(61.62);
    expect(formatCostPerTask(fableMax?.costPerTaskUsd)).toBe("$32.63/task");

    const haikuHigh = matchModelBenchmark({ id: "claude-haiku-5-5", name: "Claude Haiku 5.5", agent: "claude" }, "high", FALLBACK_BENCHMARKS);
    expect(haikuHigh?.intelligenceIndex).toBe(26.26);
    expect(formatCostPerTask(haikuHigh?.costPerTaskUsd)).toBe("$0.84/task");

    const astraMax = matchModelBenchmark({ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", agent: "codex" }, "max", FALLBACK_BENCHMARKS);
    expect(astraMax?.intelligenceIndex).toBe(61.46);
    expect(formatCostPerTask(astraMax?.costPerTaskUsd)).toBe("$8.06/task");

    const astraXhigh = matchModelBenchmark({ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", agent: "codex" }, "xhigh", FALLBACK_BENCHMARKS);
    expect(astraXhigh?.intelligenceIndex).toBe(58.93);
    expect(formatCostPerTask(astraXhigh?.costPerTaskUsd)).toBe("$3.37/task");

    const astraHigh = matchModelBenchmark({ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", agent: "codex" }, "high", FALLBACK_BENCHMARKS);
    expect(astraHigh?.intelligenceIndex).toBe(57.64);
    expect(formatCostPerTask(astraHigh?.costPerTaskUsd)).toBe("$2.39/task");

    const astraMed = matchModelBenchmark({ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", agent: "codex" }, "medium", FALLBACK_BENCHMARKS);
    expect(astraMed?.intelligenceIndex).toBe(53.68);
    expect(formatCostPerTask(astraMed?.costPerTaskUsd)).toBe("$1.20/task");

    const neonXhigh = matchModelBenchmark({ id: "gemini-neon", name: "Gemini Neon (XHigh)", agent: "gemini" }, null, FALLBACK_BENCHMARKS);
    expect(neonXhigh?.intelligenceIndex).toBe(59.1);
    expect(formatCostPerTask(neonXhigh?.costPerTaskUsd)).toBe("$7.52/task");

    const neonHigh = matchModelBenchmark({ id: "gemini-neon", name: "Gemini Neon (High)", agent: "gemini" }, null, FALLBACK_BENCHMARKS);
    expect(neonHigh?.intelligenceIndex).toBe(56.83);
    expect(formatCostPerTask(neonHigh?.costPerTaskUsd)).toBe("$4.39/task");

    expect(
      matchModelBenchmark({ id: "grok-4.7", name: "Grok 4.7", agent: "opencode" }, "high", FALLBACK_BENCHMARKS)?.slug,
    ).toBe("grok-4-7-high");
    expect(
      matchModelBenchmark({ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", agent: "opencode" }, "high", FALLBACK_BENCHMARKS)?.slug,
    ).toBe("deepseek-v4-1-flash-1214-high");
    expect(
      matchModelBenchmark({ id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", agent: "opencode" }, null, FALLBACK_BENCHMARKS)?.slug,
    ).toBe("kimi-k3-1-pro");
    expect(
      matchModelBenchmark({ id: "qwen4-max", name: "Qwen4 Max", agent: "opencode" }, null, FALLBACK_BENCHMARKS)?.slug,
    ).toBe("qwen4-max");
  });

  it("sorts catalog rows by default, intelligence, cost, and value with unknowns at bottom", () => {
    const rows = [
      { id: "custom-local", name: "Custom Local", agent: "claude" },
      { id: "claude-sonnet-5-5", name: "Sonnet 5.5", agent: "claude" },
      { id: "claude-opus-5-6", name: "Opus 5.6", agent: "claude" },
      { id: "claude-haiku-5-5", name: "Haiku 5.5", agent: "claude" },
    ];

    expect(sortCatalogRows(rows, "default", "medium", SAMPLE_BENCHMARKS).map((r) => r.id)).toEqual([
      "custom-local",
      "claude-sonnet-5-5",
      "claude-opus-5-6",
      "claude-haiku-5-5",
    ]);

    // Highest IQ first, unknown at bottom
    expect(sortCatalogRows(rows, "intelligence", "medium", SAMPLE_BENCHMARKS).map((r) => r.id)).toEqual([
      "claude-opus-5-6",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "custom-local",
    ]);

    // Lowest cost/task first, unknown at bottom
    expect(sortCatalogRows(rows, "cost", "medium", SAMPLE_BENCHMARKS).map((r) => r.id)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
      "claude-opus-5-6",
      "custom-local",
    ]);

    // Highest IQ / max(cost, 0.01) first: Haiku (44/0.08=550) > Sonnet (54/0.6=90) > Opus (58.91/1.58=37.3)
    expect(sortCatalogRows(rows, "value", "medium", SAMPLE_BENCHMARKS).map((r) => r.id)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
      "claude-opus-5-6",
      "custom-local",
    ]);
  });

  it("formats IQ, cost per task, value score, freshness, and persists sort mode", () => {
    expect(formatIntelligence(58.9123)).toBe("IQ 59");
    expect(formatIntelligence(null)).toBeNull();
    expect(formatCostPerTask(1.5772)).toBe("$1.58/task");
    expect(formatCostPerTask(0.08)).toBe("$0.08/task");
    expect(formatCostPerTask(0.004)).toBe("<$0.01/task");
    expect(formatCostPerTask(null)).toBeNull();

    expect(benchmarkValueScore(SAMPLE_BENCHMARKS[3])).toBeCloseTo(550, 1);

    const now = 1_800_000_000_000;
    expect(formatBenchmarksFreshness({ source: "", fetchedAtMs: now - 10 * 60_000, stale: false, models: [] }, now)).toBe(
      "AA · świeże",
    );
    expect(formatBenchmarksFreshness({ source: "", fetchedAtMs: now - 5 * 3_600_000, stale: false, models: [] }, now)).toBe(
      "AA · 5h",
    );
    expect(formatBenchmarksFreshness({ source: "", fetchedAtMs: now - 3_600_000, stale: true, models: [] }, now)).toBe(
      "AA · cache",
    );

    expect(loadModelSortMode()).toBe("default");
    saveModelSortMode("value");
    expect(localStorage.getItem(MODEL_SORT_STORAGE_KEY)).toBe("value");
    expect(loadModelSortMode()).toBe("value");
  });
});
