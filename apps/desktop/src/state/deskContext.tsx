import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "@/lib/api";
import { focusShortcutIndex, matchesKeyEvent } from "@/lib/keys";
import { hasDeskModifier } from "@/lib/platform";
import { sessionTileViews } from "@/lib/chatUi";
import { CLOUD_RUNS_KEY, isCloudSlug, stillActive } from "@/lib/cloud";
import { forgetTileChat, moveTileChat } from "@/lib/keptChats";
import { type TileView } from "@/lib/tileChat";
import { keepSince } from "@/lib/workSince";
import { themeById } from "@/lib/themes";
import { applyPrefs, hasStored, setPrefs } from "@/state/prefs";
import { useClosingSlugs } from "@/state/closingSlugs";
import { projectsFolder } from "@/state/projectsFolder";
import { createAutostartScheduler } from "@/state/autostart";
import { autostartKeys, resumeAll } from "@/state/restore";
import {
  closedTile, legacySessionKey, parseStoredSession, forgetOldSession, rememberTile, reopenTile, restoreAccount, startupSessionExists, storedSessionKey,
} from "@/state/sessionParity";
import { releaseReservedInstance, reserveNextInstance, type InFlightInstances } from "@/state/sessionInstance";
import { switchClaudeAccount, switchedTileLayout } from "@/state/accountSwitch";
import { unhideProject } from "@/state/hiddenProjects";
import { rememberAccount } from "@/lib/lastChoice";
import { chooseNewSessionAccount, currentClaudeAccount, pickedAccountLayout } from "@/state/accountPick";
import type { Account, AgentInfo, Bootstrap, Layout, Project, RestoredSession, SessionInfo, SessionState, TileInfo } from "@desk2/protocol";

export interface OpenOptions {
  model?:string;
  effort?:string;
  view?: TileView;
  /** Account id (accounts.rs) the session runs under. */
  account?: string;
  /** A line typed into the new terminal once it exists (e.g. an account login command). */
  input?: string;
  /** Project command for `agent === "run"` (validated by project::run_targets). */
  command?: string;
  /** Conversation (agent session id) the terminal goes on with. */
  resume?: string;
  /** Where to run: Desk decides, this Mac, or cloud (never skips project consent). */
  place?: "auto" | "here" | "cloud";
  /** The first message of the agent. */
  task?: string;
  /** What to call the branch with a result from the cloud. */
  branch?: string;
}

export interface AccountAsk {
  /** Project folder name shown in the question. */
  project: string;
  accounts: Account[];
  current: string;
  answer: (id: string | null) => void;
}

export type WorkflowRoleFocus = "lead" | "worker" | null;

export type AutostartNotice =
  | { kind: "paused"; count: number }
  | { kind: "failed"; path: string; error: string }
  | null;

interface DeskContextValue {
  home: string;
  ownerFirstName: string;
  version: string;
  isDev: boolean;
  supportDir: string;
  /** Where new projects go. */
  projectsDir: string;
  tmuxSocket: string;
  layout: Layout | null;
  projects: Project[];
  sessions: SessionInfo[];
  /** Sessions whose tile was closed but that still run (restore with restoreSessionTiles). */
  hiddenSessions: SessionInfo[];
  states: SessionState[];
  agents: AgentInfo[];
  accounts: Account[];
  accountSwitchSlug: string | null;
  setAccountSwitchSlug: (slug: string | null) => void;
  /** Returns the slug the session has now. */
  switchAccount: (session: SessionInfo, account: string) => Promise<string>;
  /** Desk goes on with this session at another account: the project and the next new session keep theirs. `task`: its first message there. */
  moveAccount: (session: SessionInfo, account: string, task?: string) => Promise<string>;
  /** Open while a new Claude session waits for the owner to pick its account. */
  accountAsk: AccountAsk | null;
  branches: Map<string, string | null>;
  dirtyCounts: Map<string, number | null>;
  activeSlug: string | null;
  setActiveSlug: (slug: string | null) => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  runOpen: boolean;
  setRunOpen: (open: boolean) => void;
  newProjectOpen: boolean;
  setNewProjectOpen: (open: boolean) => void;
  newProjectName: string;
  setNewProjectName: (name: string) => void;
  sessionPreviewRequested: boolean;
  setSessionPreviewRequested: (requested: boolean) => void;
  workflowFocus: WorkflowRoleFocus;
  setWorkflowFocus: (role: WorkflowRoleFocus) => void;
  autostartNotice: AutostartNotice;
  clearAutostartNotice: () => void;
  /** Sessions a restart took: saved and auto-resumed on launch (failed entries stay here for manual action). */
  restored: RestoredSession[];
  /** True while startup auto-restore & autostart are still bringing sessions back. */
  startupRestoring?: boolean;
  resumeRestored: (slugs: string[]) => Promise<void>;
  discardRestored: (slug: string) => Promise<void>;
  locked: boolean;
  setLocked: (locked: boolean) => void;
  openProjectSession: (path: string, agent?: string, opts?: OpenOptions) => Promise<string>;
  restoreSessionTiles: (slugs: string[]) => Promise<void>;
  /** Takes sessions off the screen; they still run (`restoreSessionTiles` shows them again). */
  hideSessions: (slugs: string[]) => Promise<void>;
  killSession: (slug: string) => Promise<void>;
  updateLayout: (patch: Partial<Layout> | ((layout: Layout) => Partial<Layout>)) => Promise<void>;
}

