import { Tooltips } from "@/components/kit/Tooltips";
import { UnsavedFilesCount } from "@/components/UnsavedFiles";
import { useTr } from "@/dc/useTr";
import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { listen as listenEvent } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "@/lib/api";
import { useQuery } from "@tanstack/react-query";
import { BACKGROUND_KEY, backgroundApi, workingIn } from "@/lib/background";
import { isMac } from "@/lib/platform";
import { displayCombo, matchesKeyEvent } from "@/lib/keys";
import { selectAllPressed } from "@/lib/chatSelection";
import { SCREEN_ROUTE, screenFromPath, type Screen } from "@/lib/nav";
import { showBot } from "@/lib/showBot";
import { agentName } from "@/lib/projectView";
import { WINDOW_THEMES, windowThemeById } from "@/lib/windowThemes";
import { useDesk } from "@/state/deskContext";
import { hiddenProjectEntries } from "@/state/hiddenProjects";
import { legacySessionKey, storedSessionKey } from "@/state/sessionParity";
import { useCall } from "@/state/call";
import { newSimulatedCall } from "@/lib/callModel";
import { getPrefs, setPrefs, useT } from "@/state/prefs";
import type { MessageKey } from "@/i18n";
import type { CoffeeLevel, Notice, Project, RunTarget, SessionInfo, Update } from "@desk2/protocol";
import { NewProjectDialog, RunTargetsDialog } from "./dialogs";
import { DeskLockedContext } from "./lockContext";
import { LiveProvider } from "@/state/live";
import { SystemBar, useBarButton } from "@/state/bar";
import { FnHoldIndicator } from "./FnHoldIndicator";
import { GestureProvider } from "@/state/gestures";
import { WakeProvider } from "@/state/wake";
import { askClose, restoreClosed, useClosing } from "@/lib/closing";
import { ClosingHost } from "./ClosingHost";
import { CallOverlay, LockOverlay, QuitDialog, UpdateDialog } from "./overlays";
import { ComputerControl } from "./ComputerControl";
import { UpdateNotice, useUpdateNotice } from "./UpdateNotice";
import { WorktreeDiskNotice } from "./WorktreeDiskNotice";
import { SkillsSameNotice } from "./SkillsSameNotice";
import { BotCallConsentNotice, CallVoiceConsentNotice } from "./CallVoiceConsentNotice";
import { RestoredSessions } from "./RestoredSessions";
import { watchClipNotices } from "@/lib/clipNotice";
import { NoticesProvider, useNotices } from "@/state/notices";
import { PeersProvider, usePeers } from "@/peer/peers";
import { PeerDialogs, PeerScreen, PeerStrip } from "@/peer/PeerParts";
import { newPeerSession, PeerSessions } from "@/peer/PeerSessions";
import { PeerTalks } from "@/peer/PeerTalks";
import { fill } from "@/peer/peerWords";
import { sessionsHere } from "@/peer/sessionsHere";
import { NoticeBox } from "./notices/NoticeBox";
import { NoticeCards, TopRightStack } from "./notices/NoticeStack";
import { SendSelection } from "./SendSelection";
import { LinkMenu } from "./links/LinkMenu";
import { SessionHistory } from "./history/SessionHistory";
import { closeHistory, openHistory, useHistory } from "@/lib/sessionHistory";
import { TranscriptionIndicator } from "./TranscriptionIndicator";
import { Palette, type PaletteAction } from "./Palette";
import { StatusBar } from "./StatusBar";
import { Rail } from "./Rail";
import { AccountSwitchDialog } from "./AccountSwitchDialog";
import { AccountPickDialog } from "./AccountPickDialog";
import { useDraftNotice } from "@/routes/flow/flowData";
import { ArtifactViewer } from "@/routes/artifacts/ArtifactViewer";
import { useMockupsWaiting } from "@/routes/artifacts/artifactData";
import { useFirstRun } from "@/state/onboarding";
import { useUnreadVersions } from "@/state/whatsNew";
import { onboardingAgentOptions } from "@/lib/onboarding";
import type { OptionTab } from "@/lib/optionTabs";
import { SETTING_ROWS, TAB_ROWS, settingName, settingTitle } from "@/lib/settingsIndex";
import { VoiceEngineNotice } from "./VoiceEnginePanel";
import { ToastProvider, useToast } from "./ui/toast";
import { onChatHistoryWriteError } from "@/lib/chatHistory";
import { prefetchModelsInBackground } from "@/lib/modelCatalogCache";
import { useTitlebar } from "@/lib/titlebar";

const LEVELS: CoffeeLevel[] = ["off", "awake", "lid"];

type Dlg = { kind: "upd"; update: Update } | { kind: "quit"; system?: boolean } | null;

function ChatHistoryErrorNotice() {
  const tr = useTr();
  const toast = useToast();
  const lastShown = useRef(0);
  useEffect(() => onChatHistoryWriteError(({ error }) => {
    const now = Date.now();
    if (now - lastShown.current < 30_000) return;
    lastShown.current = now;
    toast(tr("Nie udało się zapisać historii rozmowy ({error}). Sprawdź miejsce na dysku.").replace("{error}", error));
  }), [toast, tr]);
  return null;
}

