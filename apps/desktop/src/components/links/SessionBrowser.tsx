import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, ExternalLink, Loader2, Maximize2, RotateCw, X } from "lucide-react";
import { isTauriRuntime } from "@/lib/api";
import { closeBeside, openInSystemBrowser, takePendingUrl, useLinks } from "@/lib/links";
import { matchesKeyEvent } from "@/lib/keys";
import { DESK_SESSION, isBotSession, nativeBrowser, type NativeBrowserSnapshot } from "@/lib/nativeBrowser";
import { SCREEN_ROUTE } from "@/lib/nav";
import { usePageStage } from "@/lib/pageStage";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { ProfileButton, ProfilePanel } from "./BrowserProfiles";
import { BrowserStart } from "./BrowserStart";
import { LoginBar } from "./LoginBar";
import { PageFailed } from "./PageFailed";
import { PaneResizer, usePaneWidth } from "./PaneResizer";
import "./links.css";

const WIDTH_KEY = "desk.session-browser.width";
const widest = () => window.innerWidth * 0.65;

/**
 * The browser beside a session: the tabs and logins of the Przeglądarka screen. Beside a bot's chat it is that bot's
 * own browser (`session`), seen nowhere else. Give it `key={session}`: one pane never moves to another session.
 * Without tabs it opens on `start`, or shows the start page when there is no such address.
 */
