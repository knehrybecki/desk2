import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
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
  ShieldAlert,
  Star,
  X,
} from "lucide-react";
import {
  api,
  isTauriRuntime,
  type AgentBrowserOutcome,
  type AgentBrowserStatus,
  type DiscoveredBrowserProfile,
} from "@/lib/api";
import { useAddressSelect } from "@/lib/addressField";
import { BrowserStart } from "@/components/links/BrowserStart";
import { mapCanvasCoords, QUICK_BOOKMARKS } from "./browserModel";
import { ExtensionAskBar, ExtensionButtons, ExtensionPanel } from "@/components/links/BrowserExtensions";
import { ProfileButton, ProfilePanel } from "@/components/links/BrowserProfiles";
import { ViewMenu } from "@/components/ViewMenu";
import { LoginBar } from "@/components/links/LoginBar";
import { PageFailed } from "@/components/links/PageFailed";
import { useBrowserExtensions } from "@/lib/browserExtensions";
import { DESK_SESSION, isBotSession, isChatSession, isPrivateBrowserSession, nativeBrowser, type NativeBrowserSnapshot } from "@/lib/nativeBrowser";
import { usePageStage } from "@/lib/pageStage";
import { useTr } from "@/dc/useTr";
import { useT } from "@/state/prefs";
import "@/styles/browser.css";

export { mapCanvasCoords, QUICK_BOOKMARKS };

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

