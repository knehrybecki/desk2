import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Crown, Flame, RefreshCw, Repeat, Search, Sparkles, X, Zap } from "lucide-react";
import { api } from "@/lib/api";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import { decidingWindows } from "@/lib/limits";
import {
  agentLabel,
  brandAvatarId,
  catalogRows,
  effortIndex,
  effortLabel,
  effortTier,
  modelChoiceKey,
  type Catalog,
  type DiscoveredModel,
  type SelectedModel,
} from "@/lib/chatChoices";
import {
  MODEL_BENCHMARKS_STALE_MS,
  fetchModelBenchmarks,
  formatBenchmarkRowTooltip,
  formatBenchmarksFreshness,
  formatBenchmarksTooltip,
  formatCostPerTask,
  formatIntelligence,
  loadModelSortMode,
  matchModelBenchmark,
  saveModelSortMode,
  sortCatalogRows,
  type ModelSortMode,
} from "@/lib/modelBenchmarks";
import {
  MODEL_CATALOG_GC_MS,
  MODEL_CATALOG_STALE_MS,
  fetchChatCatalogCached,
  readCachedCatalog,
  readCachedCatalogTimestamp,
} from "@/lib/modelCatalogCache";
import type { Account, AccountUsage, ChatAgent } from "@desk2/protocol";
import { AgentAvatar } from "../AgentAvatar";
import "./rich-chat.css";

const SORT_OPTIONS: ReadonlyArray<{ id: ModelSortMode; label: string; title: string }> = [
  { id: "default", label: "Domyślne", title: "Kolejność dostawcy" },
  { id: "intelligence", label: "Inteligencja ↓", title: "Najwyższy Artificial Analysis Intelligence Index" },
  { id: "cost", label: "Cena ↑", title: "Najniższy koszt za zadanie (USD/task)" },
  { id: "value", label: "Opłacalność", title: "Najlepszy stosunek inteligencji do kosztu zadania" },
];

