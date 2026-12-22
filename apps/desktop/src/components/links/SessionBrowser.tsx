import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, ExternalLink, Loader2, Maximize2, RotateCw, X } from "lucide-react";
import { isTauriRuntime } from "@/lib/api";
import { closeBeside, openInSystemBrowser, takePendingUrl, useLinks } from "@/lib/links";
import { DESK_SESSION, isBotSession, nativeBrowser, pageArea, type Bounds, type NativeBrowserSnapshot } from "@/lib/nativeBrowser";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useT } from "@/state/prefs";
import { BrowserStart } from "./BrowserStart";
import { LoginBar, LoginButton } from "./LoginBar";
import { PageFailed } from "./PageFailed";
import "./links.css";

const WIDTH_KEY = "desk.session-browser.width";
const MIN = 320;
const LAYERS = "[role='dialog'], [role='alertdialog'], [aria-modal='true'], [role='menu'], .menu, .cx-cmds, .cmdk, .scrim, .lock, .lock-screen, .listen-pop";
const NOTICES = "[data-top-right-stack] > *, .toast-stack > *";

const boxes = (selector: string) =>
  [...document.querySelectorAll(selector)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
const clampWidth = (w: number) => Math.round(Math.max(MIN, Math.min(w, window.innerWidth * 0.65)));
const storedWidth = () => {
  try {
    return clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || 520);
  } catch {
    return 520;
  }
};

/**
 * The browser beside a session: the tabs and logins of the Przeglądarka screen. Beside a bot's chat it is that bot's
 * own browser (`session`), seen nowhere else. Give it `key={session}`: one pane never moves to another session.
 * Without tabs it opens on `start`, or shows the start page when there is no such address.
 */
export function SessionBrowser({ blocked, session = DESK_SESSION, start = "" }: { blocked: boolean; session?: string; start?: string }) {
  const t = useT();
  const navigate = useNavigate();
  const { request } = useLinks();
  const paneRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const [snapshot, setSnapshot] = useState<NativeBrowserSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  const [width, setWidth] = useState(storedWidth);
  const native = isTauriRuntime();

  const own = isBotSession(session);

  const tabs = snapshot?.activeSession === session ? snapshot.tabs : [];
  const active = tabs.find((x) => x.id === snapshot?.activeTabId) ?? null;
  const [opening, setOpening] = useState(false);
  const empty = native ? snapshot?.activeSession === session && !tabs.length && !opening : !opening;
  const failed = !!active?.failed;
  const failedRef = useRef(failed);
  failedRef.current = failed;

  const measure = useCallback((): Bounds | null => {
    const el = stageRef.current;
    return el && !blockedRef.current && !failedRef.current ? pageArea(el.getBoundingClientRect(), boxes(LAYERS), boxes(NOTICES)) : null;
  }, []);
  const show = useCallback((run: Promise<NativeBrowserSnapshot>) => {
    setError(null);
    return run.then(setSnapshot).catch((e) => setError(String(e)));
  }, []);
  /** An address or a Google search in a new tab. */
  const openTab = useCallback((target: string) => {
    setAddress(target);
    setOpening(true);
    if (native) void show(nativeBrowser.open(target, measure(), session)).finally(() => setOpening(false));
  }, [native, measure, show, session]);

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
      void nativeBrowser.select(measure(), start, session).then((s) => alive && setSnapshot((cur) => cur ?? s)).catch((e) => alive && setError(String(e)));
    }, 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      off?.();
      void nativeBrowser.setVisible(false).catch(() => {});
    };
  }, [native, measure, session, start]);

  // The page is a native view above the DOM: keep it inside the pane and out of the way of menus, dialogs and cards.
  useEffect(() => {
    if (!native) return;
    let last = "";
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const area = measure();
        const next = JSON.stringify(area);
        if (next === last) return;
        last = next;
        if (area) void nativeBrowser.setBounds(area).then(() => nativeBrowser.setVisible(true)).catch(() => {});
        else void nativeBrowser.setVisible(false).catch(() => {});
      });
    };
    sync();
    const resize = new ResizeObserver(sync);
    if (stageRef.current) resize.observe(stageRef.current);
    const dom = new MutationObserver(sync);
    dom.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "class", "style", "hidden"] });
    // Cards and toasts slide in: measure again when they rest.
    window.addEventListener("resize", sync);
    document.addEventListener("animationend", sync);
    document.addEventListener("transitionend", sync);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      dom.disconnect();
      window.removeEventListener("resize", sync);
      document.removeEventListener("animationend", sync);
      document.removeEventListener("transitionend", sync);
    };
  }, [native, measure, blocked, failed]);

  useEffect(() => {
    if (!editing && active) setAddress(active.url);
  }, [active?.url, active, editing]);

  const resizeTo = (w: number) => {
    const next = clampWidth(w);
    setWidth(next);
    try {
      localStorage.setItem(WIDTH_KEY, String(next));
    } catch { /* the width lasts until restart */ }
  };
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
    <aside ref={paneRef} className="session-browser" aria-label={t(own ? "link.paneBot" : "link.pane")} style={{ width }}>
      <div className="session-browser-resize" role="separator" tabIndex={0} aria-label={t("link.resize")} aria-orientation="vertical"
        aria-valuenow={width} aria-valuemin={MIN} aria-valuemax={Math.round(window.innerWidth * 0.65)}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId) && paneRef.current) resizeTo(paneRef.current.getBoundingClientRect().right - e.clientX);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          resizeTo(width + (e.key === "ArrowLeft" ? 20 : -20));
        }} />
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
        <LoginButton tab={active} className="icon-btn" />
        <button type="button" className="icon-btn" title={t("link.system")} aria-label={t("link.system")} disabled={!address} onClick={() => openInSystemBrowser(active?.url ?? address)}><ExternalLink size={15} /></button>
        {!own && <button type="button" className="icon-btn" title={t("link.full")} aria-label={t("link.full")} onClick={() => void navigate({ to: SCREEN_ROUTE.przegladarka })}><Maximize2 size={14} /></button>}
        <button type="button" className="icon-btn" title={t("link.close")} aria-label={t("link.close")} onClick={() => closeBeside(session)}><X size={16} /></button>
      </header>
      {tabs.length > 1 && (
        <div className="session-browser-tabs" role="tablist" aria-label={t("link.tabs")}>
          {tabs.map((tab) => (
            <div key={tab.id} className="session-browser-tab" data-active={tab.id === active?.id}>
              <button type="button" role="tab" aria-selected={tab.id === active?.id} title={tab.url} onClick={() => void show(nativeBrowser.activate(tab.id, measure()))}>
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
        {error ? <p role="alert">{t("link.failed", { e: error })}</p>
          : active && failed ? <PageFailed url={active.url} onRetry={() => act("reload")} />
          : empty ? <BrowserStart onOpen={openTab} />
          : !native && <p>{t("link.appOnly")}</p>}
      </div>
    </aside>
  );
}
