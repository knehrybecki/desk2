import { useCallback, useEffect, useRef, useState } from "react";
import type { ClipboardEvent, FormEvent, KeyboardEvent, MouseEvent, WheelEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  ExternalLink,
  Globe,
  Hand,
  Loader2,
  Monitor,
  Pause,
  Play,
  Plus,
  Power,
  RotateCw,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import {
  api,
  type EmbedBrowserState,
  type EmbedFrame,
  type EmbedInputEvent,
  type EmbedTab,
} from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import "@/styles/browser.css";

export const QUICK_BOOKMARKS: { label: string; url: string }[] = [
  { label: "localhost:3000", url: "http://localhost:3000" },
  { label: "localhost:5173", url: "http://localhost:5173" },
  { label: "localhost:1420", url: "http://localhost:1420" },
  { label: "GitHub", url: "https://github.com" },
  { label: "Google", url: "https://www.google.com" },
];

export function mapCanvasCoords(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  frameWidth: number,
  frameHeight: number,
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0 || frameWidth <= 0 || frameHeight <= 0) {
    return null;
  }
  // Account for object-fit: contain letterboxing inside the stage image.
  const imgRatio = frameWidth / frameHeight;
  const boxRatio = rect.width / rect.height;
  let renderW = rect.width;
  let renderH = rect.height;
  let offsetX = 0;
  let offsetY = 0;
  if (boxRatio > imgRatio) {
    renderW = rect.height * imgRatio;
    offsetX = (rect.width - renderW) / 2;
  } else {
    renderH = rect.width / imgRatio;
    offsetY = (rect.height - renderH) / 2;
  }
  const relX = (clientX - rect.left - offsetX) / renderW;
  const relY = (clientY - rect.top - offsetY) / renderH;
  if (relX < 0 || relX > 1 || relY < 0 || relY > 1) return null;
  return {
    x: Math.round(relX * frameWidth),
    y: Math.round(relY * frameHeight),
  };
}

function keyModifiers(e: KeyboardEvent): number {
  let m = 0;
  if (e.altKey) m |= 1;
  if (e.ctrlKey) m |= 2;
  if (e.metaKey) m |= 4;
  if (e.shiftKey) m |= 8;
  return m;
}

const SPECIAL_KEY_CODES: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

