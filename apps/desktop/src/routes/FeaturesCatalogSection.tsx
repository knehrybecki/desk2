import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Kbd } from "@/components/ui/kbd";
import { Seg } from "@/components/ui/seg";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import {
  FEATURE_CATALOG,
  FEATURE_CATEGORIES,
  featureCounts,
  filterFeatures,
  LATEST_FEATURE_VERSION,
  resolveFeatureShortcut,
  type FeatureCategory,
  type FeatureEntry,
  type FeatureFilter,
  type FeatureRuntimeContext,
  type FeatureSandboxId,
  type FeatureStatus,
} from "@/lib/featureCatalog";
import { SCREEN_ROUTE } from "@/lib/nav";
import type { OptionTab } from "@/lib/optionTabs";
import { isMac } from "@/lib/platform";
import { loadAutoCleanupPrefs, saveAutoCleanupPrefs } from "@/lib/sessionCleanup";
import { useDesk } from "@/state/deskContext";
import { useGestures } from "@/state/gestures";
import { usePrefs, useT } from "@/state/prefs";
import { FeatureTryDrawer } from "./FeatureTryDrawer";

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

interface Props {
  initialFilter?: FeatureFilter;
  onOpenSetting: (tab: OptionTab, row?: string) => void;
}

function StatusPill({ status }: { status: FeatureStatus }) {
  const t = useT();
  const label =
    status === "enabled"
      ? t("feat.statusEnabled")
      : status === "disabled"
        ? t("feat.statusDisabled")
        : status === "needs-permission"
          ? t("feat.statusPermission")
          : t("feat.statusMacos");

  return (
    <span className="fc-status" data-tone={status}>
      {status === "enabled" && (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <path d="M20 6 9 17l-5-5" />
        </svg>
      )}
      {status === "disabled" && (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="12" cy="12" r="8" />
        </svg>
      )}
      {status === "needs-permission" && (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
        </svg>
      )}
      {status === "macos-only" && (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <rect x="3" y="4" width="18" height="12" rx="2" />
          <path d="M8 20h8M12 16v4" />
        </svg>
      )}
      {label}
    </span>
  );
}

