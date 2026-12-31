import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isTauriRuntime } from "@/lib/api";
import { fmtKey, isMac } from "@/lib/platform";
import type { Screen } from "@/lib/nav";
import { RAIL_OPTIONAL, RAIL_ORDER, RAIL_PINS, railScreens, togglePin } from "@/lib/rail";
import { setPrefs, usePrefs, useT } from "@/state/prefs";
import type { MessageKey } from "@/i18n";
import { screensOf } from "@/lib/notices";
import { useNotices } from "@/state/notices";
import "./notices/notices.css";
import * as I from "./icons";

interface RailProps {
  active: Screen;
  go: (s: Screen) => void;
  onSearch: () => void;
  onLock: () => void;
  onQuit: () => void;
  listening: boolean;
  onToggleListen: () => void;
  /** The bar over the system, where there is one: it takes the place of the voice screen. */
  bar?: { keys: string; open: () => void };
  /** A newer Desk exists: „Aktualizuj” with a blue dot stands over Ustawienia until it is installed or skipped. */
  update?: { version: string } | null;
  onUpdate?: () => void;
  /** Versions with „Co nowego” that nobody has read yet: a grey dot, because nothing waits for the owner. */
  unread?: number;
  /** Mockups that wait for the owner's review: a dot on Makiety. */
  mockupsWaiting?: number;
}

/** `pip` is the dot of the sample data in the browser preview. */
export const NAV: Record<Exclude<Screen, "opcje">, { icon: typeof I.IconHome; tip?: string; pip?: string }> = {
  start: { icon: I.IconHome },
  sesje: { icon: I.IconSessions, tip: "⌘1–9" },
  rozmowa: { icon: I.IconChat, tip: "⌘R" },
  makiety: { icon: I.IconMockup, tip: "⌘⌥M" },
  pliki: { icon: I.IconFolder, tip: "⌘F" },
  przegladarka: { icon: I.IconGlobe },
  przeglad: { icon: I.IconGit },
  workflow: { icon: I.IconWorkflow, pip: "var(--accent)" },
  automaty: { icon: I.IconBolt },
  boty: { icon: I.IconBot, tip: "⌘⌥B" },
  glos: { icon: I.IconHand },
  skille: { icon: I.IconSkills },
  konta: { icon: I.IconUser },
  zdalnie: { icon: I.IconPhone },
  serwery: { icon: I.IconServer },
  docker: { icon: I.IconBox },
  nowosci: { icon: I.IconSparkles },
};
const SCREENS = RAIL_ORDER as readonly (keyof typeof NAV)[];

const onResize = (cb: () => void) => {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
};
const windowWidth = () => window.innerWidth;
const windowHeight = () => window.innerHeight;

