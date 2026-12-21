import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  Code2,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Home,
  Loader2,
  Lock,
  Minus,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCw,
  Search,
  Settings,
  ShieldAlert,
  Star,
  X,
} from "lucide-react";
import type { Bot as DeskBot } from "@desk2/protocol";
import {
  api,
  isTauriRuntime,
  type AgentBrowserOutcome,
  type AgentBrowserStatus,
  type DiscoveredBrowserProfile,
} from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import "@/styles/browser.css";

export const QUICK_BOOKMARKS: { label: string; url: string }[] = [
  { label: "Google", url: "https://www.google.com/" },
  { label: "GitHub", url: "https://github.com/" },
  { label: "X", url: "https://x.com/" },
  { label: "YouTube", url: "https://www.youtube.com/" },
  { label: "ChatGPT", url: "https://chatgpt.com/" },
  { label: "localhost:3000", url: "http://localhost:3000" },
  { label: "localhost:5173", url: "http://localhost:5173" },
  { label: "localhost:1420", url: "http://localhost:1420" },
];

interface NativeTab {
  id: string;
  sessionId: string;
  url: string;
  title: string;
  loading: boolean;
  zoom: number;
}

interface NativeBrowserSnapshot {
  activeSession: string;
  activeTabId: string | null;
  visible: boolean;
  tabs: NativeTab[];
  sessionCounts: Record<string, number>;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface UserBookmark {
  label: string;
  url: string;
}

interface ImportedProfileDetails {
  id: string;
  name: string;
  email: string | null;
  browser: string;
  browserName: string;
  running: boolean;
  extensions: { id: string; name: string; version: string }[];
  bookmarks: { label: string; url: string }[];
}

const DEFAULT_HOME_URL = "https://www.google.com/";
const USER_BOOKMARKS_KEY = "desk2.browser.bookmarks.v1";

export function parseBrowserHashParams(hash: string): {
  profileId: string | null;
  name: string | null;
  url: string | null;
} {
  const qIdx = hash.indexOf("?");
  if (qIdx < 0) return { profileId: null, name: null, url: null };
  const params = new URLSearchParams(hash.slice(qIdx + 1));
  const rawProfile = params.get("profile")?.trim() || null;
  const rawName = params.get("name")?.trim() || null;
  const rawUrl = params.get("url")?.trim() || null;
  return { profileId: rawProfile, name: rawName, url: rawUrl };
}

/** Kept exported for compatibility with existing browser coordinate unit tests. */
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

function loadUserBookmarks(): UserBookmark[] {
  try {
    const raw = localStorage.getItem(USER_BOOKMARKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (b): b is UserBookmark =>
        Boolean(b && typeof b.label === "string" && typeof b.url === "string"),
    );
  } catch {
    return [];
  }
}

function saveUserBookmarks(list: UserBookmark[]) {
  try {
    localStorage.setItem(USER_BOOKMARKS_KEY, JSON.stringify(list.slice(0, 32)));
  } catch {
    // ignore storage errors
  }
}

function domainFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function faviconForUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return null;
    return `https://www.google.com/s2/favicons?sz=32&domain=${encodeURIComponent(u.hostname)}`;
  } catch {
    return null;
  }
}

function hasBlockingOverlayInDom(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"], .cmdk, .cmdk-scrim, .modal-backdrop, .br-modal-backdrop, .lock-screen',
    ),
  );
}