export function FeaturesCatalogSection({ initialFilter = "all", onOpenSetting }: Props) {
  const t = useT();
  const { lang } = usePrefs();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { layout, updateLayout } = useDesk();
  const gestures = useGestures();
  const mac = isMac();
  const tauri = isTauri();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FeatureFilter>(initialFilter);
  const [category, setCategory] = useState<FeatureCategory | "all">("all");
  const [autoCleanup, setAutoCleanup] = useState(() => loadAutoCleanupPrefs());
  const [lazyMcpLocal, setLazyMcpLocal] = useState(true);
  const [activeSandbox, setActiveSandbox] = useState<{ feature: FeatureEntry; sandboxId: FeatureSandboxId } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  const perms = useQuery({
    queryKey: ["features-screen-permissions"],
    queryFn: () => api.screenPermissions(),
    enabled: tauri,
    retry: false,
    staleTime: 30_000,
  });

  const lazyMcp = useQuery({
    queryKey: ["features-lazy-mcp"],
    queryFn: () => api.mcpLazyOverview(),
    enabled: tauri,
    retry: false,
    staleTime: 30_000,
  });

  const lazyMcpEnabled = lazyMcp.data ? lazyMcp.data.enabled : lazyMcpLocal;
  const hasStatusError = Boolean(perms.error || lazyMcp.error);

  const ctx: FeatureRuntimeContext = useMemo(
    () => ({
      layout,
      isMac: mac,
      gesturesEnabled: gestures.enabled,
      autoCleanupEnabled: autoCleanup.enabled,
      lazyMcpEnabled,
      screenPerms: perms.data
        ? {
            supported: perms.data.supported,
            accessibility: perms.data.accessibility,
            screenRecording: perms.data.screenRecording,
          }
        : null,
      hasRemotePeers: false,
      hasPhonePaired: false,
    }),
    [layout, mac, gestures.enabled, autoCleanup.enabled, lazyMcpEnabled, perms.data],
  );

  const counts = useMemo(() => featureCounts(FEATURE_CATALOG, ctx), [ctx]);
  const visible = useMemo(
    () => filterFeatures(FEATURE_CATALOG, ctx, { query, filter, category, lang }),
    [ctx, query, filter, category, lang],
  );

  const countLabel = (n: number) =>
    n === 1 ? t("feat.countOne", { n }) : n < 5 ? t("feat.countFew", { n }) : t("feat.countMany", { n });

  const handleToggle = (entry: FeatureEntry, next: boolean) => {
    const name = entry.title[lang];
    if (entry.toggle === "manager-mode") {
      void updateLayout({ mcpEnabled: next }).catch((e) => toast(String(e)));
      toast(t(next ? "feat.toggledOn" : "feat.toggledOff", { name }));
      return;
    }
    if (entry.toggle === "sessions-cleanup") {
      const updated = { ...autoCleanup, enabled: next };
      saveAutoCleanupPrefs(updated);
      setAutoCleanup(updated);
      toast(t(next ? "feat.toggledOn" : "feat.toggledOff", { name }));
      return;
    }
    if (entry.toggle === "hand-gestures") {
      gestures.setEnabled(next);
      toast(t(next ? "feat.toggledOn" : "feat.toggledOff", { name }));
      return;
    }
    if (entry.toggle === "lazy-mcp") {
      setLazyMcpLocal(next);
      if (tauri) {
        void api
          .mcpLazySetEnabled(next)
          .then((overview) => {
            qc.setQueryData(["features-lazy-mcp"], overview);
            toast(t(next ? "feat.toggledOn" : "feat.toggledOff", { name }));
          })
          .catch((e) => toast(String(e)));
      } else {
        toast(t(next ? "feat.toggledOn" : "feat.toggledOff", { name }));
      }
    }
  };

  const handleTry = (entry: FeatureEntry, status: FeatureStatus) => {
    if (status === "macos-only") {
      toast(t("feat.macosOnlyHint"));
      return;
    }
    if (entry.tryAction.kind === "sandbox") {
      setActiveSandbox({ feature: entry, sandboxId: entry.tryAction.sandboxId });
      return;
    }
    if (entry.tryAction.kind === "setting") {
      onOpenSetting(entry.tryAction.tab, entry.tryAction.row);
      return;
    }
    if (status === "needs-permission" && entry.settingLink) {
      onOpenSetting(entry.settingLink.tab, entry.settingLink.row);
      return;
    }
    void navigate({
      to: SCREEN_ROUTE[entry.tryAction.screen],
      ...(entry.tryAction.search ? { search: entry.tryAction.search as never } : {}),
    });
  };

  const resetFilters = () => {
    setQuery("");
    setFilter("all");
    setCategory("all");
    searchRef.current?.focus();
  };

  return (
    <div className="fc-shell">
      <section className="opt-panel" aria-label={t("feat.title")}>
        <div className="page">
          <header className="fc-hero">
            <div>
              <h1 className="hero-title">{t("feat.title")}</h1>
              <p className="opt-hint">{t("feat.subtitle", { version: LATEST_FEATURE_VERSION })}</p>
            </div>
            <div className="fc-stats">
              <span className="fc-stat-pill">
                <strong>{counts.enabled}</strong> {t("feat.statOn")}
              </span>
              <span className="fc-stat-pill">
                <strong>{counts.todo}</strong> {t("feat.statTodo")}
              </span>
              <span className="fc-stat-pill">
                <strong>{counts.newLatest}</strong> {t("feat.statNew", { version: LATEST_FEATURE_VERSION })}
              </span>
            </div>
          </header>

          {hasStatusError && (
            <div className="fc-err" role="alert">
              <div className="fc-err-body">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 8v5m0 3h.01" />
                </svg>
                <span>{t("feat.statusError")}</span>
              </div>
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => {
                  void perms.refetch();
                  void lazyMcp.refetch();
                }}
              >
                {t("feat.retry")}
              </button>
            </div>
          )}

          <div className="fc-filters">
            <div className="fc-filter-row">
              <div className="fc-search-wrap">
                <svg className="opt-search-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                  <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16 16l5 5" />
                </svg>
                <input
                  ref={searchRef}
                  type="search"
                  className="fc-search"
                  autoCorrect="off"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={t("feat.searchAria")}
                  placeholder={t("feat.searchPlaceholder")}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="icon-btn opt-search-x"
                    aria-label={t("feat.clearSearch")}
                    onClick={() => {
                      setQuery("");
                      searchRef.current?.focus();
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                      <path d="m6 6 12 12M6 18 18 6" />
                    </svg>
                  </button>
                )}
              </div>

              <Seg
                label={t("feat.filterAria")}
                value={filter}
                onChange={(v) => setFilter(v as FeatureFilter)}
                options={[
                  { id: "all", label: `${t("feat.filterAll")} (${counts.all})` },
                  { id: "enabled", label: `${t("feat.filterEnabled")} (${counts.enabled})` },
                  { id: "todo", label: `${t("feat.filterTodo")} (${counts.todo})` },
                  { id: "new", label: `${t("feat.filterNew", { version: LATEST_FEATURE_VERSION })} (${counts.newLatest})` },
                ]}
              />
            </div>

            <div className="fc-cats" role="group" aria-label={t("feat.categoriesAria")}>
              <button
                type="button"
                className="fc-chip"
                aria-pressed={category === "all"}
                onClick={() => setCategory("all")}
              >
                {t("feat.allCategories")}
              </button>
              {FEATURE_CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="fc-chip"
                  aria-pressed={category === c.id}
                  onClick={() => setCategory(c.id)}
                >
                  {c.title[lang]}
                </button>
              ))}
            </div>
          </div>

          {visible.length === 0 ? (
            <div className="fc-empty" role="status">
              <h2 className="section">{t("feat.emptyTitle")}</h2>
              <p>{t("feat.emptyBody")}</p>
              <button type="button" className="btn-ghost btn-sm" onClick={resetFilters}>
                {t("feat.emptyReset")}
              </button>
            </div>
          ) : (
            <div className="fc-groups">
              {FEATURE_CATEGORIES.map((cat) => {
                const items = visible.filter((f) => f.category === cat.id);
                if (items.length === 0) return null;
                return (
                  <section key={cat.id} className="fc-group" aria-label={cat.title[lang]}>
                    <div className="fc-group-head">
                      <h2 className="section">{cat.title[lang]}</h2>
                      <span className="fc-group-count">{countLabel(items.length)}</span>
                    </div>
                    <div className="fc-list">
                      {items.map((entry) => {
                        const status = entry.resolveStatus(ctx);
                        const shortcut = resolveFeatureShortcut(entry, layout?.keys, mac);
                        const selected = activeSandbox?.feature.id === entry.id;
                        return (
                          <div key={entry.id} className="fc-row" data-feature={entry.id} data-selected={selected}>
                            <div className="fc-row-main">
                              <div className="fc-row-top">
                                <span className="fc-name">{entry.title[lang]}</span>
                                {entry.since === LATEST_FEATURE_VERSION && (
                                  <span className="fc-new">{t("feat.newBadge", { version: LATEST_FEATURE_VERSION })}</span>
                                )}
                                {shortcut && <Kbd chord={shortcut} />}
                                <StatusPill status={status} />
                              </div>
                              <p className="fc-desc">{entry.summary[lang]}</p>
                            </div>
                            <div className="fc-actions">
                              {entry.toggle && (
                                <Switch
                                  label={t("feat.toggleAria", { name: entry.title[lang] })}
                                  checked={status === "enabled"}
                                  onChange={(next) => handleToggle(entry, next)}
                                />
                              )}
                              {!entry.toggle && entry.settingLink && (
                                <button
                                  type="button"
                                  className="btn-quiet btn-sm"
                                  onClick={() => onOpenSetting(entry.settingLink!.tab, entry.settingLink!.row)}
                                >
                                  {t("feat.settingsLink")}
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn-ghost btn-sm"
                                onClick={() => handleTry(entry, status)}
                              >
                                {t("feat.try")}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {activeSandbox && (
        <FeatureTryDrawer
          feature={activeSandbox.feature}
          sandboxId={activeSandbox.sandboxId}
          onClose={() => setActiveSandbox(null)}
        />
      )}
    </div>
  );
}
