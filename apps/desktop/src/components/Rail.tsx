import { useEffect, useRef, useState } from "react";
import { isTauriRuntime } from "@/lib/api";
import { fmtKey, isMac } from "@/lib/platform";
import { WINDOW_THEMES, windowThemeById } from "@/lib/windowThemes";
import type { Screen } from "@/lib/nav";
import { setPrefs, usePrefs, useT } from "@/state/prefs";
import type { MessageKey } from "@/i18n";
import * as I from "./icons";

type Menu = "more" | "inbox" | "onb" | "themes" | null;

interface RailProps {
  active: Screen;
  go: (s: Screen) => void;
  onSearch: () => void;
  onNews: () => void;
  onLock: () => void;
  onDrop: () => void;
  onKawa: () => void;
  kawaLevel: 0 | 1 | 2;
  listening: boolean;
  onToggleListen: () => void;
  /** A newer Desk exists: dot on Więcej plus an entry in its menu. */
  update?: { version: string } | null;
  onUpdate?: () => void;
  /** Quit Desk entry, shown while the dropdown window is on (mockup `drop`). */
  canQuit?: boolean;
  onQuit?: () => void;
}

const INBOX: { av: string; go: Screen }[] = [
  { av: "av av--sm av--claude", go: "start" },
  { av: "av av--sm av--codex", go: "przeglad" },
  { av: "av av--sm av--bot-fix", go: "przeglad" },
  { av: "av av--sm av--grok", go: "workflow" },
  { av: "av av--sm av--shell", go: "serwery" },
];

const ONB: { done: boolean; go: Screen; where: MessageKey }[] = [
  { done: true, go: "konta", where: "onb.w.konta" },
  { done: true, go: "konta", where: "onb.w.konta" },
  { done: true, go: "skille", where: "onb.w.skille" },
  { done: false, go: "zdalnie", where: "onb.w.zdalnie" },
  { done: false, go: "serwery", where: "onb.w.serwery" },
  { done: false, go: "glos", where: "onb.w.glos" },
  { done: false, go: "automaty", where: "onb.w.automaty" },
  { done: false, go: "opcje", where: "onb.w.opcje" },
];

const USAGE = [
  { av: "av av--xs av--claude", pct: 74 },
  { av: "av av--xs av--claude", pct: 12 },
  { av: "av av--xs av--codex", pct: 31 },
  { av: "av av--xs av--gemini", pct: 8 },
  { av: "av av--xs av--grok", pct: 9 },
];

const NAV_MAIN: { id: Screen; icon: typeof I.IconHome; tip?: string; pip?: string }[][] = [
  [
    { id: "start", icon: I.IconHome, pip: "var(--amber)" },
    { id: "sesje", icon: I.IconSessions, tip: "⌘1–9" },
    { id: "rozmowa", icon: I.IconChat, tip: "⌘R ⌘S" },
    { id: "pliki", icon: I.IconFolder, tip: "⌘F" },
  ],
  [
    { id: "przeglad", icon: I.IconGit },
    { id: "workflow", icon: I.IconWorkflow, pip: "var(--accent)" },
    { id: "automaty", icon: I.IconBolt },
  ],
];

const NAV_MORE: { id: Screen; icon: typeof I.IconHand }[] = [
  { id: "glos", icon: I.IconHand },
  { id: "skille", icon: I.IconSkills },
  { id: "konta", icon: I.IconUser },
  { id: "zdalnie", icon: I.IconPhone },
  { id: "serwery", icon: I.IconServer },
  { id: "docker", icon: I.IconBox },
];

