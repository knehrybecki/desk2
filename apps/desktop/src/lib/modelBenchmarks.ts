import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./runtime";

export interface ModelBenchmark {
  slug: string;
  releaseSlug: string;
  releaseName: string;
  name: string;
  shortName: string;
  creator: string;
  intelligenceIndex: number | null;
  costPerTaskUsd: number | null;
  price1mInput: number | null;
  price1mOutput: number | null;
  contextWindowTokens: number | null;
}

export interface ModelBenchmarksSnapshot {
  source: string;
  fetchedAtMs: number;
  stale: boolean;
  models: ModelBenchmark[];
}

export type ModelSortMode = "default" | "intelligence" | "cost" | "value";

export const MODEL_BENCHMARKS_SOURCE = "https://artificialanalysis.ai/leaderboards/models";
export const MODEL_BENCHMARKS_STALE_MS = 24 * 60 * 60 * 1000;
export const MODEL_SORT_STORAGE_KEY = "desk2.modelPicker.sort";

const VALID_SORT_MODES: readonly ModelSortMode[] = ["default", "intelligence", "cost", "value"];

/** Curated offline / browser-preview fallback calibrated from Artificial Analysis Models Leaderboard. */
export const FALLBACK_BENCHMARKS: ModelBenchmark[] = [
  {
    "slug": "qwen4-35b-a3b-xhigh",
    "releaseSlug": "qwen4-35b-a3b",
    "releaseName": "Qwen4 35B A3B",
    "name": "Qwen4 35B A3B (Xhigh)",
    "shortName": "Qwen4 35B A3B (xhigh)",
    "creator": "Alibaba",
    "intelligenceIndex": 23.92,
    "costPerTaskUsd": 0.7083,
    "price1mInput": 0.06,
    "price1mOutput": 0.36,
    "contextWindowTokens": 983616
  },
  {
    "slug": "qwen4-35b-a3b-non-reasoning",
    "releaseSlug": "qwen4-35b-a3b",
    "releaseName": "Qwen4 35B A3B",
    "name": "Qwen4 35B A3B (Non-reasoning)",
    "shortName": "Qwen4 35B A3B (non-reasoning)",
    "creator": "Alibaba",
    "intelligenceIndex": 14.02,
    "costPerTaskUsd": 0.9419,
    "price1mInput": 0.06,
    "price1mOutput": 0.36,
    "contextWindowTokens": 983616
  },
  {
    "slug": "qwen4-max",
    "releaseSlug": "qwen4-max",
    "releaseName": "Qwen4 Max",
    "name": "Qwen4 Max",
    "shortName": "Qwen4 Max",
    "creator": "Alibaba",
    "intelligenceIndex": 39.24,
    "costPerTaskUsd": 3.7153,
    "price1mInput": 1.5,
    "price1mOutput": 4.5,
    "contextWindowTokens": 983616
  },
  {
    "slug": "amazon-ergo",
    "releaseSlug": "amazon-ergo",
    "releaseName": "Amazon Ergo",
    "name": "Amazon Ergo",
    "shortName": "Amazon Ergo",
    "creator": "Amazon",
    "intelligenceIndex": 34.83,
    "costPerTaskUsd": 2.1222,
    "price1mInput": 1,
    "price1mOutput": 3,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-fable-5-2-max",
    "releaseSlug": "claude-fable-5-2",
    "releaseName": "Claude Fable 5.2",
    "name": "Claude Fable 5.2 (Max, Default Fallback)",
    "shortName": "Claude Fable 5.2 (max)",
    "creator": "Anthropic",
    "intelligenceIndex": 61.62,
    "costPerTaskUsd": 32.6296,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-fable-5-2-xhigh",
    "releaseSlug": "claude-fable-5-2",
    "releaseName": "Claude Fable 5.2",
    "name": "Claude Fable 5.2 (Xhigh, Default Fallback)",
    "shortName": "Claude Fable 5.2 (xhigh)",
    "creator": "Anthropic",
    "intelligenceIndex": 58.99,
    "costPerTaskUsd": 18.26,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-fable-5-2-high",
    "releaseSlug": "claude-fable-5-2",
    "releaseName": "Claude Fable 5.2",
    "name": "Claude Fable 5.2 (High, Default Fallback)",
    "shortName": "Claude Fable 5.2 (high)",
    "creator": "Anthropic",
    "intelligenceIndex": 58.05,
    "costPerTaskUsd": 11.0031,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-fable-5-2-medium",
    "releaseSlug": "claude-fable-5-2",
    "releaseName": "Claude Fable 5.2",
    "name": "Claude Fable 5.2 (Medium, Default Fallback)",
    "shortName": "Claude Fable 5.2 (medium)",
    "creator": "Anthropic",
    "intelligenceIndex": 53.54,
    "costPerTaskUsd": 4.6116,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-fable-5-2-low",
    "releaseSlug": "claude-fable-5-2",
    "releaseName": "Claude Fable 5.2",
    "name": "Claude Fable 5.2 (Low, Default Fallback)",
    "shortName": "Claude Fable 5.2 (low)",
    "creator": "Anthropic",
    "intelligenceIndex": 50.64,
    "costPerTaskUsd": 3.7401,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-haiku-5-5-max",
    "releaseSlug": "claude-haiku-5-5",
    "releaseName": "Claude Haiku 5.5",
    "name": "Claude Haiku 5.5 (Max)",
    "shortName": "Claude Haiku 5.5 (max)",
    "creator": "Anthropic",
    "intelligenceIndex": 34.05,
    "costPerTaskUsd": 2.2806,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-haiku-5-5-xhigh",
    "releaseSlug": "claude-haiku-5-5",
    "releaseName": "Claude Haiku 5.5",
    "name": "Claude Haiku 5.5 (Xhigh)",
    "shortName": "Claude Haiku 5.5 (xhigh)",
    "creator": "Anthropic",
    "intelligenceIndex": 31.21,
    "costPerTaskUsd": 1.3289,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-haiku-5-5-high",
    "releaseSlug": "claude-haiku-5-5",
    "releaseName": "Claude Haiku 5.5",
    "name": "Claude Haiku 5.5 (High)",
    "shortName": "Claude Haiku 5.5 (high)",
    "creator": "Anthropic",
    "intelligenceIndex": 26.26,
    "costPerTaskUsd": 0.8365,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-haiku-5-5-medium",
    "releaseSlug": "claude-haiku-5-5",
    "releaseName": "Claude Haiku 5.5",
    "name": "Claude Haiku 5.5 (Medium)",
    "shortName": "Claude Haiku 5.5 (medium)",
    "creator": "Anthropic",
    "intelligenceIndex": 22.1,
    "costPerTaskUsd": 0.4626,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-haiku-5-5-low",
    "releaseSlug": "claude-haiku-5-5",
    "releaseName": "Claude Haiku 5.5",
    "name": "Claude Haiku 5.5 (Low)",
    "shortName": "Claude Haiku 5.5 (low)",
    "creator": "Anthropic",
    "intelligenceIndex": 17.17,
    "costPerTaskUsd": 0.1844,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-opus-5-6-max",
    "releaseSlug": "claude-opus-5-6",
    "releaseName": "Claude Opus 5.6",
    "name": "Claude Opus 5.6 (Max, Default Fallback)",
    "shortName": "Claude Opus 5.6 (max)",
    "creator": "Anthropic",
    "intelligenceIndex": 64.82,
    "costPerTaskUsd": 11.3711,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-opus-5-6-xhigh",
    "releaseSlug": "claude-opus-5-6",
    "releaseName": "Claude Opus 5.6",
    "name": "Claude Opus 5.6 (Xhigh, Default Fallback)",
    "shortName": "Claude Opus 5.6 (xhigh)",
    "creator": "Anthropic",
    "intelligenceIndex": 61.99,
    "costPerTaskUsd": 3.3505,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-opus-5-6-high",
    "releaseSlug": "claude-opus-5-6",
    "releaseName": "Claude Opus 5.6",
    "name": "Claude Opus 5.6 (High, Default Fallback)",
    "shortName": "Claude Opus 5.6 (high)",
    "creator": "Anthropic",
    "intelligenceIndex": 61.2,
    "costPerTaskUsd": 2.1219,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-opus-5-6-medium",
    "releaseSlug": "claude-opus-5-6",
    "releaseName": "Claude Opus 5.6",
    "name": "Claude Opus 5.6 (Medium, Default Fallback)",
    "shortName": "Claude Opus 5.6 (medium)",
    "creator": "Anthropic",
    "intelligenceIndex": 58.91,
    "costPerTaskUsd": 1.5772,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-opus-5-6-low",
    "releaseSlug": "claude-opus-5-6",
    "releaseName": "Claude Opus 5.6",
    "name": "Claude Opus 5.6 (Low, Default Fallback)",
    "shortName": "Claude Opus 5.6 (low)",
    "creator": "Anthropic",
    "intelligenceIndex": 58.71,
    "costPerTaskUsd": 1.4167,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-sonnet-5-6-max",
    "releaseSlug": "claude-sonnet-5-6",
    "releaseName": "Claude Sonnet 5.6",
    "name": "Claude Sonnet 5.6 (Max, Default Fallback)",
    "shortName": "Claude Sonnet 5.6 (max)",
    "creator": "Anthropic",
    "intelligenceIndex": 59.14,
    "costPerTaskUsd": 7.8184,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-sonnet-5-6-xhigh",
    "releaseSlug": "claude-sonnet-5-6",
    "releaseName": "Claude Sonnet 5.6",
    "name": "Claude Sonnet 5.6 (Xhigh, Default Fallback)",
    "shortName": "Claude Sonnet 5.6 (xhigh)",
    "creator": "Anthropic",
    "intelligenceIndex": 57.4,
    "costPerTaskUsd": 2.7951,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-sonnet-5-6-high",
    "releaseSlug": "claude-sonnet-5-6",
    "releaseName": "Claude Sonnet 5.6",
    "name": "Claude Sonnet 5.6 (High, Default Fallback)",
    "shortName": "Claude Sonnet 5.6 (high)",
    "creator": "Anthropic",
    "intelligenceIndex": 54.25,
    "costPerTaskUsd": 1.4045,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-sonnet-5-6-medium",
    "releaseSlug": "claude-sonnet-5-6",
    "releaseName": "Claude Sonnet 5.6",
    "name": "Claude Sonnet 5.6 (Medium, Default Fallback)",
    "shortName": "Claude Sonnet 5.6 (medium)",
    "creator": "Anthropic",
    "intelligenceIndex": 49.07,
    "costPerTaskUsd": 0.7303,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "claude-sonnet-5-6-low",
    "releaseSlug": "claude-sonnet-5-6",
    "releaseName": "Claude Sonnet 5.6",
    "name": "Claude Sonnet 5.6 (Low, Default Fallback)",
    "shortName": "Claude Sonnet 5.6 (low)",
    "creator": "Anthropic",
    "intelligenceIndex": 45.92,
    "costPerTaskUsd": 0.5527,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "ernie-5-5-flash-preview",
    "releaseSlug": "ernie-5-5-flash",
    "releaseName": "ERNIE 5.5 Flash Preview",
    "name": "ERNIE 5.5 Flash Preview",
    "shortName": "ERNIE 5.5 Flash Preview",
    "creator": "Baidu",
    "intelligenceIndex": 28.91,
    "costPerTaskUsd": 1.2934,
    "price1mInput": 0.28,
    "price1mOutput": 1.13,
    "contextWindowTokens": 1024000
  },
  {
    "slug": "command-a",
    "releaseSlug": "command-a-plus",
    "releaseName": "Command A+",
    "name": "Command A+",
    "shortName": "Command A+",
    "creator": "Cohere",
    "intelligenceIndex": 5.91,
    "costPerTaskUsd": 0,
    "price1mInput": 0,
    "price1mOutput": 0,
    "contextWindowTokens": 192000
  },
  {
    "slug": "north-mini-code",
    "releaseSlug": "north-mini-code",
    "releaseName": "North Mini Code",
    "name": "North Mini Code",
    "shortName": "North Mini Code",
    "creator": "Cohere",
    "intelligenceIndex": 3.27,
    "costPerTaskUsd": 0,
    "price1mInput": 0,
    "price1mOutput": 0,
    "contextWindowTokens": 256000
  },
  {
    "slug": "deepseek-v4-1-flash-1214-max",
    "releaseSlug": "deepseek-v4-1-flash",
    "releaseName": "DeepSeek V4.1 Flash 1214",
    "name": "DeepSeek V4.1 Flash 1214 (Max)",
    "shortName": "DeepSeek V4.1 Flash 1214 (max)",
    "creator": "DeepSeek",
    "intelligenceIndex": 37.67,
    "costPerTaskUsd": 0.9747,
    "price1mInput": 0.3,
    "price1mOutput": 1.2,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "deepseek-v4-1-flash-1214-high",
    "releaseSlug": "deepseek-v4-1-flash",
    "releaseName": "DeepSeek V4.1 Flash 1214",
    "name": "DeepSeek V4.1 Flash 1214 (High)",
    "shortName": "DeepSeek V4.1 Flash 1214 (high)",
    "creator": "DeepSeek",
    "intelligenceIndex": 35.59,
    "costPerTaskUsd": 0.9594,
    "price1mInput": 0.3,
    "price1mOutput": 1.2,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-carbon-high",
    "releaseSlug": "gemini-4-carbon",
    "releaseName": "Gemini 4 Carbon",
    "name": "Gemini 4 Carbon (High)",
    "shortName": "Gemini 4 Carbon (high)",
    "creator": "Google",
    "intelligenceIndex": 55.12,
    "costPerTaskUsd": 8.7998,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-carbon-medium",
    "releaseSlug": "gemini-4-carbon",
    "releaseName": "Gemini 4 Carbon",
    "name": "Gemini 4 Carbon (Medium)",
    "shortName": "Gemini 4 Carbon (medium)",
    "creator": "Google",
    "intelligenceIndex": 53.39,
    "costPerTaskUsd": 7.5263,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-carbon-low",
    "releaseSlug": "gemini-4-carbon",
    "releaseName": "Gemini 4 Carbon",
    "name": "Gemini 4 Carbon (Low)",
    "shortName": "Gemini 4 Carbon (low)",
    "creator": "Google",
    "intelligenceIndex": 50.22,
    "costPerTaskUsd": 8.0108,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-hydrogen-xhigh",
    "releaseSlug": "gemini-4-hydrogen",
    "releaseName": "Gemini 4 Hydrogen",
    "name": "Gemini 4 Hydrogen (Xhigh)",
    "shortName": "Gemini 4 Hydrogen (xhigh)",
    "creator": "Google",
    "intelligenceIndex": 49.93,
    "costPerTaskUsd": 3.6061,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-hydrogen-high",
    "releaseSlug": "gemini-4-hydrogen",
    "releaseName": "Gemini 4 Hydrogen",
    "name": "Gemini 4 Hydrogen (High)",
    "shortName": "Gemini 4 Hydrogen (high)",
    "creator": "Google",
    "intelligenceIndex": 46.77,
    "costPerTaskUsd": 2.1654,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-hydrogen-medium",
    "releaseSlug": "gemini-4-hydrogen",
    "releaseName": "Gemini 4 Hydrogen",
    "name": "Gemini 4 Hydrogen (Medium)",
    "shortName": "Gemini 4 Hydrogen (medium)",
    "creator": "Google",
    "intelligenceIndex": 35.98,
    "costPerTaskUsd": 0.9025,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-hydrogen-low",
    "releaseSlug": "gemini-4-hydrogen",
    "releaseName": "Gemini 4 Hydrogen",
    "name": "Gemini 4 Hydrogen (Low)",
    "shortName": "Gemini 4 Hydrogen (low)",
    "creator": "Google",
    "intelligenceIndex": 22.03,
    "costPerTaskUsd": 0.4105,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-neon-xhigh",
    "releaseSlug": "gemini-4-neon",
    "releaseName": "Gemini 4 Neon",
    "name": "Gemini 4 Neon (Xhigh)",
    "shortName": "Gemini 4 Neon (xhigh)",
    "creator": "Google",
    "intelligenceIndex": 59.1,
    "costPerTaskUsd": 7.521,
    "price1mInput": 3,
    "price1mOutput": 15,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-neon-high",
    "releaseSlug": "gemini-4-neon",
    "releaseName": "Gemini 4 Neon",
    "name": "Gemini 4 Neon (High)",
    "shortName": "Gemini 4 Neon (high)",
    "creator": "Google",
    "intelligenceIndex": 56.83,
    "costPerTaskUsd": 4.3887,
    "price1mInput": 3,
    "price1mOutput": 15,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-neon-medium",
    "releaseSlug": "gemini-4-neon",
    "releaseName": "Gemini 4 Neon",
    "name": "Gemini 4 Neon (Medium)",
    "shortName": "Gemini 4 Neon (medium)",
    "creator": "Google",
    "intelligenceIndex": 50.51,
    "costPerTaskUsd": 2.1793,
    "price1mInput": 3,
    "price1mOutput": 15,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-4-neon-low",
    "releaseSlug": "gemini-4-neon",
    "releaseName": "Gemini 4 Neon",
    "name": "Gemini 4 Neon (Low)",
    "shortName": "Gemini 4 Neon (low)",
    "creator": "Google",
    "intelligenceIndex": 38.8,
    "costPerTaskUsd": 1.0164,
    "price1mInput": 3,
    "price1mOutput": 15,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-helium-xhigh",
    "releaseSlug": "gemini-helium",
    "releaseName": "Gemini Helium",
    "name": "Gemini Helium (Xhigh)",
    "shortName": "Gemini Helium (xhigh)",
    "creator": "Google",
    "intelligenceIndex": 54.76,
    "costPerTaskUsd": 3.7997,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-helium-high",
    "releaseSlug": "gemini-helium",
    "releaseName": "Gemini Helium",
    "name": "Gemini Helium (High)",
    "shortName": "Gemini Helium (high)",
    "creator": "Google",
    "intelligenceIndex": 49.81,
    "costPerTaskUsd": 2.2802,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-helium-medium",
    "releaseSlug": "gemini-helium",
    "releaseName": "Gemini Helium",
    "name": "Gemini Helium (Medium)",
    "shortName": "Gemini Helium (medium)",
    "creator": "Google",
    "intelligenceIndex": 39.92,
    "costPerTaskUsd": 0.909,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-helium-low",
    "releaseSlug": "gemini-helium",
    "releaseName": "Gemini Helium",
    "name": "Gemini Helium (Low)",
    "shortName": "Gemini Helium (low)",
    "creator": "Google",
    "intelligenceIndex": 25.11,
    "costPerTaskUsd": 0.2093,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gemini-helium-minimal",
    "releaseSlug": "gemini-helium",
    "releaseName": "Gemini Helium",
    "name": "Gemini Helium (Minimal)",
    "shortName": "Gemini Helium (minimal)",
    "creator": "Google",
    "intelligenceIndex": 20.88,
    "costPerTaskUsd": 0.1499,
    "price1mInput": 1.5,
    "price1mOutput": 7.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "ling-3-2-flash",
    "releaseSlug": "ling-3-2-flash",
    "releaseName": "Ling 3.2 Flash",
    "name": "Ling 3.2 Flash",
    "shortName": "Ling 3.2 Flash",
    "creator": "InclusionAI",
    "intelligenceIndex": 29.47,
    "costPerTaskUsd": 1.0479,
    "price1mInput": 0.075,
    "price1mOutput": 0.22,
    "contextWindowTokens": 1048576
  },
  {
    "slug": "kimi-k3-1-pro",
    "releaseSlug": "kimi-k3-1-pro",
    "releaseName": "Kimi K3.1 Pro",
    "name": "Kimi K3.1 Pro",
    "shortName": "Kimi K3.1 Pro",
    "creator": "Kimi",
    "intelligenceIndex": 43.06,
    "costPerTaskUsd": 4.5936,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "muse-ember-1-1-max",
    "releaseSlug": "muse-ember-1-1",
    "releaseName": "Muse Ember 1.1",
    "name": "Muse Ember 1.1 (Max)",
    "shortName": "Muse Ember 1.1 (max)",
    "creator": "Meta",
    "intelligenceIndex": 37.09,
    "costPerTaskUsd": 0.0882,
    "price1mInput": 0.07,
    "price1mOutput": 0.35,
    "contextWindowTokens": 1048576
  },
  {
    "slug": "muse-wonder-max",
    "releaseSlug": "muse-wonder",
    "releaseName": "Muse Wonder",
    "name": "Muse Wonder (Max)",
    "shortName": "Muse Wonder (max)",
    "creator": "Meta",
    "intelligenceIndex": 39.88,
    "costPerTaskUsd": 7.8261,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1048576
  },
  {
    "slug": "muse-wonder-high",
    "releaseSlug": "muse-wonder",
    "releaseName": "Muse Wonder",
    "name": "Muse Wonder (High)",
    "shortName": "Muse Wonder (high)",
    "creator": "Meta",
    "intelligenceIndex": 36.14,
    "costPerTaskUsd": 5.2096,
    "price1mInput": 4,
    "price1mOutput": 20,
    "contextWindowTokens": 1048576
  },
  {
    "slug": "minimax-m4-max",
    "releaseSlug": "minimax-m4",
    "releaseName": "MiniMax-M4",
    "name": "MiniMax-M4 (Max)",
    "shortName": "MiniMax-M4 (max)",
    "creator": "MiniMax",
    "intelligenceIndex": 42.71,
    "costPerTaskUsd": 1.907,
    "price1mInput": 0.8,
    "price1mOutput": 3.1,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "minimax-m4-low",
    "releaseSlug": "minimax-m4",
    "releaseName": "MiniMax-M4",
    "name": "MiniMax-M4 (Low)",
    "shortName": "MiniMax-M4 (low)",
    "creator": "MiniMax",
    "intelligenceIndex": 36.88,
    "costPerTaskUsd": 1.4929,
    "price1mInput": 0.8,
    "price1mOutput": 3.1,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "mistral-5-flash-max",
    "releaseSlug": "mistral-5-0-flash",
    "releaseName": "Mistral 5 Flash",
    "name": "Mistral 5 Flash (Max)",
    "shortName": "Mistral 5 Flash (max)",
    "creator": "Mistral",
    "intelligenceIndex": 36.67,
    "costPerTaskUsd": 0.9909,
    "price1mInput": 0.21,
    "price1mOutput": 0.6,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "mistral-5-nano-max",
    "releaseSlug": "mistral-5-0-nano",
    "releaseName": "Mistral 5 Nano",
    "name": "Mistral 5 Nano (Max)",
    "shortName": "Mistral 5 Nano (max)",
    "creator": "Mistral",
    "intelligenceIndex": 33.28,
    "costPerTaskUsd": 0.5769,
    "price1mInput": 0.105,
    "price1mOutput": 0.3,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "mistral-large-4-high",
    "releaseSlug": "mistral-large-4",
    "releaseName": "Mistral Large 4",
    "name": "Mistral Large 4 (High)",
    "shortName": "Mistral Large 4 (high)",
    "creator": "Mistral",
    "intelligenceIndex": 24.4,
    "costPerTaskUsd": 2.7716,
    "price1mInput": 0.7,
    "price1mOutput": 2.1,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "nemotron-3-5-super-vl",
    "releaseSlug": "nemotron-3-5-super-vl",
    "releaseName": "Nemotron 3.5 Super VL",
    "name": "Nemotron 3.5 Super VL",
    "shortName": "Nemotron 3.5 Super VL",
    "creator": "NVIDIA",
    "intelligenceIndex": 12.51,
    "costPerTaskUsd": 0.873,
    "price1mInput": 0.15,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-1-terra-max",
    "releaseSlug": "gpt-6-1-terra",
    "releaseName": "GPT-6.1 Terra",
    "name": "GPT-6.1 Terra (Max)",
    "shortName": "GPT-6.1 Terra (max)",
    "creator": "OpenAI",
    "intelligenceIndex": 46.99,
    "costPerTaskUsd": 1.0824,
    "price1mInput": 1,
    "price1mOutput": 5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-1-terra-xhigh",
    "releaseSlug": "gpt-6-1-terra",
    "releaseName": "GPT-6.1 Terra",
    "name": "GPT-6.1 Terra (Xhigh)",
    "shortName": "GPT-6.1 Terra (xhigh)",
    "creator": "OpenAI",
    "intelligenceIndex": 41.07,
    "costPerTaskUsd": 0.4592,
    "price1mInput": 1,
    "price1mOutput": 5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-1-terra-high",
    "releaseSlug": "gpt-6-1-terra",
    "releaseName": "GPT-6.1 Terra",
    "name": "GPT-6.1 Terra (High)",
    "shortName": "GPT-6.1 Terra (high)",
    "creator": "OpenAI",
    "intelligenceIndex": 37.93,
    "costPerTaskUsd": 0.3121,
    "price1mInput": 1,
    "price1mOutput": 5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-1-terra-medium",
    "releaseSlug": "gpt-6-1-terra",
    "releaseName": "GPT-6.1 Terra",
    "name": "GPT-6.1 Terra (Medium)",
    "shortName": "GPT-6.1 Terra (medium)",
    "creator": "OpenAI",
    "intelligenceIndex": 33.7,
    "costPerTaskUsd": 0.2037,
    "price1mInput": 1,
    "price1mOutput": 5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-1-terra-non-reasoning",
    "releaseSlug": "gpt-6-1-terra",
    "releaseName": "GPT-6.1 Terra",
    "name": "GPT-6.1 Terra (Non-reasoning)",
    "shortName": "GPT-6.1 Terra (non-reasoning)",
    "creator": "OpenAI",
    "intelligenceIndex": 28.21,
    "costPerTaskUsd": 0.2694,
    "price1mInput": 1,
    "price1mOutput": 5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-1-terra-low",
    "releaseSlug": "gpt-6-1-terra",
    "releaseName": "GPT-6.1 Terra",
    "name": "GPT-6.1 Terra (Low)",
    "shortName": "GPT-6.1 Terra (low)",
    "creator": "OpenAI",
    "intelligenceIndex": 25.02,
    "costPerTaskUsd": 0.0783,
    "price1mInput": 1,
    "price1mOutput": 5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-2-sol-max",
    "releaseSlug": "gpt-6-2-sol",
    "releaseName": "GPT-6.2 Sol",
    "name": "GPT-6.2 Sol (Max)",
    "shortName": "GPT-6.2 Sol (max)",
    "creator": "OpenAI",
    "intelligenceIndex": 53.81,
    "costPerTaskUsd": 1.1421,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-2-sol-xhigh",
    "releaseSlug": "gpt-6-2-sol",
    "releaseName": "GPT-6.2 Sol",
    "name": "GPT-6.2 Sol (Xhigh)",
    "shortName": "GPT-6.2 Sol (xhigh)",
    "creator": "OpenAI",
    "intelligenceIndex": 51.79,
    "costPerTaskUsd": 0.7326,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-2-sol-high",
    "releaseSlug": "gpt-6-2-sol",
    "releaseName": "GPT-6.2 Sol",
    "name": "GPT-6.2 Sol (High)",
    "shortName": "GPT-6.2 Sol (high)",
    "creator": "OpenAI",
    "intelligenceIndex": 51.06,
    "costPerTaskUsd": 0.6483,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-2-sol-medium",
    "releaseSlug": "gpt-6-2-sol",
    "releaseName": "GPT-6.2 Sol",
    "name": "GPT-6.2 Sol (Medium)",
    "shortName": "GPT-6.2 Sol (medium)",
    "creator": "OpenAI",
    "intelligenceIndex": 47.89,
    "costPerTaskUsd": 0.4736,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-2-sol-low",
    "releaseSlug": "gpt-6-2-sol",
    "releaseName": "GPT-6.2 Sol",
    "name": "GPT-6.2 Sol (Low)",
    "shortName": "GPT-6.2 Sol (low)",
    "creator": "OpenAI",
    "intelligenceIndex": 35.91,
    "costPerTaskUsd": 0.2201,
    "price1mInput": 2,
    "price1mOutput": 10,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-3-astra-max",
    "releaseSlug": "gpt-6-3-astra",
    "releaseName": "GPT-6.3 Astra",
    "name": "GPT-6.3 Astra (Max)",
    "shortName": "GPT-6.3 Astra (max)",
    "creator": "OpenAI",
    "intelligenceIndex": 61.46,
    "costPerTaskUsd": 8.0647,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-3-astra-xhigh",
    "releaseSlug": "gpt-6-3-astra",
    "releaseName": "GPT-6.3 Astra",
    "name": "GPT-6.3 Astra (Xhigh)",
    "shortName": "GPT-6.3 Astra (xhigh)",
    "creator": "OpenAI",
    "intelligenceIndex": 58.93,
    "costPerTaskUsd": 3.3667,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-3-astra-high",
    "releaseSlug": "gpt-6-3-astra",
    "releaseName": "GPT-6.3 Astra",
    "name": "GPT-6.3 Astra (High)",
    "shortName": "GPT-6.3 Astra (high)",
    "creator": "OpenAI",
    "intelligenceIndex": 57.64,
    "costPerTaskUsd": 2.3916,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-3-astra-medium",
    "releaseSlug": "gpt-6-3-astra",
    "releaseName": "GPT-6.3 Astra",
    "name": "GPT-6.3 Astra (Medium)",
    "shortName": "GPT-6.3 Astra (medium)",
    "creator": "OpenAI",
    "intelligenceIndex": 53.68,
    "costPerTaskUsd": 1.2046,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-3-astra-low",
    "releaseSlug": "gpt-6-3-astra",
    "releaseName": "GPT-6.3 Astra",
    "name": "GPT-6.3 Astra (Low)",
    "shortName": "GPT-6.3 Astra (low)",
    "creator": "OpenAI",
    "intelligenceIndex": 38.63,
    "costPerTaskUsd": 0.4077,
    "price1mInput": 8,
    "price1mOutput": 40,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-luna-max",
    "releaseSlug": "gpt-6-luna",
    "releaseName": "GPT-6 Luna",
    "name": "GPT-6 Luna (Max)",
    "shortName": "GPT-6 Luna (max)",
    "creator": "OpenAI",
    "intelligenceIndex": 24.39,
    "costPerTaskUsd": 0.2696,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-luna-xhigh",
    "releaseSlug": "gpt-6-luna",
    "releaseName": "GPT-6 Luna",
    "name": "GPT-6 Luna (Xhigh)",
    "shortName": "GPT-6 Luna (xhigh)",
    "creator": "OpenAI",
    "intelligenceIndex": 20.57,
    "costPerTaskUsd": 0.16,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-luna-high",
    "releaseSlug": "gpt-6-luna",
    "releaseName": "GPT-6 Luna",
    "name": "GPT-6 Luna (High)",
    "shortName": "GPT-6 Luna (high)",
    "creator": "OpenAI",
    "intelligenceIndex": 18.77,
    "costPerTaskUsd": 0.1059,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-luna-medium",
    "releaseSlug": "gpt-6-luna",
    "releaseName": "GPT-6 Luna",
    "name": "GPT-6 Luna (Medium)",
    "shortName": "GPT-6 Luna (medium)",
    "creator": "OpenAI",
    "intelligenceIndex": 16.28,
    "costPerTaskUsd": 0.0524,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-luna-non-reasoning",
    "releaseSlug": "gpt-6-luna",
    "releaseName": "GPT-6 Luna",
    "name": "GPT-6 Luna (Non-reasoning)",
    "shortName": "GPT-6 Luna (non-reasoning)",
    "creator": "OpenAI",
    "intelligenceIndex": 9,
    "costPerTaskUsd": 0.1603,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "gpt-6-luna-low",
    "releaseSlug": "gpt-6-luna",
    "releaseName": "GPT-6 Luna",
    "name": "GPT-6 Luna (Low)",
    "shortName": "GPT-6 Luna (low)",
    "creator": "OpenAI",
    "intelligenceIndex": 8.92,
    "costPerTaskUsd": 0.0048,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "beam-1-0",
    "releaseSlug": "reflection-beam",
    "releaseName": "Beam 1.0",
    "name": "Beam 1.0",
    "shortName": "Beam 1.0",
    "creator": "Reflection",
    "intelligenceIndex": 15.4,
    "costPerTaskUsd": 0.5013,
    "price1mInput": 0.35,
    "price1mOutput": 1.1,
    "contextWindowTokens": 1048576
  },
  {
    "slug": "grok-4-7-xhigh",
    "releaseSlug": "grok-4-7",
    "releaseName": "Grok 4.7",
    "name": "Grok 4.7 (Xhigh)",
    "shortName": "Grok 4.7 (xhigh)",
    "creator": "SpaceXAI",
    "intelligenceIndex": 34.01,
    "costPerTaskUsd": 14.8861,
    "price1mInput": 2,
    "price1mOutput": 6,
    "contextWindowTokens": 500000
  },
  {
    "slug": "grok-4-7-high",
    "releaseSlug": "grok-4-7",
    "releaseName": "Grok 4.7",
    "name": "Grok 4.7 (High)",
    "shortName": "Grok 4.7 (high)",
    "creator": "SpaceXAI",
    "intelligenceIndex": 33.31,
    "costPerTaskUsd": 11.3119,
    "price1mInput": 2,
    "price1mOutput": 6,
    "contextWindowTokens": 500000
  },
  {
    "slug": "grok-4-7-low",
    "releaseSlug": "grok-4-7",
    "releaseName": "Grok 4.7",
    "name": "Grok 4.7 (Low)",
    "shortName": "Grok 4.7 (low)",
    "creator": "SpaceXAI",
    "intelligenceIndex": 27.81,
    "costPerTaskUsd": 4.2761,
    "price1mInput": 2,
    "price1mOutput": 6,
    "contextWindowTokens": 500000
  },
  {
    "slug": "step-5",
    "releaseSlug": "step-5",
    "releaseName": "Step 5",
    "name": "Step 5",
    "shortName": "Step 5",
    "creator": "StepFun",
    "intelligenceIndex": 36.45,
    "costPerTaskUsd": 1.9295,
    "price1mInput": 1,
    "price1mOutput": 2.7,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "subq-savant-1-5",
    "releaseSlug": "subq-savant-1-5",
    "releaseName": "SubQ Savant 1.5",
    "name": "SubQ Savant 1.5",
    "shortName": "SubQ Savant 1.5",
    "creator": "Subquadratic",
    "intelligenceIndex": 37.42,
    "costPerTaskUsd": 0.9073,
    "price1mInput": 0.1,
    "price1mOutput": 0.5,
    "contextWindowTokens": 4194304
  },
  {
    "slug": "tencent-hy4",
    "releaseSlug": "tencent-hy4",
    "releaseName": "Tencent Hy4",
    "name": "Tencent Hy4",
    "shortName": "Tencent Hy4",
    "creator": "Tencent",
    "intelligenceIndex": 32.22,
    "costPerTaskUsd": 1.1883,
    "price1mInput": 0.834,
    "price1mOutput": 2.501,
    "contextWindowTokens": 1048576
  },
  {
    "slug": "tencent-hy4-flash",
    "releaseSlug": "tencent-hy4-flash",
    "releaseName": "Tencent Hy4 Flash",
    "name": "Tencent Hy4 Flash",
    "shortName": "Tencent Hy4 Flash",
    "creator": "Tencent",
    "intelligenceIndex": 22.25,
    "costPerTaskUsd": 0.0675,
    "price1mInput": 0.07,
    "price1mOutput": 0.281,
    "contextWindowTokens": 1048576
  },
  {
    "slug": "inkling-2-mini",
    "releaseSlug": "inkling-2-mini",
    "releaseName": "Inkling 2 Mini",
    "name": "Inkling 2 Mini",
    "shortName": "Inkling 2 Mini",
    "creator": "Thinking Machines",
    "intelligenceIndex": 19.01,
    "costPerTaskUsd": 0.7088,
    "price1mInput": 0.15,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1024000
  },
  {
    "slug": "inkling-2-small",
    "releaseSlug": "inkling-2-small",
    "releaseName": "Inkling 2 Small",
    "name": "Inkling 2 Small",
    "shortName": "Inkling 2 Small",
    "creator": "Thinking Machines",
    "intelligenceIndex": 27.76,
    "costPerTaskUsd": 1.3731,
    "price1mInput": 0.3,
    "price1mOutput": 1,
    "contextWindowTokens": 1024000
  },
  {
    "slug": "solar-mini-4-5",
    "releaseSlug": "solar-mini-4-5",
    "releaseName": "Solar Mini 4.5",
    "name": "Solar Mini 4.5",
    "shortName": "Solar Mini 4.5",
    "creator": "Upstage",
    "intelligenceIndex": 22.71,
    "costPerTaskUsd": 1.1603,
    "price1mInput": 0.1,
    "price1mOutput": 0.4,
    "contextWindowTokens": 524288
  },
  {
    "slug": "mimo-v2-6-pro",
    "releaseSlug": "mimo-v2-6-pro",
    "releaseName": "MiMo-V2.6-Pro",
    "name": "MiMo-V2.6-Pro",
    "shortName": "MiMo-V2.6-Pro",
    "creator": "Xiaomi",
    "intelligenceIndex": 27.43,
    "costPerTaskUsd": 0.3229,
    "price1mInput": 0.435,
    "price1mOutput": 0.87,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "glm-5-3-flash-max",
    "releaseSlug": "glm-5-3-flash",
    "releaseName": "GLM-5.3-Flash",
    "name": "GLM-5.3-Flash (Max)",
    "shortName": "GLM-5.3-Flash (max)",
    "creator": "Z.ai",
    "intelligenceIndex": 25.9,
    "costPerTaskUsd": 0.8081,
    "price1mInput": 0.15,
    "price1mOutput": 0.5,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "glm-5-4-max",
    "releaseSlug": "glm-5-4",
    "releaseName": "GLM-5.4",
    "name": "GLM-5.4 (Max)",
    "shortName": "GLM-5.4 (max)",
    "creator": "Z.ai",
    "intelligenceIndex": 37.17,
    "costPerTaskUsd": 6.6244,
    "price1mInput": 1.4,
    "price1mOutput": 4.4,
    "contextWindowTokens": 1000000
  },
  {
    "slug": "glm-5-4-low",
    "releaseSlug": "glm-5-4",
    "releaseName": "GLM-5.4",
    "name": "GLM-5.4 (Low)",
    "shortName": "GLM-5.4 (low)",
    "creator": "Z.ai",
    "intelligenceIndex": 26.55,
    "costPerTaskUsd": 3.4658,
    "price1mInput": 1.4,
    "price1mOutput": 4.4,
    "contextWindowTokens": 1000000
  }
];