/** The left rail (mockup „ustawienia-wejscie”): search, the pinned screens, voice, bell, „Ekrany” and one way into Ustawienia. */
export function Rail(p: RailProps) {
  const t = useT();
  const { lang, railPins = RAIL_PINS } = usePrefs();
  const width = useSyncExternalStore(onResize, windowWidth, () => 1280);
  const height = useSyncExternalStore(onResize, windowHeight, () => 800);
  const { shown, thin, tight } = railScreens({ width, height }, p.active, railPins, !!p.update);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const notices = useNotices();
  const fresh = screensOf(notices.view.dots);
  const more = useRef<HTMLDivElement>(null);

  const close = () => {
    setMenu(false);
    setEditing(false);
  };
  // The menu closes on an outside click and on Escape, which gives the focus back to its button.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!more.current?.contains(e.target as Node | null)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      close();
      more.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const go = (s: Screen) => {
    close();
    p.go(s);
  };

  // macOS draws the real traffic lights over the webview (titleBarStyle Overlay): keep their space,
  // draw nothing. In a plain browser (dev server, screenshots) show the dots like the mockup.
  const preview = !isTauriRuntime();
  const nativeLights = !preview && isMac();

  // What waits goes first: only without it does the bell count what has finished.
  const [waiting, finished] = [notices.parts.waiting.length, notices.parts.finished.length];
  const count = waiting || finished;
  const bellTip = [t("nav.inbox"), waiting && t("nav.waits", { n: waiting }), finished && t("nav.finished", { n: finished })].filter(Boolean).join(" · ");
  const talkLabel = t(p.bar ? "nav.bar" : "nav.talk");

  const nameOf = (id: Screen) => t(`nav.${id}` as MessageKey);
  const waitsOf = (id: Screen) => id === "makiety" && p.mockupsWaiting ? ` · ${t("nav.makietyWait", { n: p.mockupsWaiting })}` : "";
  /** The colour of a screen's dot, if it has one now. */
  const pipOf = (id: (typeof SCREENS)[number]) => waitsOf(id) ? "var(--amber)" : fresh.has(id) || (id === "nowosci" && p.unread) ? "var(--fg-muted)" : preview ? NAV[id].pip : undefined;
  // A dot of a screen that is not on the rail shows on „Ekrany”.
  const hidden = SCREENS.filter((id) => !shown.includes(id) && pipOf(id));
  const moreLabel = [t("nav.more"), ...hidden.map((id) => nameOf(id) + waitsOf(id))].join(" · ");
  const newer = p.update && t("upd.item", { v: p.update.version });
  const rest = SCREENS.filter((id) => !shown.includes(id));

  return (
    <nav className="dock" data-thin={thin} data-tight={tight} data-lights={nativeLights || undefined} data-tips="right" aria-label={t("nav.label")}>
      {(preview || nativeLights) && (
        <div className="traffic rail-traffic" data-tauri-drag-region style={nativeLights ? { visibility: "hidden" } : undefined}>
          <span /><span /><span />
        </div>
      )}
      <button type="button" className="dk" onClick={p.onSearch} aria-label={`${t("nav.search")} ${fmtKey("⌘P")}`} title={`${t("nav.searchShort")} · ${fmtKey("⌘P")}`}>
        <I.IconSearch />
        <span className="dk-word">{t("nav.searchShort")}</span>
      </button>
      <span className="sep" />
      {SCREENS.filter((id) => shown.includes(id)).map((id) => {
        const { icon: Icon, tip } = NAV[id];
        const [name, waits, pip] = [nameOf(id), waitsOf(id), pipOf(id)];
        return (
          <button
            key={id}
            type="button"
            className="dk"
            data-screen={id}
            data-active={p.active === id}
            aria-current={p.active === id ? "page" : undefined}
            onClick={() => go(id)}
            aria-label={name + waits}
            title={`${name}${waits}${tip ? ` · ${fmtKey(tip)}` : ""}`}
          >
            <Icon />
            <span className="dk-word">{t(`rail.${id}` as MessageKey)}</span>
            {pip && <span className="pip" style={{ background: pip }} />}
          </button>
        );
      })}
      <span className="push" />
      <button
        type="button"
        className="dk orb-btn"
        data-state={p.listening ? "listening" : "idle"}
        onClick={p.bar?.open ?? p.onToggleListen}
        aria-label={talkLabel}
        title={p.bar?.keys ? `${talkLabel} · ${p.bar.keys}` : talkLabel}
      >
        <span className="orb-hold"><span className="ring" /><span className="ring" /><span className="ring" /><span className="orb" /></span>
        <span className="dk-word">{t(p.bar ? "rail.bar" : "rail.talk")}</span>
      </button>

      <button
        type="button"
        className="dk"
        data-bell=""
        onClick={() => { close(); notices.setBoxOpen(!notices.boxOpen); }}
        aria-label={t("nav.inbox") + (count ? ` · ${count}` : "")}
        title={bellTip}
        aria-haspopup="dialog"
        aria-expanded={notices.boxOpen}
      >
        <I.IconBell />
        <span className="dk-word">{t("rail.inbox")}</span>
        {count > 0 && <span className="nz-count" data-waits={waiting > 0 || undefined} aria-hidden="true">{count > 99 ? "99+" : count}</span>}
      </button>

      <div className="rail-rel" ref={more}>
        <button
          type="button"
          className="dk"
          onClick={() => (menu ? close() : setMenu(true))}
          data-screen-more=""
          aria-haspopup="menu"
          aria-expanded={menu}
          aria-label={moreLabel}
          title={hidden.length ? moreLabel : t("nav.moreTip")}
        >
          <I.IconLayers />
          <span className="dk-word">{t("nav.more")}</span>
          {hidden.length > 0 && <span className="pip" style={{ background: hidden.some((id) => pipOf(id) !== "var(--fg-muted)") ? "var(--amber)" : "var(--fg-muted)" }} />}
        </button>
        {menu && (
          <div className="menu rail-more" role="menu" aria-label={t("nav.moreMenu")}>
            <div className="rail-hd">
              <span>{t(editing ? "nav.pinning" : "nav.rest")}</span>
              <button type="button" className="btn-quiet rail-edit" role="menuitem" onClick={() => setEditing(!editing)}>{t(editing ? "nav.editDone" : "nav.edit")}</button>
            </div>
            {editing ? RAIL_OPTIONAL.map((id) => {
              const Icon = NAV[id as keyof typeof NAV].icon;
              const pinned = railPins.includes(id);
              return (
                <button key={id} type="button" role="menuitemcheckbox" aria-checked={pinned} onClick={() => setPrefs({ railPins: togglePin(railPins, id) })}>
                  <Icon />
                  <span className="grow cut">{nameOf(id)}</span>
                  <span className="rail-chk" aria-hidden="true">{pinned && <I.IconCheck strokeWidth={2.4} />}</span>
                </button>
              );
            }) : rest.length ? rest.map((id) => {
              const { icon: Icon, tip } = NAV[id];
              const pip = pipOf(id);
              return (
                <button key={id} type="button" role="menuitem" onClick={() => go(id)}>
                  <Icon />
                  <span className="grow cut">{nameOf(id)}</span>
                  {id === "nowosci" && !!p.unread && <small>{t(`news.unread.${new Intl.PluralRules(lang).select(p.unread) as "one" | "few" | "many" | "other"}`, { n: p.unread })}</small>}
                  {pip && <span className="pip" style={{ background: pip }} />}
                  {tip && <span className="kbd">{fmtKey(tip)}</span>}
                </button>
              );
            }) : <p className="rail-none">{t("nav.allPinned")}</p>}
            <div className="sep" />
            <div className="rail-hd"><span>{t("nav.app")}</span></div>
            <button type="button" role="menuitem" onClick={() => { close(); p.onLock(); }}>
              <I.IconLock />
              <span className="grow">{t("more.lock")}</span>
              <span className="kbd">{fmtKey("⌘B")}</span>
            </button>
            <button type="button" className="danger" role="menuitem" onClick={() => { close(); p.onQuit(); }}>
              <I.IconPower />
              <span className="grow">{t("more.quit")}</span>
            </button>
          </div>
        )}
      </div>

      {newer && (
        <button type="button" className="dk dk-update" onClick={() => { close(); p.onUpdate?.(); }} aria-label={newer} title={newer}>
          <I.IconDownload />
          <span className="dk-word">{t("rail.update")}</span>
          <span className="pip" style={{ background: "var(--accent)" }} />
        </button>
      )}
      <button type="button" className="dk dk-set" data-active={p.active === "opcje"} aria-current={p.active === "opcje" ? "page" : undefined} onClick={() => go("opcje")}
        aria-label={t("nav.opcje")} title={`${t("nav.opcje")} · ${fmtKey("⌘O")}`}>
        <I.IconSliders />
        <span className="dk-word">{t("nav.opcje")}</span>
      </button>
    </nav>
  );
}
