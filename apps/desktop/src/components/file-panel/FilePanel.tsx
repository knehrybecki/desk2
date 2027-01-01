import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  File,
  Folder,
  FolderOpen,
  GitBranch,
  Globe,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useT } from "@/state/prefs";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { isTauriRuntime } from "@/lib/api";
import { dialogOpen } from "@/lib/floaters";
import { SCREEN_ROUTE } from "@/lib/nav";
import { displayCombo } from "@/lib/keys";
import { isMac } from "@/lib/platform";
import { closeBeside, openBeside, registerBesideHost, useLinks } from "@/lib/links";
import { SessionBrowser } from "@/components/links/SessionBrowser";
import { DESK_SESSION, sessionBrowserId } from "@/lib/nativeBrowser";
import { usePageStage } from "@/lib/pageStage";
import type { Turn } from "@/lib/chatModel";
import { ArtifactPanel } from "@/routes/artifacts/ArtifactViewer";
import { closeArtifactPanel, registerArtifactPanel, useShownArtifact } from "@/routes/artifacts/artifactData";
import {
  addProjectMemoryItem,
  clearProjectMemory,
  extractMemoryFromTurns,
  getProjectMemory,
  removeProjectMemoryItem,
  setProjectMemoryEnabled,
  subscribeProjectMemory,
  type ProjectMemoryState,
} from "@/lib/projectMemory";
import { ensureRejectedSync, getRejectedIdeas, subscribeRejectedIdeas } from "@/lib/rejectedIdeas";
import { RejectedIdeasSection } from "./RejectedIdeasSection";
import { filesBackend } from "./backend";
import { GitPane } from "./GitPane";
import { SessionNote } from "./SessionNote";
import { DataOutline } from "./DataOutline";
import { CodePreview } from "./CodePreview";
import {
  fileEdits,
  filePanelToggleHint,
  filePath,
  isFilePanelToggleShortcut,
  loadSettings,
  OPEN_FILE_EVENT,
  panelSettings,
  saveSettings,
  visibleTree,
  type FileScope,
  type PanelSettings,
} from "./model";
import "./panel.css";

interface PanelContext {
  sessionKey: string;
  root: string;
  tile?: string;
  base?: string | null;
  turns?: Turn[];
}

interface OpenFileTab {
  path: string;
  mode: "preview" | "diff";
}

function fileBasename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