export const FALLBACK_BENCHMARKS_SNAPSHOT: ModelBenchmarksSnapshot = {
  source: MODEL_BENCHMARKS_SOURCE,
  fetchedAtMs: 0,
  stale: true,
  models: FALLBACK_BENCHMARKS,
};

export async function fetchModelBenchmarks(force = false): Promise<ModelBenchmarksSnapshot> {
  if (!isTauriRuntime()) {
    return FALLBACK_BENCHMARKS_SNAPSHOT;
  }
  try {
    const snap = await invoke<ModelBenchmarksSnapshot>("model_benchmarks_get", { force });
    if (snap && Array.isArray(snap.models) && snap.models.length > 0) {
      return snap;
    }
    return { ...FALLBACK_BENCHMARKS_SNAPSHOT, stale: true };
  } catch {
    return { ...FALLBACK_BENCHMARKS_SNAPSHOT, stale: true };
  }
}

export function loadModelSortMode(): ModelSortMode {
  try {
    const raw = globalThis.localStorage?.getItem(MODEL_SORT_STORAGE_KEY);
    if (raw && (VALID_SORT_MODES as readonly string[]).includes(raw)) {
      return raw as ModelSortMode;
    }
  } catch {
    // Ignore storage access errors.
  }
  return "default";
}