export function SessionBrowser({ blocked, session = DESK_SESSION, start = "" }: { blocked: boolean; session?: string; start?: string }) {
  const t = useT();
  const navigate = useNavigate();
  const { request } = useLinks();
  const stageRef = useRef<HTMLDivElement>(null);
  const keys = useDesk().layout?.keys;
  const [snapshot, setSnapshot] = useState<NativeBrowserSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  const [width, resizeTo] = usePaneWidth(WIDTH_KEY, 520, widest);
  const native = isTauriRuntime();

  const own = isBotSession(session);

  const tabs = snapshot?.activeSession === session ? snapshot.tabs : [];
  const active = tabs.find((x) => x.id === snapshot?.activeTabId) ?? null;
  const [opening, setOpening] = useState(false);
  const empty = native ? snapshot?.activeSession === session && !tabs.length && !opening : !opening;
  const failed = !!active?.failed;
  /** The choice of a profile stands in place of the page. */
  const [picking, setPicking] = useState(false);
  usePageStage("browser", () => stageRef.current, !blocked && !failed && !error && !picking && !!active);

  const show = useCallback((run: Promise<NativeBrowserSnapshot>) => {
    setError(null);
    return run.then(setSnapshot).catch((e) => setError(String(e)));
  }, []);
  /** An address or a Google search in a new tab. */
  const openTab = useCallback((target: string) => {
    setAddress(target);
    setOpening(true);
    if (native) void show(nativeBrowser.open(target, session)).finally(() => setOpening(false));
  }, [native, show, session]);

  // The address that opened the pane, then every next one.
  useEffect(() => {
    const url = takePendingUrl(session);
    if (url) openTab(url);
  }, [request, openTab, session]);

  useEffect(() => {
    if (!native) return;
    let alive = true;
    let off: (() => void) | undefined;
    void nativeBrowser.onState((s) => alive && setSnapshot(s)).then((fn) => (alive ? (off = fn) : fn()));
    // Back on a session with the pane still open: show its last page.
    const timer = window.setTimeout(() => {
      void nativeBrowser.select(start, session).then((s) => alive && setSnapshot((cur) => cur ?? s)).catch((e) => alive && setError(String(e)));
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      off?.();
    };
  }, [native, session, start]);

  // The key of the pane closes it from everywhere, also while the person writes. Only the pane: never the session.
  useEffect(() => {
    if (blocked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || !matchesKeyEvent(e, "preview", keys)) return;
      e.preventDefault();
      e.stopPropagation();
      closeBeside(session);
    };
    window.addEventListener("keydown", onKey, true);
    const inPage = native ? nativeBrowser.onCloseKey(() => closeBeside(session)) : null;
    return () => {
      window.removeEventListener("keydown", onKey, true);
      void inPage?.then((off) => off());
    };
  }, [blocked, keys, native, session]);

  useEffect(() => {
    if (!editing && active) setAddress(active.url);
  }, [active?.url, active, editing]);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const target = address.trim();
    if (!target) return;
    setEditing(false);
    (document.activeElement as HTMLElement | null)?.blur();
    if (active) void show(nativeBrowser.navigate(active.id, target));
    else openTab(target);
  };
  const closeTab = (id: string) => {
    if (tabs.length === 1) closeBeside(session);
    void show(nativeBrowser.close(id));
  };
  const act = (action: "back" | "forward" | "reload" | "stop") => active && void show(nativeBrowser.action(active.id, action));

  return (
    <aside className="session-browser" aria-label={t(own ? "link.paneBot" : "link.pane")} style={{ width }}>
      <PaneResizer label={t("link.resize")} width={width} max={widest()} onResize={resizeTo} />
      <header className="session-browser-bar">
        <button type="button" className="icon-btn" title={t("dkr.previewBack")} aria-label={t("dkr.previewBack")} disabled={!active} onClick={() => act("back")}><ArrowLeft size={15} /></button>
        <button type="button" className="icon-btn" title={t("dkr.previewForward")} aria-label={t("dkr.previewForward")} disabled={!active} onClick={() => act("forward")}><ArrowRight size={15} /></button>
        <button type="button" className="icon-btn" title={t(active?.loading ? "link.stop" : "files.reload")} aria-label={t(active?.loading ? "link.stop" : "files.reload")} disabled={!active}
          onClick={() => act(active?.loading ? "stop" : "reload")}>{active?.loading ? <Loader2 size={15} className="session-browser-spin" /> : <RotateCw size={15} />}</button>
        <form className="session-browser-address" onSubmit={submit}>
          <input value={address} aria-label={t("link.address")} spellCheck={false} autoComplete="off"
            onFocus={(e) => { setEditing(true); e.currentTarget.select(); }} onBlur={() => setEditing(false)} onChange={(e) => setAddress(e.target.value)} />
          {active?.agent && <span className="session-browser-agent" title={t("link.agentHint")}><span className="dot dot--accent live-dot" />{t("link.agent")}</span>}
        </form>
        <ProfileButton session={session} tab={active} open={picking} onToggle={() => setPicking((on) => !on)} className="icon-btn" />
        <button type="button" className="icon-btn" title={t("link.system")} aria-label={t("link.system")} disabled={!address} onClick={() => openInSystemBrowser(active?.url ?? address)}><ExternalLink size={15} /></button>
        {!own && <button type="button" className="icon-btn" title={t("link.full")} aria-label={t("link.full")} onClick={() => void navigate({ to: SCREEN_ROUTE.przegladarka })}><Maximize2 size={14} /></button>}
        <button type="button" className="icon-btn" title={t("link.close")} aria-label={t("link.close")} onClick={() => closeBeside(session)}><X size={16} /></button>
      </header>
      {tabs.length > 1 && (
        <div className="session-browser-tabs" role="tablist" aria-label={t("link.tabs")}>
          {tabs.map((tab) => (
            <div key={tab.id} className="session-browser-tab" data-active={tab.id === active?.id}>
              <button type="button" role="tab" aria-selected={tab.id === active?.id} title={tab.url} onClick={() => void show(nativeBrowser.activate(tab.id))}>
                {tab.agent && <span className="dot dot--accent" role="img" aria-label={t("link.agentHint")} />}
                <span className="clip">{tab.title || tab.url}</span>
              </button>
              <button type="button" aria-label={`${t("files.closeTab")}: ${tab.title || tab.url}`} onClick={() => closeTab(tab.id)}><X size={12} /></button>
            </div>
          ))}
        </div>
      )}
      <LoginBar tabs={tabs} active={active} />
      <div ref={stageRef} className="session-browser-stage">
        {picking ? <ProfilePanel session={session} tab={active} onClose={() => setPicking(false)} />
          : error ? <p role="alert">{t("link.failed", { e: error })}</p>
          : active && failed ? <PageFailed url={active.url} onRetry={() => act("reload")} />
          : empty ? <BrowserStart session={session} onOpen={openTab} />
          : !native && <p>{t("link.appOnly")}</p>}
      </div>
    </aside>
  );
}