/** Narrow flat icon rail (mockup `.dock`): traffic-light space, search, nav, voice orb, bell, Więcej, onboarding, Opcje. */
export function Rail(p: RailProps) {
  const t = useT();
  const { windowTheme } = usePrefs();
  const [menu, setMenu] = useState<Menu>(null);
  const [read, setRead] = useState(false);
  const rootRef = useRef<HTMLElement>(null);

  // Menus close on an outside click and on Escape.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest("[data-menu-root]")) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(null);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const toggle = (m: Exclude<Menu, null>) => setMenu((cur) => (cur === m ? null : m));
  const go = (s: Screen) => {
    setMenu(null);
    p.go(s);
  };

  // macOS draws the real traffic lights over the webview (titleBarStyle Overlay): keep their space,
  // draw nothing. In a plain browser (dev server, screenshots) show the dots like the mockup.
  const nativeLights = isTauriRuntime() && isMac();
  const needsSpace = !isTauriRuntime() || nativeLights;

  const preview = !isTauriRuntime();
  const inbox = preview ? INBOX : [];
  const onboarding = preview ? ONB : [];
  const usage = preview ? USAGE : [];
  const onbDone = onboarding.filter((o) => o.done).length;
  const inboxLabel = t("nav.inbox") + (read || !inbox.length ? "" : ` · ${inbox.length}`);
  const onbLabel = t("nav.onb") + (preview ? ` · ${onbDone}/${onboarding.length}` : "");
  const kawaLabel = [t("more.kawa0"), t("more.kawa1"), t("more.kawa2")][p.kawaLevel];

  const navBtn = (id: Screen, Icon: typeof I.IconHome, tip?: string, pip?: string) => (
    <button
      key={id}
      type="button"
      className="dk"
      data-active={p.active === id}
      onClick={() => go(id)}
      aria-label={t(`nav.${id}` as MessageKey)}
    >
      <Icon />
      <span className="tip">{t(`nav.${id}` as MessageKey)}{tip ? ` · ${fmtKey(tip)}` : ""}</span>
      {preview && pip ? <span className="pip" style={{ background: pip }} /> : null}
    </button>
  );

  return (
    <nav className="dock" aria-label={t("nav.label")} ref={rootRef}>
      {needsSpace && (
        <div className="traffic rail-traffic" data-tauri-drag-region style={nativeLights ? { visibility: "hidden" } : undefined}>
          <span /><span /><span />
        </div>
      )}
      <button type="button" className="dk" onClick={p.onSearch} aria-label={`${t("nav.search")} ${fmtKey("⌘P")}`}>
        <I.IconSearch width={14} height={14} />
        <span className="tip">{t("nav.searchShort")} {fmtKey("⌘P")}</span>
      </button>
      <span className="sep" />
      {NAV_MAIN[0].map((n) => navBtn(n.id, n.icon, n.tip, n.pip))}
      <span className="sep" />
      {NAV_MAIN[1].map((n) => navBtn(n.id, n.icon, n.tip, n.pip))}
      <span className="push" />
      <button
        type="button"
        className="orb-btn"
        data-state={p.listening ? "listening" : "idle"}
        onClick={p.onToggleListen}
        aria-label={t("nav.talk")}
        title={t("nav.talk")}
      >
        <span className="ring" /><span className="ring" /><span className="ring" /><span className="orb" />
      </button>

      <div style={{ position: "relative" }} data-menu-root>
        <button
          type="button"
          className="dk"
          onClick={() => toggle("inbox")}
          aria-label={inboxLabel}
          aria-expanded={menu === "inbox"}
        >
          <I.IconBell width={16} height={16} />
          {!read && inbox.length > 0 && (
            <span className="pip" style={{ position: "absolute", top: 4, right: 4, width: 8, height: 8, borderRadius: 9999, background: "var(--amber)" }} />
          )}
          <span className="tip">{inboxLabel}</span>
        </button>
        {menu === "inbox" && (
          <div className="menu" role="dialog" aria-label={t("nav.inbox")} style={{ position: "absolute", bottom: 0, left: 52, width: 380, zIndex: 60, padding: 8 }}>
            <div className="between" style={{ padding: "4px 6px 8px" }}>
              <span className="subheading">{t("nav.inbox")}</span>
              <button type="button" className="btn-ghost btn-sm" disabled={!inbox.length} onClick={() => { setRead(true); setMenu(null); }}>
                {t("nav.readAll")}
              </button>
            </div>
            {!inbox.length && <div className="muted" style={{ padding: 8 }}>{t("native.inbox")}</div>}
            {inbox.map((m, i) => {
              const n = i + 1;
              return (
                <div key={n} className="row" style={{ gap: 10, alignItems: "flex-start", padding: "8px 6px", borderRadius: 12, opacity: read ? 0.7 : 1 }}>
                  <span className={m.av} aria-hidden="true" />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 500 }}>{t(`inbox.${n}.title` as MessageKey)}</div>
                    <div className="muted" style={{ marginTop: 2 }}>{t(`inbox.${n}.sub` as MessageKey)}</div>
                    <div className="mono subtle" style={{ fontSize: 10, marginTop: 4 }}>{t(`inbox.${n}.when` as MessageKey)}</div>
                  </div>
                  <button type="button" className="btn-ghost btn-sm" disabled={!inbox.length} onClick={() => { setRead(true); go(m.go); }}>
                    {t(`inbox.${n}.act` as MessageKey)}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div style={{ position: "relative" }} data-menu-root>
        {menu === "themes" && (
          <div className="menu" role="menu" style={{ position: "absolute", bottom: 0, left: 52, width: 280, zIndex: 60, padding: 10 }}>
            <div className="muted" style={{ padding: "2px 4px 8px" }}>{t("nav.themes")}</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
              {WINDOW_THEMES.map((th) => {
                const on = windowTheme === th.id;
                return (
                  <button
                    key={th.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={on}
                    onClick={() => setPrefs({ windowTheme: th.id })}
                    style={{ display: "flex", flexDirection: "column", gap: 6, padding: 8, borderRadius: 12, border: `1px solid ${on ? th.accent : "rgba(127,127,127,0.25)"}`, background: th.base, textAlign: "left" }}
                  >
                    <span
                      style={{
                        height: 26,
                        borderRadius: 8,
                        background: `radial-gradient(60px 30px at 90% 0%, ${th.a1}, transparent 70%), radial-gradient(60px 30px at 0% 100%, ${th.a2}, transparent 70%), ${th.base}`,
                        display: "flex",
                        alignItems: "flex-end",
                        padding: 4,
                      }}
                    >
                      <span style={{ width: 18, height: 6, borderRadius: 3, background: th.accent }} />
                    </span>
                    <span style={{ fontSize: 11, fontWeight: 500, color: th.dark ? "#F4F5F7" : "#0D1117" }}>{th.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div style={{ position: "relative" }} data-menu-root>
        <button
          type="button"
          className="dk"
          onClick={() => toggle("more")}
          aria-haspopup="menu"
          aria-expanded={menu === "more"}
          aria-label={t("nav.more")}
        >
          {p.update && <span className="pip pip--rail" />}
          <I.IconGrid />
          <span className="tip">{t("nav.more")}</span>
        </button>
        {menu === "more" && (
          <div className="menu rail-more" role="menu" aria-label={t("nav.more")}>
            {NAV_MORE.map((n) => (
              <button key={n.id} type="button" className="more-item" role="menuitem" aria-current={p.active === n.id} onClick={() => go(n.id)}>
                <n.icon />
                <span className="grow">{t(`nav.${n.id}` as MessageKey)}</span>
              </button>
            ))}
            <button type="button" className="more-item" role="menuitem" onClick={() => { setMenu(null); p.onNews(); }}>
              <I.IconSparkles />
              <span className="grow">{t("nav.mapa")}</span>
              {preview && <span className="pip" style={{ position: "static" }} />}
            </button>
            <div className="sep" />
            {p.update && (
              <button type="button" className="more-item" role="menuitem" onClick={() => { setMenu(null); p.onUpdate?.(); }}>
                <I.IconUpload />
                <span className="grow">{t("upd.item", { v: p.update.version })}</span>
                <span className="badge mono">{p.update.version}</span>
              </button>
            )}
            <button type="button" className="more-item" role="menuitem" onClick={() => setMenu("themes")}>
              <I.IconPalette width={16} height={16} />
              <span className="grow">{t("nav.themes")}</span>
              <span className="muted">{windowThemeById(windowTheme).name}</span>
            </button>
            <button type="button" className="more-item" role="menuitem" aria-pressed={p.kawaLevel > 0} onClick={p.onKawa}>
              <I.IconCoffee width={15} height={15} />
              <span className="grow">{kawaLabel}</span>
              <span className="kbd">{fmtKey("⌘K")}</span>
            </button>
            <button type="button" className="more-item" role="menuitem" onClick={() => { setMenu(null); p.onDrop(); }}>
              <I.IconDropdown width={16} height={16} />
              <span className="grow">{t("more.drop")}</span>
              <span className="kbd">{fmtKey("⌘`")}</span>
            </button>
            <button type="button" className="more-item" role="menuitem" onClick={() => { setMenu(null); p.onLock(); }}>
              <I.IconLock width={16} height={16} />
              <span className="grow">{t("more.lock").replace("⌘B", fmtKey("⌘B"))}</span>
            </button>
            {p.canQuit && (
              <button type="button" className="more-item" role="menuitem" onClick={() => { setMenu(null); p.onQuit?.(); }}>
                <I.IconPower width={16} height={16} />
                <span className="grow">{t("more.quit")}</span>
              </button>
            )}
            <div className="sep" />
            <div className="more-usage">
              <button type="button" className="row" onClick={() => go("konta")} style={{ gap: 10 }} title={t("more.quota")}>
                <span className="subtle">{t("nav.used")}</span>
                {!usage.length && <span className="muted">{t("native.quotas")}</span>}
                {usage.map((u, i) => (
                  <span key={i} className="row" style={{ gap: 4 }}>
                    <span className={u.av} aria-hidden="true" />
                    <span className="mono" style={{ fontSize: 11, color: u.pct >= 90 ? "var(--rose)" : u.pct >= 70 ? "var(--amber)" : "var(--fg-muted)" }}>
                      {u.pct}%
                    </span>
                  </span>
                ))}
              </button>
            </div>
          </div>
        )}
      </div>

      <div style={{ position: "relative" }} data-menu-root>
        <button type="button" className="dk" onClick={() => toggle("onb")} aria-label={onbLabel} aria-expanded={menu === "onb"}>
          <svg className="ring-mini" viewBox="0 0 20 20" aria-hidden="true" style={{ width: 22, height: 22 }}>
            <circle className="track" cx="10" cy="10" r="8" />
            <circle className="value" cx="10" cy="10" r="8" style={{ stroke: "var(--accent)", strokeDashoffset: (50.3 * (1 - onbDone / Math.max(1, onboarding.length))).toFixed(1) }} />
          </svg>
          <span className="tip">{onbLabel}</span>
        </button>
        {menu === "onb" && (
          <div className="menu" role="dialog" aria-label={t("nav.onb")} style={{ position: "absolute", left: 56, bottom: 0, width: 330, zIndex: 50, padding: 10 }}>
            <div className="between" style={{ padding: "2px 4px 8px" }}>
              <span className="subheading">{t("nav.onb")}</span>
              <span className="mono muted">{preview ? `${onbDone}/${onboarding.length}` : ""}</span>
            </div>
            <div className="bar" style={{ margin: "0 4px 8px" }}>
              <i style={{ width: `${Math.round((100 * onbDone) / Math.max(1, onboarding.length))}%`, background: "var(--accent)" }} />
            </div>
            {!onboarding.length && <p className="muted">{t("native.onboarding")}</p>}
            {onboarding.map((o, i) => (
              <button key={i} type="button" onClick={() => go(o.go)} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left" }}>
                <span style={{ width: 18, height: 18, borderRadius: 9999, display: "grid", placeItems: "center", border: `1.5px solid ${o.done ? "var(--emerald)" : "var(--hairline-strong)"}`, color: "var(--emerald)", fontSize: 11 }}>
                  {o.done ? "✓" : ""}
                </span>
                <span className="grow" style={{ color: o.done ? "var(--fg-subtle)" : "var(--fg)", textDecoration: o.done ? "line-through" : "none" }}>
                  {t(`onb.${i + 1}` as MessageKey)}
                </span>
                <span className="subtle" style={{ fontSize: 11 }}>{t(o.where)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <button type="button" className="dk" data-active={p.active === "opcje"} onClick={() => go("opcje")} aria-label={t("nav.opcje")}>
        <I.IconSliders />
        <span className="tip">{t("nav.opcje")} · {fmtKey("⌘O")}</span>
      </button>
    </nav>
  );
}