export function saveModelSortMode(mode: ModelSortMode): void {
  try {
    globalThis.localStorage?.setItem(MODEL_SORT_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota/security errors.
  }
}

type NormalizedEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

const EFFORT_RANK: Record<NormalizedEffort, number> = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
};

const BRAND_WORDS = new Set(["anthropic", "claude", "openai", "google", "meta", "xai", "deepseek", "mistral", "qwen"]);
const NOISE_WORDS = new Set([
  "default",
  "fallback",
  "recommended",
  "thinking",
  "reasoning",
  "adaptive",
  "non",
  "no",
  "effort",
  "context",
  "preview",
  "latest",
  "domyslny",
  "domyślny",
  "lokalny",
  "model",
  "1m",
  "200k",
  "128k",
  "256k",
  "400k",
]);
const EFFORT_WORDS = new Set([
  "none",
  "minimal",
  "min",
  "low",
  "medium",
  "med",
  "high",
  "xhigh",
  "extra",
  "very",
  "max",
  "maks",
  "niski",
  "sredni",
  "średni",
  "wysoki",
  "bardzo",
  "wyl",
  "wył",
]);
const GENERIC_PLACEHOLDER_WORDS = new Set([
  "antigravity",
  "gemini",
  "claude",
  "codex",
  "opencode",
  "default",
  "domyslny",
  "domyślny",
  "lokalny",
  "auto",
]);
const CLAUDE_FAMILIES = new Set(["opus", "sonnet", "haiku", "fable"]);
const VARIANT_QUALIFIERS = new Set(["mini", "nano", "lite", "flash", "pro", "codex", "turbo", "spark", "ultra"]);