export function BrowserView() {
  const navigate = useNavigate();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const urlFocusedRef = useRef(false);

  const initialHash = useMemo(
    () => parseBrowserHashParams(typeof window !== "undefined" ? window.location.hash : ""),
    [],
  );

  const [snapshot, setSnapshot] = useState<NativeBrowserSnapshot>({
    activeSession: initialHash.profileId || "desk",
    activeTabId: null,
    visible: false,
    tabs: [],
    sessionCounts: {},
  });
  const [urlInput, setUrlInput] = useState(DEFAULT_HOME_URL);
  const [startQuery, setStartQuery] = useState("");
  const [bots, setBots] = useState<DeskBot[]>([]);
  const [agentStatus, setAgentStatus] = useState<AgentBrowserStatus | null>(null);
  const [bookmarks, setBookmarks] = useState<UserBookmark[]>(() => loadUserBookmarks());
  const [error, setError] = useState<string | null>(null);

  // Import modal (BrowserOS-style profile importer for all installed Chromium browsers)
  const [showImport, setShowImport] = useState(false);
  const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
  const [importBusy, setImportBusy] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [domOverlayOpen, setDomOverlayOpen] = useState(false);
  const [profileDetails, setProfileDetails] = useState<ImportedProfileDetails | null>(null);
  const [defaultBookmarks, setDefaultBookmarks] = useState<UserBookmark[]>([]);
  const [chromiumBusy, setChromiumBusy] = useState(false);

  const importedProfileId = snapshot.activeSession.startsWith("profile:")
    ? snapshot.activeSession.slice("profile:".length)
    : null;
  const importedProfileMeta = useMemo(
    () => (importedProfileId ? agentStatus?.profiles.find((p) => p.id === importedProfileId) ?? null : null),
    [agentStatus?.profiles, importedProfileId],
  );

  const activeTab = useMemo(
    () => snapshot.tabs.find((t) => t.id === snapshot.activeTabId) ?? snapshot.tabs[0] ?? null,
    [snapshot.tabs, snapshot.activeTabId],
  );

  const shouldShowNativeWebview =
    isTauriRuntime() && !importedProfileId && Boolean(activeTab) && !showImport && !domOverlayOpen;

  const measureBounds = useCallback((): Bounds | null => {
    const el = stageRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return null;
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  }, []);

  const syncBounds = useCallback(() => {
    if (!isTauriRuntime()) return;
    const b = measureBounds();
    if (!b) return;
    void invoke("native_browser_set_bounds", { bounds: b }).catch(() => {});
  }, [measureBounds]);

  // Keep address bar synced with active tab URL when user is not editing it.
  useEffect(() => {
    if (activeTab && !urlFocusedRef.current) {
      setUrlInput(activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url]);

  // Load bots & browser import status for session pills.
  const refreshMetadata = useCallback(async (forceSources = false) => {
    try {
      const [botList, status] = await Promise.all([
        api.automationsList().catch(() => [] as DeskBot[]),
        api.agentBrowserStatus(forceSources).catch(() => null),
      ]);
      setBots(botList);
      if (status) setAgentStatus(status);
    } catch {
      // ignore metadata errors
    }
  }, []);

  useEffect(() => {
    void refreshMetadata(false);
  }, [refreshMetadata]);

  // Load real extensions & bookmarks for the active imported Chromium profile (and default profile bookmarks).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    if (importedProfileId) {
      void api
        .agentBrowserProfileDetails(importedProfileId)
        .then((d) => {
          if (alive) setProfileDetails(d);
        })
        .catch(() => {
          if (alive) setProfileDetails(null);
        });
    } else {
      setProfileDetails(null);
    }
    const defId = agentStatus?.defaultProfile ?? agentStatus?.profiles[0]?.id ?? null;
    if (defId) {
      void api
        .agentBrowserProfileDetails(defId)
        .then((d) => {
          if (alive && d) setDefaultBookmarks(d.bookmarks.slice(0, 12));
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [importedProfileId, agentStatus?.defaultProfile, agentStatus?.profiles]);

  // Watch DOM for global dialogs (e.g. ⌘K command palette) so native WebView never covers them.
  useEffect(() => {
    if (!isTauriRuntime() || typeof MutationObserver === "undefined") return;
    const check = () => setDomOverlayOpen(hasBlockingOverlayInDom());
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "class"] });
    return () => obs.disconnect();
  }, []);

  // Toggle native WebView visibility cleanly on modal / overlay / empty-tab changes.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (shouldShowNativeWebview) {
      const b = measureBounds();
      if (b) {
        void invoke("native_browser_set_bounds", { bounds: b }).catch(() => {});
      }
      void invoke("native_browser_set_visible", { visible: true }).catch(() => {});
    } else {
      void invoke("native_browser_set_visible", { visible: false }).catch(() => {});
    }
  }, [shouldShowNativeWebview, measureBounds]);

  // Subscribe to live Rust WebView updates (URL, title, loading, target=_blank new tabs).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    let unlisten: (() => void) | null = null;

    void listen<NativeBrowserSnapshot>("native-browser-state", (ev) => {
      if (!alive || !ev.payload) return;
      setSnapshot(ev.payload);
    }).then((fn) => {
      if (!alive) fn();
      else unlisten = fn;
    });

    // Initial boot: restore live tabs or open the first real tab immediately.
    const init = async () => {
      try {
        const current = await invoke<NativeBrowserSnapshot>("native_browser_state");
        if (!alive) return;
        const targetSession = initialHash.profileId || current.activeSession || "desk";
        const bounds = measureBounds();
        const selected = await invoke<NativeBrowserSnapshot>("native_browser_select_session", {
          sessionId: targetSession,
          bounds,
          defaultUrl: initialHash.url || DEFAULT_HOME_URL,
        });
        if (!alive) return;
        setSnapshot(selected);
      } catch (e) {
        if (alive) setError(String(e));
      }
    };
    const raf = requestAnimationFrame(() => {
      void init();
    });

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      unlisten?.();
      // Hide WebViews when leaving Przeglądarka (tabs stay alive in background!).
      void invoke("native_browser_set_visible", { visible: false }).catch(() => {});
    };
  }, [initialHash.profileId, measureBounds]);

  // Track hash deep-links like `#/browser?profile=bot:<id>&name=<name>` while mounted.
  useEffect(() => {
    const onHashChange = () => {
      if (!isTauriRuntime()) return;
      const { profileId, url } = parseBrowserHashParams(window.location.hash);
      if (!profileId) return;
      const bounds = measureBounds();
      void invoke<NativeBrowserSnapshot>("native_browser_select_session", {
        sessionId: profileId,
        bounds,
        defaultUrl: url || DEFAULT_HOME_URL,
      })
        .then(setSnapshot)
        .catch((e) => setError(String(e)));
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [measureBounds]);

  // Continuously align native WebView bounds to `.br-stage`.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncBounds());
    ro.observe(el);
    window.addEventListener("resize", syncBounds);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", syncBounds);
    };
  }, [syncBounds]);

  // Launch / focus native Chromium (Chrome / Brave / BrowserOS / Arc) with real Google account & extensions.
  const openInChromium = useCallback(
    async (sessionOrProfileId: string, rawUrl?: string) => {
      if (!isTauriRuntime()) return;
      setError(null);
      setChromiumBusy(true);
      try {
        const cleanProfileId = sessionOrProfileId.startsWith("profile:")
          ? sessionOrProfileId.slice("profile:".length)
          : sessionOrProfileId;
        const raw = (rawUrl || "").trim();
        let targetUrl = DEFAULT_HOME_URL;
        if (raw) {
          if (/^https?:\/\//i.test(raw)) {
            targetUrl = raw;
          } else if (!/\s/.test(raw) && raw.includes(".")) {
            targetUrl = `https://${raw}`;
          } else if (/^(localhost|127\.0\.0\.1)/i.test(raw)) {
            targetUrl = `http://${raw}`;
          } else {
            targetUrl = `https://www.google.com/search?q=${encodeURIComponent(raw)}`;
          }
        }
        await api.browserEmbedStart(true, targetUrl, cleanProfileId);
        if (sessionOrProfileId.startsWith("profile:")) {
          const d = await api.agentBrowserProfileDetails(cleanProfileId).catch(() => null);
          if (d) setProfileDetails(d);
        }
        void refreshMetadata(false);
      } catch (e) {
        setError(String(e));
      } finally {
        setChromiumBusy(false);
      }
    },
    [refreshMetadata],
  );

  // Browser actions
  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      setError(null);
      if (sessionId.startsWith("profile:")) {
        if (isTauriRuntime()) {
          void invoke("native_browser_set_visible", { visible: false }).catch(() => {});
        }
        setSnapshot((s) => ({ ...s, activeSession: sessionId }));
        return;
      }
      if (!isTauriRuntime()) {
        setSnapshot((s) => ({ ...s, activeSession: sessionId }));
        return;
      }
      try {
        const bounds = measureBounds();
        const next = await invoke<NativeBrowserSnapshot>("native_browser_select_session", {
          sessionId,
          bounds,
          defaultUrl: DEFAULT_HOME_URL,
        });
        setSnapshot(next);
      } catch (e) {
        setError(String(e));
      }
    },
    [measureBounds],
  );

  const handleNewTab = useCallback(
    async (url?: string) => {
      setError(null);
      if (!isTauriRuntime()) return;
      try {
        const bounds = measureBounds();
        const next = await invoke<NativeBrowserSnapshot>("native_browser_open_tab", {
          sessionId: snapshot.activeSession,
          url: url || DEFAULT_HOME_URL,
          bounds,
          activate: true,
        });
        setSnapshot(next);
      } catch (e) {
        setError(String(e));
      }
    },
    [measureBounds, snapshot.activeSession],
  );

  const handleActivateTab = useCallback(
    async (tabId: string) => {
      setError(null);
      if (!isTauriRuntime()) return;
      try {
        const bounds = measureBounds();
        const next = await invoke<NativeBrowserSnapshot>("native_browser_activate_tab", {
          tabId,
          bounds,
        });
        setSnapshot(next);
      } catch (e) {
        setError(String(e));
      }
    },
    [measureBounds],
  );

  const handleCloseTab = useCallback(async (tabId: string) => {
    setError(null);
    if (!isTauriRuntime()) return;
    try {
      const next = await invoke<NativeBrowserSnapshot>("native_browser_close_tab", { tabId });
      setSnapshot(next);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const handleNavigate = useCallback(
    async (raw: string) => {
      const target = raw.trim();
      if (!target || !isTauriRuntime()) return;
      if (importedProfileId) {
        await openInChromium(`profile:${importedProfileId}`, target);
        return;
      }
      setError(null);
      try {
        if (!activeTab) {
          await handleNewTab(target);
          return;
        }
        const next = await invoke<NativeBrowserSnapshot>("native_browser_navigate", {
          tabId: activeTab.id,
          url: target,
        });
        setSnapshot(next);
      } catch (e) {
        setError(String(e));
      }
    },
    [activeTab, handleNewTab, importedProfileId, openInChromium],
  );

  const handleAction = useCallback(
    async (action: "back" | "forward" | "reload" | "stop" | "zoom_in" | "zoom_out" | "zoom_reset" | "devtools") => {
      if (!activeTab || !isTauriRuntime()) return;
      setError(null);
      try {
        const next = await invoke<NativeBrowserSnapshot>("native_browser_action", {
          tabId: activeTab.id,
          action,
        });
        setSnapshot(next);
      } catch (e) {
        setError(String(e));
      }
    },
    [activeTab],
  );

  const handleAddressSubmit = (e: FormEvent) => {
    e.preventDefault();
    urlInputRef.current?.blur();
    void handleNavigate(urlInput);
  };

  const handleStartSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = startQuery.trim();
    if (!q) return;
    setStartQuery("");
    void handleNewTab(q);
  };

  // Keyboard shortcuts: ⌘T new tab, ⌘W close tab, ⌘L focus address bar, ⌘R reload.
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === "t") {
        e.preventDefault();
        void handleNewTab(DEFAULT_HOME_URL);
      } else if (key === "w" && activeTab) {
        e.preventDefault();
        void handleCloseTab(activeTab.id);
      } else if (key === "l") {
        e.preventDefault();
        urlInputRef.current?.focus();
        urlInputRef.current?.select();
      } else if (key === "r" && activeTab) {
        e.preventDefault();
        void handleAction("reload");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTab, handleAction, handleCloseTab, handleNewTab]);

  // Starred bookmarks
  const isStarred = useMemo(
    () => Boolean(activeTab && bookmarks.some((b) => b.url === activeTab.url)),
    [activeTab, bookmarks],
  );

  const toggleStar = () => {
    if (!activeTab) return;
    setBookmarks((prev) => {
      const exists = prev.some((b) => b.url === activeTab.url);
      const next = exists
        ? prev.filter((b) => b.url !== activeTab.url)
        : [{ label: (activeTab.title || domainFromUrl(activeTab.url) || activeTab.url).slice(0, 28), url: activeTab.url }, ...prev];
      saveUserBookmarks(next);
      return next;
    });
  };

  const removeBookmark = (url: string) => {
    setBookmarks((prev) => {
      const next = prev.filter((b) => b.url !== url);
      saveUserBookmarks(next);
      return next;
    });
  };

  // BrowserOS profile importer handlers
  const discoveredSources = useMemo(
    () => (agentStatus?.sourceProfiles ?? []).filter((s) => s.browserInstalled),
    [agentStatus],
  );
  const hasBlockedSources = useMemo(
    () => discoveredSources.some((s) => Boolean(s.accessBlocked)),
    [discoveredSources],
  );

  const openImportModal = () => {
    setImportMessage(null);
    setSelectedImportIds([]);
    setShowImport(true);
    void refreshMetadata(true);
  };

  const handleImportSelected = async () => {
    if (!selectedImportIds.length) return;
    setImportBusy(true);
    setImportMessage(null);
    const prevIds = new Set((agentStatus?.profiles ?? []).map((p) => p.id));
    try {
      const out: AgentBrowserOutcome = await api.agentBrowserImportProfiles(selectedImportIds);
      setAgentStatus(out.status);
      setSelectedImportIds([]);
      setImportMessage(out.message || "Zaimportowano wybrane profile.");
      if (out.changed) {
        const imported =
          out.status.profiles.find((p) => !prevIds.has(p.id)) ??
          out.status.profiles[out.status.profiles.length - 1];
        if (imported) {
          setShowImport(false);
          await handleSelectSession(`profile:${imported.id}`);
          await openInChromium(`profile:${imported.id}`, DEFAULT_HOME_URL);
        }
      }
    } catch (e) {
      setImportMessage(String(e));
    } finally {
      setImportBusy(false);
    }
  };

  const handleImportFolder = async (browserId: string) => {
    setImportBusy(true);
    setImportMessage(null);
    const prevIds = new Set((agentStatus?.profiles ?? []).map((p) => p.id));
    try {
      const out = await api.agentBrowserImportFolder(browserId);
      setAgentStatus(out.status);
      setImportMessage(out.message || "Zaimportowano profil z wybranego folderu.");
      if (out.changed) {
        const imported =
          out.status.profiles.find((p) => !prevIds.has(p.id)) ??
          out.status.profiles[out.status.profiles.length - 1];
        if (imported) {
          setShowImport(false);
          await handleSelectSession(`profile:${imported.id}`);
          await openInChromium(`profile:${imported.id}`, DEFAULT_HOME_URL);
        }
      }
    } catch (e) {
      setImportMessage(String(e));
    } finally {
      setImportBusy(false);
    }
  };

  const handleOpenFda = async () => {
    try {
      await api.agentBrowserOpenFda();
      setImportMessage(
        "Otwarto Ustawienia systemowe → Pełny dostęp do dysku oraz Finder z Desk Dev.app. Przeciągnij Desk Dev.app na listę i kliknij Odśwież.",
      );
    } catch (e) {
      setImportMessage(String(e));
    }
  };

  const handleRefreshImportedProfile = async (profileId: string) => {
    setChromiumBusy(true);
    setError(null);
    try {
      const out = await api.agentBrowserRefreshProfile(profileId);
      setAgentStatus(out.status);
      const d = await api.agentBrowserProfileDetails(profileId).catch(() => null);
      if (d) setProfileDetails(d);
    } catch (e) {
      setError(String(e));
    } finally {
      setChromiumBusy(false);
    }
  };

  const handleSetDefaultProfile = async (profileId: string) => {
    setChromiumBusy(true);
    setError(null);
    try {
      const out = await api.agentBrowserSetDefaultProfile(profileId);
      setAgentStatus(out.status);
    } catch (e) {
      setError(String(e));
    } finally {
      setChromiumBusy(false);
    }
  };

  // Session switcher pills (Desk main + imported profiles + every bot)
  const sessionPills = useMemo(() => {
    const pills: { id: string; label: string; kind: "desk" | "bot" | "profile"; count: number }[] = [
      { id: "desk", label: "Desk", kind: "desk", count: snapshot.sessionCounts["desk"] ?? 0 },
    ];
    for (const bot of bots) {
      const id = `bot:${bot.id}`;
      pills.push({
        id,
        label: bot.name || bot.id,
        kind: "bot",
        count: snapshot.sessionCounts[id] ?? 0,
      });
    }
    for (const prof of agentStatus?.profiles ?? []) {
      const id = `profile:${prof.id}`;
      pills.push({
        id,
        label: `${prof.name} (${prof.browserName})`,
        kind: "profile",
        count: snapshot.sessionCounts[id] ?? 0,
      });
    }
    if (!pills.some((p) => p.id === snapshot.activeSession)) {
      pills.push({
        id: snapshot.activeSession,
        label: initialHash.name || snapshot.activeSession.replace(/^bot:/, ""),
        kind: snapshot.activeSession.startsWith("bot:") ? "bot" : "desk",
        count: snapshot.sessionCounts[snapshot.activeSession] ?? 0,
      });
    }
    return pills;
  }, [bots, agentStatus?.profiles, snapshot.sessionCounts, snapshot.activeSession, initialHash.name]);

  const isSecure = Boolean(activeTab?.url.startsWith("https://"));
  const zoomPct = Math.round((activeTab?.zoom ?? 1) * 100);

  return (
    <div className="br-root">
      {/* Row 1: BrowserOS multi-session bar (Desk + isolated per-bot sessions + browser importer) */}
      <header className="br-session-bar">
        <div className="br-sessions" role="tablist" aria-label="Sesje przeglądarki">
          {sessionPills.map((sess) => {
            const active = snapshot.activeSession === sess.id;
            return (
              <button
                key={sess.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`br-session-pill ${active ? "is-active" : ""}`}
                onClick={() => void handleSelectSession(sess.id)}
                title={
                  sess.kind === "bot"
                    ? `Osobna sesja (ciasteczka i logowania) bota ${sess.label}`
                    : `Sesja ${sess.label}`
                }
              >
                {sess.kind === "bot" ? <Bot size={12} /> : <Globe size={12} />}
                <span className="br-session-name">{sess.label}</span>
                {sess.count > 0 && <span className="br-session-count">{sess.count}</span>}
              </button>
            );
          })}
        </div>

        <div className="br-session-actions">
          <button
            type="button"
            className="br-chip-btn"
            onClick={openImportModal}
            title="Importuj profile z zainstalowanych przeglądarek (Chrome, Brave, BrowserOS, Arc, Edge…)"
          >
            <Download size={12} />
            <span>Importuj</span>
          </button>
          <button
            type="button"
            className="br-icon-btn"
            onClick={() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "browser" } as never })}
            title="Ustawienia przeglądarki i MCP"
            aria-label="Ustawienia przeglądarki"
          >
            <Settings size={14} />
          </button>
        </div>
      </header>

      {/* Row 2: Native browser tab bar */}
      <div className="br-tabbar" role="tablist" aria-label="Karty przeglądarki">
        <div className="br-tabs">
          {snapshot.tabs.map((tab) => {
            const active = activeTab?.id === tab.id;
            const fav = faviconForUrl(tab.url);
            return (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                aria-selected={active}
                className={`br-tab ${active ? "is-active" : ""}`}
                onClick={() => void handleActivateTab(tab.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    void handleCloseTab(tab.id);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    void handleActivateTab(tab.id);
                  }
                }}
                title={`${tab.title}\n${tab.url}`}
              >
                <span className="br-tab-ico">
                  {tab.loading ? (
                    <Loader2 size={12} className="br-spin" />
                  ) : fav ? (
                    <img src={fav} alt="" width={13} height={13} />
                  ) : (
                    <Globe size={12} />
                  )}
                </span>
                <span className="br-tab-title">{tab.title || domainFromUrl(tab.url) || "Nowa karta"}</span>
                <button
                  type="button"
                  className="br-tab-close"
                  aria-label="Zamknij kartę"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCloseTab(tab.id);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="br-newtab-btn"
            onClick={() => void handleNewTab(DEFAULT_HOME_URL)}
            title="Nowa karta (⌘T)"
            aria-label="Nowa karta"
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {/* Row 3: Real browser navigation & address bar */}
      <div className="br-navbar">
        <div className="br-nav-btns">
          <button
            type="button"
            className="br-icon-btn"
            disabled={!activeTab}
            onClick={() => void handleAction("back")}
            title="Wstecz"
            aria-label="Wstecz"
          >
            <ArrowLeft size={15} />
          </button>
          <button
            type="button"
            className="br-icon-btn"
            disabled={!activeTab}
            onClick={() => void handleAction("forward")}
            title="Dalej"
            aria-label="Dalej"
          >
            <ArrowRight size={15} />
          </button>
          <button
            type="button"
            className="br-icon-btn"
            disabled={!activeTab}
            onClick={() => void handleAction(activeTab?.loading ? "stop" : "reload")}
            title={activeTab?.loading ? "Zatrzymaj" : "Odśwież (⌘R)"}
            aria-label={activeTab?.loading ? "Zatrzymaj" : "Odśwież"}
          >
            {activeTab?.loading ? <X size={14} /> : <RotateCw size={14} />}
          </button>
          <button
            type="button"
            className="br-icon-btn"
            onClick={() => void handleNavigate(DEFAULT_HOME_URL)}
            title="Strona główna (Google)"
            aria-label="Strona główna"
          >
            <Home size={14} />
          </button>
        </div>

        <form className="br-omnibox" onSubmit={handleAddressSubmit}>
          <span className={`br-omni-lock ${isSecure ? "is-https" : ""}`}>
            {isSecure ? <Lock size={12} /> : <Search size={12} />}
          </span>
          <input
            ref={urlInputRef}
            type="text"
            className="br-omni-input"
            value={urlInput}
            placeholder="Wpisz adres URL albo szukaj w Google…"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            onFocus={(e) => {
              urlFocusedRef.current = true;
              e.currentTarget.select();
            }}
            onBlur={() => {
              urlFocusedRef.current = false;
              if (activeTab) setUrlInput(activeTab.url);
            }}
            onChange={(e) => setUrlInput(e.target.value)}
          />
          {activeTab && (
            <button
              type="button"
              className={`br-omni-star ${isStarred ? "is-starred" : ""}`}
              onClick={toggleStar}
              title={isStarred ? "Usuń z zakładek" : "Dodaj do zakładek"}
              aria-label={isStarred ? "Usuń z zakładek" : "Dodaj do zakładek"}
            >
              <Star size={13} fill={isStarred ? "currentColor" : "none"} />
            </button>
          )}
        </form>

        <div className="br-nav-tools">
          <div className="br-zoom" aria-label="Powiększenie">
            <button
              type="button"
              className="br-icon-btn"
              disabled={!activeTab}
              onClick={() => void handleAction("zoom_out")}
              title="Pomniejsz"
              aria-label="Pomniejsz"
            >
              <Minus size={12} />
            </button>
            <button
              type="button"
              className="br-zoom-pct"
              disabled={!activeTab}
              onClick={() => void handleAction("zoom_reset")}
              title="Resetuj powiększenie (100%)"
            >
              {zoomPct}%
            </button>
            <button
              type="button"
              className="br-icon-btn"
              disabled={!activeTab}
              onClick={() => void handleAction("zoom_in")}
              title="Powiększ"
              aria-label="Powiększ"
            >
              <Plus size={12} />
            </button>
          </div>
          <button
            type="button"
            className="br-chip-btn"
            disabled={chromiumBusy}
            onClick={() =>
              void openInChromium(
                snapshot.activeSession,
                importedProfileId ? urlInput || DEFAULT_HOME_URL : activeTab?.url || DEFAULT_HOME_URL,
              )
            }
            title="Otwórz tę sesję w natywnym oknie Chromium (pełne konto Google i rozszerzenia)"
          >
            <Puzzle size={12} />
            <span>{importedProfileId ? "Otwórz okno" : "Rozszerzenia"}</span>
          </button>
          <button
            type="button"
            className="br-icon-btn"
            disabled={!activeTab && !importedProfileId}
            onClick={() => {
              const target = importedProfileId ? urlInput || DEFAULT_HOME_URL : activeTab?.url;
              if (target) void api.openExternal(target);
            }}
            title="Otwórz stronę w domyślnej przeglądarce systemu"
            aria-label="Otwórz na zewnątrz"
          >
            <ExternalLink size={14} />
          </button>
          <button
            type="button"
            className="br-icon-btn"
            disabled={!activeTab}
            onClick={() => void handleAction("devtools")}
            title="Narzędzia deweloperskie (Inspector)"
            aria-label="Inspector"
          >
            <Code2 size={14} />
          </button>
        </div>
      </div>

      {/* Row 4: Bookmarks strip */}
      <div className="br-bookmarks" aria-label="Zakładki">
        {QUICK_BOOKMARKS.map((bm) => (
          <button
            key={bm.url}
            type="button"
            className="br-bm"
            onClick={() => void handleNavigate(bm.url)}
            title={bm.url}
          >
            <span>{bm.label}</span>
          </button>
        ))}
        {bookmarks.length > 0 && <span className="br-bm-sep" aria-hidden="true" />}
        {bookmarks.map((bm) => (
          <span key={bm.url} className="br-bm br-bm--user">
            <button type="button" className="br-bm-link" onClick={() => void handleNavigate(bm.url)} title={bm.url}>
              <Star size={10} fill="currentColor" />
              <span>{bm.label}</span>
            </button>
            <button
              type="button"
              className="br-bm-rm"
              aria-label={`Usuń zakładkę ${bm.label}`}
              onClick={() => removeBookmark(bm.url)}
            >
              <X size={10} />
            </button>
          </span>
        ))}
        {!importedProfileId && defaultBookmarks.length > 0 && (
          <>
            <span className="br-bm-sep" aria-hidden="true" />
            {defaultBookmarks.map((bm) => (
              <button
                key={`imp-${bm.url}`}
                type="button"
                className="br-bm"
                onClick={() => void handleNavigate(bm.url)}
                title={`Zaimportowana zakładka: ${bm.url}`}
              >
                <span>{bm.label}</span>
              </button>
            ))}
          </>
        )}
      </div>

      {error && (
        <div className="br-error-bar" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Zamknij błąd">
            <X size={13} />
          </button>
        </div>
      )}

      {/* Main viewport stage — native WKWebView / WebView2 for Desk & bot sessions; native Chromium dashboard for imported profiles */}
      <div className="br-stage" ref={stageRef}>
        {importedProfileId ? (
          <div className="br-start br-profile-stage">
            <div className="br-profile-card">
              <div className="br-profile-head">
                <div className="br-start-icon">
                  <Globe size={24} />
                </div>
                <div className="br-profile-title">
                  <div className="row wrap" style={{ gap: 8 }}>
                    <h2>{profileDetails?.name || importedProfileMeta?.name || importedProfileId}</h2>
                    <span className="badge">
                      {profileDetails?.browserName || importedProfileMeta?.browserName || "Chromium"}
                    </span>
                    {profileDetails?.running && <span className="badge t-emerald">Otwarta</span>}
                    {importedProfileMeta?.isDefault && <span className="badge t-accent">Domyślna dla agentów</span>}
                  </div>
                  <p className="muted caption">
                    {profileDetails?.email || importedProfileMeta?.email
                      ? `Konto Google: ${profileDetails?.email || importedProfileMeta?.email}`
                      : "Zaimportowany profil Chromium (ciasteczka, logowania i rozszerzenia)"}
                  </p>
                </div>
              </div>

              <div className="br-profile-actions">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={chromiumBusy}
                  onClick={() => void openInChromium(`profile:${importedProfileId}`, urlInput || DEFAULT_HOME_URL)}
                >
                  <ExternalLink size={14} />
                  {chromiumBusy
                    ? "Uruchamiam przeglądarkę…"
                    : `Otwórz w ${profileDetails?.browserName || importedProfileMeta?.browserName || "przeglądarce"} (konto Google + rozszerzenia)`}
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={chromiumBusy}
                  onClick={() => void handleRefreshImportedProfile(importedProfileId)}
                >
                  <RefreshCw size={12} /> Odśwież z przeglądarki
                </button>
                {!importedProfileMeta?.isDefault && (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={chromiumBusy}
                    onClick={() => void handleSetDefaultProfile(importedProfileId)}
                  >
                    <Check size={12} /> Ustaw jako domyślny
                  </button>
                )}
              </div>

              <p className="br-profile-note caption muted">
                Wbudowany widok Desk używa silnika Apple WebKit (Safari), który ze względów bezpieczeństwa macOS nie odczytuje zaszyfrowanych kont Google ani rozszerzeń Chrome. Ten profil uruchamia się w natywnym silniku{" "}
                {profileDetails?.browserName || importedProfileMeta?.browserName || "Chromium"} z Twoim kontem Google, wszystkimi rozszerzeniami i podłączonym MCP dla agentów.
              </p>

              <div className="br-profile-section">
                <div className="br-profile-sec-head">
                  <Puzzle size={13} />
                  <span>
                    Zaimportowane rozszerzenia ({profileDetails?.extensions.length ?? importedProfileMeta?.extensionCount ?? 0})
                  </span>
                </div>
                {profileDetails && profileDetails.extensions.length > 0 ? (
                  <div className="br-ext-grid">
                    {profileDetails.extensions.map((ext) => (
                      <span key={ext.id} className="br-ext-chip" title={`${ext.name} (${ext.version})`}>
                        <Puzzle size={11} />
                        <span>{ext.name}</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="caption muted" style={{ margin: 0 }}>
                    {(importedProfileMeta?.extensionCount ?? 0) > 0
                      ? "Wczytywanie listy rozszerzeń…"
                      : "Brak wykrytych rozszerzeń w tej kopii — zamknij źródłową przeglądarkę i kliknij „Odśwież z przeglądarki”."}
                  </p>
                )}
              </div>

              {profileDetails && profileDetails.bookmarks.length > 0 && (
                <div className="br-profile-section">
                  <div className="br-profile-sec-head">
                    <Star size={13} />
                    <span>Zaimportowane zakładki ({profileDetails.bookmarks.length})</span>
                  </div>
                  <div className="br-start-grid">
                    {profileDetails.bookmarks.slice(0, 12).map((bm) => (
                      <button
                        key={bm.url}
                        type="button"
                        className="br-start-tile"
                        onClick={() => void openInChromium(`profile:${importedProfileId}`, bm.url)}
                        title={bm.url}
                      >
                        <Globe size={13} />
                        <span>{bm.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : !activeTab ? (
          <div className="br-start">
            <div className="br-start-card">
              <div className="br-start-icon">
                <Globe size={26} />
              </div>
              <h2>Przeglądarka Desk</h2>
              <p className="muted">
                Natywna przeglądarka z osobnymi sesjami na każdego bota. Wszystkie linki i zakładki otwierają się bezpośrednio w kartach.
              </p>
              <form className="br-start-search" onSubmit={handleStartSubmit}>
                <Search size={15} />
                <input
                  type="text"
                  value={startQuery}
                  onChange={(e) => setStartQuery(e.target.value)}
                  placeholder="Wpisz adres strony albo zapytanie do Google…"
                />
                <button type="submit" className="btn-primary btn-sm">
                  Otwórz
                </button>
              </form>
              <div className="br-start-grid">
                {QUICK_BOOKMARKS.map((bm) => (
                  <button
                    key={bm.url}
                    type="button"
                    className="br-start-tile"
                    onClick={() => void handleNewTab(bm.url)}
                  >
                    <Globe size={14} />
                    <span>{bm.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : !isTauriRuntime() ? (
          <div className="br-start">
            <div className="br-start-card">
              <h2>Podgląd przeglądarki</h2>
              <p className="muted">Natywny widok WebView działa w aplikacji desktopowej Desk ({activeTab.url}).</p>
            </div>
          </div>
        ) : null}
      </div>

      {/* BrowserOS-style import modal (automatically hides native WebView while open) */}
      {showImport && (
        <div
          className="br-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Importuj z przeglądarek"
          onClick={() => setShowImport(false)}
        >
          <div className="br-modal" onClick={(e) => e.stopPropagation()}>
            <div className="br-modal-head">
              <div>
                <h3>Importuj z przeglądarek</h3>
                <p className="muted caption">
                  Wykryto wyłącznie zainstalowane przeglądarki na tym komputerze (Chrome, Brave, BrowserOS, Arc, Edge, Vivaldi…).
                </p>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={importBusy}
                  onClick={() => void refreshMetadata(true)}
                >
                  <RefreshCw size={12} /> Odśwież
                </button>
                <button
                  type="button"
                  className="br-icon-btn"
                  onClick={() => setShowImport(false)}
                  aria-label="Zamknij"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {hasBlockedSources && (
              <div className="br-tcc-banner">
                <ShieldAlert size={15} />
                <div className="br-tcc-copy">
                  <strong>macOS chroni dane Chrome / Brave.</strong> Możesz od razu kliknąć{" "}
                  <em>Wybierz folder…</em> obok przeglądarki albo nadać Desk <em>Pełny dostęp do dysku</em>.
                </div>
                <button type="button" className="btn-ghost btn-sm" onClick={() => void handleOpenFda()}>
                  Pełny dostęp do dysku
                </button>
              </div>
            )}

            <div className="br-modal-list">
              {discoveredSources.length === 0 ? (
                <p className="muted caption" style={{ padding: "16px 4px" }}>
                  Nie wykryto żadnych profili do importu.
                </p>
              ) : (
                discoveredSources.map((src: DiscoveredBrowserProfile) => {
                  const blocked = Boolean(src.accessBlocked);
                  const disabled = importBusy || src.locked || blocked;
                  const checked = !disabled && selectedImportIds.includes(src.sourceId);
                  return (
                    <div key={src.sourceId} className="br-import-row">
                      <label className="br-import-main">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={() =>
                            setSelectedImportIds((prev) =>
                              prev.includes(src.sourceId)
                                ? prev.filter((id) => id !== src.sourceId)
                                : [...prev, src.sourceId],
                            )
                          }
                        />
                        <div className="br-import-info">
                          <span className="br-import-name">{src.name}</span>
                          <span className="caption muted">
                            {src.browserName} · {src.folder}
                            {src.email ? ` · ${src.email}` : ""}
                          </span>
                        </div>
                      </label>
                      <div className="br-import-badges">
                        {src.alreadyImported && (
                          <span className="badge t-emerald">
                            <Check size={10} /> W Desk
                          </span>
                        )}
                        {src.locked && <span className="badge t-amber">Zamknij przeglądarkę</span>}
                        {blocked && (
                          <>
                            <span className="badge t-amber">Wymaga dostępu macOS</span>
                            <button
                              type="button"
                              className="btn-ghost btn-sm"
                              disabled={importBusy}
                              onClick={() => void handleImportFolder(src.browser)}
                            >
                              <FolderOpen size={12} /> Wybierz folder…
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {importMessage && <p className="caption muted br-import-msg">{importMessage}</p>}

            <div className="br-modal-foot">
              <button type="button" className="btn-ghost btn-sm" onClick={() => setShowImport(false)}>
                Zamknij
              </button>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={importBusy || selectedImportIds.length === 0}
                onClick={() => void handleImportSelected()}
              >
                {importBusy ? "Importowanie…" : `Importuj wybrane (${selectedImportIds.length})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
