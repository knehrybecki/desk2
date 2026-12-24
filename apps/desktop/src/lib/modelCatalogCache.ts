import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./runtime";
import type { Catalog } from "./chatChoices";
import { fetchModelBenchmarks } from "./modelBenchmarks";

// v3: the list has agents that v2 did not know; an older saved one would hide them.
const STORAGE_KEY = "desk2.chatCatalog.cache.v3";
export const MODEL_CATALOG_STALE_MS = 10 * 60 * 1000;
export const MODEL_CATALOG_GC_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface CacheEntry {
  catalog: Catalog;
  fetchedAt: number;
}

type CacheStore = Record<string, CacheEntry>;

const inFlight = new Map<string, Promise<Catalog>>();

export function catalogCacheScope(account: string, agent?: string): string {
  return `${agent || "all"}::${account || ""}`;
}

function readStore(): CacheStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as CacheStore;
  } catch {
    return {};
  }
}

function writeStore(store: CacheStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore quota or storage errors.
  }
}

export function readCachedCatalog(account: string, agent?: string): Catalog | undefined {
  const scope = catalogCacheScope(account, agent);
  const store = readStore();
  const entry = store[scope];
  if (!entry || !entry.catalog || !Array.isArray(entry.catalog.models)) return undefined;
  if (Date.now() - entry.fetchedAt > MAX_STORED_AGE_MS) return undefined;
  return entry.catalog;
}

export function readCachedCatalogTimestamp(account: string, agent?: string): number | undefined {
  const scope = catalogCacheScope(account, agent);
  const entry = readStore()[scope];
  return typeof entry?.fetchedAt === "number" ? entry.fetchedAt : undefined;
}

function saveCachedCatalog(account: string, agent: string | undefined, catalog: Catalog): void {
  if (!catalog.models.length && catalog.errors.length > 0) {
    // Never overwrite a good cached catalog with an empty transient error response.
    if (readCachedCatalog(account, agent)?.models.length) return;
  }
  const scope = catalogCacheScope(account, agent);
  const store = readStore();
  store[scope] = { catalog, fetchedAt: Date.now() };
  writeStore(store);
}

/**
 * Fetches CLI model catalog with localStorage persistence + in-flight deduplication.
 * When `force` is false and a fresh cached entry exists, returns it immediately without
 * re-probing CLIs.
 */
export async function fetchChatCatalogCached(
  cwd: string,
  account: string,
  agent?: string,
  force = false,
): Promise<Catalog> {
  if (!isTauriRuntime()) return { models: [], errors: [] };
  const scope = catalogCacheScope(account, agent);
  if (!force) {
    const cached = readCachedCatalog(account, agent);
    const ts = readCachedCatalogTimestamp(account, agent);
    if (cached && cached.models.length > 0 && ts && Date.now() - ts < MODEL_CATALOG_STALE_MS) {
      return cached;
    }
  }
  const existing = inFlight.get(scope);
  if (existing && !force) return existing;
  const req = invoke<Catalog>("chat_catalog", { cwd, account, agent })
    .then((fresh) => {
      saveCachedCatalog(account, agent, fresh);
      return fresh;
    })
    .catch((err) => {
      const fallback = readCachedCatalog(account, agent);
      if (fallback) return fallback;
      throw err;
    })
    .finally(() => {
      if (inFlight.get(scope) === req) inFlight.delete(scope);
    });
  inFlight.set(scope, req);
  return req;
}

/** Silently pre-warms both CLI model catalogs and Artificial Analysis benchmarks in the background. */
export function prefetchModelsInBackground(cwd: string): void {
  if (!isTauriRuntime() || !cwd) return;
  void fetchChatCatalogCached(cwd, "", undefined, false).catch(() => {});
  void fetchModelBenchmarks(false).catch(() => {});
}