/** App shell of the mockup: flat rail + full-bleed panel, no top bar, overlays inside `.app2`. */
export function AppShell() {
  useTitlebar();
  return (
    <div className="app2">
      <ToastProvider>
        <VoiceEngineNotice />
        <ChatHistoryErrorNotice />
        <UnsavedFilesCount />
        <PeersProvider><NoticesProvider><ShellInner /></NoticesProvider></PeersProvider>
        <Tooltips />
      </ToastProvider>
    </div>
  );
}

/** `#/…?ov=lock|quit|call` opens an overlay at start, `ov=upd` looks for a new version (parity screenshots, no backend needed). */
function initialOverlay(): string | null {
  if (isTauriRuntime()) return null;
  return new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("ov");
}

/** The palette also says which projects have something in the background; asked only while it is open. */
function PaletteWithBackground(props: ComponentProps<typeof Palette>) {
  const { data } = useQuery({ queryKey: BACKGROUND_KEY, queryFn: backgroundApi.view, enabled: isTauriRuntime(), retry: false });
  return <Palette {...props} works={workingIn(data ?? [])} />;
}

function ShellInner() {
  const t = useT();
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const active = screenFromPath(path);
  const desk = useDesk();
  const {
    layout, paletteOpen, setPaletteOpen, runOpen, setRunOpen,
    newProjectOpen, setNewProjectOpen, newProjectName, setNewProjectName,
    autostartNotice, clearAutostartNotice, locked, setLocked,
  } = desk;

  // With another computer on the screen the shortcuts and the palette do not start anything on this one.
  // Rozmowy have a computer of their own: while they are of this one, everything here works as usual.
  const { on: sessionsOn, choose: chooseSessions, talks: { on: talksOn } } = usePeers();
  const afar = active === "rozmowa" ? talksOn : sessionsOn;
  const onlyThere = useCallback(() => { if (afar) toast(fill(tr("Na razie tylko na {name}"), { name: afar.name })); }, [afar, toast, tr]);

  const [firstRun, setFirstRun] = useState(false);
  const onboarding = useFirstRun(locked, message => toast(message), () => setFirstRun(true));
  const unread = useUnreadVersions(firstRun);
  useDraftNotice(locked);
  const mockupsWaiting = useMockupsWaiting(locked);
  const notices = useNotices();
  const openNoticeSettings = useCallback(() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "notices" } as never }), [navigate]);

  // Keep the confirmed tile snapshot while kill/restart briefly removes it from live sessions.
  const accountSessionRef = useRef<SessionInfo | null>(null);
  if (!desk.accountSwitchSlug) accountSessionRef.current = null;
  else if (accountSessionRef.current?.slug !== desk.accountSwitchSlug) {
    accountSessionRef.current = desk.sessions.find((s) => s.slug === desk.accountSwitchSlug) ?? null;
  }
  const ov = useRef(initialOverlay()).current;
  const [dlg, setDlg] = useState<Dlg>(ov === "quit" ? { kind: ov } : null);
  const [kawa, setKawa] = useState<0 | 1 | 2>(0);
  const [listen, setListen] = useState<0 | 1 | 2>(0);
  const [heard, setHeard] = useState("");
  const { engine: callEngine, state: callState } = useCall();
  const { update, notice: updateNotice, dismiss: dismissUpdate, skip: skipUpdate, refresh: refreshUpdate } = useUpdateNotice(api.updateCheck, isTauriRuntime() || ov === "upd");
  const openUpdate = () => {
    if (!update) return;
    dismissUpdate();
    setDlg({ kind: "upd", update });
    refreshUpdate();
  };
  const timers = useRef<number[]>([]);
  const callOpen = callState.phase === "ringing" || callState.phase === "active";
  const historyOpen = !!useHistory();

  useEffect(() => {
    if (ov === "call") void callEngine.triggerIncoming(newSimulatedCall());
  }, [callEngine, ov]);

  // Pre-warm CLI model catalogs & Artificial Analysis benchmarks in the background on startup
  // and refresh every 15 min so opening the ModelPicker is always instant (0 ms).
  useEffect(() => {
    if (!isTauriRuntime() || !desk.home) return;
    prefetchModelsInBackground(desk.home);
    const id = window.setInterval(() => prefetchModelsInBackground(desk.home), 15 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [desk.home]);

  useEffect(() => {
    callEngine.setLocked(locked);
    if (!locked) return;
    setPaletteOpen(false);
    setRunOpen(false);
    setNewProjectOpen(false);
    setDlg(null);
    timers.current.forEach((x) => window.clearTimeout(x));
    timers.current = [];
    setListen(0);
    setHeard("");
  }, [callEngine, locked, setNewProjectOpen, setPaletteOpen, setRunOpen]);

  useEffect(() => {
    if (!autostartNotice) return;
    if (autostartNotice.kind === "paused") {
      toast(t("autostart.pausedLock", { n: autostartNotice.count }));
    } else {
      toast(t("autostart.failed", { p: autostartNotice.path, e: autostartNotice.error }));
    }
    clearAutostartNotice();
  }, [autostartNotice, clearAutostartNotice, t, toast]);

  const go = useCallback(
    (s: Screen) => {
      closeHistory();
      setPaletteOpen(false);
      setNewProjectOpen(false);
      setDlg(null);
      void navigate({ to: SCREEN_ROUTE[s] });
    },
    [navigate, setNewProjectOpen, setPaletteOpen],
  );
  /** To a session of this computer that has just been opened, also when Sesje stood on another one. */
  const goSessionsHere = useCallback(() => { sessionsHere(); go("sesje"); }, [go]);

  // Voice start only opens a per-recording consent prompt. Never start the
  // microphone automatically because a previous reminder was acknowledged.
  useEffect(() => {
    if (locked || !isTauriRuntime()) return;
    const errors = listenEvent<string>("transcription://error", ({ payload }) => toast(payload));
    const pending = listenEvent("transcription://start-request", () => {
      window.sessionStorage.setItem("desk.openTranscriptionTab", "1");
      window.sessionStorage.setItem("desk.transcriptionConsentRequested", "1");
      go("glos");
      window.dispatchEvent(new CustomEvent("desk-open-transcription"));
      window.dispatchEvent(new CustomEvent("desk-transcription-consent"));
    });
    return () => {
      void pending.then((off) => off()).catch(() => {});
      void errors.then((off) => off()).catch(() => {});
    };
  }, [locked, go, toast]);

  // Reply delivery must work even when the Automations screen is closed.
  useEffect(() => {
    if (locked || !isTauriRuntime()) return;
    const listeners = [
      listenEvent<string>("automations://error", ({ payload }) => toast(payload)),
      api.onMcpNotification((ev) => toast(`${ev.title}: ${ev.body}`)),
    ];
    return () => listeners.forEach((listener) => void listener.then((off) => off()).catch(() => {}));
  }, [locked, toast]);

  // --- coffee (kawa) ---
  useEffect(() => {
    void api.coffeeStatus().then((s) => setKawa(LEVELS.indexOf(s.level) as 0 | 1 | 2));
  }, []);
  const cycleKawa = useCallback(() => {
    if (locked) return;
    const next = ((kawa + 1) % 3) as 0 | 1 | 2;
    setPaletteOpen(false);
    void api
      .coffeeSet(LEVELS[next])
      .then((s) => {
        const lvl = LEVELS.indexOf(s.level) as 0 | 1 | 2;
        setKawa(lvl);
        toast(t(`toast.k${lvl}` as MessageKey));
      })
      .catch((e) => toast(t("toast.failed", { e: String(e) })));
  }, [kawa, locked, setPaletteOpen, t, toast]);

  const lock = useCallback(() => {
    setPaletteOpen(false);
    void api.lockDesk().then(() => setLocked(true)).catch((e) => toast(t("toast.failed", { e: String(e) })));
  }, [setLocked, setPaletteOpen, t, toast]);

  const toggleDrop = useCallback(() => {
    if (locked) return;
    setPaletteOpen(false);
    if (!layout) return;
    void desk.updateLayout({ dropdown: !layout.dropdown }).then(() => api.dropdownApply()).catch(() => {});
  }, [desk, layout, locked, setPaletteOpen]);

  const nextTheme = useCallback(() => {
    if (locked) return;
    const cur = getPrefs().windowTheme;
    const i = WINDOW_THEMES.findIndex((x) => x.id === cur);
    const n = WINDOW_THEMES[(i + 1) % WINDOW_THEMES.length];
    setPrefs({ windowTheme: n.id });
    setPaletteOpen(false);
    toast(t("toast.theme", { name: tr(windowThemeById(n.id).name) }));
  }, [locked, setPaletteOpen, t, toast, tr]);

  // --- voice orb (simulated like the mockup until the voice stage) ---
  useEffect(() => () => timers.current.forEach((x) => window.clearTimeout(x)), []);
  const toggleListen = useCallback(() => {
    if (locked) return;
    if (isTauriRuntime()) { go("glos"); return; }
    if (listen) {
      timers.current.forEach((x) => window.clearTimeout(x));
      timers.current = [];
      setListen(0);
      setHeard("");
      return;
    }
    setListen(1);
    setHeard("");
    const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms));
    (["listen.heard1", "listen.heard2", "listen.heard3"] as const).forEach((k, i) => later(() => setHeard(t(k)), 700 + i * 550));
    later(() => setListen(2), 2500);
    later(() => {
      setListen(0);
      setHeard("");
      go("sesje");
      toast(`${t("listen.understood")}: ${t("listen.heard3")}`);
    }, 3300);
  }, [go, listen, locked, t, toast]);

  // --- projects ---
  const openProject = useCallback(
    (projectPath: string, agentId: string, label: string) => {
      if (locked) return;
      const name = projectPath.split(/[\\/]/).filter(Boolean).pop() ?? projectPath;
      setPaletteOpen(false);
      void desk
        .openProjectSession(projectPath, agentId)
        .then(() => {
          toast(t("toast.opened", { p: name, a: label }));
          goSessionsHere();
        })
        .catch((e) => toast(t("toast.failed", { e: String(e) })));
    },
    [desk, goSessionsHere, locked, setPaletteOpen, t, toast],
  );

  const toggleAuto = useCallback(
    (p: Project) => {
      if (locked || !layout) return;
      const cur = layout.autostart ?? [];
      const on = !cur.includes(p.path);
      const next = on ? [...new Set([...cur, p.path])] : cur.filter((x) => x !== p.path);
      void desk
        .updateLayout({ autostart: next })
        .then(() => toast(t(on ? "toast.autoOn" : "toast.autoOff", { p: p.name })))
        .catch((e) => toast(t("toast.failed", { e: String(e) })));
    },
    [desk, layout, locked, t, toast],
  );

  const killProject = useCallback(
    (p: Project) => {
      if (locked) return;
      setPaletteOpen(false);
      const path = p.worktreeOf ?? p.path;
      askClose({ kind: "project", path, name: desk.projects.find((x) => x.path === path)?.name ?? p.name });
    },
    [desk.projects, locked, setPaletteOpen],
  );

  const createProject = useCallback(
    async (o: { name: string; agent: string; git: boolean; auto: boolean }): Promise<string | null> => {
      if (locked) return null;
      try {
        const created = await api.createProject(desk.projectsDir, o.name, o.git);
        if (o.auto) {
          await desk.updateLayout({ autostart: [...new Set([...(layout?.autostart ?? []), created])] });
        }
        setNewProjectOpen(false);
        await desk.openProjectSession(created, o.agent);
        toast(t("toast.created", { p: o.name, a: agentName(o.agent) }));
        goSessionsHere();
        return null;
      } catch (e) {
        const msg = String(e);
        toast(t("toast.failed", { e: msg }));
        return msg;
      }
    },
    [desk, goSessionsHere, layout, locked, setNewProjectOpen, t, toast],
  );

  const cloneProject = useCallback(
    async (repo: string, name: string, agent: string): Promise<string | null> => {
      if (locked) return null;
      try {
        const cloned = await api.cloneProject(desk.projectsDir, name, repo);
        setNewProjectOpen(false);
        await desk.openProjectSession(cloned, agent);
        goSessionsHere();
        return null;
      } catch (e) {
        const msg = String(e);
        toast(t("toast.failed", { e: msg }));
        return msg;
      }
    },
    [desk, goSessionsHere, locked, setNewProjectOpen, t, toast],
  );

  const openExisting = useCallback(
    async (path: string, agent: string) => {
      if (locked) return;
      try {
        if (!desk.projects.some((p) => p.path === path)) {
          await desk.updateLayout((l) => ({
            extraFolders: [...new Set([...(l.extraFolders ?? []), path])],
          }));
        }
        setNewProjectOpen(false);
        await desk.openProjectSession(path, agent);
        goSessionsHere();
      } catch (e) {
        toast(t("toast.failed", { e: String(e) }));
      }
    },
    [desk, goSessionsHere, locked, setNewProjectOpen, t, toast],
  );

  const openNew = useCallback(
    (name = "") => {
      if (locked) return;
      if (afar) {
        setPaletteOpen(false);
        // From Rozmowy of that computer; Sesje may stand on another one.
        chooseSessions(afar.id);
        go("sesje");
        requestAnimationFrame(newPeerSession);
        return;
      }
      setPaletteOpen(false);
      setRunOpen(false);
      setDlg(null);
      setNewProjectName(name);
      setNewProjectOpen(true);
    },
    [afar, chooseSessions, go, locked, setNewProjectName, setNewProjectOpen, setPaletteOpen, setRunOpen],
  );

  useEffect(() => watchClipNotices((notice) => toast(
    notice.kind === "copied" ? t("clip.copied", { text: notice.preview }) : t("clip.blocked", { name: notice.name }),
  )), [t, toast]);

  const openRun = useCallback(() => {
    if (locked) return;
    if (afar) return onlyThere();
    setPaletteOpen(false);
    setNewProjectOpen(false);
    setDlg(null);
    setRunOpen(true);
  }, [afar, locked, onlyThere, setNewProjectOpen, setPaletteOpen, setRunOpen]);

  const runTarget = useCallback(
    (projectPath: string, target: RunTarget) => {
      if (locked || !projectPath) return;
      const name = projectPath.split(/[\\/]/).filter(Boolean).pop() ?? projectPath;
      setRunOpen(false);
      void desk
        .openProjectSession(projectPath, "run", { command: target.command })
        .then(() => {
          toast(t("toast.opened", { p: name, a: target.command }));
          goSessionsHere();
        })
        .catch((e) => toast(t("toast.failed", { e: String(e) })));
    },
    [desk, goSessionsHere, locked, setRunOpen, t, toast],
  );

  const bar = useBarButton();
  const { activeSlug, home, sessions, openProjectSession, setSessionPreviewRequested } = desk;
  const requestAccountSwitch = useCallback(() => {
    if (afar) return onlyThere();
    const session = sessions.find((s) => s.slug === activeSlug);
    if (!session) { toast(t("account.selectTile")); return; }
    if (session.agent !== "claude") { toast(t("account.claudeOnly")); return; }
    desk.setAccountSwitchSlug(session.slug);
  }, [activeSlug, afar, desk.setAccountSwitchSlug, onlyThere, sessions, t, toast]);

  const openTerminal = useCallback(() => {
    if (afar) return onlyThere();
    const path = sessions.find((session) => session.slug === activeSlug)?.path || home;
    if (!path) return;
    void openProjectSession(path, "shell").then(goSessionsHere).catch((e) => toast(String(e)));
  }, [activeSlug, afar, goSessionsHere, home, onlyThere, openProjectSession, sessions, toast]);
  const openPreview = useCallback(() => {
    if (afar) return onlyThere();
    setPaletteOpen(false);
    setRunOpen(false);
    setNewProjectOpen(false);
    if (active === "sesje") {
      const shortcut = new CustomEvent("desk-shortcut", { detail: "preview", cancelable: true });
      window.dispatchEvent(shortcut);
      if (shortcut.defaultPrevented) return;
    }
    setSessionPreviewRequested(true);
    goSessionsHere();
  }, [active, afar, goSessionsHere, onlyThere, setNewProjectOpen, setPaletteOpen, setRunOpen, setSessionPreviewRequested]);
  const closing = !!useClosing();
  const reopenTerminal = useCallback(() => { if (afar) onlyThere(); else restoreClosed(); }, [afar, onlyThere]);

  // --- shortcuts that need the shell (read from layout.keys; palette/1-9 live in DeskProvider) ---
  const keys = layout?.keys;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (locked || closing || desk.accountSwitchSlug || desk.accountAsk || e.defaultPrevented || e.isComposing) return;
      if (matchesKeyEvent(e, "peekWaiting", keys)) {
        e.preventDefault();
        const longest = notices.parts.waiting.reduce<Notice | null>((a, b) => (a && a.at <= b.at ? a : b), null);
        if (longest) { closeHistory(); setPaletteOpen(false); notices.open(longest.chat); } else toast(t("attn.none"));
      }
      else if (matchesKeyEvent(e, "lock", keys)) { e.preventDefault(); lock(); }
      else if (matchesKeyEvent(e, "coffee", keys)) { e.preventDefault(); cycleKawa(); }
      else if (matchesKeyEvent(e, "options", keys)) { e.preventDefault(); go("opcje"); }
      else if (matchesKeyEvent(e, "newProject", keys)) { e.preventDefault(); openNew(); }
      else if (matchesKeyEvent(e, "run", keys)) { e.preventDefault(); openRun(); }
      else if (matchesKeyEvent(e, "files", keys)) { e.preventDefault(); go("pliki"); }
      else if (matchesKeyEvent(e, "chat", keys)) { e.preventDefault(); go("rozmowa"); }
      else if (matchesKeyEvent(e, "bots", keys)) { e.preventDefault(); go("boty"); }
      else if (matchesKeyEvent(e, "mockups", keys)) { e.preventDefault(); go("makiety"); }
      else if (matchesKeyEvent(e, "close", keys) && paletteOpen) { e.preventDefault(); setPaletteOpen(false); }
      else if (matchesKeyEvent(e, "close", keys) && historyOpen) { e.preventDefault(); closeHistory(); }
      else if (active !== "sesje" && !desk.accountSwitchSlug && !desk.accountAsk && !paletteOpen && !historyOpen && !runOpen && !newProjectOpen && !dlg && !callOpen) {
        if (matchesKeyEvent(e, "account", keys)) { e.preventDefault(); requestAccountSwitch(); }
        else if (matchesKeyEvent(e, "terminal", keys)) { e.preventDefault(); openTerminal(); }
        else if (matchesKeyEvent(e, "preview", keys)) { e.preventDefault(); openPreview(); }
        else if (matchesKeyEvent(e, "restore", keys)) { e.preventDefault(); reopenTerminal(); }
        else if ((active === "rozmowa" || active === "boty") && matchesKeyEvent(e, "sidebar", keys)) { e.preventDefault(); window.dispatchEvent(new CustomEvent("desk-shortcut", { detail: "sidebar", cancelable: true })); }
        else if (matchesKeyEvent(e, "close", keys) && active === "opcje") { e.preventDefault(); go("sesje"); }
        if (e.defaultPrevented) return;
      }
      else if (active === "sesje" && !paletteOpen && !historyOpen && !runOpen && !newProjectOpen && !dlg && !callOpen) {
        // The focus is outside the screen, e.g. on nothing after the sidebar with the focus was folded.
        const text = (e.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]");
        const id = (["sidebar", "second", "terminal"] as const).find((x) => matchesKeyEvent(e, x, keys))
          ?? (text ? undefined : (["prevProject", "nextProject"] as const).find((x) => matchesKeyEvent(e, x, keys)));
        if (id) { e.preventDefault(); window.dispatchEvent(new CustomEvent("desk-shortcut", { detail: id, cancelable: true })); return; }
      }
      if (!e.defaultPrevented && matchesKeyEvent(e, "quit", keys)) { e.preventDefault(); setPaletteOpen(false); setRunOpen(false); setNewProjectOpen(false); setDlg({ kind: "quit" }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, callOpen, closing, historyOpen, notices, t, toast, lock, cycleKawa, desk.accountAsk, desk.accountSwitchSlug, dlg, go, keys, locked, requestAccountSwitch, newProjectOpen, openNew, openPreview, openRun, openTerminal, paletteOpen, reopenTerminal, runOpen, setNewProjectOpen, setPaletteOpen, setRunOpen]);

  // macOS native monitor intercepts bound ⌘Q / ⌘⇧Q / ⌘⇧A and emits `"shortcut"`.
  const shortcutCtxRef = useRef({
    locked,
    paletteOpen,
    historyOpen,
    active,
    overlayOpen: closing || paletteOpen || historyOpen ||runOpen || newProjectOpen || Boolean(dlg) || callOpen || Boolean(desk.accountSwitchSlug || desk.accountAsk),
    requestAccountSwitch,
    openTerminal,
    openPreview,
    reopenTerminal,
    activeSlug: afar ? null : desk.activeSlug,
    sessions: desk.sessions,
    cycleKawa,
    go,
    openNew,
    openRun,
    lock,
    toggleDrop,
    setPaletteOpen,
    setRunOpen,
    setNewProjectOpen,
    t,
    toast,
  });
  shortcutCtxRef.current = {
    locked,
    paletteOpen,
    historyOpen,
    active,
    overlayOpen: closing || paletteOpen || historyOpen ||runOpen || newProjectOpen || Boolean(dlg) || callOpen || Boolean(desk.accountSwitchSlug || desk.accountAsk),
    requestAccountSwitch,
    openTerminal,
    openPreview,
    reopenTerminal,
    activeSlug: afar ? null : desk.activeSlug,
    sessions: desk.sessions,
    cycleKawa,
    go,
    openNew,
    openRun,
    lock,
    toggleDrop,
    setPaletteOpen,
    setRunOpen,
    setNewProjectOpen,
    t,
    toast,
  };
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listenEvent<string>("shortcut", (ev) => {
      const ctx = shortcutCtxRef.current;
      const id = ev.payload;
      if (id === "selectAll") {
        selectAllPressed(ctx.locked);
        return;
      }
      if (ctx.locked) return;
      if (id === "close" && ctx.paletteOpen) {
        ctx.setPaletteOpen(false);
        return;
      }
      if (id === "close" && ctx.historyOpen) {
        closeHistory();
        return;
      }
      if (ctx.overlayOpen && ["close", "kill", "terminal", "preview", "restore", "account"].includes(id)) return;
      if (id === "close" && ctx.active === "opcje") {
        ctx.go("sesje");
        return;
      }
      const localEv = new CustomEvent("desk-shortcut", { detail: id, cancelable: true });
      window.dispatchEvent(localEv);
      if (localEv.defaultPrevented) return;
      if (id === "palette") ctx.setPaletteOpen(!ctx.paletteOpen);
      else if (id === "coffee") ctx.cycleKawa();
      else if (id === "options") ctx.go("opcje");
      else if (id === "newProject") ctx.openNew();
      else if (id === "run") ctx.openRun();
      else if (id === "files") ctx.go("pliki");
      else if (id === "chat") ctx.go("rozmowa");
      else if (id === "bots") ctx.go("boty");
      else if (id === "mockups") ctx.go("makiety");
      else if (id === "lock") ctx.lock();
      else if (id === "dropdown") ctx.toggleDrop();
      else if (id === "terminal") ctx.openTerminal();
      else if (id === "preview") ctx.openPreview();
      else if (id === "restore") ctx.reopenTerminal();
      else if (id === "account") ctx.requestAccountSwitch();
      else if (id === "quit" || id === "system-quit") {
        ctx.setPaletteOpen(false);
        ctx.setRunOpen(false);
        ctx.setNewProjectOpen(false);
        setDlg({ kind: "quit", system: id === "system-quit" });
        if (id === "system-quit") void api.systemQuitDialogShown().catch(() => {});
      } else if (id === "system-quit-expired") {
        setDlg((dialog) => dialog?.kind === "quit" && dialog.system ? null : dialog);
      } else if (id === "close" && ctx.activeSlug) {
        askClose({ kind: "session", slug: ctx.activeSlug, sleep: true });
      } else if (id === "kill" && ctx.activeSlug) {
        askClose({ kind: "session", slug: ctx.activeSlug, ask: true });
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const openSettings = (search: { tab: OptionTab; row?: string }) => {
    setPaletteOpen(false);
    void navigate({ to: SCREEN_ROUTE.opcje, search: search as never });
  };
  /** What only the screen of sessions can do: from another one the palette first goes there. */
  const inSessions = (id: "second" | "arrange") => () => {
    setPaletteOpen(false);
    if (active === "sesje") window.dispatchEvent(new CustomEvent("desk-shortcut", { detail: id, cancelable: true }));
    else go("sesje");
  };
  const actions: PaletteAction[] = (
    [
      ["sesje", "G S", () => go("sesje")],
      ["newp", displayCombo("newProject", keys), () => openNew()],
      ["conv", displayCombo("chat", keys), () => go("rozmowa")],
      ["recent", "", () => go("rozmowa")],
      ["history", "/resume", () => { closeAll(); openHistory(desk.sessions.find((s) => s.slug === desk.activeSlug)?.path ?? ""); }],
      ["restore", displayCombo("restore", keys), () => { closeAll(); restoreClosed(); }],
      ["files", displayCombo("files", keys), () => go("pliki")],
      ["run", displayCombo("run", keys), openRun],
      ["prev", displayCombo("preview", keys), openPreview],
      ["second", displayCombo("second", keys), inSessions("second")],
      ["arrange", displayCombo("arrange", keys), inSessions("arrange")],
      ["term", displayCombo("terminal", keys), openTerminal],
      ["wf", "G W", () => go("workflow")],
      ["bots", displayCombo("bots", keys), () => go("boty")],
      ["mockups", displayCombo("mockups", keys), () => go("makiety")],
      ["review", "G R", () => go("przeglad")],
      ["voice", isMac() ? "⌥⌘Space" : "Ctrl+Alt+Space", () => go("glos")],
      ["sync", "", () => go("skille")],
      ["pair", "", () => go("zdalnie")],
      ["kawa", displayCombo("coffee", keys), cycleKawa],
      ["lock", displayCombo("lock", keys), lock],
      ["drop", displayCombo("dropdown", keys), toggleDrop],
      ["theme", "", nextTheme],
      ["opts", displayCombo("options", keys), () => go("opcje")],
      ["keys", "", () => openSettings({ tab: "shortcuts" })],
      ["call", "", () => { setPaletteOpen(false); setDlg(null); void callEngine.triggerIncoming(newSimulatedCall()); }],
      ["map", "", () => go("nowosci")],
    ] as [string, string, () => void][]
  ).filter(([id]) => !isTauriRuntime() || id !== "call").map(([id, key, run]) => ({ id, key, run, label: id === "newp" && afar ? tr("Nowa sesja") : t(`act.${id}` as MessageKey) }));
  // The screens above have words of their own; these are found by the name they have in „Ekrany”.
  for (const s of ["start", "przegladarka", "automaty", "konta", "serwery", "docker"] as const) actions.push({ id: `nav-${s}`, key: "", run: () => go(s), label: t(`nav.${s}`) });

  // Every setting by its name, once something is typed.
  for (const { id, tab, name, words } of [...SETTING_ROWS, ...TAB_ROWS]) {
    const title = settingTitle(settingName(name, t, tr));
    actions.push({ id: `set-${tab}-${id}`, key: "", label: `${t("nav.opcje")}: ${title}`, words, run: () => openSettings({ tab, ...(name !== `opt.t.${tab}` && { row: id }) }) });
  }

  const closeAll = () => {
    closeHistory();
    setPaletteOpen(false);
    setRunOpen(false);
    setNewProjectOpen(false);
    setDlg(null);
  };

  const activeRunProject =
    desk.sessions.find((s) => s.slug === desk.activeSlug)?.path ??
    desk.sessions[0]?.path ??
    desk.projects.find((p) => !p.worktreeOf)?.path ??
    desk.projects[0]?.path ??
    "";

  return (
    <>
      <div className="body2" inert={locked || closing || historyOpen ||Boolean(desk.accountSwitchSlug || desk.accountAsk)} aria-hidden={locked || undefined}>
        <Rail
          active={active}
          go={go}
          onSearch={() => { setDlg(null); setPaletteOpen(true); }}
          onLock={lock}
          listening={listen > 0}
          onToggleListen={toggleListen}
          bar={bar}
          update={update}
          onUpdate={openUpdate}
          mockupsWaiting={mockupsWaiting}
          unread={unread}
          onQuit={() => setDlg({ kind: "quit" })}
        />
        <div className="panel">
          <PeerStrip locked={locked} />
          <div className="main">
            <DeskLockedContext.Provider value={locked}>
              <GestureProvider>
                <LiveProvider>
                  <SystemBar />
                  <FnHoldIndicator />
                  <WakeProvider>
                    <PeerScreen version={desk.version} sessions={(on, link) => <PeerSessions key={on.id} computer={on} link={link} />}
                      talks={(on, link) => <PeerTalks key={on.id} computer={on} link={link} />}><Outlet /></PeerScreen>
                  </WakeProvider>
                </LiveProvider>
              </GestureProvider>
            </DeskLockedContext.Provider>
          </div>
          <StatusBar coffee={LEVELS[kawa]} locked={locked} />
        </div>
      </div>

      {desk.accountSwitchSlug && !locked && (() => {
        const session = accountSessionRef.current;
        return session ? <AccountSwitchDialog key={session.slug} session={session} accounts={desk.accounts}
          title={layout?.titles[session.slug] ?? layout?.titles[storedSessionKey(session)] ?? layout?.titles[legacySessionKey(session)] ?? session.path.split(/[\\/]/).filter(Boolean).pop() ?? session.slug}
          onSwitch={desk.switchAccount} onClose={() => desk.setAccountSwitchSlug(null)} /> : null;
      })()}

      {desk.accountAsk && !locked && <AccountPickDialog ask={desk.accountAsk} />}

      {listen > 0 && !locked && (
        <div className="listen-pop glass">
          <div className="between">
            <span className="row" style={{ gap: 10 }}>
              <span className="wave"><i /><i /><i /><i /><i /><i /><i /></span>
              <span className="subheading">{listen === 2 ? t("listen.understood") : t("listen.listening")}</span>
            </span>
            <button type="button" className="icon-btn" onClick={toggleListen} aria-label={t("common.cancel")}>✕</button>
          </div>
          <div style={{ fontSize: 16, lineHeight: "24px", minHeight: 24, fontFamily: "var(--font-display)" }}>
            {heard}<span className="cursor" />
          </div>
          <div className="subtle" style={{ fontSize: 11 }}>{t("listen.wakeHint")}</div>
        </div>
      )}

      {paletteOpen && !locked && (
        <PaletteWithBackground
          projects={afar ? [] : desk.projects}
          hiddenProjects={afar ? [] : hiddenProjectEntries(layout)}
          sessions={afar ? [] : desk.sessions}
          states={desk.states}
          colors={layout?.colors ?? {}}
          projectColors={layout?.projectColors}
          autostart={layout?.autostart ?? []}
          agents={desk.agents}
          actions={actions}
          locked={locked}
          onOpenProject={openProject}
          onToggleAuto={toggleAuto}
          onKill={killProject}
          onNewProject={(name) => openNew(name)}
          onClose={closeAll}
        />
      )}

      {runOpen && !locked && (
        <RunTargetsDialog
          projects={desk.projects}
          initialProjectPath={activeRunProject}
          extraPaths={desk.sessions.map((s) => s.path)}
          onClose={() => setRunOpen(false)}
          onRun={runTarget}
        />
      )}
      {newProjectOpen && !locked && (
        <NewProjectDialog
          initialName={newProjectName}
          agents={onboardingAgentOptions(desk.agents, onboarding.data?.state.agent)}
          projectsDir={desk.projectsDir}
          onClose={closeAll}
          onCreate={createProject}
          onClone={cloneProject}
          onOpen={(path, agent) => void openExisting(path, agent)}
        />
      )}
      {dlg?.kind === "upd" && !locked && <UpdateDialog update={update ?? dlg.update} persistent={desk.persistent} sessions={[...desk.sessions, ...desk.hiddenSessions]} onClose={closeAll}
        onSkip={(v) => { skipUpdate(v); closeAll(); toast(t("upd.skipped", { v })); }} toast={toast} />}
      {dlg?.kind === "quit" && !locked && (
        <QuitDialog persistent={desk.persistent} tmuxMissing={desk.tmuxMissing} onClose={closeAll} />
      )}
      {/* Always there: a native live conversation is no call, and only this shows it. */}
      {!locked && (
        <CallOverlay
          onReply={(bot) => {
            if (bot) {
              showBot(bot.id, bot.runId);
              go("boty");
            } else {
              go("rozmowa");
            }
          }}
          onBus={() => go("workflow")}
          toast={toast}
        />
      )}
      {locked && <LockOverlay onUnlocked={() => setLocked(false)} toast={toast} />}
      {!locked && <TranscriptionIndicator
        locked={locked}
        onOpen={() => {
          try { window.sessionStorage?.setItem("desk.openTranscriptionTab", "1"); } catch {}
          go("glos");
          window.dispatchEvent(new CustomEvent("desk-open-transcription"));
        }}
      />}
      <PeerDialogs locked={locked} />
      <SendSelection locked={locked} />
      <LinkMenu locked={locked} />
      <SessionHistory locked={locked} />
      <ArtifactViewer locked={locked} />
      <RestoredSessions locked={locked} />
      <ClosingHost locked={locked} onRestored={() => { if (active !== "sesje") goSessionsHere(); }} />
      <ComputerControl locked={locked} />
      <NoticeBox locked={locked} onSettings={openNoticeSettings} />
      <TopRightStack behind={historyOpen || paletteOpen}>
        <NoticeCards locked={locked} quiet={active === "opcje" || active === "start"} onSettings={openNoticeSettings} />
        <CallVoiceConsentNotice locked={locked} />
        <BotCallConsentNotice locked={locked} />
        <SkillsSameNotice locked={locked} here={active === "skille"} onOpen={() => go("skille")} />
        <UpdateNotice update={updateNotice} locked={locked} onOpen={openUpdate} onLater={dismissUpdate} />
        <WorktreeDiskNotice locked={locked} onOptions={() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "projects" } as never })} />
      </TopRightStack>
    </>
  );
}