export function BrowserView() {
  const t = useT();
  const tr = useTr();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const urlFocusedRef = useRef(false);

  const initialHash = useMemo(
    () => parseBrowserHashParams(typeof window !== "undefined" ? window.location.hash : ""),
    [],
  );
  const [hashProfile, setHashProfile] = useState<string | null>(initialHash.profileId);

  const [snapshot, setSnapshot] = useState<NativeBrowserSnapshot>({
    activeSession: initialHash.profileId || "desk",
    activeTabId: null,
    visible: false,
    tabs: [],
    sessionCounts: {},
  });
  const [urlInput, setUrlInput] = useState("");
  const [agentStatus, setAgentStatus] = useState<AgentBrowserStatus | null>(null);
  const [bookmarks, setBookmarks] = useState<UserBookmark[]>(() => loadUserBookmarks());
  const [error, setError] = useState<string | null>(null);

  // Import modal (BrowserOS-style profile importer for all installed Chromium browsers)
  const [showImport, setShowImport] = useState(false);
  /** The choice of a profile or the list of extensions stands in place of the page. */
  const [panel, setPanel] = useState<"profile" | "extensions" | null>(null);
  const togglePanel = (which: "profile" | "extensions") => setPanel((cur) => (cur === which ? null : which));
  /** The built-in browser has its own extensions, so the button of the Chromium window is not called that. */
  const ownExtensions = Boolean(useBrowserExtensions().data?.available);
  const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
  const [importBusy, setImportBusy] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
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

  // A bot's or session's own page shows only beside its chat, unless explicitly opened via hash deep-link.
  const allowedSession =
    !isBotSession(snapshot.activeSession) &&
    (!isChatSession(snapshot.activeSession) || hashProfile === snapshot.activeSession);
  usePageStage(
    "browser",
    () => stageRef.current,
    !importedProfileId && allowedSession && Boolean(activeTab) && !activeTab?.failed && !showImport && !panel,
  );

  // Keep address bar synced with active tab URL when user is not editing it.
  useEffect(() => {
    if (!urlFocusedRef.current) setUrlInput(activeTab?.url ?? "");
  }, [activeTab?.id, activeTab?.url]);
  const addressSelect = useAddressSelect({
    enter: () => { urlFocusedRef.current = true; },
    leave: () => {
      urlFocusedRef.current = false;
      if (activeTab) setUrlInput(activeTab.url);
    },
  });
  const urlFieldRef = useCallback((el: HTMLInputElement | null) => {
    urlInputRef.current = el;
    addressSelect(el);
  }, [addressSelect]);

  // Load the browser import status for session pills.
  const refreshMetadata = useCallback(async (forceSources = false) => {
    try {
      setAgentStatus(await api.agentBrowserStatus(forceSources));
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

    // Initial boot: restore live tabs. Without any (and without an address in the link) the start page shows.
    const init = async () => {
      try {
        const current = await invoke<NativeBrowserSnapshot>("native_browser_state");
        if (!alive) return;
        // A bot's or session's own browser shows only beside its chat, unless explicitly deep-linked here.
        const targetSession =
          initialHash.profileId ||
          (isPrivateBrowserSession(current.activeSession) ? DESK_SESSION : current.activeSession) ||
          DESK_SESSION;
        const selected = await invoke<NativeBrowserSnapshot>("native_browser_select_session", {
          sessionId: targetSession,
          defaultUrl: initialHash.url,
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
    };
  }, [initialHash.profileId]);

  // Track hash deep-links like `#/browser?profile=<session>&url=<address>` while mounted.
  useEffect(() => {
    const onHashChange = () => {
      if (!isTauriRuntime()) return;
      const { profileId, url } = parseBrowserHashParams(window.location.hash);
      if (!profileId) return;
      setHashProfile(profileId);
      void invoke<NativeBrowserSnapshot>("native_browser_select_session", {
        sessionId: profileId,
        defaultUrl: url,
      })
        .then(setSnapshot)
        .catch((e) => setError(String(e)));
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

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
          } else if (/^([/\\]|~\/|[a-z]:[\\/]|(file|data|javascript|blob|view-source):|[a-z][a-z0-9+.-]*:\/\/)/i.test(raw)) {
            // Never a search: the search engine would get the path of the file.
            setError(tr("Przeglądarka nie otwiera plików z dysku. Podaj adres strony."));
            return;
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
        setSnapshot((s) => ({ ...s, activeSession: sessionId }));
        return;
      }
      if (!isTauriRuntime()) {
        setSnapshot((s) => ({ ...s, activeSession: sessionId }));
        return;
      }
      try {
        const next = await invoke<NativeBrowserSnapshot>("native_browser_select_session", {
          sessionId,
          defaultUrl: null,
        });
        setSnapshot(next);
      } catch (e) {
        setError(String(e));
      }
    },
    [],
  );

  const handleNewTab = useCallback(
    async (url?: string) => {
      setError(null);
      if (!isTauriRuntime()) return;
      try {
        const next = await invoke<NativeBrowserSnapshot>("native_browser_open_tab", {
          sessionId: snapshot.activeSession,
          url: url || DEFAULT_HOME_URL,
          activate: true,
        });
        setSnapshot(next);
      } catch (e) {
        setError(String(e));
      }
    },
    [snapshot.activeSession],
  );

  const handleActivateTab = useCallback(
    async (tabId: string) => {
      setError(null);
      if (!isTauriRuntime()) return;
      try {
        const next = await invoke<NativeBrowserSnapshot>("native_browser_activate_tab", { tabId });
        setSnapshot(next);
      } catch (e) {
        setError(String(e));
      }
    },
    [],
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

  // Keyboard shortcuts: ⌘T new tab, ⌘W close tab, ⌘L focus address bar, ⌘R reload.
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === "t") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void handleNewTab(DEFAULT_HOME_URL);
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
    // Run before Shell's bubbling terminal shortcut regardless of mount order.
    window.addEventListener("keydown", onKeyDown, true);
    const newTab = isTauriRuntime() ? listen("native-page-new-tab", () => void handleNewTab(DEFAULT_HOME_URL)) : null;
    // ⌘W while the page has the keyboard.
    const inPage = isTauriRuntime() && activeTab ? nativeBrowser.onCloseKey(() => void handleCloseTab(activeTab.id)) : null;
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      void newTab?.then((off) => off());
      void inPage?.then((off) => off());
    };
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
      setImportMessage(out.message || tr("Zaimportowano wybrane profile."));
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
      setImportMessage(out.message || tr("Zaimportowano profil z wybranego folderu."));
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
        tr("Otwarto Ustawienia systemowe → Pełny dostęp do dysku oraz Finder z aplikacją Desk. Przeciągnij ją na listę i kliknij Odśwież."),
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

  // Session switcher pills (Desk main + imported profiles); bots have their browser beside their chat.
  const sessionPills = useMemo(() => {
    const pills: { id: string; label: string; kind: "desk" | "profile"; count: number }[] = [
      { id: "desk", label: "Desk", kind: "desk", count: snapshot.sessionCounts["desk"] ?? 0 },
    ];
    for (const prof of agentStatus?.profiles ?? []) {
      const id = `profile:${prof.id}`;
      pills.push({
        id,
        label: `${prof.name} (${prof.browserName})`,
        kind: "profile",
        count: snapshot.sessionCounts[id] ?? 0,
      });
    }
    if (
      (!isPrivateBrowserSession(snapshot.activeSession) || hashProfile === snapshot.activeSession) &&
      !pills.some((p) => p.id === snapshot.activeSession)
    ) {
      pills.push({
        id: snapshot.activeSession,
        label: initialHash.name || snapshot.activeSession,
        kind: "desk",
        count: snapshot.sessionCounts[snapshot.activeSession] ?? 0,
      });
    }
    return pills;
  }, [agentStatus?.profiles, snapshot.sessionCounts, snapshot.activeSession, initialHash.name, hashProfile]);

  const isSecure = Boolean(activeTab?.url.startsWith("https://"));
  const zoomPct = Math.round((activeTab?.zoom ?? 1) * 100);

  return (
    <div className="br-root">
      {/* Row 1: BrowserOS multi-session bar (Desk + isolated per-bot sessions + browser importer) */}
      <header className="br-session-bar">
        <div className="br-sessions" role="tablist" aria-label={tr("Sesje przeglądarki")}>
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
                title={tr("Sesja {name}").replace("{name}", () => sess.label)}
              >
                <Globe size={12} />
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
            title={tr("Importuj profile z zainstalowanych przeglądarek (Chrome, Brave, BrowserOS, Arc, Edge…)")}
          >
            <Download size={12} />
            <span>{tr("Importuj")}</span>
          </button>
          <ViewMenu label={tr("Widok przeglądarki")} link={tr("Ustawienia przeglądarki")} tab="browser">
            {(close) => (
              <>
                <div className="gp-head"><span>{tr("Powiększenie")}</span><span className="mono">{zoomPct}%</span></div>
                <button type="button" role="menuitem" disabled={!activeTab} onClick={() => void handleAction("zoom_in")}>{tr("Powiększ")}</button>
                <button type="button" role="menuitem" disabled={!activeTab} onClick={() => void handleAction("zoom_out")}>{tr("Pomniejsz")}</button>
                <button type="button" role="menuitem" disabled={!activeTab || zoomPct === 100} onClick={() => { close(); void handleAction("zoom_reset"); }}>{tr("Przywróć")}</button>
              </>
            )}
          </ViewMenu>
        </div>
      </header>

      {/* Row 2: Native browser tab bar */}
      <div className="br-tabbar" role="tablist" aria-label={tr("Karty przeglądarki")}>
        <div className="br-tabs">
          {snapshot.tabs.map((tab) => {
            const active = activeTab?.id === tab.id;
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
                  {tab.loading ? <Loader2 size={12} className="is-loading-icon" /> : tab.agent ? <span className="dot dot--accent is-work" title={t("link.agentHint")} /> : <Globe size={12} />}
                </span>
                <span className="br-tab-title">{tab.title || domainFromUrl(tab.url) || tr("Nowa karta")}</span>
                <button
                  type="button"
                  className="br-tab-close"
                  aria-label={tr("Zamknij kartę")}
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
            title={`${tr("Nowa karta")} (⌘T)`}
            aria-label={tr("Nowa karta")}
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
            title={tr("Wstecz")}
            aria-label={tr("Wstecz")}
          >
            <ArrowLeft size={15} />
          </button>
          <button
            type="button"
            className="br-icon-btn"
            disabled={!activeTab}
            onClick={() => void handleAction("forward")}
            title={tr("Dalej")}
            aria-label={tr("Dalej")}
          >
            <ArrowRight size={15} />
          </button>
          <button
            type="button"
            className="br-icon-btn"
            disabled={!activeTab}
            onClick={() => void handleAction(activeTab?.loading ? "stop" : "reload")}
            title={activeTab?.loading ? tr("Zatrzymaj") : `${tr("Odśwież")} (⌘R)`}
            aria-label={activeTab?.loading ? tr("Zatrzymaj") : tr("Odśwież")}
          >
            {activeTab?.loading ? <X size={14} /> : <RotateCw size={14} />}
          </button>
          <button
            type="button"
            className="br-icon-btn"
            onClick={() => void handleNavigate(DEFAULT_HOME_URL)}
            title={`${tr("Strona główna")} (Google)`}
            aria-label={tr("Strona główna")}
          >
            <Home size={14} />
          </button>
        </div>

        <form className="br-omnibox" onSubmit={handleAddressSubmit}>
          <span className={`br-omni-lock ${isSecure ? "is-https" : ""}`}>
            {isSecure ? <Lock size={12} /> : <Search size={12} />}
          </span>
          <input
            ref={urlFieldRef}
            type="text"
            className="br-omni-input"
            value={urlInput}
            placeholder={tr("Wpisz adres URL albo szukaj w Google…")}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            onChange={(e) => setUrlInput(e.target.value)}
          />
          {activeTab && (
            <button
              type="button"
              className={`br-omni-star ${isStarred ? "is-starred" : ""}`}
              onClick={toggleStar}
              title={isStarred ? tr("Usuń z zakładek") : tr("Dodaj do zakładek")}
              aria-label={isStarred ? tr("Usuń z zakładek") : tr("Dodaj do zakładek")}
            >
              <Star size={13} fill={isStarred ? "currentColor" : "none"} />
            </button>
          )}
        </form>

        <div className="br-nav-tools">
          <div className="br-zoom" aria-label={tr("Powiększenie")}>
            <button
              type="button"
              className="br-icon-btn"
              disabled={!activeTab}
              onClick={() => void handleAction("zoom_out")}
              title={tr("Pomniejsz")}
              aria-label={tr("Pomniejsz")}
            >
              <Minus size={12} />
            </button>
            <button
              type="button"
              className="br-zoom-pct"
              disabled={!activeTab}
              onClick={() => void handleAction("zoom_reset")}
              title={tr("Resetuj powiększenie (100%)")}
            >
              {zoomPct}%
            </button>
            <button
              type="button"
              className="br-icon-btn"
              disabled={!activeTab}
              onClick={() => void handleAction("zoom_in")}
              title={tr("Powiększ")}
              aria-label={tr("Powiększ")}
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
            title={tr("Otwórz tę sesję w natywnym oknie Chromium (pełne konto Google i rozszerzenia)")}
          >
            {ownExtensions ? <AppWindow size={12} /> : <Puzzle size={12} />}
            <span>{importedProfileId || ownExtensions ? tr("Otwórz okno") : tr("Rozszerzenia")}</span>
          </button>
          {!importedProfileId && <ExtensionButtons tab={activeTab} open={panel === "extensions"} onToggle={() => togglePanel("extensions")} className="br-icon-btn" />}
          {!importedProfileId && <ProfileButton session={snapshot.activeSession} tab={activeTab} open={panel === "profile"} onToggle={() => togglePanel("profile")} className="br-icon-btn" />}
          <button
            type="button"
            className="br-icon-btn"
            disabled={!activeTab && !importedProfileId}
            onClick={() => {
              const target = importedProfileId ? urlInput || DEFAULT_HOME_URL : activeTab?.url;
              if (target) void api.openExternal(target);
            }}
            title={tr("Otwórz stronę w domyślnej przeglądarce systemu")}
            aria-label={tr("Otwórz na zewnątrz")}
          >
            <ExternalLink size={14} />
          </button>
          {snapshot.devtools && !importedProfileId && (
            <button
              type="button"
              className="br-icon-btn"
              disabled={!activeTab}
              onClick={() => void handleAction("devtools")}
              title={tr("Narzędzia deweloperskie (Inspector)")}
              aria-label="Inspector"
            >
              <Code2 size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Row 4: Bookmarks strip */}
      <div className="br-bookmarks" aria-label={tr("Zakładki")}>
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
              aria-label={tr("Usuń zakładkę {name}").replace("{name}", () => bm.label)}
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
                title={tr("Zaimportowana zakładka: {url}").replace("{url}", () => bm.url)}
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
          <button type="button" onClick={() => setError(null)} aria-label={tr("Zamknij błąd")}>
            <X size={13} />
          </button>
        </div>
      )}

      {!importedProfileId && <LoginBar tabs={snapshot.tabs} active={activeTab} />}
      {!importedProfileId && <ExtensionAskBar tab={activeTab} />}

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
                    {profileDetails?.running && <span className="badge t-emerald">{tr("Otwarta")}</span>}
                    {importedProfileMeta?.isDefault && <span className="badge t-accent">{tr("Domyślna dla agentów")}</span>}
                  </div>
                  <p className="muted caption">
                    {profileDetails?.email || importedProfileMeta?.email
                      ? tr("Konto Google: {email}").replace("{email}", () => profileDetails?.email || importedProfileMeta?.email || "")
                      : tr("Zaimportowany profil Chromium (ciasteczka, logowania i rozszerzenia)")}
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
                    ? tr("Uruchamiam przeglądarkę…")
                    : tr("Otwórz w {browser} (konto Google + rozszerzenia)").replace("{browser}", () => profileDetails?.browserName || importedProfileMeta?.browserName || "Chromium")}
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={chromiumBusy}
                  onClick={() => void handleRefreshImportedProfile(importedProfileId)}
                >
                  <RefreshCw size={12} /> {tr("Odśwież z przeglądarki")}
                </button>
                {!importedProfileMeta?.isDefault && (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={chromiumBusy}
                    onClick={() => void handleSetDefaultProfile(importedProfileId)}
                  >
                    <Check size={12} /> {tr("Ustaw jako domyślny")}
                  </button>
                )}
              </div>

              <p className="br-profile-note caption muted">
                {tr("Wbudowana przeglądarka Desk to silnik Safari, który nie ma rozszerzeń Chrome. Ten profil otwiera się w {browser}: z Twoim kontem Google, rozszerzeniami i MCP dla agentów.")
                  .replace("{browser}", () => profileDetails?.browserName || importedProfileMeta?.browserName || "Chromium")}
              </p>

              <div className="br-profile-section">
                <div className="br-profile-sec-head">
                  <Puzzle size={13} />
                  <span>
                    {tr("Zaimportowane rozszerzenia")} ({profileDetails?.extensions.length ?? importedProfileMeta?.extensionCount ?? 0})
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
                      ? tr("Wczytywanie listy rozszerzeń…")
                      : tr("W tej kopii nie ma rozszerzeń. Zamknij źródłową przeglądarkę i kliknij „Odśwież z przeglądarki”.")}
                  </p>
                )}
              </div>

              {profileDetails && profileDetails.bookmarks.length > 0 && (
                <div className="br-profile-section">
                  <div className="br-profile-sec-head">
                    <Star size={13} />
                    <span>{tr("Zaimportowane zakładki")} ({profileDetails.bookmarks.length})</span>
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
        ) : panel === "profile" ? (
          <ProfilePanel session={snapshot.activeSession} tab={activeTab} onClose={() => setPanel(null)} />
        ) : panel === "extensions" ? (
          <ExtensionPanel tab={activeTab} onClose={() => setPanel(null)} />
        ) : !activeTab ? (
          <BrowserStart session={snapshot.activeSession} onOpen={(target) => void handleNewTab(target)} />
        ) : activeTab.failed ? (
          <PageFailed url={activeTab.url} onRetry={() => void handleAction("reload")} />
        ) : !isTauriRuntime() ? (
          <div className="br-start">
            <div className="br-start-card">
              <h2>{tr("Podgląd przeglądarki")}</h2>
              <p className="muted">{tr("Strony otwierają się w aplikacji desktopowej Desk.")} ({activeTab.url})</p>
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
          aria-label={tr("Importuj z przeglądarek")}
          onClick={() => setShowImport(false)}
        >
          <div className="br-modal" onClick={(e) => e.stopPropagation()}>
            <div className="br-modal-head">
              <div>
                <h3>{tr("Importuj z przeglądarek")}</h3>
                <p className="muted caption">
                  {tr("Przeglądarki zainstalowane na tym komputerze (Chrome, Brave, BrowserOS, Arc, Edge, Vivaldi…).")}
                </p>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={importBusy}
                  onClick={() => void refreshMetadata(true)}
                >
                  <RefreshCw size={12} /> {tr("Odśwież")}
                </button>
                <button
                  type="button"
                  className="br-icon-btn"
                  onClick={() => setShowImport(false)}
                  aria-label={tr("Zamknij")}
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {hasBlockedSources && (
              <div className="br-tcc-banner">
                <ShieldAlert size={15} />
                <div className="br-tcc-copy">
                  <strong>{tr("macOS chroni dane Chrome / Brave.")}</strong>{" "}
                  {tr("Kliknij „Wybierz folder…” obok przeglądarki albo daj Deskowi „Pełny dostęp do dysku”.")}
                </div>
                <button type="button" className="btn-ghost btn-sm" onClick={() => void handleOpenFda()}>
                  {tr("Pełny dostęp do dysku")}
                </button>
              </div>
            )}

            <div className="br-modal-list">
              {discoveredSources.length === 0 ? (
                <p className="muted caption" style={{ padding: "16px 4px" }}>
                  {tr("Nie wykryto żadnych profili do importu.")}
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
                            <Check size={10} /> {tr("W Desk")}
                          </span>
                        )}
                        {src.locked && <span className="badge t-amber">{tr("Zamknij przeglądarkę")}</span>}
                        {blocked && (
                          <>
                            <span className="badge t-amber">{tr("Wymaga dostępu macOS")}</span>
                            <button
                              type="button"
                              className="btn-ghost btn-sm"
                              disabled={importBusy}
                              onClick={() => void handleImportFolder(src.browser)}
                            >
                              <FolderOpen size={12} /> {tr("Wybierz folder…")}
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
                {tr("Zamknij")}
              </button>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={importBusy || selectedImportIds.length === 0}
                onClick={() => void handleImportSelected()}
              >
                {importBusy ? tr("Importowanie…") : `${tr("Importuj wybrane")} (${selectedImportIds.length})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
