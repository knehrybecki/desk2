import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type AutoCleanupIdleMinutes,
  type AutoCleanupPrefs,
  type CleanupPreview,
  type CleanupSessionInput,
  type CleanupSwarmInput,
  loadAutoCleanupPrefs,
  previewSessionCleanup,
  runSessionCleanup,
  saveAutoCleanupPrefs,
} from "../lib/sessionCleanup";
import { useTr } from "../dc/useTr";

export interface SessionsCleanupPopoverProps {
  sessions: CleanupSessionInput[];
  swarms: CleanupSwarmInput[];
  activeSlug: string | null;
  onCloseSession: (slug: string) => void;
  onArchiveSwarm?: (id: string) => void;
  onOpenSession: (slug: string) => void;
  onOpenHistory: () => void;
  onOpenSettings: () => void;
}

const AUTO_INTERVAL_MS = 5 * 60 * 1000;

export function SessionsCleanupPopover({
  sessions,
  swarms,
  activeSlug,
  onCloseSession,
  onArchiveSwarm,
  onOpenSession,
  onOpenHistory,
  onOpenSettings,
}: SessionsCleanupPopoverProps) {
  const tr = useTr();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [prefs, setPrefs] = useState<AutoCleanupPrefs>(() => loadAutoCleanupPrefs());
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [selectedSlugs, setSelectedSlugs] = useState<Set<string>>(new Set());
  const [selectedSwarms, setSelectedSwarms] = useState<Set<string>>(new Set());
  const [clearBg, setClearBg] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [popPos, setPopPos] = useState<{ top: number; left: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLElement>(null);

  const refreshPreview = useCallback(
    async (currentPrefs: AutoCleanupPrefs) => {
      setLoading(true);
      try {
        const res = await previewSessionCleanup({
          sessions,
          swarms,
          activeSlug,
          minIdleMinutes: currentPrefs.idleMinutes,
          keepLastPerProject: currentPrefs.keepLastPerProject,
        });
        setPreview(res);
        setSelectedSlugs(new Set(res.ready.map((r) => r.slug)));
        setSelectedSwarms(new Set(res.staleSwarms.map((sw) => sw.id)));
        setClearBg(res.staleBg.length > 0);
      } finally {
        setLoading(false);
      }
    },
    [sessions, swarms, activeSlug],
  );

  useEffect(() => {
    if (!open) return;
    void refreshPreview(prefs);
  }, [open, prefs, refreshPreview]);

  useLayoutEffect(() => {
    if (!open) {
      setPopPos(null);
      return;
    }
    const place = () => {
      const rect = wrapRef.current?.getBoundingClientRect();
      if (!rect) return;
      const popWidth = Math.min(380, window.innerWidth - 32);
      const left = Math.max(16, Math.min(rect.left, window.innerWidth - popWidth - 16));
      const top = Math.min(rect.bottom + 4, window.innerHeight - 160);
      setPopPos({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Lightweight background auto-cleanup timer (every 5 min when enabled).
  useEffect(() => {
    if (!prefs.enabled) return;
    const tick = async () => {
      const p = await previewSessionCleanup({
        sessions,
        swarms,
        activeSlug,
        minIdleMinutes: prefs.idleMinutes,
        keepLastPerProject: prefs.keepLastPerProject,
      });
      if (!p.ready.length && !p.staleSwarms.length && !p.staleBg.length) return;
      const res = await runSessionCleanup({
        sessions,
        swarms,
        activeSlug,
        minIdleMinutes: prefs.idleMinutes,
        keepLastPerProject: prefs.keepLastPerProject,
        selectedSlugs: p.ready.map((r) => r.slug),
        selectedSwarms: p.staleSwarms.map((sw) => sw.id),
        clearStaleBg: p.staleBg.length > 0,
      });
      res.closedSlugs.forEach((slug) => onCloseSession(slug));
      res.archivedSwarms.forEach((id) => onArchiveSwarm?.(id));
    };
    const id = window.setInterval(() => void tick(), AUTO_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [prefs, sessions, swarms, activeSlug, onCloseSession, onArchiveSwarm]);

  const updatePrefs = (patch: Partial<AutoCleanupPrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    saveAutoCleanupPrefs(next);
  };

  const totalSelected =
    selectedSlugs.size + selectedSwarms.size + (clearBg && (preview?.staleBg.length ?? 0) > 0 ? 1 : 0);

  const handleRun = async () => {
    if (!preview || totalSelected === 0) return;
    setRunning(true);
    try {
      const res = await runSessionCleanup({
        sessions,
        swarms,
        activeSlug,
        minIdleMinutes: prefs.idleMinutes,
        keepLastPerProject: prefs.keepLastPerProject,
        selectedSlugs: [...selectedSlugs],
        selectedSwarms: [...selectedSwarms],
        clearStaleBg: clearBg,
      });
      res.closedSlugs.forEach((slug) => onCloseSession(slug));
      res.archivedSwarms.forEach((id) => onArchiveSwarm?.(id));
      setOpen(false);
      const parts: string[] = [];
      if (res.closedSlugs.length) parts.push(`${res.closedSlugs.length} ${tr("sesji")}`);
      if (res.archivedSwarms.length) parts.push(`${res.archivedSwarms.length} ${tr("rojów")}`);
      if (res.clearedBgChats.length) parts.push(`${res.clearedBgChats.length} ${tr("wpisów w tle")}`);
      setToast(
        parts.length
          ? `${tr("Posprzątano:")} ${parts.join(", ")}. ${tr("Historia została.")}`
          : tr("Wszystko posprzątane."),
      );
      window.setTimeout(() => setToast(null), 6000);
    } finally {
      setRunning(false);
    }
  };

  const readyCount = preview ? preview.ready.length + preview.staleSwarms.length + (preview.staleBg.length ? 1 : 0) : 0;

  return (
    <div className="se-cleanup-wrap" ref={wrapRef}>
      <button
        type="button"
        className="icon-btn se-cleanup-btn"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tr("Posprzątaj sesje")}
        title={tr("Posprzątaj bezczynne sesje")}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3zM5 19l1 2 1-2 2-1-2-1-1-2-1 2-2 1 2 1z" />
        </svg>
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <section
            ref={popRef}
            className="menu se-cleanup-pop"
            role="dialog"
            aria-label={tr("Posprzątaj sesje")}
            style={popPos ? { top: `${popPos.top}px`, left: `${popPos.left}px` } : undefined}
          >
          <div className="se-cleanup-head">
            <div>
              <div className="se-cleanup-title">{tr("Posprzątaj sesje")}</div>
              <div className="se-cleanup-sub">{tr("Historia rozmów zostaje w Desku. Zamykamy tylko czyste karty i worktree.")}</div>
            </div>
            <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label={tr("Zamknij")}>✕</button>
          </div>

          <div className="se-cleanup-scroll">
            {loading && !preview ? (
              <div className="se-cleanup-empty">{tr("Sprawdzam sesje…")}</div>
            ) : readyCount === 0 ? (
              <div className="se-cleanup-empty">
                <strong>{tr("Wszystko posprzątane")}</strong>
                <span>{tr("Brak bezczynnych, czystych sesji do zamknięcia.")}</span>
              </div>
            ) : (
              <div className="se-cleanup-sec">
                <div className="se-cleanup-sec-head">
                  <span>{tr("Gotowe do zamknięcia")} ({readyCount})</span>
                </div>
                <div className="se-cleanup-list">
                  {preview?.ready.map((item) => (
                    <label key={item.slug} className="se-cleanup-row">
                      <input
                        type="checkbox"
                        checked={selectedSlugs.has(item.slug)}
                        onChange={(e) => {
                          const next = new Set(selectedSlugs);
                          if (e.target.checked) next.add(item.slug);
                          else next.delete(item.slug);
                          setSelectedSlugs(next);
                        }}
                      />
                      <span className="grow">
                        <span className="se-cleanup-row-title">
                          <strong className="cut">{item.title}</strong>
                          <span className="badge mono">{item.projectName}</span>
                        </span>
                        <span className="se-cleanup-row-meta mono">{item.reason}</span>
                      </span>
                    </label>
                  ))}
                  {preview?.staleSwarms.map((sw) => (
                    <label key={sw.id} className="se-cleanup-row">
                      <input
                        type="checkbox"
                        checked={selectedSwarms.has(sw.id)}
                        onChange={(e) => {
                          const next = new Set(selectedSwarms);
                          if (e.target.checked) next.add(sw.id);
                          else next.delete(sw.id);
                          setSelectedSwarms(next);
                        }}
                      />
                      <span className="grow">
                        <span className="se-cleanup-row-title">
                          <strong className="cut">{sw.title}</strong>
                          <span className="badge">{tr("Rój")}</span>
                        </span>
                        <span className="se-cleanup-row-meta mono">{tr("Zakończony · raport zostaje w historii")}</span>
                      </span>
                    </label>
                  ))}
                  {(preview?.staleBg.length ?? 0) > 0 && (
                    <label className="se-cleanup-row">
                      <input type="checkbox" checked={clearBg} onChange={(e) => setClearBg(e.target.checked)} />
                      <span className="grow">
                        <span className="se-cleanup-row-title">
                          <strong>{tr("Martwe wpisy „W tle: ?”")} ({preview?.staleBg.length})</strong>
                        </span>
                        <span className="se-cleanup-row-meta">{tr("Zakończone zadania w tle po starych sesjach")}</span>
                      </span>
                    </label>
                  )}
                </div>
              </div>
            )}

            {(preview?.kept.length ?? 0) > 0 && (
              <div className="se-cleanup-sec">
                <div className="se-cleanup-sec-head">
                  <span>{tr("Zostawione z powodem")} ({preview?.kept.length})</span>
                </div>
                <div className="se-cleanup-list">
                  {preview?.kept.slice(0, 6).map((item) => (
                    <div key={item.slug} className="se-cleanup-kept">
                      <div className="grow" style={{ minWidth: 0 }}>
                        <div className="se-cleanup-row-title">
                          <span className="cut">{item.title}</span>
                          <span className={`se-cleanup-reason is-${item.tone}`}>{item.reason}</span>
                        </div>
                        <div className="se-cleanup-row-meta mono">{item.projectName}</div>
                      </div>
                      <button
                        type="button"
                        className="btn-quiet"
                        onClick={() => {
                          onOpenSession(item.slug);
                          setOpen(false);
                        }}
                      >
                        {tr("Otwórz")}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="se-cleanup-auto">
              <div className="between">
                <div>
                  <div className="se-cleanup-auto-title">{tr("Automatyczne sprzątanie w tle")}</div>
                  <div className="se-cleanup-sub">{tr("Zamyka czyste, scalone i bezczynne sesje bez zużywania limitu AI")}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  className="switch"
                  aria-checked={prefs.enabled}
                  aria-label={tr("Automatyczne sprzątanie w tle")}
                  onClick={() => updatePrefs({ enabled: !prefs.enabled })}
                />
              </div>
              <div className="between">
                <span className="se-cleanup-sub">{tr("Po bezczynności")}</span>
                <div className="seg" role="group" aria-label={tr("Próg bezczynności")}>
                  {([30, 120, 360] as AutoCleanupIdleMinutes[]).map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      aria-pressed={prefs.idleMinutes === mins}
                      onClick={() => updatePrefs({ idleMinutes: mins })}
                    >
                      {mins === 30 ? "30 min" : mins === 120 ? tr("2 godz.") : tr("6 godz.")}
                    </button>
                  ))}
                </div>
              </div>
              <label className="se-cleanup-check">
                <input
                  type="checkbox"
                  checked={prefs.keepLastPerProject}
                  onChange={(e) => updatePrefs({ keepLastPerProject: e.target.checked })}
                />
                <span>{tr("Zostaw ostatnią sesję w każdym projekcie")}</span>
              </label>
              <div className="between">
                <button
                  type="button"
                  className="btn-quiet"
                  onClick={() => {
                    setOpen(false);
                    onOpenSettings();
                  }}
                >
                  {tr("Ustawienia sesji →")}
                </button>
              </div>
            </div>
          </div>

          <div className="se-cleanup-foot">
            <button type="button" className="btn-quiet" onClick={() => setOpen(false)}>{tr("Zamknij")}</button>
            <button
              type="button"
              className="btn-primary"
              disabled={running || totalSelected === 0}
              onClick={() => void handleRun()}
            >
              {totalSelected > 0 ? `${tr("Posprzątaj")} (${totalSelected})` : tr("Nic do zamknięcia")}
            </button>
          </div>
        </section>,
          document.body,
        )}

      {toast &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="toast se-cleanup-toast" role="status">
            <span>{toast}</span>
            <button type="button" className="btn-ghost" onClick={onOpenHistory}>{tr("Historia")}</button>
          </div>,
          document.body,
        )}
    </div>
  );
}