export function normalizeEffort(raw: string | null | undefined): NormalizedEffort | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (v === "xhigh" || v === "x-high" || v === "extra high" || v === "extra-high" || v === "very high" || v === "bardzo wysoki") {
    return "xhigh";
  }
  if (v === "max" || v === "maks" || v === "max effort") return "max";
  if (v === "high" || v === "wysoki") return "high";
  if (v === "medium" || v === "med" || v === "średni" || v === "sredni") return "medium";
  if (v === "low" || v === "niski") return "low";
  if (v === "minimal" || v === "min") return "minimal";
  if (v === "none" || v === "non-reasoning" || v === "no reasoning" || v === "wył." || v === "wył" || v === "wyl") {
    return "none";
  }
  return null;
}

function extractEmbeddedEffort(raw: string): NormalizedEffort | null {
  const lower = raw.toLowerCase();
  if (/\b(?:non[- ]?reasoning|no[- ]?reasoning)\b/.test(lower)) return "none";
  if (/\b(?:x[- ]?high|extra[- ]?high|very[- ]?high)\b/.test(lower)) return "xhigh";
  if (/\(\s*max(?:\b|[,)])|(?:^|[-_\s])max(?:\s+effort)?$/i.test(lower)) return "max";
  if (/\(\s*high(?:\b|[,)])|(?:^|[-_\s])high$/i.test(lower)) return "high";
  if (/\(\s*medium(?:\b|[,)])|(?:^|[-_\s])medium$/i.test(lower)) return "medium";
  if (/\(\s*low(?:\b|[,)])|(?:^|[-_\s])low$/i.test(lower)) return "low";
  if (/\(\s*minimal(?:\b|[,)])|(?:^|[-_\s])minimal$/i.test(lower)) return "minimal";
  if (/\(\s*none(?:\b|[,)])|(?:^|[-_\s])none$/i.test(lower)) return "none";
  return null;
}