/** True only when Desk is unlocked and the event carries the platform Desk modifier. */
export function shouldHandleDeskShortcut(
  locked: boolean,
  e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey">,
): boolean {
  return !locked && hasDeskModifier(e);
}

const DeskContext = createContext<DeskContextValue | null>(null);

const ACTIVE_SLUG_KEY = "desk2.active-slug";

function readSavedActiveSlug(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(ACTIVE_SLUG_KEY) : null;
  } catch {
    return null;
  }
}

function writeSavedActiveSlug(slug: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (slug) localStorage.setItem(ACTIVE_SLUG_KEY, slug);
    else localStorage.removeItem(ACTIVE_SLUG_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export function DeskProvider({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient();
  const [activeSlug, setActiveSlugState] = useState<string | null>(() => readSavedActiveSlug());
  const setActiveSlug = useCallback((next: string | null) => {
    setActiveSlugState(next);
    if (next) writeSavedActiveSlug(next);
  }, []);
  const [accountSwitchSlug, setAccountSwitchSlug] = useState<string | null>(null);
  const accountSwitchBusy = useRef(false);
  const activeRef = useRef(activeSlug);
  activeRef.current = activeSlug;
  const [accountAsk, setAccountAsk] = useState<AccountAsk | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [runOpen, setRunOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [sessionPreviewRequested, setSessionPreviewRequested] = useState(false);
  const [workflowFocus, setWorkflowFocus] = useState<WorkflowRoleFocus>(null);
  const [autostartNotice, setAutostartNotice] = useState<AutostartNotice>(null);
  const clearAutostartNotice = useCallback(() => setAutostartNotice(null), []);
  const [restored, setRestored] = useState<RestoredSession[]>([]);
  const restoredLoadedRef = useRef<RestoredSession[] | null>(null);
  const autoResumingRef = useRef(false);
  const [startupRestoring, setStartupRestoring] = useState(() => isTauriRuntime());
  const [hiddenSlugs, setHiddenSlugs] = useState<Set<string>>(new Set());
  const closedSessionsRef = useRef(new Map<string, { session: SessionInfo; resume?: string }>());
  const pendingLayoutSave = useRef(Promise.resolve());
  const autostartSchedulerRef = useRef<ReturnType<typeof createAutostartScheduler> | null>(null);
  const inFlightInstancesRef = useRef<InFlightInstances>(new Map());
  const [locked, setLockedState] = useState(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("ov") === "lock";
  });
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const setLocked = useCallback((next: boolean) => {
    lockedRef.current = next;
    setLockedState(next);
    if (next) {
      setAccountSwitchSlug(null);
      // Locking cancels a pending account question: no session starts behind the lock.
      setAccountAsk((prev) => { if (prev) queueMicrotask(() => prev.answer(null)); return null; });
      setPaletteOpen(false);
      setRunOpen(false);
      setNewProjectOpen(false);
      setSessionPreviewRequested(false);
    }
  }, []);

  const { data: bootstrap } = useQuery({
    queryKey: ["bootstrap"],
    queryFn: () => api.bootstrap(),
    staleTime: Infinity,
  });

  const extraFolders = bootstrap?.layout.extraFolders ?? [];

  const { data: discoveredProjects = [] } = useQuery({
    queryKey: ["projects", extraFolders],
    queryFn: () => api.listProjects(extraFolders),
    enabled: Boolean(bootstrap),
    refetchInterval: 30_000,
  });
  const hiddenProjects = bootstrap?.layout.hiddenProjects;
  const projects = useMemo(() => {
    const hidden = new Set(hiddenProjects ?? []);
    if (!hidden.size) return discoveredProjects;
    return discoveredProjects.filter((project) => !hidden.has(project.path) && !(project.worktreeOf && hidden.has(project.worktreeOf)));
  }, [discoveredProjects, hiddenProjects]);

  const { data: liveSessions } = useQuery({
    queryKey: ["sessions"],
    queryFn: () => api.listSessions(),
    enabled: Boolean(bootstrap),
    refetchInterval: 5_000,
  });

  const { data: agents = [] } = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.listAgents(),
    enabled: Boolean(bootstrap),
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });

  const { data: accounts = [] } = useQuery({
    queryKey: ["accounts"], queryFn: () => api.accountsList(), enabled: Boolean(bootstrap),
  });

  const [states, setStates] = useState<SessionState[]>([]);
  useEffect(() => {
    // Also after a change of projects: Rust knows only the last hook, so the start of the work stays from before.
    const states = bootstrap?.states;
    if (states) setStates((prev) => states.map((next) => keepSince(prev.find((s) => s.slug === next.slug), next)));
  }, [bootstrap]);

  const { closing, whileClosing } = useClosingSlugs();
  const listed = liveSessions ?? bootstrap?.sessions;
  const rawSessions = useMemo(() => (listed ?? []).filter((s) => !closing.has(s.slug)), [listed, closing]);
  const rawSessionsRef = useRef(rawSessions);
  rawSessionsRef.current = rawSessions;
  const hiddenSessionSlugs = bootstrap?.layout.hiddenSessionSlugs;
  const autostartList = bootstrap?.layout.autostart;
  const sleptList = bootstrap?.layout.slept;
  const { sessions, hiddenSessions } = useMemo(() => {
    const archived = new Set(hiddenSessionSlugs ?? []);
    const autostart = new Set(autostartList ?? []);
    const sleptSlugs = new Set((sleptList ?? []).map((item) => item.slug));
    const hiddenProjectPaths = hiddenProjects ?? [];
    const inHiddenProject = (path: string) =>
      hiddenProjectPaths.some((root) => path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`));
    const isHidden = (s: SessionInfo) =>
      hiddenSlugs.has(s.slug) ||
      (archived.has(s.slug) && !autostart.has(s.path) && !autostart.has(legacySessionKey(s)));
    return {
      sessions: rawSessions.filter((s) => !isHidden(s) && !sleptSlugs.has(s.slug) && !inHiddenProject(s.path)),
      hiddenSessions: rawSessions.filter((s) => isHidden(s) && !sleptSlugs.has(s.slug) && !inHiddenProject(s.path)),
    };
  }, [rawSessions, hiddenSlugs, hiddenSessionSlugs, autostartList, sleptList, hiddenProjects]);
  // Forget per-tile choices on close only after startup restore finishes so persisted chat/term views survive restarts.
  useEffect(() => {
    if (!bootstrap || startupRestoring) return;
    sessionTileViews.retain([...sessions, ...hiddenSessions, ...restored].map((s) => s.slug));
  }, [bootstrap, startupRestoring, sessions, hiddenSessions, restored]);

  const sessionPaths = useMemo(() => Array.from(new Set(sessions.map((s) => s.path))), [sessions]);
  const { data: tileInfos = [] } = useQuery<TileInfo[]>({
    queryKey: ["tile-info", sessionPaths],
    queryFn: () => api.tileInfo(sessionPaths),
    enabled: sessionPaths.length > 0,
    refetchInterval: 10_000,
  });

  const branches = useMemo(() => new Map(tileInfos.map((t) => [t.path, t.branch])), [tileInfos]);
  const dirtyCounts = useMemo(() => new Map(tileInfos.map((t) => [t.path, t.dirtyCount ?? null])), [tileInfos]);

  // First launch: adopt what the backend remembers when this webview has no stored choice yet.
  useEffect(() => {
    applyPrefs();
    const l = bootstrap?.layout;
    if (!l) return;
    if (!hasStored("term") && l.theme) setPrefs({ term: themeById(l.theme).id });
    if (!hasStored("lang") && (l.language === "pl" || l.language === "en")) setPrefs({ lang: l.language });
  }, [bootstrap?.layout]);

  const bootstrapLayoutRef = useRef<Layout | null>(null);
  bootstrapLayoutRef.current = bootstrap?.layout ?? null;
  const bootstrapReady = Boolean(bootstrap);

  // Startup restore & autostart: on launch (or immediately after unlock), automatically resume
  // every interrupted session snapshot from before shutdown/reboot, then launch any remaining
  // saved/autostart tiles that had no snapshot. Failed items stay in `restored` for manual retry.
  useEffect(() => {
    if (!isTauriRuntime() || !bootstrapReady) return;
    let alive = true;
    void (async () => {
    const layoutNow = bootstrapLayoutRef.current;
    if (!layoutNow) return;
    if (!restoredLoadedRef.current) {
      const pending = await api.restorePending().catch(() => [] as RestoredSession[]);
      if (!alive) return;
      restoredLoadedRef.current = pending;
      setRestored(pending);
    }
    if (!autostartSchedulerRef.current) {
      autostartSchedulerRef.current = createAutostartScheduler({
        listSessions: () => api.listSessions(),
        isRunning: (key, live) => startupSessionExists(key, bootstrapLayoutRef.current ?? layoutNow, live),
        openSession: (key) => {
          const curLayout = bootstrapLayoutRef.current ?? layoutNow;
          const session = parseStoredSession(key);
          if (!session) return Promise.resolve();
          const account = curLayout.lanes.some((lane) => lane.includes(key)) || key !== session.path
            ? restoreAccount(session, curLayout)
            : session.account;
          return api.openSession(session.path, session.agent, session.instance, curLayout.runs[key], undefined, true, account, "term");
        },
        isLocked: () => lockedRef.current,
        onPausedByLock: (remaining) => {
          setAutostartNotice({ kind: "paused", count: remaining.length });
        },
        onError: (path, err) => {
          console.warn("autostart failed:", path, err);
          setAutostartNotice({ kind: "failed", path: parseStoredSession(path)?.path ?? path, error: String(err) });
        },
        onAfterBatch: async () => {
          await qc.invalidateQueries({ queryKey: ["sessions"] });
        },
      });
    }
    autostartSchedulerRef.current.init(autostartKeys(layoutNow, restoredLoadedRef.current));
    if (locked) return;

    // 1. Auto-resume every session interrupted by shutdown/reboot (respecting lock between each).
    const pendingNow = restoredLoadedRef.current ?? [];
    if (pendingNow.length > 0 && !autoResumingRef.current) {
      autoResumingRef.current = true;
      try {
        const done: string[] = [];
        for (const entry of pendingNow) {
          if (lockedRef.current) break;
          try {
            await api.restoreResume(entry.slug);
            done.push(entry.slug);
          } catch (err) {
            if (lockedRef.current) break;
            console.warn("auto-restore failed:", entry.slug, err);
            setAutostartNotice({ kind: "failed", path: entry.path || entry.slug, error: String(err) });
          }
        }
        if (done.length > 0) {
          const remaining = pendingNow.filter((r) => !done.includes(r.slug));
          restoredLoadedRef.current = remaining;
          if (alive) setRestored(remaining);
          await qc.refetchQueries({ queryKey: ["sessions"] });
        }
      } finally {
        autoResumingRef.current = false;
      }
    }

    // 2. Open any remaining saved lanes / autostart projects that had no snapshot.
    if (!lockedRef.current) {
      await autostartSchedulerRef.current.kick();
      await qc.refetchQueries({ queryKey: ["sessions"] });
    }
    if (alive && !lockedRef.current && !autoResumingRef.current) {
      setStartupRestoring(false);
    }
    })();
    return () => {
      alive = false;
    };
  }, [bootstrapReady, locked, qc]);

  // Select another tab if the active session closed or ended (wait until startup restore finishes so saved tab stays intact).
  useEffect(() => {
    if (startupRestoring) return;
    const next = stillActive(activeSlug, sessions);
    if (next !== activeSlug) {
      setActiveSlugState(next);
      if (next) writeSavedActiveSlug(next);
    }
  }, [activeSlug, sessions, startupRestoring]);

  // Listen to Rust hook state changes
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlistenState: (() => void) | undefined;
    let unlistenExit: (() => void) | undefined;
    void listen<SessionState>("session-state", (ev) => {
      setStates((prev) => {
        const next = prev.filter((s) => s.slug !== ev.payload.slug);
        next.push(keepSince(prev.find((s) => s.slug === ev.payload.slug), ev.payload));
        return next;
      });
    }).then((fn) => {
      unlistenState = fn;
    });
    void listen("pty-exit", () => {
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    }).then((fn) => {
      unlistenExit = fn;
    });
    return () => {
      unlistenState?.();
      unlistenExit?.();
    };
  }, [qc]);

  // Event-driven lock sync (lock.rs emits "desk-lock" on every transition; zero 1s IPC polling).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let alive = true;
    const sync = () => void api.isLocked().then((v) => { if (alive) setLocked(v); }).catch(() => {});
    sync();
    void listen<boolean>("desk-lock", (ev) => {
      if (alive) setLocked(ev.payload);
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    const onVisibility = () => { if (!document.hidden) sync(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      unlisten?.();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [setLocked]);

  // Global Desk shortcuts (palette, lock from layout.keys + fixed ⌘1-9 switch)
  const keys = bootstrap?.layout.keys;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (lockedRef.current || accountSwitchSlug || accountAsk || e.defaultPrevented || e.isComposing) return;
      if (matchesKeyEvent(e, "palette", keys)) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (matchesKeyEvent(e, "lock", keys)) {
        e.preventDefault();
        void api.lockDesk().then(() => setLocked(true)).catch(() => {});
      } else if (!paletteOpen && !runOpen && !newProjectOpen) {
        const idx = focusShortcutIndex(e);
        if (idx !== null && sessions.length) {
          e.preventDefault();
          // The sessions screen numbers them itself. Elsewhere too, the number counts in the project of the active session.
          const pick = new CustomEvent("desk-shortcut", { detail: `session${idx + 1}`, cancelable: true });
          window.dispatchEvent(pick);
          if (pick.defaultPrevented) return;
          const rootOf = (path: string) => projects.find((p) => p.path === path)?.worktreeOf ?? path;
          const active = sessions.find((s) => s.slug === activeSlug) ?? sessions[0];
          const target = sessions.filter((s) => rootOf(s.path) === rootOf(active.path))[idx];
          if (target) setActiveSlug(target.slug);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [accountAsk, accountSwitchSlug, activeSlug, keys, newProjectOpen, paletteOpen, projects, runOpen, sessions, setLocked]);

  const persistLayout = useCallback(
    async (patch: Partial<Layout> | ((layout: Layout) => Partial<Layout>)) => {
      const prev = qc.getQueryData<Bootstrap>(["bootstrap"]);
      if (!prev) throw new Error("Layout not loaded");
      const next: Layout = { ...prev.layout, ...(typeof patch === "function" ? patch(prev.layout) : patch) };
      qc.setQueryData(["bootstrap"], { ...prev, layout: next });
      const save = pendingLayoutSave.current.then(() => api.saveLayout(next));
      pendingLayoutSave.current = save.catch(() => {});
      try {
        await save;
      } catch (err) {
        if (qc.getQueryData<Bootstrap>(["bootstrap"])?.layout === next) qc.setQueryData(["bootstrap"], prev);
        throw err;
      }
    },
    [qc],
  );
  const updateLayout = persistLayout;

  // Slugs are used again. What the person hid or named under this one was another session: without this a session
  // opened by an agent could start hidden, and its task would not reach it.
  useEffect(() => {
    const show = (slug: string, path: string, patch: (layout: Layout) => Partial<Layout>) => {
      setHiddenSlugs((prev) => prev.has(slug) ? new Set([...prev].filter((item) => item !== slug)) : prev);
      void persistLayout((layout) => ({ ...patch(layout), ...(path && unhideProject(layout, path)) })).catch(console.warn);
      void qc.refetchQueries({ queryKey: ["sessions"] });
    };
    let off: (() => void) | undefined;
    let gone = false;
    void api.onSessionOpened(({ slug, path }) => {
      closedSessionsRef.current.delete(slug);
      show(slug, path, (layout) => forgetOldSession(layout, slug));
    }).then((fn) => { if (gone) fn(); else off = fn; });
    // Someone asks to see this very session, also when it was taken off the list before.
    const onFocus = (ev: Event) => {
      const { slug = "", projectPath = "" } = (ev as CustomEvent<{ slug?: string; projectPath?: string }>).detail ?? {};
      const hidden = qc.getQueryData<Bootstrap>(["bootstrap"])?.layout.hiddenSessionSlugs ?? [];
      if (hidden.includes(slug)) show(slug, projectPath, () => ({ hiddenSessionSlugs: hidden.filter((item) => item !== slug) }));
    };
    window.addEventListener("desk2:focus-session", onFocus);
    return () => { gone = true; off?.(); window.removeEventListener("desk2:focus-session", onFocus); };
  }, [persistLayout, qc]);

  // A Manager or the phone closed it: without this its tab would open again, empty, with the next start of Desk.
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void api.onSessionClosed((session) => {
      void persistLayout((layout) => closedTile(layout, session)).catch(console.warn);
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    }).then((fn) => { if (gone) fn(); else off = fn; });
    return () => { gone = true; off?.(); };
  }, [persistLayout, qc]);

  const openProjectSession = useCallback(
    async (path: string, agent = "claude", opts: OpenOptions = {}) => {
      if (lockedRef.current) throw new Error("Desk jest zablokowany");
      // A Claude session opened by hand asks which account (two or more), the project's one first.
      let account = opts.account;
      let keepAccount: Partial<Layout> | null = null;
      if (agent === "claude" && account === undefined) {
        const available = await api.accountsList().catch(() => [] as Account[]);
        const layout = qc.getQueryData<Bootstrap>(["bootstrap"])?.layout;
        const current = currentClaudeAccount(layout ?? {}, path, available);
        const picked = await chooseNewSessionAccount(agent, undefined, available, current, (list, cur) => new Promise((resolve) => {
          setAccountAsk({
            project: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
            accounts: list, current: cur,
            answer: (id) => { setAccountAsk(null); resolve(id); },
          });
        }));
        if (picked === null) return "";
        if (picked !== undefined) {
          account = picked;
          rememberAccount(picked);
          keepAccount = pickedAccountLayout(layout ?? {}, path, picked, current);
        }
        if (lockedRef.current) throw new Error("Desk jest zablokowany");
      }
      const nextInstance = reserveNextInstance(
        inFlightInstancesRef.current,
        qc.getQueryData<SessionInfo[]>(["sessions"]) ?? rawSessionsRef.current,
        path,
        agent,
      );
      try {
        const slug = await api.openSession(
          path,
          agent,
          nextInstance,
          opts.command,
          opts.resume,
          false,
          account,
          "term", // Tile chat mirrors the terminal; the backend always starts a PTY.
          opts.model, opts.effort, opts.place, opts.task, opts.branch,
        );
        forgetTileChat(slug);
        // `persistLayout` changes the layout on the screen at once; the terminal does not wait for the disk.
        const saves: Promise<void>[] = [];
        if (keepAccount) saves.push(persistLayout(keepAccount).catch(console.warn));
        // A project removed from the list comes back when it is opened again.
        const stored = qc.getQueryData<Bootstrap>(["bootstrap"])?.layout;
        if (stored && unhideProject(stored, path)) {
          saves.push(persistLayout((layout) => unhideProject(layout, path) ?? {}).catch(console.warn)
            .then(() => void qc.invalidateQueries({ queryKey: ["projects"] })));
        }
        if (opts.input) await api.typeIntoSession(slug, opts.input);
        setHiddenSlugs((prev) => {
          const next = new Set(prev);
          next.delete(slug);
          return next;
        });
        // Known to the screen before it is selected.
        await qc.refetchQueries({ queryKey: isCloudSlug(slug) ? CLOUD_RUNS_KEY : ["sessions"] });
        const started = qc.getQueryData<SessionInfo[]>(["sessions"])?.find((s) => s.slug === slug);
        if (started) saves.push(persistLayout((layout) => rememberTile(layout, started, true, opts.command)).catch(console.warn));
        setActiveSlug(slug);
        await Promise.all(saves);
        return slug;
      } finally {
        releaseReservedInstance(inFlightInstancesRef.current, path, agent, nextInstance);
      }
    },
    [persistLayout, qc],
  );

  const changeAccount = useCallback(async (session: SessionInfo, account: string, chosen: boolean, task?: string) => {
    if (lockedRef.current) throw new Error("Desk jest zablokowany");
    if (accountSwitchBusy.current) throw new Error("Desk przełącza teraz konto innej sesji. Spróbuj za chwilę.");
    accountSwitchBusy.current = true;
    // Asked for by a phone, the session may be another than the one the owner looks at.
    const watched = activeRef.current === session.slug;
    try {
      const available = await api.accountsList();
      const resume = session.view === "chat" ? session.sessionId ?? undefined : states.find((s) => s.slug === session.slug)?.sessionId || session.sessionId || undefined;
      const slug = await switchClaudeAccount(session, account, available, true, resume, {
        list: () => api.listSessions(),
        kill: async (old) => {
          if (lockedRef.current) throw new Error("Desk jest zablokowany");
          await api.killSession(old);
        },
        prepare: api.prepareAccountSwitch,
        // Never consult saved hook state for the destination account:
        // a missing prepared id means an ordinary new Claude session.
        open: (next, id) => api.openSession(next.path, next.agent, next.instance, undefined, id, false, next.account, session.view, undefined, undefined, undefined, next.account === account ? task : undefined),
        save: (previous, next) => {
          // At once: the tile under the new slug may draw its chat any moment.
          moveTileChat(previous.slug, next.slug, next.account!);
          return persistLayout((layout) => switchedTileLayout(layout, previous, next, chosen));
        },
      });
      await qc.refetchQueries({ queryKey: ["sessions"] });
      if (slug) {
        closedSessionsRef.current.delete(session.slug);
        if (watched) setActiveSlug(slug);
        if (chosen) rememberAccount(account);
      }
      if (chosen) setAccountSwitchSlug(null);
      return slug ?? session.slug;
    } finally {
      accountSwitchBusy.current = false;
      void qc.invalidateQueries({ queryKey: ["sessions"] });
    }
  }, [persistLayout, qc, states]);

  const switchAccount = useCallback((session: SessionInfo, account: string) => changeAccount(session, account, true), [changeAccount]);
  const moveAccount = useCallback((session: SessionInfo, account: string, task?: string) => changeAccount(session, account, false, task), [changeAccount]);

  const restoreSessionTiles = useCallback(async (slugs: string[]) => {
    if (lockedRef.current) throw new Error("Desk jest zablokowany");
    const live = await api.listSessions();
    const restored: string[] = [];
    for (const slug of slugs) {
      const saved = closedSessionsRef.current.get(slug);
      const restoredSlug = await reopenTile(slug, saved?.session, live, (session) => api.openSession(
        session.path, session.agent, session.instance, bootstrap?.layout.runs[storedSessionKey(session)],
        session.agent === "claude" ? saved?.resume : undefined, true, restoreAccount(session, bootstrap?.layout), session.view,
      ));
      const restoredSession = live.find((s) => s.slug === restoredSlug) ?? saved?.session;
      if (restoredSession) await persistLayout((layout) => rememberTile(layout, { ...restoredSession, slug: restoredSlug }, true, undefined, slug)).catch(console.warn);
      restored.push(restoredSlug);
      closedSessionsRef.current.delete(slug);
      setHiddenSlugs((prev) => {
        const next = new Set(prev);
        next.delete(slug);
        next.delete(restoredSlug);
        return next;
      });
    }
    await qc.refetchQueries({ queryKey: ["sessions"] });
    if (restored[0]) setActiveSlug(restored[0]);
  }, [bootstrap?.layout, persistLayout, qc]);

  const resumeRestored = useCallback(async (slugs: string[]) => {
    if (lockedRef.current) throw new Error("Desk jest zablokowany");
    const opened: string[] = [];
    const done = await resumeAll(slugs, async (slug) => {
      opened.push(await api.restoreResume(slug));
    }, (slug, err) => {
      const entry = restoredLoadedRef.current?.find((r) => r.slug === slug);
      console.warn("restore failed:", slug, err);
      setAutostartNotice({ kind: "failed", path: entry?.path ?? slug, error: String(err) });
    });
    setRestored((prev) => prev.filter((r) => !done.includes(r.slug)));
    await qc.refetchQueries({ queryKey: ["sessions"] });
    if (opened[0]) setActiveSlug(opened[0]);
  }, [qc]);

  const discardRestored = useCallback(async (slug: string) => {
    await api.restoreDiscard(slug);
    setRestored((prev) => prev.filter((r) => r.slug !== slug));
  }, []);

  const hideSessions = useCallback(async (slugs: string[]) => {
    setHiddenSlugs((prev) => new Set([...prev, ...slugs]));
    setActiveSlugState((cur) => {
      const next = cur && slugs.includes(cur) ? null : cur;
      if (next !== cur && next) writeSavedActiveSlug(next);
      return next;
    });
    await persistLayout((layout) => ({ hiddenSessionSlugs: [...new Set([...layout.hiddenSessionSlugs ?? [], ...slugs])] }));
  }, [persistLayout]);

  const killSession = useCallback(
    async (slug: string) => {
      if (lockedRef.current) throw new Error("Desk jest zablokowany");
      const session = rawSessionsRef.current.find((s) => s.slug === slug);
      const wasActive = activeRef.current === slug;
      // The tile goes away with the click; the backend ends the session behind it.
      setActiveSlugState((cur) => (cur === slug ? null : cur));
      try {
        await whileClosing(slug, async () => {
          await api.killSession(slug);
          // A session put to sleep gets its chat back when it wakes up.
          const slept = qc.getQueryData<Bootstrap>(["bootstrap"])?.layout.slept;
          if (!slept?.some((s) => s.slug === slug)) forgetTileChat(slug);
          setHiddenSlugs((prev) => prev.has(slug) ? new Set([...prev].filter((item) => item !== slug)) : prev);
          if (session) await persistLayout((layout) => closedTile(layout, session)).catch(console.warn);
          await qc.invalidateQueries({ queryKey: ["sessions"] });
        });
      } catch (e) {
        if (wasActive) setActiveSlugState((cur) => cur ?? slug);
        throw e;
      }
    },
    [persistLayout, qc, whileClosing],
  );

  const home = bootstrap?.home ?? "";
  const ownerFirstName = bootstrap?.ownerFirstName?.trim() ?? "";
  const version = bootstrap?.version ?? "";
  const isDev = bootstrap?.isDev ?? false;
  const supportDir = bootstrap?.supportDir ?? "";
  const projectsDir = projectsFolder(bootstrap);
  const tmuxSocket = bootstrap?.tmuxSocket ?? "desk";
  const layout = bootstrap?.layout ?? null;

  const value = useMemo<DeskContextValue>(
    () => ({
      home,
      ownerFirstName,
      version,
      isDev,
      supportDir,
      projectsDir,
      tmuxSocket,
      layout,
      projects,
      sessions,
      hiddenSessions,
      states,
      agents,
      accounts,
      accountSwitchSlug,
      setAccountSwitchSlug,
      switchAccount,
      moveAccount,
      branches,
      dirtyCounts,
      activeSlug,
      setActiveSlug,
      paletteOpen,
      setPaletteOpen,
      runOpen,
      setRunOpen,
      newProjectOpen,
      setNewProjectOpen,
      newProjectName,
      setNewProjectName,
      sessionPreviewRequested,
      setSessionPreviewRequested,
      workflowFocus,
      setWorkflowFocus,
      autostartNotice,
      clearAutostartNotice,
      restored,
      startupRestoring,
      resumeRestored,
      discardRestored,
      locked,
      setLocked,
      openProjectSession,
      accountAsk,
      restoreSessionTiles,
      hideSessions,
      killSession,
      updateLayout,
    }),
    [
      home, ownerFirstName, version, isDev, supportDir, projectsDir, tmuxSocket, layout,
      projects, sessions, hiddenSessions, states, agents, accounts,
      accountSwitchSlug, switchAccount, moveAccount, branches, dirtyCounts, activeSlug,
      paletteOpen, runOpen, newProjectOpen, newProjectName, sessionPreviewRequested,
      workflowFocus, autostartNotice, clearAutostartNotice, restored, startupRestoring, resumeRestored,
      discardRestored, locked, setLocked, openProjectSession, accountAsk,
      restoreSessionTiles, hideSessions, killSession, updateLayout,
    ],
  );

  return (
    <DeskContext.Provider value={value}>
      {children}
    </DeskContext.Provider>
  );
}

export function useDesk() {
  const ctx = useContext(DeskContext);
  if (!ctx) throw new Error("useDesk must be used inside DeskProvider");
  return ctx;
}