function formatReset(resetsAt: number | null): string {
  if (!resetsAt || !Number.isFinite(resetsAt)) return "";
  const ms = resetsAt > 1_000_000_000_000 ? resetsAt : resetsAt * 1000;
  try {
    return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

const DEFAULT_EFFORTS: Record<string, string[]> = {
  claude: ["low", "medium", "high", "max"],
  codex: ["low", "medium", "high", "xhigh"],
  gemini: ["low", "medium", "high", "xhigh"],
};

const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const ID_EFFORT_RE = /-(minimal|low|medium|high|xhigh|max)$/i;
const NAME_EFFORT_RE = /\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i;

type GroupedModel = DiscoveredModel & { variantIds?: Record<string, string> };

function inferEffortFromModel(m?: { id?: string; name?: string; effort?: string | null }): string | null {
  if (!m) return null;
  if (m.effort) return m.effort.toLowerCase();
  const idHit = m.id ? ID_EFFORT_RE.exec(m.id)?.[1]?.toLowerCase() : null;
  if (idHit) return idHit;
  const nameHit = m.name ? NAME_EFFORT_RE.exec(m.name)?.[1]?.toLowerCase() : null;
  return nameHit ?? null;
}

/**
 * Collapses effort-suffixed variants (like Antigravity's `gemini-4-neon-low/medium/high/xhigh`)
 * into a single clean model row with a real interactive effort slider that resolves back to
 * the exact CLI variant ID when picked or adjusted.
 */
function groupEffortVariants(list: DiscoveredModel[]): GroupedModel[] {
  const buckets = new Map<string, { order: number; baseName: string; agent: ChatAgent; program?: string; variants: Map<string, DiscoveredModel> }>();
  const singles: { order: number; model: GroupedModel }[] = [];

  list.forEach((m, order) => {
    if (m.efforts.length > 0) {
      singles.push({ order, model: m });
      return;
    }
    const idMatch = ID_EFFORT_RE.exec(m.id);
    const nameMatch = NAME_EFFORT_RE.exec(m.name);
    const level = (idMatch?.[1] ?? nameMatch?.[1])?.toLowerCase();
    if (!level) {
      singles.push({ order, model: m });
      return;
    }
    const baseId = idMatch ? m.id.slice(0, -idMatch[0].length) : m.id;
    const baseName = nameMatch ? m.name.slice(0, -nameMatch[0].length).trim() : m.name;
    const key = `${m.agent}:${baseId.toLowerCase()}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { order, baseName, agent: m.agent, program: m.program, variants: new Map() };
      buckets.set(key, bucket);
    }
    if (!bucket.variants.has(level)) bucket.variants.set(level, m);
  });

  const combined: { order: number; model: GroupedModel }[] = [...singles];
  for (const bucket of buckets.values()) {
    if (bucket.variants.size < 2) {
      const only = [...bucket.variants.values()][0];
      combined.push({ order: bucket.order, model: only });
      continue;
    }
    const efforts = EFFORT_ORDER.filter((lv) => bucket.variants.has(lv));
    const variantIds: Record<string, string> = {};
    for (const lv of efforts) {
      variantIds[lv] = bucket.variants.get(lv)!.id;
    }
    const preferred = efforts.includes("high") ? "high" : efforts.includes("medium") ? "medium" : efforts[efforts.length - 1];
    combined.push({
      order: bucket.order,
      model: {
        agent: bucket.agent,
        id: variantIds[preferred],
        name: bucket.baseName,
        efforts: [...efforts],
        program: bucket.program,
        variantIds,
      },
    });
  }

  combined.sort((a, b) => a.order - b.order);
  return combined.map((c) => c.model);
}

function resolveVariantModel(m: GroupedModel, desiredEffort: string | null): DiscoveredModel {
  const nextEffort = desiredEffort && m.efforts.includes(desiredEffort)
    ? desiredEffort
    : m.efforts.at(-1) ?? null;
  const resolvedId = (nextEffort && m.variantIds?.[nextEffort]) || m.id;
  return {
    agent: m.agent,
    id: resolvedId,
    name: m.name,
    efforts: m.efforts,
    ...(m.program ? { program: m.program } : {}),
  };
}

function matchesSelectedModel(row: GroupedModel, sel?: SelectedModel): boolean {
  if (!sel || row.agent !== sel.agent) return false;
  if (modelChoiceKey(row) === modelChoiceKey(sel)) return true;
  if (row.variantIds && Object.values(row.variantIds).includes(sel.id)) return true;
  const selBase = sel.id.replace(ID_EFFORT_RE, "");
  if (selBase !== sel.id && row.id === selBase && row.efforts.length > 0) return true;
  return false;
}

function accountQuotaInfo(acc: Account, usageList: AccountUsage[]): { exhausted: boolean; pct: number | null; reset: string } {
  const entry = usageList.find((u) => u.accountId === acc.id);
  if (!entry || !entry.windows.length) return { exhausted: false, pct: null, reset: "" };
  const windows = decidingWindows(entry.windows);
  const worst = [...windows].sort((a, b) => b.usedPercent - a.usedPercent)[0];
  const exhausted = windows.some((w) => w.usedPercent >= 99.5);
  const hit = exhausted
    ? windows.filter((w) => w.usedPercent >= 99.5).sort((a, b) => (a.resetsAt || Infinity) - (b.resetsAt || Infinity))[0]
    : undefined;
  return {
    exhausted,
    pct: worst ? Math.round(worst.usedPercent) : null,
    reset: hit ? formatReset(hit.resetsAt) : "",
  };
}

export function ModelPicker({
  cwd,
  account = "",
  agent,
  selected,
  autoActive = false,
  managerActive = false,
  fastActive = false,
  ultracodeActive = false,
  persistentActive = false,
  onPick,
  onAccountChange,
  onEffortChange,
  onToggleFast,
  onToggleUltracode,
  onToggleManager,
  onTogglePersistent,
  onClose,
  allowAuto = true,
  known = [],
}: {
  cwd: string;
  account?: string;
  agent?: ChatAgent;
  selected?: SelectedModel;
  autoActive?: boolean;
  managerActive?: boolean;
  fastActive?: boolean;
  ultracodeActive?: boolean;
  persistentActive?: boolean;
  onPick: (m: SelectedModel | null, account?: string) => void;
  onAccountChange?: (accountId: string) => void;
  /** `model` is the one in use, resolved for this level; none when the list does not have it: then only the level changes. */
  onEffortChange?: (effort: string, model?: DiscoveredModel) => void;
  onToggleFast?: () => void;
  onToggleUltracode?: () => void;
  onToggleManager?: () => void;
  onTogglePersistent?: () => void;
  onClose: () => void;
  allowAuto?: boolean;
  known?: DiscoveredModel[];
}) {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState<string>(agent ?? selected?.agent ?? "claude");
  const isClaudeActive = !autoActive && (selected ? selected.agent === "claude" : (agent ?? "claude") === "claude");
  const [stagedClaudeAccount, setStagedClaudeAccount] = useState("");
  const [sortMode, setSortMode] = useState<ModelSortMode>(() => loadModelSortMode());
  const [refreshingBenchmarks, setRefreshingBenchmarks] = useState(false);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [focus, setFocus] = useState(0);
  const [choice, setChoice] = useState<GroupedModel | undefined>(selected);
  const [effort, setEffort] = useState(() => inferEffortFromModel(selected) ?? "high");
  const [dragging, setDragging] = useState(false);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragValueRef = useRef<string | null>(null);

  useEffect(() => {
    const inferred = inferEffortFromModel(selected);
    if (inferred) setEffort(inferred);
  }, [selected?.effort, selected?.id]);

  const benchmarksQuery = useQuery({
    queryKey: ["model-benchmarks"],
    queryFn: () => fetchModelBenchmarks(false),
    staleTime: MODEL_BENCHMARKS_STALE_MS,
    gcTime: MODEL_BENCHMARKS_STALE_MS,
    retry: false,
  });

  const updateSortMode = (next: ModelSortMode) => {
    setSortMode(next);
    saveModelSortMode(next);
    setFocus(0);
  };

  const handleRefreshBenchmarks = async () => {
    if (refreshingBenchmarks) return;
    setRefreshingBenchmarks(true);
    try {
      const fresh = await fetchModelBenchmarks(true);
      queryClient.setQueryData(["model-benchmarks"], fresh);
    } finally {
      setRefreshingBenchmarks(false);
    }
  };

  // Passing a Claude-specific profile id into an unscoped multi-provider `chat_catalog`
  // probe makes Codex and Antigravity reject the entire catalog request.
  // Keyed by provider/account (NOT cwd) + backed by localStorage so opening the picker is instant.
  const catalogAccount = agent ? account : "";
  const catalog = useQuery({
    queryKey: ["chat-catalog", catalogAccount, agent ?? "all"],
    queryFn: () => fetchChatCatalogCached(cwd, catalogAccount, agent, false),
    initialData: () => readCachedCatalog(catalogAccount, agent),
    initialDataUpdatedAt: () => readCachedCatalogTimestamp(catalogAccount, agent),
    placeholderData: (prev) => prev,
    staleTime: MODEL_CATALOG_STALE_MS,
    gcTime: MODEL_CATALOG_GC_MS,
    retry: false,
  });
  const installedAgents = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.listAgents(),
    staleTime: 60_000,
    retry: false,
  });
  const accountsQuery = useQuery({
    queryKey: ["accounts"],
    queryFn: () => api.accountsList(),
    staleTime: 30_000,
    retry: false,
  });
  const limits = useQuery({
    queryKey: ["usage"],
    queryFn: () => api.usage(["claude", "codex", "gemini", "agy"]),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const claudeAccountUsage = useQuery({
    queryKey: ["accounts-usage", "claude"],
    queryFn: () => api.accountsUsage(["claude"]),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });

  const installedList = installedAgents.data ?? [];
  const installedSet = useMemo(
    () => new Set(installedList.filter((a) => a.installed).map((a) => a.id)),
    [installedList],
  );
  const geminiProgram = useMemo(() => {
    if (catalog.data?.programs?.gemini) return catalog.data.programs.gemini;
    const gem = installedList.find((a) => a.id === "gemini" && a.installed);
    if (gem?.command === "agy") return "agy";
    if (installedSet.has("antigravity")) return "agy";
    return undefined;
  }, [catalog.data?.programs?.gemini, installedList, installedSet]);

  const providers = useMemo(() => {
    if (agent) return [agent];
    const candidates = ["claude", "codex", "gemini", "opencode"] as const;
    const list = candidates.filter((p) => {
      if (!installedAgents.data) return p !== "opencode";
      if (p === "gemini") return installedSet.has("gemini") || installedSet.has("antigravity");
      return installedSet.has(p);
    });
    const own = installedList.filter((a) => a.installed && a.acpModes).map((a) => a.id);
    return list.length + own.length > 0 ? [...list, ...own] : ["claude"];
  }, [agent, installedAgents.data, installedList, installedSet]);

  useEffect(() => {
    if (!providers.includes(provider)) {
      setProvider(providers[0] ?? "claude");
    }
  }, [provider, providers]);

  // Merge real CLI catalog + known + clean fallback models for installed built-in providers while CLI probes load.
  const models = useMemo(() => {
    const discovered = [...(catalog.data?.models ?? []), ...known];
    const hasProviderModels = new Set(discovered.map((m) => m.agent));
    const fallbacks: DiscoveredModel[] = CHAT_MODELS
      .filter((m) => providers.includes(m.agent) && !hasProviderModels.has(m.agent))
      .map((m) => ({
        agent: m.agent,
        id: m.id,
        name: m.agent === "gemini" && geminiProgram === "agy" ? "Antigravity (domyślny)" : m.name,
        efforts: DEFAULT_EFFORTS[m.agent] ?? [],
        program: m.agent === "gemini" ? geminiProgram : undefined,
      }));
    // An agent outside CHAT_MODELS can always start on the model it is set up with.
    for (const a of installedList) {
      if (a.acpModes && !hasProviderModels.has(a.id)) fallbacks.push({ agent: a.id, id: "", name: "Model domyślny", efforts: [] });
    }
    const deduped = [...discovered, ...fallbacks].filter(
      (m, i, arr) => providers.includes(m.agent) && arr.findIndex((v) => modelChoiceKey(v) === modelChoiceKey(m)) === i,
    );
    return groupEffortVariants(deduped);
  }, [catalog.data?.models, known, providers, geminiProgram, installedList]);

  const claudeAccounts = useMemo(
    () => (accountsQuery.data ?? []).filter((a) => a.agent === "claude"),
    [accountsQuery.data],
  );
  const effectiveClaudeAccount = (isClaudeActive ? account : stagedClaudeAccount)
    || claudeAccounts.find((a) => a.isDefault)?.id
    || claudeAccounts[0]?.id
    || "";

  const searching = query.trim().length > 0;
  const effectiveProviderFilter = searching ? "all" : provider;
  const benchmarks = benchmarksQuery.data?.models ?? [];
  const rawRows = catalogRows(
    models,
    query,
    effectiveProviderFilter,
    limits.data ?? [],
    { ...(catalog.data?.programs ?? {}), ...(geminiProgram ? { gemini: geminiProgram } : {}) },
    provider === "claude" ? effectiveClaudeAccount : undefined,
    claudeAccountUsage.data ?? [],
  );
  const rows = useMemo(
    () => sortCatalogRows(rawRows, sortMode, effort, benchmarks),
    [rawRows, sortMode, effort, benchmarks],
  );

  const active: GroupedModel | undefined =
    (choice && rows.find((r) => modelChoiceKey(r) === modelChoiceKey(choice)))
    ?? rows.find((r) => matchesSelectedModel(r, selected))
    ?? rows[focus]
    ?? rows[0];
  // The slider changes only the level of the model in use. The pointer passes over other rows on its way to it,
  // and a model missing from the list must not turn into the first one there.
  const current = rows.find((r) => matchesSelectedModel(r, selected));
  const efforts = !onEffortChange
    ? active?.efforts ?? []
    : current?.efforts ?? (selected?.efforts.length ? selected.efforts : DEFAULT_EFFORTS[selected?.agent ?? agent ?? "claude"] ?? []);
  const activeEffortIdx = efforts.length ? effortIndex(efforts, effort) : 0;
  const activeEffort = efforts[activeEffortIdx] ?? effort;
  const tier = effortTier(activeEffort, efforts);
  const ratio = efforts.length > 1 ? activeEffortIdx / (efforts.length - 1) : 1;

  const commitEffort = (level: string) => {
    setEffort(level);
    onEffortChange?.(level, current && resolveVariantModel(current, level));
  };

  const pickModel = (m: GroupedModel) => {
    if (rows.find((r) => modelChoiceKey(r) === modelChoiceKey(m))?.disabled) return;
    const nextEffort = m.efforts.includes(effort) ? effort : m.efforts.at(-1) ?? null;
    const resolved = { ...resolveVariantModel(m, nextEffort), effort: nextEffort };
    if (m.agent === "claude" && !isClaudeActive && stagedClaudeAccount) onPick(resolved, stagedClaudeAccount);
    else onPick(resolved);
    onClose();
  };

  useEffect(() => setFocus(0), [query, provider]);

  const effortAtPointer = (clientX: number): string | null => {
    const el = trackRef.current;
    if (!el || efforts.length < 2) return efforts[0] ?? null;
    const rect = el.getBoundingClientRect();
    const pad = 15;
    const span = Math.max(1, rect.width - pad * 2);
    const t = Math.max(0, Math.min(1, (clientX - rect.left - pad) / span));
    const idx = Math.round(t * (efforts.length - 1));
    return efforts[idx] ?? null;
  };

  const onTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (efforts.length < 2) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    const level = effortAtPointer(e.clientX);
    if (level) {
      dragValueRef.current = level;
      setEffort(level);
    }
  };

  const onTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const level = effortAtPointer(e.clientX);
    if (level && level !== dragValueRef.current) {
      dragValueRef.current = level;
      setEffort(level);
    }
  };

  const onTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);
    const level = effortAtPointer(e.clientX) ?? dragValueRef.current;
    dragValueRef.current = null;
    if (level) commitEffort(level);
  };

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setFocus((n) => {
        const next = Math.max(0, Math.min(rows.length - 1, n + (e.key === "ArrowDown" ? 1 : -1)));
        if (rows[next]) setChoice(rows[next]);
        return next;
      });
      return;
    }
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && efforts.length > 1) {
      const target = e.target as HTMLElement | null;
      const inSearch = target?.tagName === "INPUT" && (target as HTMLInputElement).type === "search";
      if (!inSearch || e.altKey) {
        e.preventDefault();
        const nextIdx = Math.max(0, Math.min(efforts.length - 1, activeEffortIdx + (e.key === "ArrowRight" ? 1 : -1)));
        commitEffort(efforts[nextIdx]);
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      const idx = Number(e.key) - 1;
      if (providers.length > 1 && idx < providers.length) {
        setProvider(providers[idx]);
      } else {
        const m = rows[idx];
        if (m && !m.disabled) pickModel(m);
      }
      return;
    }
    if (e.key === "Enter" && rows[focus] && !rows[focus].disabled) {
      e.preventDefault();
      pickModel(rows[focus]);
    }
  };

  const selectedKey = selected ? modelChoiceKey(selected) : null;
  const showRail = providers.length > 1;
  const showTopModes = allowAuto || Boolean(onToggleManager);
  const showClaudeProfiles = !searching && provider === "claude" && claudeAccounts.length > 0 && Boolean(onAccountChange);
  const showUltracode = Boolean(onToggleUltracode) && (active?.agent === "claude" || provider === "claude" || autoActive);

  return (
    <div className="model-browser" data-effort-tier={efforts.length ? tier : undefined} onKeyDown={handleKey} role="dialog" aria-label="Wybierz model">
      <div className="model-browser-head">
        <Search size={15} className="model-search-icon" aria-hidden="true" />
        <input
          autoFocus
          type="search"
          className="model-browser-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Szukaj modeli i agentów…"
          aria-label="Szukaj modelu"
        />
        {query && (
          <button type="button" className="model-head-btn" aria-label="Wyczyść szukanie" onClick={() => setQuery("")}>
            <X size={13} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className={`model-head-btn${catalog.isFetching || refreshingCatalog ? " is-spin" : ""}`}
          title="Odśwież katalog modeli"
          aria-label="Odśwież katalog modeli"
          onClick={() => {
            if (refreshingCatalog) return;
            setRefreshingCatalog(true);
            void fetchChatCatalogCached(cwd, catalogAccount, agent, true)
              .then((fresh) => {
                queryClient.setQueryData(["chat-catalog", catalogAccount, agent ?? "all"], fresh);
              })
              .finally(() => setRefreshingCatalog(false));
          }}
        >
          <RefreshCw size={13} aria-hidden="true" />
        </button>
      </div>

      {showTopModes && (
        <div className="model-top-modes" role="group" aria-label="Tryb wyboru modelu">
          {allowAuto && (
            <button
              type="button"
              className="model-top-mode"
              aria-pressed={autoActive}
              title="Automatycznie dobiera najlepszy dostępny model do treści promptu i limitów"
              onClick={() => {
                onPick(null);
                onClose();
              }}
            >
              <span className="model-top-mode-ico is-auto" aria-hidden="true">
                <Sparkles size={14} />
              </span>
              <span className="model-top-mode-copy">
                <span className="model-top-mode-title">Auto</span>
                <span className="model-top-mode-sub">Dobiera model do promptu</span>
              </span>
              {autoActive && <Check size={14} className="choice-check" aria-hidden="true" />}
            </button>
          )}
          {onToggleManager && (
            <button
              type="button"
              className="model-top-mode"
              aria-pressed={managerActive}
              title="Wybrany model pełni rolę kierownika — rozbija pracę i zleca podzadania innym dostępnym modelom"
              onClick={onToggleManager}
            >
              <span className="model-top-mode-ico is-mgr" aria-hidden="true">
                <Crown size={14} />
              </span>
              <span className="model-top-mode-copy">
                <span className="model-top-mode-title">Kierownik</span>
                <span className="model-top-mode-sub">Zleca innym modelom</span>
              </span>
              {managerActive && <Check size={14} className="choice-check" aria-hidden="true" />}
            </button>
          )}
        </div>
      )}

      <div className={`model-browser-grid${showRail ? "" : " is-single"}`}>
        {showRail && (
          <nav aria-label="Dostawcy" className="model-providers">
            {providers.map((p, idx) => {
              const prog = p === "gemini" ? geminiProgram : catalog.data?.programs?.[p];
              const label = agentLabel(p, prog);
              const avId = brandAvatarId(p, prog);
              return (
                <button
                  key={p}
                  type="button"
                  className="model-provider-icon"
                  aria-pressed={!searching && p === provider}
                  aria-label={label}
                  title={`${label} · ⌘${idx + 1}`}
                  onClick={() => {
                    setQuery("");
                    setProvider(p);
                  }}
                >
                  <AgentAvatar id={avId} size="sm" />
                </button>
              );
            })}
          </nav>
        )}

        <div className="model-panel">
          {showClaudeProfiles && (
            <div className="model-profile-bar" role="group" aria-label="Profil Claude">
              <span className="model-profile-lbl">Profil</span>
              <div className="model-profile-pills">
                {claudeAccounts.map((acc) => {
                  const activeProfile = acc.id === effectiveClaudeAccount;
                  const q = accountQuotaInfo(acc, claudeAccountUsage.data ?? []);
                  const statusTitle = q.exhausted
                    ? q.reset ? `Limit wykorzystany · odnowienie ${q.reset}` : "Limit wykorzystany"
                    : q.pct !== null ? `Zużycie: ${q.pct}%` : acc.dir;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      className={`model-profile-pill${q.exhausted ? " is-exhausted" : ""}`}
                      aria-pressed={activeProfile}
                      title={statusTitle}
                      onClick={() => {
                        if (isClaudeActive) onAccountChange?.(acc.id);
                        else setStagedClaudeAccount(acc.id);
                      }}
                    >
                      <span className={`model-profile-dot${q.exhausted ? " is-limit" : ""}`} aria-hidden="true" />
                      <span className="clip">{acc.name}</span>
                      {q.exhausted && q.reset && <span className="model-profile-meta">{q.reset}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="model-sort-bar" role="group" aria-label="Sortowanie modeli">
            <div className="model-sort-pills">
              {SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="model-sort-pill"
                  aria-pressed={sortMode === opt.id}
                  title={opt.title}
                  onClick={() => updateSortMode(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="model-bench-meta" title={formatBenchmarksTooltip(benchmarksQuery.data)}>
              <span className={`model-bench-tag${benchmarksQuery.data?.stale ? " is-stale" : ""}`}>
                {formatBenchmarksFreshness(benchmarksQuery.data)}
              </span>
              <button
                type="button"
                className={`model-bench-refresh${refreshingBenchmarks || benchmarksQuery.isFetching ? " is-spin" : ""}`}
                aria-label="Odśwież ranking Artificial Analysis"
                title="Odśwież dane z Artificial Analysis teraz"
                disabled={refreshingBenchmarks}
                onClick={() => void handleRefreshBenchmarks()}
              >
                <RefreshCw size={11} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div role="listbox" aria-label="Modele" className="model-list">
            {rows.map((m, i) => {
              const key = modelChoiceKey(m);
              const isSelected = !autoActive && matchesSelectedModel(m, selected);
              const reset = m.disabled ? formatReset(m.resetsAt) : "";
              const avId = brandAvatarId(m.agent, m.program ?? (m.agent === "gemini" ? geminiProgram : undefined));
              const bench = matchModelBenchmark(m, effort, benchmarks);
              const iqText = formatIntelligence(bench?.intelligenceIndex);
              const costText = formatCostPerTask(bench?.costPerTaskUsd);
              return (
                <button
                  key={key}
                  type="button"
                  role="option"
                  aria-selected={i === focus}
                  className={`choice model-row${isSelected ? " is-selected" : ""}`}
                  disabled={m.disabled}
                  onFocus={() => {
                    setFocus(i);
                    setChoice(m);
                  }}
                  onMouseEnter={() => setChoice(m)}
                  onClick={() => pickModel(m)}
                >
                  {searching && showRail && <AgentAvatar id={avId} size="xs" />}
                  <span className="choice-main">
                    <span className="choice-title clip">{m.name}</span>
                    {m.disabled && (
                      <small className="choice-sub mono clip is-limit">
                        {reset ? `Limit · odnowienie ${reset}` : "Limit wykorzystany"}
                      </small>
                    )}
                  </span>
                  {bench && (iqText || costText) && (
                    <span className="model-metrics" title={formatBenchmarkRowTooltip(bench)}>
                      {iqText && (
                        <span
                          className={`model-metric model-metric--iq${
                            sortMode === "intelligence" || sortMode === "value" ? " is-emph" : ""
                          }`}
                        >
                          {iqText}
                        </span>
                      )}
                      {costText && (
                        <span
                          className={`model-metric model-metric--cost${
                            sortMode === "cost" || sortMode === "value" ? " is-emph" : ""
                          }`}
                        >
                          {costText}
                        </span>
                      )}
                    </span>
                  )}
                  {isSelected && <Check size={15} className="choice-check" aria-hidden="true" />}
                </button>
              );
            })}

            {catalog.isFetching && !rows.length && (
              <p className="model-empty" role="status">
                Odczyt modeli z CLI…
              </p>
            )}
            {!catalog.isFetching && !rows.length && <p className="model-empty">Brak pasujących modeli.</p>}
          </div>
        </div>
      </div>

      {(efforts.length > 0 || onToggleFast || showUltracode) && (
        <div className="model-effort" data-tier={efforts.length ? tier : undefined}>
          {efforts.length > 0 && (
            <>
              <div className="effort-readout" data-tier={tier}>
                {tier === "max" && <Flame size={14} className="effort-flame" aria-hidden="true" />}
                <span className="effort-name">{effortLabel(activeEffort)}</span>
              </div>

              <div
                ref={trackRef}
                className={`effort-track${dragging ? " is-dragging" : ""}`}
                data-tier={tier}
                style={{ "--pos": String(ratio) } as React.CSSProperties}
                onPointerDown={onTrackPointerDown}
                onPointerMove={onTrackPointerMove}
                onPointerUp={onTrackPointerUp}
                onPointerCancel={onTrackPointerUp}
              >
                <span className="effort-fill" aria-hidden="true" />
                <span className="effort-stops" aria-hidden="true">
                  {efforts.map((level, idx) => {
                    const dotRatio = efforts.length > 1 ? idx / (efforts.length - 1) : 1;
                    const passed = idx < activeEffortIdx;
                    const current = idx === activeEffortIdx;
                    return (
                      <span
                        key={level}
                        className={`effort-dot${passed ? " is-passed" : ""}${current ? " is-current" : ""}`}
                        style={{ "--dot": String(dotRatio) } as React.CSSProperties}
                      />
                    );
                  })}
                </span>
                <span className="effort-thumb" aria-hidden="true">
                  <i />
                </span>
                {tier === "max" && (
                  <span className="effort-sparks" aria-hidden="true">
                    <i className="effort-spark s1" />
                    <i className="effort-spark s2" />
                    <i className="effort-spark s3" />
                  </span>
                )}
                <input
                  aria-label="Wysiłek modelu"
                  className="effort-range-sr"
                  type="range"
                  min="0"
                  max={efforts.length - 1}
                  step="1"
                  value={activeEffortIdx}
                  onChange={(e) => {
                    const next = efforts[Number(e.target.value)];
                    if (next) commitEffort(next);
                  }}
                />
              </div>
            </>
          )}
          {(showUltracode || onToggleFast) && (
            <div className="model-mode-pills" role="group" aria-label="Tryb odpowiedzi">
              {showUltracode && (
                <button
                  type="button"
                  className="model-mode-pill model-mode-pill--ultra"
                  aria-pressed={ultracodeActive}
                  title="Ultracode — maksymalny wysiłek, głęboka analiza i weryfikacja testami"
                  onClick={onToggleUltracode}
                >
                  <span>Ultracode</span>
                </button>
              )}
              {onToggleFast && (
                <button
                  type="button"
                  className="model-mode-pill model-mode-pill--fast"
                  aria-pressed={fastActive}
                  title="Szybki tryb — niskie opóźnienie i zwięzłe odpowiedzi"
                  onClick={onToggleFast}
                >
                  <Zap size={12} aria-hidden="true" />
                  <span>Fast</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {onTogglePersistent && (
        <div className="model-addon-bar">
          <button
            type="button"
            className="model-addon-btn"
            aria-pressed={persistentActive}
            title="Dodatek działający z każdym modelem — Desk automatycznie wysyła kolejne rundy do realizacji celu"
            onClick={() => {
              onTogglePersistent();
              onClose();
            }}
          >
            <Repeat size={13} aria-hidden="true" />
            <span className="model-addon-title">Tryb wytrwały</span>
            <span className="model-addon-sub">dodatek · dowolny model</span>
            <span className="model-addon-pill">{persistentActive ? "Aktywny" : "Konfiguruj"}</span>
          </button>
        </div>
      )}

      {catalog.isError && (
        <p className="model-err" role="alert">
          {String(catalog.error)}
        </p>
      )}
    </div>
  );
}