function stripProviderPrefix(raw: string): string {
  const slash = raw.indexOf("/");
  if (slash > 0 && slash < raw.length - 1) {
    return raw.slice(slash + 1);
  }
  return raw;
}

function tokenizeIdentity(raw: string): string[] {
  const stripped = stripProviderPrefix(raw)
    .toLowerCase()
    .replace(/\[[^\]]*]/g, " ")
    .replace(/[-_@:]20\d{6}\b/g, " ")
    .replace(/\([^)]*\)/g, (group) => {
      // Drop parentheticals that are purely effort / context / fallback descriptors.
      const inner = group.slice(1, -1).toLowerCase();
      if (
        /\b(?:low|medium|high|xhigh|extra|max|minimal|none|default|fallback|reasoning|thinking|adaptive|context|recommended|domyślny|domyslny|opencode|1m)\b/.test(
          inner,
        )
      ) {
        return " ";
      }
      return ` ${inner} `;
    });

  const parts = stripped
    .split(/[^a-z0-9]+/i)
    .map((t) => t.trim())
    .filter(Boolean);

  // Strip trailing effort/noise words from slug-style names (e.g. `claude-opus-5-6-medium`).
  while (parts.length > 1 && (EFFORT_WORDS.has(parts[parts.length - 1]) || NOISE_WORDS.has(parts[parts.length - 1]))) {
    parts.pop();
  }

  return parts.filter((t) => !NOISE_WORDS.has(t) && !EFFORT_WORDS.has(t));
}