export function FilePanelLayout({
  sessionKey,
  root,
  tile,
  base,
  turns = [],
  conversation,
  temporary,
  review,
  children,
}: PanelContext & {
  children: ReactNode;
  conversation?: string | null;
  temporary?: boolean;
  review?: { tile: string } | { thread: string };
}) {
  const desk = useDesk();
  const navigate = useNavigate();
  const [modalOpen, setModalOpen] = useState(false);
  const [openTabs, setOpenTabs] = useState<OpenFileTab[]>([]);
  const [activeFileTab, setActiveFileTab] = useState<string | null>(null);
  const { open, request } = useLinks();
  const browserSession = sessionBrowserId(sessionKey);
  const beside = open.has(browserSession);
  const artifact = useShownArtifact("panel");
  useEffect(() => registerBesideHost(browserSession), [browserSession]);
  useEffect(() => registerArtifactPanel(), []);
  // One pane at a time: a page asked for takes the place of the artifact, and comes back when the artifact is closed.
  const asked = useRef(request);
  useEffect(() => {
    if (asked.current !== request) closeArtifactPanel();
    asked.current = request;
  }, [request]);

  useEffect(() => {
    // Reset open file tabs when switching project root
    setOpenTabs([]);
    setActiveFileTab(null);
  }, [root]);

  useEffect(() => {
    const check = () => setModalOpen(dialogOpen());
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-hidden", "open", "style", "class"],
    });
    check();
    return () => observer.disconnect();
  }, []);

  const blocked =
    modalOpen ||
    desk.locked ||
    desk.paletteOpen ||
    desk.runOpen ||
    desk.newProjectOpen ||
    Boolean(desk.accountSwitchSlug);

  const openInTab = (path: string, mode: "preview" | "diff" = "preview") => {
    const clean = filePath(root, path);
    if (!clean) return;
    setOpenTabs((cur) => {
      const idx = cur.findIndex((t) => t.path === clean);
      if (idx >= 0) {
        const next = [...cur];
        next[idx] = { path: clean, mode };
        return next;
      }
      return [...cur, { path: clean, mode }];
    });
    setActiveFileTab(clean);
  };

  const closeFileTab = (path: string) => {
    setOpenTabs((cur) => {
      const next = cur.filter((t) => t.path !== path);
      setActiveFileTab((active) => (active === path ? (next[next.length - 1]?.path ?? null) : active));
      return next;
    });
  };

  const setTabMode = (path: string, mode: "preview" | "diff") => {
    setOpenTabs((cur) => cur.map((t) => (t.path === path ? { ...t, mode } : t)));
  };

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ root?: string; path?: string }>).detail;
      if (blocked || !detail || detail.root !== root || typeof detail.path !== "string") return;
      // With no project folder an absolute path would read as a relative one.
      const path = root || !detail.path.startsWith("/") ? filePath(root, detail.path) : null;
      if (!path) return;
      // Tells the sender that a panel took the file (see `openFileLink` in RichMarkdown).
      e.preventDefault();
      openInTab(path, "preview");
    };
    window.addEventListener(OPEN_FILE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_FILE_EVENT, onOpen);
  }, [root, blocked]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentTabObj = openTabs.find((t) => t.path === activeFileTab) ?? null;

  return (
    <div
      className="file-panel-layout"
      onClickCapture={(event) => {
        const element = event.target as HTMLElement;
        const target = element.closest<HTMLElement>("[data-file-path], a[href], code");
        // A link to a file on the disk opens itself, also when its label is `code`.
        if (!target || element.closest("[data-local-file]")) return;
        const value = target.dataset.filePath ?? target.getAttribute("href") ?? target.textContent ?? "";
        if (!/[./]/.test(value) || (/\s/.test(value) && !target.dataset.filePath && target.tagName !== "A")) return;
        const path = filePath(root, value);
        if (!path) return;
        event.preventDefault();
        event.stopPropagation();
        window.dispatchEvent(new CustomEvent(OPEN_FILE_EVENT, { detail: { root, path } }));
      }}
    >
      <div className="file-panel-main">
        {openTabs.length > 0 && (
          <div className="fp-main-tabs" role="tablist" aria-label="Otwarte karty plików">
            <button
              type="button"
              role="tab"
              aria-selected={activeFileTab === null}
              className="fp-main-tab fp-main-tab--back"
              onClick={() => setActiveFileTab(null)}
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>Sesja</span>
            </button>
            {openTabs.map((ft) => {
              const on = activeFileTab === ft.path;
              return (
                <div key={ft.path} className="fp-main-tab-wrap" data-active={on}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={on}
                    className="fp-main-tab"
                    title={ft.path}
                    onClick={() => setActiveFileTab(ft.path)}
                  >
                    <File size={13} aria-hidden="true" />
                    <span className="clip">{fileBasename(ft.path)}</span>
                  </button>
                  <button
                    type="button"
                    className="fp-main-tab-x"
                    aria-label={`Zamknij ${ft.path}`}
                    onClick={() => closeFileTab(ft.path)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div
          className="fp-main-children"
          style={{ display: currentTabObj ? "none" : "flex" }}
        >
          {children}
        </div>

        {currentTabObj && root && (
          <FilePreviewTabPane
            key={currentTabObj.path}
            root={root}
            sessionKey={sessionKey}
            tile={tile}
            base={base}
            turns={turns}
            selected={currentTabObj.path}
            mode={currentTabObj.mode}
            blocked={blocked}
            onModeChange={(m) => setTabMode(currentTabObj.path, m)}
            onClose={() => closeFileTab(currentTabObj.path)}
          />
        )}
      </div>

      {artifact && !desk.locked ? <ArtifactPanel id={artifact.id} version={artifact.version} /> : beside && <SessionBrowser key={browserSession} session={browserSession} blocked={blocked} />}

      <FilePanel
        key={sessionKey + "\0" + root}
        sessionKey={sessionKey}
        root={root}
        tile={tile}
        base={base}
        turns={turns}
        blocked={blocked}
        selectedFile={activeFileTab ?? ""}
        onOpenFile={openInTab}
        conversation={conversation}
        temporary={temporary}
        review={review}
        onReview={review ? () => void navigate({ to: SCREEN_ROUTE.przeglad, search: review }) : undefined}
        showSessionTools={Boolean(sessionKey && !desk.locked)}
      />
    </div>
  );
}

/**
 * Shows and hides the browser beside a session. It stands at the right edge of the window, beside the pane, so the page
 * never lies over it.
 */
function BrowserToggle({ session = DESK_SESSION, disabled, word }: { session?: string; disabled?: boolean; /** With its word, on the closed panel. */ word?: boolean }) {
  const t = useT();
  const keys = useDesk().layout?.keys;
  const wanted = useLinks().open.has(session);
  // An artifact takes the place of the browser: the button then brings the browser back.
  const artifact = useShownArtifact("panel");
  const shown = wanted && !artifact;
  const label = t(shown ? "link.hidePane" : "link.showPane");
  const combo = displayCombo("preview", keys);
  return (
    <button type="button" className={word ? "fp-rk" : "icon-btn"} aria-pressed={shown} aria-label={label}
      title={combo ? `${label} · ${combo}` : label} disabled={disabled}
      onClick={() => (shown ? closeBeside(session) : void openBeside())}>
      <Globe size={16} aria-hidden="true" />
      {word && <span>{t("fp.word.page")}</span>}
    </button>
  );
}

/** Full-width file preview rendered as a tab inside `.file-panel-main`. */
function FilePreviewTabPane({
  root,
  sessionKey,
  tile,
  base,
  turns,
  selected,
  mode,
  blocked,
  onModeChange,
  onClose,
}: PanelContext & {
  selected: string;
  mode: "preview" | "diff";
  blocked: boolean;
  onModeChange: (m: "preview" | "diff") => void;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const evidence = useMemo(() => fileEdits(root, turns ?? []), [root, turns]);
  const scope: FileScope = { tile, base, edits: evidence.edits };
  const snapshot = useQuery({
    queryKey: ["file-panel", root, sessionKey, scope],
    queryFn: () => filesBackend.snapshot(root, scope),
    enabled: Boolean(root) && !blocked,
    refetchInterval: !blocked ? 3000 : false,
    retry: false,
  });
  const files = snapshot.data?.files ?? [];
  const changes = snapshot.data?.changes ?? [];
  const change = changes.find((f) => f.path === selected);
  const entry = mode === "diff" ? change : files.find((f) => f.path === selected);
  const revision = entry ? entry.modified + ":" + entry.size + ":" + entry.status : "";
  const canLoad = !blocked && Boolean(selected) && (mode === "diff" ? Boolean(change) : entry?.modified !== "deleted");

  const content = useQuery({
    queryKey: ["file-panel-content", root, sessionKey, selected, revision, mode, snapshot.data?.baseCommit, scope],
    queryFn: () =>
      mode === "diff"
        ? filesBackend.diff(root, selected, scope).then((text) => ({ kind: "text" as const, text }))
        : filesBackend.read(root, selected),
    enabled: canLoad,
    retry: false,
  });

  const external = (action: "editor" | "reveal") =>
    void filesBackend.external(root, selected, action).catch((e) => toast(String(e)));

  const bodyRef = useRef<HTMLDivElement>(null);
  const native = !blocked && mode === "preview" && content.data?.kind === "preview" && !content.isError;
  usePageStage("panel", () => bodyRef.current, native);
  useEffect(() => {
    if (!native || !isTauriRuntime()) return;
    let dead = false;
    void filesBackend.preview(root, selected).catch((e) => {
      if (!dead) toast(String(e));
    });
    return () => {
      dead = true;
      void filesBackend.close().catch(() => {});
    };
  }, [native, root, selected, revision, toast]);

  return (
    <section className="fp-tab-view" aria-label={selected}>
      <header className="fp-tab-head">
        <div className="row" style={{ gap: 8, minWidth: 0 }}>
          <File size={14} className="muted" aria-hidden="true" />
          <span className="mono clip fp-tab-path" title={selected}>
            {selected}
          </span>
        </div>
        <div className="row" style={{ gap: 6, flex: "none" }}>
          <div className="fp-tabs fp-tabs--inline">
            <button type="button" className={mode === "preview" ? "active" : ""} onClick={() => onModeChange("preview")}>
              {t("filePanel.preview")}
            </button>
            <button type="button" className={mode === "diff" ? "active" : ""} onClick={() => onModeChange("diff")}>
              {t("filePanel.diff")}
            </button>
          </div>
          <button type="button" className="icon-btn" aria-label={t("filePanel.refresh")} title={t("filePanel.refresh")} onClick={() => void content.refetch()}>
            <RefreshCw size={14} />
          </button>
          <button type="button" className="icon-btn" aria-label={t("filePanel.editor")} title={t("filePanel.editor")} onClick={() => external("editor")}>
            <ExternalLink size={14} />
          </button>
          <button type="button" className="icon-btn" aria-label={t("filePanel.reveal")} title={t("filePanel.reveal")} onClick={() => external("reveal")}>
            <FolderOpen size={14} />
          </button>
          <button type="button" className="icon-btn" aria-label="Zamknij kartę" title="Zamknij kartę" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="fp-content fp-tab-content" ref={bodyRef} data-sel-path={content.data?.kind === "text" && !content.isError ? selected : undefined}>
        {mode === "diff" && !change ? (
          <p className="fp-hint">{t(snapshot.data?.changes ? "filePanel.noDiff" : "filePanel.noBase")}</p>
        ) : mode === "preview" && entry?.modified === "deleted" ? (
          <p className="fp-hint">{t("filePanel.deleted")}</p>
        ) : content.isPending ? (
          <p className="fp-hint" role="status">
            {t("filePanel.loading")}
          </p>
        ) : content.isError ? (
          <p className="fp-error" role="alert">
            {String(content.error)}
          </p>
        ) : content.data?.kind === "preview" ? (
          <p className="fp-hint">{t(isTauriRuntime() ? "filePanel.native" : "filePanel.desktop")}</p>
        ) : content.data?.kind === "binary" ? (
          <p className="fp-hint">{content.data.text}</p>
        ) : content.data?.kind === "text" && mode === "preview" && /\.(json|ya?ml)$/i.test(selected) ? (
          <DataOutline key={selected} text={content.data.text} path={selected} />
        ) : content.data?.text ? (
          <CodePreview text={content.data.text} diff={mode === "diff"} />
        ) : (
          <p className="fp-hint">{t("filePanel.noDiff")}</p>
        )}
      </div>
    </section>
  );
}

function FilePanel({
  sessionKey,
  root,
  tile,
  base,
  turns = [],
  blocked,
  selectedFile,
  onOpenFile,
  conversation,
  temporary,
  review,
  onReview,
  showSessionTools,
}: PanelContext & {
  blocked: boolean;
  selectedFile: string;
  onOpenFile: (path: string, mode?: "preview" | "diff") => void;
  conversation?: string | null;
  temporary?: boolean;
  review?: { tile: string } | { thread: string };
  onReview?: () => void;
  showSessionTools?: boolean;
}) {
  const t = useT();
  const toast = useToast();
  const key = JSON.stringify([root, sessionKey]);
  const [settings, setSettings] = useState<PanelSettings>(() => loadSettings(window.localStorage, key));
  const [drawerMode, setDrawerMode] = useState<"files" | "memory" | "git">("files");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | "artifacts" | "changes">("all");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [memState, setMemState] = useState<ProjectMemoryState>(() => getProjectMemory(root));
  const [rejectedCount, setRejectedCount] = useState<number>(() => getRejectedIdeas(root, sessionKey).length);
  const [memDraft, setMemDraft] = useState("");

  useEffect(() => {
    setMemState(getProjectMemory(root));
    return subscribeProjectMemory(() => setMemState(getProjectMemory(root)));
  }, [root]);

  useEffect(() => {
    ensureRejectedSync();
    setRejectedCount(getRejectedIdeas(root, sessionKey).length);
    return subscribeRejectedIdeas(() => setRejectedCount(getRejectedIdeas(root, sessionKey).length));
  }, [root, sessionKey]);

  const totalMemoryCount = memState.items.length + rejectedCount;

  const open = settings.open && Boolean(root) && !blocked;
  const patch = (p: Partial<PanelSettings>) => setSettings((s) => panelSettings({ ...s, ...p }));
  useEffect(() => saveSettings(window.localStorage, key, settings), [key, settings]);

  const evidence = useMemo(() => fileEdits(root, turns), [root, turns]);
  const scope: FileScope = { tile, base, edits: evidence.edits };
  const snapshot = useQuery({
    queryKey: ["file-panel", root, sessionKey, scope],
    queryFn: () => filesBackend.snapshot(root, scope),
    enabled: open && drawerMode === "files",
    refetchInterval: open && drawerMode === "files" ? 2500 : false,
    retry: false,
  });
  const files = snapshot.data?.files ?? [];
  const changes = snapshot.data?.changes ?? [];
  const artifacts = useMemo(() => new Set(evidence.paths), [evidence]);
  const filtered = tab === "changes" ? changes : tab === "artifacts" ? files.filter((f) => artifacts.has(f.path)) : files;
  const rows = useMemo(() => visibleTree(filtered, query, expanded), [filtered, query, expanded]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!blocked && root && isFilePanelToggleShortcut(e, isMac())) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSettings((s) => ({ ...s, open: !s.open }));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [root, blocked]);

  const toggleFolder = (path: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => patch({ width: window.innerWidth - e.clientX });
    const up = () => setDragging(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragging]);

  const submitMemory = () => {
    if (!memDraft.trim() || !root) return;
    const added = addProjectMemoryItem(root, memDraft, "manual");
    setMemDraft("");
    if (added) toast("Zapisano w pamięci projektu.");
  };

  const captureFromSession = () => {
    if (!root) return;
    const facts = extractMemoryFromTurns(turns);
    if (!facts.length) {
      toast("Brak nowych faktów w tej rozmowie — możesz wpisać notatkę ręcznie.");
      return;
    }
    let added = 0;
    for (const f of facts) {
      if (addProjectMemoryItem(root, f, "auto")) added += 1;
    }
    toast(added ? `Zapamiętano ${added} wpisów z tej rozmowy.` : "Wszystkie fakty z tej rozmowy są już zapisane.");
  };

  if (!open) {
    return (
      <div className="fp-closed" data-tips="left">
        <button
          type="button"
          className="fp-rk"
          title={`${t("filePanel.toggle")} · ${filePanelToggleHint(isMac())}`}
          aria-label={t("filePanel.toggle")}
          disabled={!root || blocked}
          onClick={() => {
            setDrawerMode("files");
            patch({ open: true });
          }}
        >
          <Folder size={16} aria-hidden="true" />
          <span>{t("fp.word.files")}</span>
        </button>
        <BrowserToggle session={sessionBrowserId(sessionKey)} disabled={blocked} word />
        {root && (
          <button
            type="button"
            className="fp-rk fp-mem-rail-btn"
            title={`${t("fp.projectMemory")} (${totalMemoryCount})`}
            aria-label={t("fp.projectMemory")}
            disabled={blocked}
            data-has-items={(memState.items.length > 0 && memState.enabled) || rejectedCount > 0}
            onClick={() => {
              setDrawerMode("memory");
              patch({ open: true });
            }}
          >
            <BookOpen size={16} aria-hidden="true" />
            <span>{t("fp.word.memory")}</span>
          </button>
        )}
        {showSessionTools && (
          <div className="fp-rail-tools">
            <SessionNote
              key={JSON.stringify([root, sessionKey])}
              root={root}
              session={sessionKey}
              conversation={conversation}
              temporary={temporary}
              word
            />
            {review && onReview && (
              <button className="fp-rk" type="button" title="Git" aria-label="Git" disabled={blocked}
                onClick={() => {
                  setDrawerMode("git");
                  patch({ open: true });
                }}>
                <GitBranch size={16} aria-hidden="true" />
                <span>Git</span>
              </button>
            )}
          </div>
        )}
        {!root && <span className="fp-no-root">{t("filePanel.noRoot")}</span>}
      </div>
    );
  }

  return (
    <aside className="file-panel-open" aria-label={drawerMode === "memory" ? t("fp.projectMemory") : drawerMode === "git" ? "Git" : t("filePanel.title")} data-narrow={settings.width < 340} style={{ width: settings.width }}>
      <div
        className="fp-resize"
        role="separator"
        aria-label={t("filePanel.resize")}
        aria-orientation="vertical"
        aria-valuenow={settings.width}
        aria-valuemin={260}
        aria-valuemax={560}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            patch({ width: settings.width + (e.key === "ArrowLeft" ? 20 : -20) });
          }
        }}
      />

      <header className="fp-header">
        <div className="fp-mode-seg" role="tablist" aria-label="Panel boczny">
          <button
            type="button"
            role="tab"
            aria-selected={drawerMode === "files"}
            aria-label={t("fp.word.files")}
            title={t("fp.word.files")}
            className={drawerMode === "files" ? "active" : ""}
            onClick={() => setDrawerMode("files")}
          >
            <Folder size={13} aria-hidden="true" />
            <span>{t("fp.word.files")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={drawerMode === "memory"}
            aria-label={t("fp.word.memory")}
            title={t("fp.word.memory")}
            className={drawerMode === "memory" ? "active" : ""}
            onClick={() => setDrawerMode("memory")}
          >
            <BookOpen size={13} aria-hidden="true" />
            <span>{t("fp.word.memory")}</span>
            {totalMemoryCount > 0 && <span className="fp-mem-count mono">{totalMemoryCount}</span>}
          </button>
          {showSessionTools && review && onReview && (
            <button
              type="button"
              role="tab"
              aria-selected={drawerMode === "git"}
              aria-label="Git"
              title="Git"
              className={drawerMode === "git" ? "active" : ""}
              onClick={() => setDrawerMode("git")}
            >
              <GitBranch size={13} aria-hidden="true" />
              <span>Git</span>
            </button>
          )}
        </div>
        <span className="grow" />
        {drawerMode === "files" && (
          <button type="button" className="icon-btn" aria-label={t("filePanel.refresh")} title={t("filePanel.refresh")} onClick={() => void snapshot.refetch()}>
            <RefreshCw size={15} />
          </button>
        )}
        <BrowserToggle session={sessionBrowserId(sessionKey)} />
        <button type="button" className="icon-btn" aria-label={t("filePanel.close")} title={t("filePanel.close")} onClick={() => patch({ open: false })}>
          <X size={17} />
        </button>
      </header>

      {drawerMode === "files" ? (
        <>
          {showSessionTools && (
            <div className="fp-session-tools">
              <SessionNote
                key={JSON.stringify([root, sessionKey])}
                root={root}
                session={sessionKey}
                conversation={conversation}
                temporary={temporary}
              />
            </div>
          )}
          <div className="fp-tabs" role="tablist">
            {(["all", "artifacts", "changes"] as const).map((id) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                className={tab === id ? "active" : ""}
                onClick={() => setTab(id)}
              >
                {t(("filePanel." + id) as "filePanel.all")}
              </button>
            ))}
          </div>
          <input
            className="fp-search" autoCorrect="off" autoCapitalize="none" autoComplete="off" spellCheck={false}
            aria-label={t("filePanel.search")}
            placeholder={t("filePanel.search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {tab !== "all" && <p className="fp-hint">{t(tab === "artifacts" ? "filePanel.artifactHint" : "filePanel.changeHint")}</p>}
          <div className="fp-tree fp-tree--full" role="tree" aria-label={t("filePanel.tree")}>
            {rows.map((row) => (
              <button
                key={row.path}
                role="treeitem"
                aria-level={row.depth + 1}
                aria-expanded={row.directory ? expanded.has(row.path) || Boolean(query) : undefined}
                aria-selected={!row.directory && selectedFile === row.path}
                className={selectedFile === row.path ? "selected" : ""}
                style={{ paddingLeft: 12 + row.depth * 14 }}
                title={row.path}
                onClick={() => {
                  if (row.directory) toggleFolder(row.path);
                  else onOpenFile(row.path, tab === "changes" ? "diff" : "preview");
                }}
              >
                {row.directory ? (
                  <>
                    <span>{expanded.has(row.path) || query ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                    <Folder size={14} />
                  </>
                ) : (
                  <File size={14} />
                )}
                <span className="fp-name">{row.name}</span>
                <span className="fp-status">{row.status}</span>
              </button>
            ))}
            {!rows.length && (
              <p className="fp-hint">
                {t(snapshot.isPending ? "filePanel.loading" : tab === "changes" && !snapshot.data?.changes ? "filePanel.noBase" : "filePanel.empty")}
              </p>
            )}
          </div>
          {snapshot.isError && (
            <p className="fp-error" role="alert">
              {t("filePanel.error")} {String(snapshot.error)}
            </p>
          )}
          {snapshot.data?.truncated && <p className="fp-hint">{t("filePanel.limit")}</p>}
          {snapshot.data?.gitError && <p className="fp-hint">{t("filePanel.gitError")}</p>}
          <footer className="fp-footer">
            <span>Kliknij plik, aby otworzyć go jako kartę.</span>
            <span title={t("filePanel.safe")}>
              {files.length} · {t("filePanel.safe")}
            </span>
          </footer>
        </>
      ) : drawerMode === "git" && onReview ? (
        <GitPane root={root} onReview={onReview} />
      ) : (
        <div className="fp-memory">
          <RejectedIdeasSection root={root} sessionKey={sessionKey} />
          <div className="fp-mem-toggle-row">
            <div className="stack" style={{ gap: 2 }}>
              <strong style={{ fontSize: 12}}>Pamiętaj ten projekt</strong>
              <span className="muted" style={{ fontSize: 11 }}>
                Automatycznie przekazuje kontekst do nowych rozmów.
              </span>
            </div>
            <button
              type="button"
              className="switch"
              role="switch"
              aria-checked={memState.enabled}
              aria-label="Włącz pamięć projektu"
              onClick={() => setProjectMemoryEnabled(root, !memState.enabled)}
            />
          </div>

          <div className="fp-mem-add">
            <input
              className="fp-mem-input"
              placeholder="Dodaj fakt, np. stack, zasady, decyzje…"
              value={memDraft}
              maxLength={400}
              onChange={(e) => setMemDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && memDraft.trim()) {
                  e.preventDefault();
                  submitMemory();
                }
              }}
            />
            <button type="button" className="icon-btn fp-mem-add-btn" disabled={!memDraft.trim()} title="Dodaj" aria-label="Dodaj do pamięci" onClick={submitMemory}>
              <Plus size={14} />
            </button>
          </div>

          <div className="between" style={{ gap: 8 }}>
            <button type="button" className="btn-ghost btn-sm fp-mem-capture" onClick={captureFromSession}>
              <Sparkles size={12} aria-hidden="true" />
              <span>Zapamiętaj z tej rozmowy</span>
            </button>
            {memState.items.length > 0 && (
              <button
                type="button"
                className="fp-mem-clear"
                onClick={() => {
                  clearProjectMemory(root);
                  toast("Wyczyszczono pamięć projektu.");
                }}
              >
                <Trash2 size={12} aria-hidden="true" />
                <span>Wyczyść</span>
              </button>
            )}
          </div>

          <div className="fp-mem-list">
            {memState.items.length === 0 ? (
              <p className="fp-hint" style={{ padding: "12px 2px" }}>
                Brak zapisanych faktów. Możesz dodać je wyżej albo napisać w czacie np. <code>zapamiętaj: ...</code>.
              </p>
            ) : (
              memState.items.map((item) => (
                <div key={item.id} className="fp-mem-card">
                  <p className="fp-mem-text">{item.text}</p>
                  <div className="between fp-mem-card-foot">
                    <span className="fp-mem-tag">{item.source === "auto" ? "Auto" : "Ręcznie"}</span>
                    <button
                      type="button"
                      className="fp-mem-del"
                      aria-label="Usuń wpis z pamięci"
                      onClick={() => removeProjectMemoryItem(root, item.id)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
