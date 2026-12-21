import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { Check, Flame, GitBranch, RefreshCw, Search, Sparkles, X, Zap } from "lucide-react";
import { api, isTauriRuntime } from "@/lib/api";
import {
  catalogRows,
  effortIndex,
  effortLabel,
  effortTier,
  modelChoiceKey,
  agentLabel,
  type Catalog,
  type SelectedModel,
  type DiscoveredModel,
} from "@/lib/chatChoices";
import type { ChatAgent } from "@desk2/protocol";
import { AgentAvatar } from "../AgentAvatar";
import "./rich-chat.css";

function formatReset(resetsAt: number | null): string {
  if (!resetsAt || !Number.isFinite(resetsAt)) return "";
  const ms = resetsAt > 1_000_000_000_000 ? resetsAt : resetsAt * 1000;
  try {
    return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function ModelPicker({
  cwd,
  account = "",
  agent,
  selected,
  autoActive = false,
  fastActive = false,
  ultracodeActive = false,
  onPick,
  onEffortChange,
  onToggleFast,
  onToggleUltracode,
  onManagerMode,
  onClose,
  allowAuto = true,
  known = [],
}: {
  cwd: string;
  account?: string;
  agent?: ChatAgent;
  selected?: SelectedModel;
  autoActive?: boolean;
  fastActive?: boolean;
  ultracodeActive?: boolean;
  onPick: (m: SelectedModel | null) => void;
  onEffortChange?: (effort: string, model: DiscoveredModel) => void;
  onToggleFast?: () => void;
  onToggleUltracode?: () => void;
  onManagerMode?: () => void;
  onClose: () => void;
  allowAuto?: boolean;
  known?: DiscoveredModel[];
}) {
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState<string>(agent ?? "all");
  const [focus, setFocus] = useState(0);
  const [choice, setChoice] = useState<DiscoveredModel | undefined>(selected);
  const [effort, setEffort] = useState(selected?.effort ?? "high");
  const [dragging, setDragging] = useState(false);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragValueRef = useRef<string | null>(null);

  useEffect(() => {
    if (selected?.effort) setEffort(selected.effort);
  }, [selected?.effort]);

  const catalog = useQuery({
    queryKey: ["chat-catalog", cwd, account, agent],
    queryFn: () =>
      isTauriRuntime()
        ? invoke<Catalog>("chat_catalog", { cwd, account, agent })
        : Promise.resolve({ models: [], errors: ["Katalog modeli jest odczytywany z CLI w aplikacji."] }),
    staleTime: 60_000,
    retry: false,
  });
  const installedAgents = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.listAgents(),
    staleTime: 60_000,
    retry: false,
  });
  const limits = useQuery({
    queryKey: ["usage"],
    queryFn: () => api.usage(["claude", "codex", "gemini", "agy"]),
    staleTime: 30_000,
  });

  const models = [...(catalog.data?.models ?? []), ...known].filter(
    (m, i, a) => a.findIndex((v) => modelChoiceKey(v) === modelChoiceKey(m)) === i,
  );

  // Hide uninstalled providers from the left icon rail; keep only installed CLIs or ones with discovered models.
  const installedSet = new Set(
    (installedAgents.data ?? []).filter((a) => a.installed).map((a) => a.id),
  );
  const allCandidateProviders = ["claude", "codex", "gemini", "opencode"] as const;
  const visibleProviders = allCandidateProviders.filter((p) => {
    if (selected?.agent === p) return true;
    if (models.some((m) => m.agent === p)) return true;
    if (!installedAgents.data) return true;
    if (p === "gemini") return installedSet.has("gemini") || installedSet.has("antigravity");
    return installedSet.has(p);
  });
  const providers = agent ? [agent] : ["all", ...visibleProviders];

  useEffect(() => {
    if (!providers.includes(provider)) setProvider("all");
  }, [provider, providers.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = catalogRows(models, query, provider, limits.data ?? [], catalog.data?.programs);
  const active = choice ?? rows[focus] ?? rows[0];
  const efforts = active?.efforts ?? [];
  const activeEffortIdx = efforts.length ? effortIndex(efforts, effort) : 0;
  const activeEffort = efforts[activeEffortIdx] ?? effort;
  const tier = effortTier(activeEffort, efforts);
  const ratio = efforts.length > 1 ? activeEffortIdx / (efforts.length - 1) : 1;

  const commitEffort = (level: string) => {
    setEffort(level);
    if (active) onEffortChange?.(level, active);
  };

  const pickModel = (m: DiscoveredModel) => {
    if (rows.find((r) => modelChoiceKey(r) === modelChoiceKey(m))?.disabled) return;
    const nextEffort = m.efforts.includes(effort) ? effort : m.efforts.at(-1) ?? null;
    onPick({ ...m, effort: nextEffort });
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
          className={`model-head-btn${catalog.isFetching ? " is-spin" : ""}`}
          title="Odśwież katalog modeli"
          aria-label="Odśwież katalog modeli"
          onClick={() => void catalog.refetch()}
        >
          <RefreshCw size={13} aria-hidden="true" />
        </button>
      </div>

      <div className={`model-browser-grid${showRail ? "" : " is-single"}`}>
        {showRail && (
          <nav aria-label="Dostawcy" className="model-providers">
            {providers.map((p, idx) => {
              const label = p === "all" ? "Wszyscy dostawcy" : agentLabel(p, catalog.data?.programs?.[p]);
              return (
                <button
                  key={p}
                  type="button"
                  className="model-provider-icon"
                  aria-pressed={p === provider}
                  aria-label={label}
                  title={`${label} · ⌘${idx + 1}`}
                  onClick={() => setProvider(p)}
                >
                  {p === "all" ? <Sparkles size={17} aria-hidden="true" /> : <AgentAvatar id={p} size="sm" />}
                </button>
              );
            })}
          </nav>
        )}

        <div role="listbox" aria-label="Modele" className="model-list">
          {rows.map((m, i) => {
            const key = modelChoiceKey(m);
            const isSelected = selectedKey === key;
            const reset = m.disabled ? formatReset(m.resetsAt) : "";
            const showSub = m.disabled || (m.id && m.id.toLowerCase() !== m.name.toLowerCase());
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
                {provider === "all" && showRail && <AgentAvatar id={m.agent} size="xs" />}
                <span className="choice-main">
                  <span className="choice-title clip">{m.name}</span>
                  {showSub && (
                    <small className={`choice-sub mono clip${m.disabled ? " is-limit" : ""}`}>
                      {m.disabled ? (reset ? `Limit · odnowienie ${reset}` : "Limit wykorzystany") : m.id}
                    </small>
                  )}
                </span>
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

      {(efforts.length > 0 || allowAuto || onManagerMode) && (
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
          {(allowAuto || onToggleFast || onToggleUltracode || onManagerMode) && (
            <div className="model-mode-pills" role="group" aria-label="Dodatkowe tryby">
              {allowAuto && (
                <button
                  type="button"
                  className="model-mode-pill"
                  aria-pressed={autoActive || !selected}
                  title="Automatyczny dobór modelu i konta wg reguł i limitów"
                  onClick={() => {
                    onPick(null);
                    onClose();
                  }}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  <span>Auto</span>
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
              {onToggleUltracode && (
                <button
                  type="button"
                  className="model-mode-pill model-mode-pill--ultra"
                  aria-pressed={ultracodeActive}
                  title="Ultracode — maksymalny wysiłek, głęboka analiza i weryfikacja testami"
                  onClick={onToggleUltracode}
                >
                  <Flame size={12} aria-hidden="true" />
                  <span>Ultracode</span>
                </button>
              )}
              {onManagerMode && (
                <button
                  type="button"
                  className="model-mode-pill"
                  title="Zadania (Autopilot) — rozbij cel na kroki i uruchom agentów w tle"
                  onClick={() => {
                    onClose();
                    onManagerMode();
                  }}
                >
                  <GitBranch size={12} aria-hidden="true" />
                  <span>Kierownik</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {catalog.isError && (
        <p className="model-err" role="alert">
          {String(catalog.error)}
        </p>
      )}
      {catalog.data?.errors.map((e) => (
        <p className="model-note muted" key={e}>
          {e}
        </p>
      ))}
    </div>
  );
}