function splitTokens(tokens: string[]): {
  all: string[];
  core: string[];
  words: string[];
  version: string[];
  qualifiers: Set<string>;
} {
  const core = tokens.filter((t) => !BRAND_WORDS.has(t));
  const version: string[] = [];
  const words: string[] = [];
  const qualifiers = new Set<string>();

  for (const t of core) {
    if (/^\d+$/.test(t)) {
      version.push(t);
    } else {
      words.push(t);
      if (VARIANT_QUALIFIERS.has(t)) {
        qualifiers.add(t);
      }
    }
  }
  // Normalize trailing `.0` in numeric versions (e.g. `6.0` -> `6`).
  while (version.length > 1 && version[version.length - 1] === "0") {
    version.pop();
  }

  return { all: tokens, core, words, version, qualifiers };
}

function isGenericPlaceholder(id: string, name: string): boolean {
  const cleanId = id.trim().toLowerCase();
  if (cleanId && !GENERIC_PLACEHOLDER_WORDS.has(cleanId)) return false;
  const rawTokens = `${name} ${id}`
    .toLowerCase()
    .split(/[^a-z0-9ąćęłńóśźż]+/i)
    .filter(Boolean);
  if (rawTokens.length === 0) return true;
  return rawTokens.every((t) => GENERIC_PLACEHOLDER_WORDS.has(t) || NOISE_WORDS.has(t));
}