export function BrowserView() {
  const navigate = useNavigate();
  const [state, setState] = useState<EmbedBrowserState | null>(null);
  const [tabs, setTabs] = useState<EmbedTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [frame, setFrame] = useState<EmbedFrame | null>(null);
  const [controlMode, setControlMode] = useState<"user" | "agent">("user");
  const [livePaused, setLivePaused] = useState(false);
  const [busy, setBusy] = useState<"start" | "stop" | "mcp" | "nav" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<{ width: number; height: number }>({ width: 1280, height: 800 });
  const wheelQueueRef = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const wheelTimerRef = useRef<number | null>(null);
  const frameInFlightRef = useRef(false);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;

  const refreshTabs = useCallback(async (preferredId?: string | null) => {
    try {
      const list = await api.browserEmbedTabs();
      setTabs(list);
      setActiveTabId((prev) => {
        const want = preferredId ?? prev;
        if (want && list.some((t) => t.id === want)) return want;
        return list[0]?.id ?? null;
      });
      return list;
    } catch (e) {
      setError(String(e));
      return [];
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const st = await api.browserEmbedStatus();
      setState(st);
      if (st.running) {
        await refreshTabs();
      } else {
        setTabs([]);
        setActiveTabId(null);
        setFrame(null);
      }
    } catch (e) {
      setError(String(e));
    }
  }, [refreshTabs]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Keep address bar synchronized with active tab unless the user is typing in it.
  useEffect(() => {
    if (!activeTab) return;
    if (document.activeElement !== urlInputRef.current) {
      setUrlInput(activeTab.url === "about:blank" ? "" : activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url]);

  // Track stage size for responsive CDP viewport sizing.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(480, Math.min(1920, Math.round(rect.width)));
      const h = Math.max(320, Math.min(1200, Math.round(rect.height)));
      viewportRef.current = { width: w, height: h };
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [state?.running]);

  const pullFrame = useCallback(async (tabId: string) => {
    if (frameInFlightRef.current) return;
    frameInFlightRef.current = true;
    try {
      const { width, height } = viewportRef.current;
      const next = await api.browserEmbedFrame(tabId, width, height, 72);
      setFrame(next);
      if (next.url || next.title) {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  url: next.url ?? t.url,
                  title: next.title ?? t.title,
                }
              : t,
          ),
        );
      }
    } catch {
      // Transient errors while navigating or closing a tab are ignored cleanly.
    } finally {
      frameInFlightRef.current = false;
    }
  }, []);

  // Live CDP frame stream loop (~4.5 FPS sequential, zero overlap).
  useEffect(() => {
    if (!state?.running || !activeTabId || livePaused) return;
    let cancelled = false;
    let timer: number | null = null;
    const tick = async () => {
      if (cancelled) return;
      if (!document.hidden) {
        await pullFrame(activeTabId);
      }
      if (!cancelled) {
        timer = window.setTimeout(tick, 220);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [state?.running, activeTabId, livePaused, pullFrame]);

  // Refresh tab list every 2.5s while running so tabs opened by MCP agents appear automatically.
  useEffect(() => {
    if (!state?.running) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshTabs();
    }, 2500);
    return () => window.clearInterval(id);
  }, [state?.running, refreshTabs]);

  const handleStart = async (visibleWindow = false, initialUrl?: string) => {
    setBusy("start");
    setError(null);
    try {
      const st = await api.browserEmbedStart(visibleWindow, initialUrl);
      setState(st);
      const list = await refreshTabs();
      if (list[0]) {
        void pullFrame(list[0].id);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleStop = async () => {
    setBusy("stop");
    setError(null);
    try {
      const st = await api.browserEmbedStop();
      setState(st);
      setTabs([]);
      setActiveTabId(null);
      setFrame(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleInstallMcp = async () => {
    setBusy("mcp");
    setError(null);
    try {
      const st = await api.browserEmbedInstallMcp();
      setState(st);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleNavigate = async (rawUrl: string) => {
    if (!activeTabId) return;
    setBusy("nav");
    setError(null);
    try {
      const normalized = await api.browserEmbedNavigate(activeTabId, rawUrl);
      setUrlInput(normalized === "about:blank" ? "" : normalized);
      setTabs((prev) => prev.map((t) => (t.id === activeTabId ? { ...t, url: normalized } : t)));
      window.setTimeout(() => void pullFrame(activeTabId), 260);
      window.setTimeout(() => void refreshTabs(activeTabId), 700);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const onUrlSubmit = (e: FormEvent) => {
    e.preventDefault();
    void handleNavigate(urlInput);
    stageRef.current?.focus();
  };

  const handleHistory = async (direction: "back" | "forward" | "reload") => {
    if (!activeTabId) return;
    setError(null);
    try {
      await api.browserEmbedHistory(activeTabId, direction);
      window.setTimeout(() => void pullFrame(activeTabId), 240);
      window.setTimeout(() => void refreshTabs(activeTabId), 650);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleNewTab = async (url?: string) => {
    setError(null);
    try {
      const created = await api.browserEmbedNewTab(url);
      await refreshTabs(created.id);
      setActiveTabId(created.id);
      window.setTimeout(() => void pullFrame(created.id), 200);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleCloseTab = async (tabId: string, e: MouseEvent) => {
    e.stopPropagation();
    setError(null);
    try {
      await api.browserEmbedCloseTab(tabId);
      const list = await refreshTabs(activeTabId === tabId ? null : activeTabId);
      if (list.length === 0) {
        const fresh = await api.browserEmbedNewTab();
        await refreshTabs(fresh.id);
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSelectTab = async (tabId: string) => {
    setActiveTabId(tabId);
    try {
      await api.browserEmbedActivateTab(tabId);
      void pullFrame(tabId);
    } catch {
      // Ignore if tab just closed
    }
  };

  const sendInput = useCallback(
    async (event: EmbedInputEvent) => {
      if (!activeTabId) return;
      try {
        await api.browserEmbedInput(activeTabId, event);
        window.setTimeout(() => void pullFrame(activeTabId), 90);
      } catch (e) {
        setError(String(e));
      }
    },
    [activeTabId, pullFrame],
  );

  const handleStageMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (!state?.running || !activeTabId || !frame) return;
    stageRef.current?.focus();
    if (controlMode === "agent") {
      setControlMode("user");
      return;
    }
    const rect = (imgRef.current ?? stageRef.current)?.getBoundingClientRect();
    if (!rect) return;
    const coords = mapCanvasCoords(e.clientX, e.clientY, rect, frame.width, frame.height);
    if (!coords) return;
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    void sendInput({
      kind: "click",
      x: coords.x,
      y: coords.y,
      button,
      clickCount: Math.max(1, e.detail || 1),
    });
  };

  const handleStageWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!state?.running || !activeTabId || !frame || controlMode === "agent") return;
    const rect = (imgRef.current ?? stageRef.current)?.getBoundingClientRect();
    if (!rect) return;
    const coords = mapCanvasCoords(e.clientX, e.clientY, rect, frame.width, frame.height);
    if (!coords) return;
    const cur = wheelQueueRef.current;
    wheelQueueRef.current = {
      x: coords.x,
      y: coords.y,
      dx: (cur?.dx ?? 0) + e.deltaX,
      dy: (cur?.dy ?? 0) + e.deltaY,
    };
    if (wheelTimerRef.current === null) {
      wheelTimerRef.current = window.setTimeout(() => {
        const queued = wheelQueueRef.current;
        wheelQueueRef.current = null;
        wheelTimerRef.current = null;
        if (queued) {
          void sendInput({
            kind: "wheel",
            x: queued.x,
            y: queued.y,
            deltaX: Math.round(queued.dx),
            deltaY: Math.round(queued.dy),
          });
        }
      }, 45);
    }
  };

  const handleStageKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!state?.running || !activeTabId || controlMode === "agent") return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") {
      e.preventDefault();
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "r") {
      e.preventDefault();
      void handleHistory("reload");
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") {
      // Let onPaste handle clipboard text cleanly.
      return;
    }
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      void sendInput({ kind: "text", text: e.key });
      return;
    }
    if (SPECIAL_KEY_CODES[e.key] || e.metaKey || e.ctrlKey) {
      e.preventDefault();
      void sendInput({
        kind: "key",
        key: e.key,
        code: e.code,
        keyCode: SPECIAL_KEY_CODES[e.key],
        modifiers: keyModifiers(e),
      });
    }
  };

  const handleStagePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (!state?.running || !activeTabId || controlMode === "agent") return;
    const text = e.clipboardData.getData("text");
    if (text) {
      e.preventDefault();
      void sendInput({ kind: "text", text });
    }
  };

  const isBlankTab =
    state?.running &&
    activeTab &&
    (activeTab.url === "about:blank" || activeTab.url === "");

  return (
    <div className="brw-shell">
      {/* ── Top Tab Strip ──────────────────────────────────────────────── */}
      <header className="brw-tabbar">
        <div className="brw-tabs" role="tablist" aria-label="Karty przeglądarki">
          {tabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            const title = tab.title || (tab.url === "about:blank" ? "Nowa karta" : tab.url);
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                data-active={active}
                className="brw-tab"
                onClick={() => void handleSelectTab(tab.id)}
                title={tab.url}
              >
                {tab.faviconUrl ? (
                  <img src={tab.faviconUrl} alt="" className="brw-tab-favicon" />
                ) : (
                  <Globe size={13} style={{ flexShrink: 0, opacity: 0.7 }} aria-hidden="true" />
                )}
                <span className="brw-tab-title">{title}</span>
                <button
                  type="button"
                  className="brw-tab-close"
                  aria-label="Zamknij kartę"
                  onClick={(e) => void handleCloseTab(tab.id, e)}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          {state?.running && (
            <button
              type="button"
              className="brw-newtab"
              onClick={() => void handleNewTab()}
              title="Nowa karta"
              aria-label="Nowa karta"
            >
              <Plus size={14} />
            </button>
          )}
        </div>

        <div className="brw-controls">
          {state?.running && (
            <>
              <div className="brw-seg" role="group" aria-label="Tryb sterowania">
                <button
                  type="button"
                  data-active={controlMode === "user"}
                  onClick={() => setControlMode("user")}
                  title="Sterujesz przeglądarką myszką i klawiaturą"
                >
                  <Hand size={12} /> Ty
                </button>
                <button
                  type="button"
                  data-agent="true"
                  data-active={controlMode === "agent"}
                  onClick={() => setControlMode("agent")}
                  title="Podgląd na żywo — agenci sterują kartami przez MCP"
                >
                  <Bot size={12} /> Agent
                </button>
              </div>

              <button
                type="button"
                className="brw-pill"
                disabled={busy !== null}
                onClick={() => void handleStart(state.windowMode === "embedded")}
                title={
                  state.windowMode === "embedded"
                    ? "Otwórz tę samą sesję w natywnym oknie (np. do logowania / 2FA)"
                    : "Ukryj osobne okno i działaj w pełni wbudowanym trybie w Desk"
                }
              >
                {state.windowMode === "embedded" ? (
                  <>
                    <ExternalLink size={12} /> Otwórz okno
                  </>
                ) : (
                  <>
                    <Monitor size={12} /> Wbuduj w Desk
                  </>
                )}
              </button>
            </>
          )}

          {state?.mcpReady ? (
            <span className="brw-pill is-ok" title="Serwer MCP przeglądarki jest gotowy dla agentów">
              <span className="brw-dot" /> MCP gotowe
            </span>
          ) : (
            <button
              type="button"
              className="brw-pill"
              disabled={busy === "mcp"}
              onClick={() => void handleInstallMcp()}
              title="Zainstaluj lokalny serwer MCP przeglądarki dla Claude, Codex i Gemini"
            >
              {busy === "mcp" ? <Loader2 size={12} className="brw-spin" /> : <Sparkles size={12} />}
              Podłącz MCP
            </button>
          )}

          <button
            type="button"
            className="brw-icon-btn"
            onClick={() => void navigate({ to: SCREEN_ROUTE.opcje })}
            title="Profile i ciasteczka w Opcjach"
            aria-label="Profile przeglądarki"
          >
            <Settings size={14} />
          </button>

          {state?.running && (
            <button
              type="button"
              className="brw-pill is-danger"
              disabled={busy === "stop"}
              onClick={() => void handleStop()}
              title="Zatrzymaj przeglądarkę agenta"
            >
              <Power size={12} />
            </button>
          )}
        </div>
      </header>

      {/* ── Navigation Toolbar ─────────────────────────────────────────── */}
      {state?.running && (
        <div className="brw-toolbar">
          <div className="brw-nav-group">
            <button
              type="button"
              className="brw-icon-btn"
              onClick={() => void handleHistory("back")}
              title="Wstecz"
              aria-label="Wstecz"
            >
              <ArrowLeft size={15} />
            </button>
            <button
              type="button"
              className="brw-icon-btn"
              onClick={() => void handleHistory("forward")}
              title="Dalej"
              aria-label="Dalej"
            >
              <ArrowRight size={15} />
            </button>
            <button
              type="button"
              className="brw-icon-btn"
              onClick={() => void handleHistory("reload")}
              title="Odśwież (⌘R)"
              aria-label="Odśwież"
            >
              <RotateCw size={14} className={busy === "nav" ? "brw-spin" : undefined} />
            </button>
            <button
              type="button"
              className="brw-icon-btn"
              onClick={() => setLivePaused((p) => !p)}
              title={livePaused ? "Wznów podgląd na żywo" : "Wstrzymaj podgląd na żywo"}
              aria-label={livePaused ? "Wznów podgląd" : "Wstrzymaj podgląd"}
            >
              {livePaused ? <Play size={14} /> : <Pause size={14} />}
            </button>
          </div>

          <form className="brw-url-form" onSubmit={onUrlSubmit}>
            <Globe size={14} style={{ color: "var(--muted)", flexShrink: 0 }} aria-hidden="true" />
            <input
              ref={urlInputRef}
              type="text"
              className="brw-url-input"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Wpisz adres (np. localhost:3000, github.com) lub zapytanie…"
              aria-label="Pasek adresu"
            />
          </form>

          <span className="brw-meta-chip" title={`Profil: ${state.profileName} · CDP 127.0.0.1:${state.port}`}>
            {state.browserName ?? "Chromium"} · :{state.port}
          </span>
        </div>
      )}

      {/* ── Dismissible Error Banner ───────────────────────────────────── */}
      {(error || state?.issue) && (
        <div className="brw-error" role="alert">
          <span>{error ?? state?.issue}</span>
          <button
            type="button"
            className="brw-tab-close"
            aria-label="Zamknij błąd"
            onClick={() => setError(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* ── Live Viewport / Launch Hero ────────────────────────────────── */}
      <div
        ref={stageRef}
        className="brw-stage"
        tabIndex={0}
        data-control={controlMode}
        onMouseDown={handleStageMouseDown}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={handleStageWheel}
        onKeyDown={handleStageKeyDown}
        onPaste={handleStagePaste}
      >
        {state?.running && controlMode === "agent" && (
          <div className="brw-agent-badge">
            <Bot size={14} style={{ color: "var(--accent)" }} />
            <span>Agent ma kontrolę · MCP aktywne</span>
            <button type="button" onClick={() => setControlMode("user")}>
              Przejmij kontrolę
            </button>
          </div>
        )}

        {state?.running && frame?.dataUrl && !isBlankTab && (
          <img
            ref={imgRef}
            src={frame.dataUrl}
            alt={activeTab?.title || "Podgląd przeglądarki"}
            className="brw-canvas-img"
            draggable={false}
          />
        )}

        {isBlankTab && (
          <div className="brw-overlay">
            <div className="brw-hero">
              <div className="brw-hero-icon">
                <Globe size={24} />
              </div>
              <h1>Nowa karta · {state.profileName}</h1>
              <p>
                Wpisz adres u góry albo wybierz skrót. Agenci (Claude, Codex, Gemini) widzą te same
                karty i zalogowane sesje przez lokalne CDP na porcie <code>{state.port}</code>.
              </p>
              <div className="brw-shortcuts">
                {QUICK_BOOKMARKS.map((bm) => (
                  <button
                    key={bm.url}
                    type="button"
                    className="brw-shortcut"
                    onClick={() => void handleNavigate(bm.url)}
                  >
                    <Globe size={12} /> {bm.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {!state?.running && (
          <div className="brw-overlay">
            <div className="brw-hero">
              <div className="brw-hero-icon">
                <Globe size={26} />
              </div>
              <h1>Wbudowana Przeglądarka Agenta</h1>
              <p>
                Jedna przeglądarka z trwałym profilem ({state?.profileName ?? "Profil Desk"})
                działająca bezpośrednio w Desk. Możesz klikać i logować się sam albo oddać kontrolę
                agentom przez MCP — bez osobnej aplikacji.
              </p>
              <div className="brw-hero-actions">
                <button
                  type="button"
                  className="brw-primary-btn"
                  disabled={busy === "start"}
                  onClick={() => void handleStart(false)}
                >
                  {busy === "start" ? (
                    <Loader2 size={15} className="brw-spin" />
                  ) : (
                    <Globe size={15} />
                  )}
                  Uruchom przeglądarkę
                </button>
                <button
                  type="button"
                  className="brw-secondary-btn"
                  disabled={busy === "start"}
                  onClick={() => void handleStart(true)}
                >
                  <ExternalLink size={14} /> Uruchom jako okno
                </button>
              </div>
              <div className="brw-shortcuts">
                {QUICK_BOOKMARKS.map((bm) => (
                  <button
                    key={bm.url}
                    type="button"
                    className="brw-shortcut"
                    disabled={busy === "start"}
                    onClick={() => void handleStart(false, bm.url)}
                  >
                    <Globe size={12} /> {bm.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