function expectedCreators(agent: string, rawText: string): string[] {
  const lower = rawText.toLowerCase();
  if (lower.includes("claude") || /\b(?:opus|sonnet|haiku|fable)\b/.test(lower)) return ["anthropic"];
  if (lower.includes("gpt") || /\b(?:astra|terra|luna|codex)\b/.test(lower)) return ["openai"];
  if (lower.includes("gemini") || /\b(?:neon|carbon|helium|hydrogen)\b/.test(lower)) return ["google"];
  if (agent === "claude") return ["anthropic"];
  if (agent === "codex") return ["openai"];
  if (agent === "gemini") return ["google"];
  return [];
}

function scoreReleaseMatch(
  queryTokens: string[],
  candidateTokens: string[],
): number {
  if (queryTokens.length === 0 || candidateTokens.length === 0) return -1;

  const q = splitTokens(queryTokens);
  const c = splitTokens(candidateTokens);

  if (q.words.length === 0 && q.version.length === 0) return -1;

  // Guard numeric versions strictly when both sides specify one (e.g., 5.5 must never match 5.6).
  if (q.version.length > 0 && c.version.length > 0) {
    if (q.version.join(".") !== c.version.join(".")) {
      return -1;
    }
  } else if (q.version.length > 0 && c.version.length === 0) {
    return -1;
  }

  // Exact full token match (e.g. `claude opus 5 6` == `claude opus 5 6`).
  if (q.all.join(" ") === c.all.join(" ")) {
    return 1000;
  }

  // Exact brand-stripped match (e.g. `opus 5 6` == `claude opus 5 6`).
  if (q.core.length > 0 && q.core.join(" ") === c.core.join(" ")) {
    return 960;
  }

  // Every query word must appear in candidate words.
  const cWordSet = new Set(c.words);
  if (q.words.length === 0 || !q.words.every((w) => cWordSet.has(w))) {
    return -1;
  }

  // Guard variant qualifiers (e.g. `gpt-6.2` must not silently match `gpt-6.2-mini`, and vice versa).
  for (const qual of VARIANT_QUALIFIERS) {
    if (q.qualifiers.has(qual) !== c.qualifiers.has(qual)) {
      return -1;
    }
  }

  // Require no unexpected extra non-version words on candidate (e.g. `gpt 6 2` must not match `gpt 6 2 sol`).
  const qWordSet = new Set(q.words);
  const extraWords = c.words.filter((w) => !qWordSet.has(w));
  if (extraWords.length > 0) {
    return -1;
  }

  // Alias without version (e.g. `id: "opus"`, `name: "Opus"`) matching versioned release (`Claude Opus 5.6`).
  if (q.version.length === 0 && c.version.length > 0) {
    // Prefer higher numeric version for bare family aliases.
    const verBonus = c.version.reduce((acc, part, idx) => acc + Number(part) * Math.pow(0.1, idx), 0);
    return 720 + Math.min(40, verBonus * 4);
  }

  return 800;
}

function scoreEffortMatch(
  bench: ModelBenchmark,
  targetEffort: NormalizedEffort | null,
): number {
  const benchEffort =
    extractEmbeddedEffort(bench.shortName) ??
    extractEmbeddedEffort(bench.name) ??
    extractEmbeddedEffort(bench.slug);
  const isDefault =
    benchEffort === null ||
    (/\bdefault\b/i.test(bench.name) && !/\bdefault\s+fallback\b/i.test(bench.name)) ||
    (/\bdefault\b/i.test(bench.shortName) && !/\bdefault\s+fallback\b/i.test(bench.shortName));
  const isNonReasoning = benchEffort === "none";

  let score = 0;

  if (targetEffort) {
    if (benchEffort === targetEffort) {
      score += 240;
    } else if (
      (targetEffort === "max" && benchEffort === "xhigh") ||
      (targetEffort === "xhigh" && benchEffort === "max")
    ) {
      score += 180;
    } else if (
      (targetEffort === "max" || targetEffort === "xhigh") &&
      benchEffort === "high"
    ) {
      score += 140;
    } else if (targetEffort === "minimal" && benchEffort === "low") {
      score += 150;
    } else if (benchEffort !== null) {
      const dist = Math.abs(EFFORT_RANK[benchEffort] - EFFORT_RANK[targetEffort]);
      score += Math.max(0, 90 - dist * 25);
    } else if (isDefault) {
      score += 110;
    }
    if (isDefault && benchEffort !== targetEffort) {
      score += 25;
    }
  } else {
    if (isDefault) score += 180;
    if (benchEffort === "medium" || benchEffort === "high") score += 40;
  }

  if (isNonReasoning && targetEffort !== "none") {
    score -= 40;
  }

  if (bench.intelligenceIndex != null && bench.costPerTaskUsd != null) {
    score += 30;
  } else if (bench.intelligenceIndex != null) {
    score += 15;
  }

  return score;
}

/** Resolves the effective effort to evaluate for a catalog row given the picker's active effort. */
export function resolveRowEffort(
  model: { id: string; name: string; efforts?: readonly string[] },
  pickerEffort: string | null | undefined,
): string | null {
  const embedded = extractEmbeddedEffort(model.name) ?? extractEmbeddedEffort(model.id);
  if (embedded) return embedded;
  const efforts = model.efforts ?? [];
  if (efforts.length === 0) return pickerEffort ?? null;
  if (pickerEffort && efforts.includes(pickerEffort)) return pickerEffort;
  if (pickerEffort === "max" && efforts.includes("xhigh")) return "xhigh";
  if (pickerEffort === "xhigh" && efforts.includes("max")) return "max";
  return pickerEffort ?? efforts[efforts.length - 1] ?? null;
}

/**
 * Matches a Desk catalog model to its best Artificial Analysis benchmark entry,
 * preferring the variant matching the selected reasoning effort and falling back
 * to the release's default or nearest effort entry.
 */
export function matchModelBenchmark(
  model: { id: string; name: string; agent: string; efforts?: readonly string[] },
  effort: string | null | undefined,
  benchmarks: readonly ModelBenchmark[],
): ModelBenchmark | null {
  if (!benchmarks.length || isGenericPlaceholder(model.id, model.name)) {
    return null;
  }

  const nameTokens = tokenizeIdentity(model.name);
  const idTokens = tokenizeIdentity(model.id);
  const querySets: string[][] = [];

  if (nameTokens.length > 0) {
    querySets.push(nameTokens);
    if (model.agent === "claude" && CLAUDE_FAMILIES.has(nameTokens[0]) && !nameTokens.includes("claude")) {
      querySets.push(["claude", ...nameTokens]);
    }
  }
  if (idTokens.length > 0) {
    // Only use `id` as a fallback query if `name` didn't carry a more specific version
    // (e.g., `id: "opus"` + `name: "Opus 5.5"` must stay pinned to 5.5, not float to 5.6!).
    const nameHasVersion = splitTokens(nameTokens).version.length > 0;
    const idHasVersion = splitTokens(idTokens).version.length > 0;
    if (!nameHasVersion || idHasVersion) {
      querySets.push(idTokens);
    }
  }

  if (querySets.length === 0) return null;

  const targetEffort =
    extractEmbeddedEffort(model.name) ??
    extractEmbeddedEffort(model.id) ??
    normalizeEffort(resolveRowEffort(model, effort));

  const preferredCreators = expectedCreators(model.agent, `${model.name} ${model.id}`);

  let best: ModelBenchmark | null = null;
  let bestReleaseScore = -1;
  let bestTotalScore = -Infinity;

  for (const bench of benchmarks) {
    if (bench.intelligenceIndex == null && bench.costPerTaskUsd == null) continue;

    const releaseTokensList = [
      tokenizeIdentity(bench.releaseName),
      tokenizeIdentity(bench.releaseSlug),
      tokenizeIdentity(bench.shortName),
      tokenizeIdentity(bench.name),
    ].filter((t) => t.length > 0);

    let releaseScore = -1;
    for (const q of querySets) {
      for (const cand of releaseTokensList) {
        const s = scoreReleaseMatch(q, cand);
        if (s > releaseScore) releaseScore = s;
      }
    }
    if (releaseScore < 0) continue;

    const creatorLower = bench.creator.toLowerCase();
    const creatorBonus =
      preferredCreators.length > 0 && creatorLower
        ? preferredCreators.some((c) => creatorLower.includes(c))
          ? 25
          : -40
        : 0;

    const effectiveReleaseScore = releaseScore + creatorBonus;
    const effortScore = scoreEffortMatch(bench, targetEffort);
    const totalScore = effectiveReleaseScore * 1000 + effortScore;

    const better =
      effectiveReleaseScore > bestReleaseScore ||
      (effectiveReleaseScore === bestReleaseScore &&
        (totalScore > bestTotalScore ||
          (totalScore === bestTotalScore &&
            ((bench.intelligenceIndex ?? -1) > (best?.intelligenceIndex ?? -1) ||
              ((bench.intelligenceIndex ?? -1) === (best?.intelligenceIndex ?? -1) &&
                bench.slug.localeCompare(best?.slug ?? "") < 0)))));

    if (better) {
      best = bench;
      bestReleaseScore = effectiveReleaseScore;
      bestTotalScore = totalScore;
    }
  }

  return best;
}

export function benchmarkValueScore(bench: ModelBenchmark | null | undefined): number | null {
  if (!bench || bench.intelligenceIndex == null || bench.costPerTaskUsd == null) {
    return null;
  }
  if (!Number.isFinite(bench.intelligenceIndex) || !Number.isFinite(bench.costPerTaskUsd)) {
    return null;
  }
  return bench.intelligenceIndex / Math.max(bench.costPerTaskUsd, 0.01);
}

/**
 * Sorts ModelPicker catalog rows according to the chosen benchmark sort mode.
 * Unmatched models or models missing the active sort metric always sort to the bottom
 * while preserving their original provider order.
 */
export function sortCatalogRows<
  T extends { id: string; name: string; agent: string; efforts?: readonly string[] },
>(
  rows: readonly T[],
  sortMode: ModelSortMode,
  effort: string | null | undefined,
  benchmarks: readonly ModelBenchmark[],
): T[] {
  if (sortMode === "default" || rows.length <= 1) {
    return [...rows];
  }

  const decorated = rows.map((row, index) => {
    const bench = matchModelBenchmark(row, effort, benchmarks);
    let metric: number | null = null;
    if (sortMode === "intelligence") {
      metric = bench?.intelligenceIndex ?? null;
    } else if (sortMode === "cost") {
      metric = bench?.costPerTaskUsd ?? null;
    } else if (sortMode === "value") {
      metric = benchmarkValueScore(bench);
    }
    return { row, index, metric };
  });

  decorated.sort((a, b) => {
    const aKnown = a.metric != null && Number.isFinite(a.metric);
    const bKnown = b.metric != null && Number.isFinite(b.metric);
    if (!aKnown && !bKnown) return a.index - b.index;
    if (!aKnown) return 1;
    if (!bKnown) return -1;

    const diff =
      sortMode === "cost"
        ? (a.metric as number) - (b.metric as number)
        : (b.metric as number) - (a.metric as number);
    if (Math.abs(diff) > 1e-9) return diff;
    return a.index - b.index;
  });

  return decorated.map((d) => d.row);
}

export function formatIntelligence(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n)) return null;
  return `IQ ${Math.round(n)}`;
}

export function formatCostPerTask(usd: number | null | undefined): string | null {
  if (usd == null || !Number.isFinite(usd) || usd < 0) return null;
  if (usd > 0 && usd < 0.01) return "<$0.01/task";
  return `$${usd.toFixed(2)}/task`;
}

export function formatBenchmarksFreshness(
  snapshot: ModelBenchmarksSnapshot | undefined,
  nowMs: number = Date.now(),
): string {
  if (!snapshot || !snapshot.fetchedAtMs) {
    return "AA";
  }
  if (snapshot.stale) {
    return "AA · cache";
  }
  const ageMs = Math.max(0, nowMs - snapshot.fetchedAtMs);
  const hours = Math.floor(ageMs / 3_600_000);
  if (hours < 1) return "AA · świeże";
  if (hours < 24) return `AA · ${hours}h`;
  const days = Math.floor(hours / 24);
  return `AA · ${days}d`;
}

export function formatBenchmarksTooltip(snapshot: ModelBenchmarksSnapshot | undefined): string {
  if (!snapshot || !snapshot.fetchedAtMs) {
    return "Artificial Analysis Models Leaderboard · domyślna baza offline";
  }
  let when = "";
  try {
    when = new Date(snapshot.fetchedAtMs).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    when = "";
  }
  const status = snapshot.stale ? "cache offline" : "aktualne (odświeżane 1×/dzień)";
  return `Artificial Analysis (${snapshot.models.length} modeli) · ${status}${when ? ` · ${when}` : ""}`;
}

export function formatBenchmarkRowTooltip(bench: ModelBenchmark): string {
  const parts = [`Artificial Analysis · ${bench.shortName || bench.name}`];
  if (bench.intelligenceIndex != null) {
    parts.push(`Intelligence Index: ${bench.intelligenceIndex.toFixed(1)}`);
  }
  if (bench.costPerTaskUsd != null) {
    parts.push(`Cost/task: $${bench.costPerTaskUsd.toFixed(2)}`);
  }
  if (bench.price1mInput != null && bench.price1mOutput != null) {
    parts.push(`$${bench.price1mInput}/$${bench.price1mOutput} per 1M tok`);
  }
  if (bench.contextWindowTokens != null) {
    const ctx =
      bench.contextWindowTokens >= 1_000_000
        ? `${(bench.contextWindowTokens / 1_000_000).toFixed(bench.contextWindowTokens % 1_000_000 === 0 ? 0 : 1)}M ctx`
        : `${Math.round(bench.contextWindowTokens / 1_000)}k ctx`;
    parts.push(ctx);
  }
  return parts.join(" · ");
}
